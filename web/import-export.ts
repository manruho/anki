import {
    exportAnkiPackage,
    exportCardCsv,
    exportNoteCsv,
    getCsvMetadata,
    getDeckNames,
    getFieldNames,
    getImportAnkiPackagePresets,
    getNotetypeNames,
    importAnkiPackage,
    importCsv,
} from "../.build/generated/backend";
import {
    CsvMetadata,
    CsvMetadata_Delimiter,
    CsvMetadata_DupeResolution,
    CsvMetadata_MatchScope,
    ImportAnkiPackageOptions,
    ImportAnkiPackageUpdateCondition,
    type ImportResponse,
    type ImportResponse_Log,
} from "../.build/generated/anki/import_export_pb";
import type { DeckNameId } from "../.build/generated/anki/decks_pb";
import type { NotetypeNameId } from "../.build/generated/anki/notetypes_pb";
import {
    allocTempPath,
    createCollectionBackup,
    deleteCollectionBackup,
    exportColpkgFile,
    importColpkgFile,
    listCollectionBackups,
    readCollectionBackup,
    readTempFile,
    removeTempFile,
    restoreCollectionBackup,
    stageTempFile,
    type BackupInfo,
} from "../.build/generated/post";
import { readApkgScheduling, saveApkgScheduling } from "./import-scheduling";

const readOnly = { persist: false };

const updateConditionLabels: Array<[ImportAnkiPackageUpdateCondition, string]> = [
    [ImportAnkiPackageUpdateCondition.IF_NEWER, "If newer"],
    [ImportAnkiPackageUpdateCondition.ALWAYS, "Always"],
    [ImportAnkiPackageUpdateCondition.NEVER, "Never"],
];

const delimiterLabels: Array<[CsvMetadata_Delimiter, string]> = [
    [CsvMetadata_Delimiter.TAB, "Tab"],
    [CsvMetadata_Delimiter.PIPE, "Pipe (|)"],
    [CsvMetadata_Delimiter.SEMICOLON, "Semicolon (;)"],
    [CsvMetadata_Delimiter.COLON, "Colon (:)"],
    [CsvMetadata_Delimiter.COMMA, "Comma (,)"],
    [CsvMetadata_Delimiter.SPACE, "Space"],
];

const dupeResolutionLabels: Array<[CsvMetadata_DupeResolution, string]> = [
    [CsvMetadata_DupeResolution.UPDATE, "Update existing notes when first field matches"],
    [CsvMetadata_DupeResolution.PRESERVE, "Preserve existing notes when first field matches"],
    [CsvMetadata_DupeResolution.DUPLICATE, "Duplicate even when first field matches"],
];

const matchScopeLabels: Array<[CsvMetadata_MatchScope, string]> = [
    [CsvMetadata_MatchScope.NOTETYPE, "Note type"],
    [CsvMetadata_MatchScope.NOTETYPE_AND_DECK, "Note type and deck"],
];

export interface ImportExportHost {
    onCollectionChanged(noticeText: string, kind?: "replace"): Promise<void>;
    onApkgSchedulingSaved(includeScheduling: boolean): void;
    isReady(): boolean;
    isBusy(): boolean;
    onBusyChange?(busy: boolean): void;
    withCollection?<T>(action: () => Promise<T>): Promise<T>;
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props?: Partial<HTMLElementTagNameMap[K]> & { className?: string; textContent?: string },
    ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (props) Object.assign(node, props);
    for (const child of children) node.append(child);
    return node;
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerDownload(bytes: Uint8Array, filename: string, mimeType = "application/octet-stream"): void {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilename(name: string): string {
    return name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "anki-export";
}

function checkboxRow(id: string, labelText: string, checked: boolean, disabled = false): {
    row: HTMLLabelElement;
    input: HTMLInputElement;
} {
    const input = el("input", { id, type: "checkbox", checked, disabled });
    const row = el("label", { className: "check-row", htmlFor: id }, input, el("span", { textContent: labelText }));
    return { row, input };
}

function selectRow<T extends string | number>(
    id: string,
    labelText: string,
    options: Array<{ value: T; label: string; disabled?: boolean }>,
    selectedValue: T,
    disabled = false,
): { row: HTMLDivElement; select: HTMLSelectElement } {
    const select = el("select", { id, disabled });
    for (const opt of options) {
        const option = el("option", {
            value: String(opt.value),
            textContent: opt.label,
            disabled: !!opt.disabled,
        });
        if (String(opt.value) === String(selectedValue)) option.selected = true;
        select.append(option);
    }
    const row = el("div", { className: "field-row" }, el("label", { htmlFor: id, textContent: labelText }), select);
    return { row, select };
}

function renderImportLog(log: ImportResponse_Log | undefined, filename: string): HTMLElement {
    const box = el("div", { className: "import-log", role: "status" });
    box.append(el("h3", { textContent: `Import complete — ${filename}` }));
    if (!log) {
        box.append(el("p", { textContent: "Import completed." }));
        return box;
    }
    const summary = el("dl", { className: "log-stats" });
    const stats: Array<[string, number]> = [
        ["Notes found", log.foundNotes],
        ["Added", log.new.length],
        ["Updated", log.updated.length],
        ["Unchanged / duplicate", log.duplicate.length],
        ["Conflicting", log.conflicting.length],
        ["First-field match", log.firstFieldMatch.length],
        ["Missing note type", log.missingNotetype.length],
        ["Missing deck", log.missingDeck.length],
        ["Empty first field", log.emptyFirstField.length],
    ];
    for (const [label, count] of stats) {
        if (count === 0 && label !== "Notes found" && label !== "Added" && label !== "Updated" && label !== "Unchanged / duplicate") {
            continue;
        }
        const item = el("div", { className: "log-stat" }, el("dt", { textContent: label }), el("dd", { textContent: String(count) }));
        summary.append(item);
    }
    box.append(summary);

    const groups: Array<[string, ImportResponse_Log["new"]]> = [
        ["Added notes", log.new],
        ["Updated notes", log.updated],
        ["Duplicate / skipped notes", log.duplicate],
        ["Conflicting notes", log.conflicting],
        ["First-field matches", log.firstFieldMatch],
        ["Missing note type", log.missingNotetype],
        ["Missing deck", log.missingDeck],
        ["Empty first field", log.emptyFirstField],
    ];
    for (const [heading, notes] of groups) {
        if (notes.length === 0) continue;
        const list = el("ul", { className: "log-notes" });
        for (const note of notes.slice(0, 50)) {
            const preview = note.fields.filter(Boolean).join(" · ") || "(empty)";
            list.append(el("li", { textContent: preview }));
        }
        if (notes.length > 50) {
            list.append(el("li", { textContent: `… and ${notes.length - 50} more` }));
        }
        const details = el("details", { className: "log-details" }, el("summary", { textContent: `${heading} (${notes.length})` }), list);
        box.append(details);
    }
    return box;
}

export function initImportExportUI(host: ImportExportHost): {
    openImportDialog: () => void;
    openExportDialog: () => void;
    openBackupsDialog: () => void;
} {
    const dialog = document.getElementById("tools-dialog") as HTMLDialogElement;
    const dialogTitle = document.getElementById("tools-dialog-title") as HTMLElement;
    const dialogBody = document.getElementById("tools-dialog-body") as HTMLElement;
    const dialogError = document.getElementById("tools-dialog-error") as HTMLElement;
    const dialogStatus = document.getElementById("tools-dialog-status") as HTMLElement;
    const closeButton = document.getElementById("tools-dialog-close") as HTMLButtonElement;

    let modalBusy = false;
    let stagedPath: string | undefined;

    function clearMessages(): void {
        dialogError.hidden = true;
        dialogError.textContent = "";
        dialogStatus.hidden = true;
        dialogStatus.textContent = "";
    }

    function showError(error: unknown): void {
        dialogError.textContent = error instanceof Error ? error.message : String(error);
        dialogError.hidden = false;
    }

    function showStatus(text: string): void {
        dialogStatus.textContent = text;
        dialogStatus.hidden = false;
    }

    async function cleanupStaged(): Promise<void> {
        const path = stagedPath;
        stagedPath = undefined;
        if (path) {
            await removeTempFile(path).catch(() => {});
        }
    }

    async function runModal(action: () => Promise<void>): Promise<void> {
        if (modalBusy) return;
        modalBusy = true;
        host.onBusyChange?.(true);
        dialog.setAttribute("aria-busy", "true");
        for (const btn of dialog.querySelectorAll<HTMLButtonElement>("button")) {
            btn.disabled = true;
        }
        clearMessages();
        try {
            await (host.withCollection ? host.withCollection(action) : action());
        } catch (error) {
            showError(error);
        } finally {
            modalBusy = false;
            host.onBusyChange?.(false);
            dialog.removeAttribute("aria-busy");
            for (const btn of dialog.querySelectorAll<HTMLButtonElement>("button")) {
                btn.disabled = false;
            }
        }
    }

    function closeDialog(): void {
        if (modalBusy) return;
        dialog.close();
    }

    closeButton.onclick = closeDialog;
    dialog.addEventListener("cancel", (event) => {
        if (modalBusy) event.preventDefault();
    });
    dialog.addEventListener("close", () => {
        dialogBody.replaceChildren();
        clearMessages();
        void cleanupStaged();
    });

    function openShell(title: string): void {
        if (!host.isReady() || host.isBusy()) return;
        void cleanupStaged();
        dialogTitle.textContent = title;
        dialogBody.replaceChildren();
        clearMessages();
        if (!dialog.open) dialog.showModal();
    }

    // -------------------------------------------------------------------------
    // IMPORT WORKFLOW (APKG, COLPKG, CSV/TSV/TXT)
    // -------------------------------------------------------------------------

    function openImportDialog(): void {
        openShell("Import file");
        const intro = el("p", {
            className: "modal-hint",
            textContent: "Choose an Anki deck package (.apkg), full collection package (.colpkg), or delimited text file (.csv, .tsv, .txt).",
        });
        const fileInput = el("input", {
            id: "import-file-input",
            type: "file",
            accept: ".apkg,.colpkg,.csv,.tsv,.txt",
            className: "file-input",
        });
        const fileLabel = el("label", { htmlFor: "import-file-input", textContent: "Select file to import" });
        const picker = el("div", { className: "field-row" }, fileLabel, fileInput);
        const stageArea = el("div", { id: "import-stage" });
        dialogBody.append(intro, picker, stageArea);

        fileInput.onchange = () => {
            const file = fileInput.files?.[0];
            if (!file) return;
            void runModal(async () => {
                await cleanupStaged();
                stageArea.replaceChildren();
                const lower = file.name.toLowerCase();
                if (lower.endsWith(".apkg")) {
                    await renderApkgImport(file, stageArea);
                } else if (lower.endsWith(".colpkg")) {
                    renderColpkgImport(file, stageArea);
                } else if (lower.endsWith(".csv") || lower.endsWith(".tsv") || lower.endsWith(".txt")) {
                    await renderCsvImport(file, stageArea);
                } else {
                    throw new Error("Unsupported file type. Choose .apkg, .colpkg, .csv, .tsv, or .txt.");
                }
            });
        };
    }

    async function renderApkgImport(file: File, container: HTMLElement): Promise<void> {
        const [presets, includeScheduling] = await Promise.all([
            getImportAnkiPackagePresets({}, readOnly),
            readApkgScheduling(),
        ]);
        const options = new ImportAnkiPackageOptions({
            withScheduling: includeScheduling,
            withDeckConfigs: presets.withDeckConfigs,
            mergeNotetypes: presets.mergeNotetypes,
            updateNotes: presets.updateNotes,
            updateNotetypes: presets.updateNotetypes,
        });

        const heading = el("h3", { textContent: `Anki package: ${file.name} (${formatBytes(file.size)})` });
        const withScheduling = checkboxRow("apkg-with-scheduling", "Include scheduling / review progress", options.withScheduling);
        let schedulingChanged = false;
        withScheduling.input.onchange = () => { schedulingChanged = true; };
        const withDeckConfigs = checkboxRow("apkg-with-deck-configs", "Include deck presets", options.withDeckConfigs);
        const mergeNotetypes = checkboxRow("apkg-merge-notetypes", "Merge note types", options.mergeNotetypes);
        const updateNotes = selectRow(
            "apkg-update-notes",
            "Update existing notes",
            updateConditionLabels.map(([value, label]) => ({ value, label })),
            options.updateNotes,
        );
        const updateNotetypes = selectRow(
            "apkg-update-notetypes",
            "Update existing note types",
            updateConditionLabels.map(([value, label]) => ({ value, label })),
            options.updateNotetypes,
        );

        const actions = el("div", { className: "modal-actions" });
        const submit = el("button", { id: "apkg-import-submit", type: "button", className: "primary", textContent: "Import package" });
        actions.append(submit);

        const resultArea = el("div", { id: "import-result" });
        container.append(
            heading,
            el("div", { className: "modal-section" }, withScheduling.row, withDeckConfigs.row, mergeNotetypes.row, updateNotes.row, updateNotetypes.row),
            actions,
            resultArea,
        );

        submit.onclick = () => void runModal(async () => {
            const includeScheduling = withScheduling.input.checked;
            const rememberScheduling = schedulingChanged;
            const path = await stageTempFile(file);
            stagedPath = path;
            let response: ImportResponse;
            try {
                response = await importAnkiPackage({
                    packagePath: path,
                    options: {
                        withScheduling: includeScheduling,
                        withDeckConfigs: withDeckConfigs.input.checked,
                        mergeNotetypes: mergeNotetypes.input.checked,
                        updateNotes: Number(updateNotes.select.value) as ImportAnkiPackageUpdateCondition,
                        updateNotetypes: Number(updateNotetypes.select.value) as ImportAnkiPackageUpdateCondition,
                    },
                });
            } finally {
                await cleanupStaged();
            }
            try {
                if (rememberScheduling) {
                    await saveApkgScheduling(includeScheduling);
                    schedulingChanged = withScheduling.input.checked !== includeScheduling;
                    host.onApkgSchedulingSaved(includeScheduling);
                }
            } finally {
                await host.onCollectionChanged(`Imported ${file.name}`);
                resultArea.replaceChildren(renderImportLog(response.log, file.name));
            }
        });
    }

    function renderColpkgImport(file: File, container: HTMLElement): void {
        const heading = el("h3", { textContent: `Collection package: ${file.name} (${formatBytes(file.size)})` });
        const warning = el("p", {
            className: "modal-warning",
            textContent: "Importing a .colpkg replaces your entire local collection (decks, cards, scheduling, and media). Legacy Anki schemas are upgraded automatically.",
        });
        const backupBefore = checkboxRow("colpkg-backup-before", "Create a local backup before replacing", true);
        const submit = el("button", { id: "colpkg-import-submit", type: "button", className: "primary", textContent: "Replace collection" });
        const actions = el("div", { className: "modal-actions" }, submit);
        container.append(heading, warning, el("div", { className: "modal-section" }, backupBefore.row), actions);

        submit.onclick = () => void runModal(async () => {
            await importColpkgFile(file, backupBefore.input.checked);
            await host.onCollectionChanged(`Restored collection from ${file.name}`, "replace");
            showStatus(`Collection replaced from ${file.name}.`);
        });
    }

    async function renderCsvImport(file: File, container: HTMLElement): Promise<void> {
        const path = await stageTempFile(file);
        stagedPath = path;

        const [initialMeta, notetypesRes, decksRes] = await Promise.all([
            getCsvMetadata({ path }, readOnly),
            getNotetypeNames({}, readOnly),
            getDeckNames({ includeFiltered: false, skipEmptyDefault: false }, readOnly),
        ]);

        let metadata = initialMeta;
        const notetypes: NotetypeNameId[] = notetypesRes.entries;
        const decks: DeckNameId[] = decksRes.entries;
        const initialNewDeckName = metadata.deck.case === "deckName" ? metadata.deck.value : null;

        async function loadFieldNames(meta: CsvMetadata): Promise<string[]> {
            if (meta.notetype.case !== "globalNotetype") return [];
            const res = await getFieldNames({ ntid: meta.notetype.value.id }, readOnly);
            return res.vals;
        }

        let fieldNames = await loadFieldNames(metadata);

        function buildColumnOptions(meta: CsvMetadata): Array<{ value: number; label: string; disabled: boolean }> {
            const notetypeCol = meta.notetype.case === "notetypeColumn" ? meta.notetype.value : 0;
            const deckCol = meta.deck.case === "deckColumn" ? meta.deck.value : 0;
            const opts: Array<{ value: number; label: string; disabled: boolean }> = [
                { value: 0, label: "(Nothing)", disabled: false },
            ];
            meta.columnLabels.forEach((rawLabel, idx) => {
                const colNum = idx + 1;
                if (colNum === notetypeCol) {
                    opts.push({ value: colNum, label: `${colNum}: Note type`, disabled: true });
                } else if (colNum === deckCol) {
                    opts.push({ value: colNum, label: `${colNum}: Deck`, disabled: true });
                } else if (colNum === meta.guidColumn) {
                    opts.push({ value: colNum, label: `${colNum}: GUID`, disabled: true });
                } else {
                    const sample = rawLabel || meta.preview[0]?.vals[idx] || "";
                    const shortSample = sample.length > 36 ? sample.slice(0, 36) + "…" : sample;
                    opts.push({ value: colNum, label: shortSample ? `${colNum}: ${shortSample}` : String(colNum), disabled: false });
                }
            });
            return opts;
        }

        function renderCsvForm(): void {
            container.replaceChildren();
            const heading = el("h3", { textContent: `Text / CSV import: ${file.name} (${formatBytes(file.size)})` });

            // 1. File options & preview
            const fileSection = el("div", { className: "modal-section" }, el("h4", { textContent: "File options" }));
            const delimiterControl = selectRow(
                "csv-delimiter",
                metadata.forceDelimiter ? "Field separator (from file header)" : "Field separator",
                delimiterLabels.map(([value, label]) => ({ value, label })),
                metadata.delimiter,
                metadata.forceDelimiter,
            );
            const htmlControl = checkboxRow("csv-is-html", "Allow HTML in fields", metadata.isHtml, metadata.forceIsHtml);
            fileSection.append(delimiterControl.row, htmlControl.row);

            // Preview table
            if (metadata.preview.length > 0) {
                const tableWrap = el("div", { className: "preview-wrap" });
                const table = el("table", { className: "preview-table" });
                const thead = el("thead");
                const headRow = el("tr");
                const colCount = Math.max(metadata.columnLabels.length, ...metadata.preview.map((r) => r.vals.length));
                for (let i = 0; i < colCount; i++) {
                    const label = metadata.columnLabels[i] || `Column ${i + 1}`;
                    headRow.append(el("th", { textContent: label }));
                }
                thead.append(headRow);
                const tbody = el("tbody");
                for (const row of metadata.preview.slice(0, 5)) {
                    const tr = el("tr");
                    for (let i = 0; i < colCount; i++) {
                        tr.append(el("td", { textContent: row.vals[i] ?? "" }));
                    }
                    tbody.append(tr);
                }
                table.append(thead, tbody);
                tableWrap.append(table);
                fileSection.append(tableWrap);
            }

            // 2. Import options
            const optionsSection = el("div", { className: "modal-section" }, el("h4", { textContent: "Import options" }));

            if (metadata.notetype.case === "globalNotetype") {
                const ntControl = selectRow(
                    "csv-notetype",
                    "Note type",
                    notetypes.map((nt) => ({ value: nt.id.toString(), label: nt.name })),
                    metadata.notetype.value.id.toString(),
                );
                ntControl.select.onchange = () => {
                    const nextId = BigInt(ntControl.select.value);
                    void refetchMetadata({ notetypeId: nextId });
                };
                optionsSection.append(ntControl.row);
            } else if (metadata.notetype.case === "notetypeColumn") {
                optionsSection.append(el("p", {
                    className: "modal-hint",
                    textContent: `Note type is read from column ${metadata.notetype.value}.`,
                }));
            }

            if (metadata.deck.case === "deckId" || metadata.deck.case === "deckName" || initialNewDeckName) {
                const deckOptions = decks.map((d) => ({ value: d.id.toString(), label: d.name }));
                if (initialNewDeckName) {
                    deckOptions.push({ value: "0", label: `${initialNewDeckName} (new deck)` });
                }
                const currentDeckVal = metadata.deck.case === "deckId" ? metadata.deck.value.toString() : "0";
                const deckControl = selectRow("csv-deck", "Deck", deckOptions, currentDeckVal);
                deckControl.select.onchange = () => {
                    const val = BigInt(deckControl.select.value);
                    if (val === 0n && initialNewDeckName) {
                        metadata.deck = { case: "deckName", value: initialNewDeckName };
                    } else {
                        metadata.deck = { case: "deckId", value: val };
                    }
                };
                optionsSection.append(deckControl.row);
            } else if (metadata.deck.case === "deckColumn") {
                optionsSection.append(el("p", {
                    className: "modal-hint",
                    textContent: `Deck is read from column ${metadata.deck.value}.`,
                }));
            }

            const dupeControl = selectRow(
                "csv-dupe-resolution",
                "Existing notes",
                dupeResolutionLabels.map(([value, label]) => ({ value, label })),
                metadata.dupeResolution,
            );
            dupeControl.select.onchange = () => {
                metadata.dupeResolution = Number(dupeControl.select.value) as CsvMetadata_DupeResolution;
            };

            const scopeControl = selectRow(
                "csv-match-scope",
                "Match scope",
                matchScopeLabels.map(([value, label]) => ({ value, label })),
                metadata.matchScope,
            );
            scopeControl.select.onchange = () => {
                metadata.matchScope = Number(scopeControl.select.value) as CsvMetadata_MatchScope;
            };

            const globalTagsInput = el("input", {
                id: "csv-global-tags",
                type: "text",
                value: metadata.globalTags.join(" "),
                placeholder: "Space-separated tags",
            });
            globalTagsInput.oninput = () => {
                metadata.globalTags = globalTagsInput.value.trim() ? globalTagsInput.value.trim().split(/\s+/) : [];
            };
            const globalTagsRow = el("div", { className: "field-row" }, el("label", { htmlFor: "csv-global-tags", textContent: "Tag all notes" }), globalTagsInput);

            const updatedTagsInput = el("input", {
                id: "csv-updated-tags",
                type: "text",
                value: metadata.updatedTags.join(" "),
                placeholder: "Space-separated tags",
            });
            updatedTagsInput.oninput = () => {
                metadata.updatedTags = updatedTagsInput.value.trim() ? updatedTagsInput.value.trim().split(/\s+/) : [];
            };
            const updatedTagsRow = el("div", { className: "field-row" }, el("label", { htmlFor: "csv-updated-tags", textContent: "Tag updated notes" }), updatedTagsInput);

            optionsSection.append(dupeControl.row, scopeControl.row, globalTagsRow, updatedTagsRow);

            // 3. Field mapping
            const mapSection = el("div", { className: "modal-section" }, el("h4", { textContent: "Field mapping" }));
            const columnOptions = buildColumnOptions(metadata);

            if (metadata.notetype.case === "globalNotetype") {
                const mapped = metadata.notetype.value;
                fieldNames.forEach((fieldName, idx) => {
                    const opts = idx === 0 ? columnOptions.slice(1) : columnOptions;
                    const currentCol = mapped.fieldColumns[idx] ?? 0;
                    const row = selectRow(`csv-map-field-${idx}`, fieldName, opts, currentCol);
                    row.select.onchange = () => {
                        mapped.fieldColumns[idx] = Number(row.select.value);
                    };
                    mapSection.append(row.row);
                });
            }

            const tagsMapRow = selectRow("csv-map-tags", "Tags", columnOptions, metadata.tagsColumn);
            tagsMapRow.select.onchange = () => {
                metadata.tagsColumn = Number(tagsMapRow.select.value);
            };
            mapSection.append(tagsMapRow.row);

            // Wire delimiter & HTML refetch
            delimiterControl.select.onchange = () => {
                void refetchMetadata({ delimiter: Number(delimiterControl.select.value) as CsvMetadata_Delimiter });
            };
            htmlControl.input.onchange = () => {
                void refetchMetadata({ isHtml: htmlControl.input.checked });
            };

            const submit = el("button", { id: "csv-import-submit", type: "button", className: "primary", textContent: "Import text file" });
            const actions = el("div", { className: "modal-actions" }, submit);
            const resultArea = el("div", { id: "import-result" });

            container.append(heading, fileSection, optionsSection, mapSection, actions, resultArea);

            submit.onclick = () => void runModal(async () => {
                if (!stagedPath) throw new Error("The staged file is no longer available. Select the file again.");
                const submitMeta = new CsvMetadata({
                    ...metadata,
                    preview: [],
                });
                const response = await importCsv({ path: stagedPath, metadata: submitMeta });
                await cleanupStaged();
                await host.onCollectionChanged(`Imported ${file.name}`);
                resultArea.replaceChildren(renderImportLog(response.log, file.name));
            });
        }

        async function refetchMetadata(overrides: {
            delimiter?: CsvMetadata_Delimiter;
            isHtml?: boolean;
            notetypeId?: bigint;
        }): Promise<void> {
            await runModal(async () => {
                if (!stagedPath) return;
                const savedGlobalTags = [...metadata.globalTags];
                const savedUpdatedTags = [...metadata.updatedTags];
                const savedDupe = metadata.dupeResolution;
                const savedScope = metadata.matchScope;
                const savedTagsColumn = metadata.tagsColumn;
                const savedFieldColumns = metadata.notetype.case === "globalNotetype"
                    ? [...metadata.notetype.value.fieldColumns]
                    : null;
                const preserveMapping = overrides.delimiter === undefined && overrides.notetypeId === undefined;
                const currentDeckId = metadata.deck.case === "deckId" ? metadata.deck.value : undefined;
                const currentNotetypeId = overrides.notetypeId
                    ?? (metadata.notetype.case === "globalNotetype" ? metadata.notetype.value.id : undefined);

                const refreshed = await getCsvMetadata({
                    path: stagedPath,
                    delimiter: overrides.delimiter ?? metadata.delimiter,
                    isHtml: overrides.isHtml ?? metadata.isHtml,
                    notetypeId: currentNotetypeId,
                    deckId: currentDeckId,
                }, readOnly);
                refreshed.globalTags = savedGlobalTags;
                refreshed.updatedTags = savedUpdatedTags;
                refreshed.dupeResolution = savedDupe;
                refreshed.matchScope = savedScope;
                if (preserveMapping) {
                    refreshed.tagsColumn = savedTagsColumn;
                    if (
                        savedFieldColumns
                        && refreshed.notetype.case === "globalNotetype"
                        && refreshed.notetype.value.fieldColumns.length === savedFieldColumns.length
                    ) {
                        refreshed.notetype.value.fieldColumns = savedFieldColumns;
                    }
                }
                metadata = refreshed;
                fieldNames = await loadFieldNames(metadata);
                renderCsvForm();
            });
        }

        renderCsvForm();
    }

    // -------------------------------------------------------------------------
    // EXPORT WORKFLOW (APKG, COLPKG, NOTES CSV/TSV, CARDS CSV/TSV)
    // -------------------------------------------------------------------------

    function openExportDialog(): void {
        openShell("Export");
        void runModal(async () => {
            const { entries: decks } = await getDeckNames({ includeFiltered: true, skipEmptyDefault: false }, readOnly);

            const formatControl = selectRow(
                "export-format",
                "Export format",
                [
                    { value: "apkg", label: "Anki Deck Package (.apkg)" },
                    { value: "colpkg", label: "Anki Collection Package (.colpkg)" },
                    { value: "notes-csv", label: "Notes in Plain Text (.txt / TSV)" },
                    { value: "cards-csv", label: "Cards in Plain Text (.txt / TSV)" },
                ],
                "apkg",
            );

            const scopeControl = selectRow(
                "export-scope",
                "Include",
                [
                    { value: "all", label: "All Decks" },
                    ...decks.map((d) => ({ value: d.id.toString(), label: d.name })),
                ],
                "all",
            );

            const optionsBox = el("div", { className: "modal-section", id: "export-options" });
            const submit = el("button", { id: "export-submit", type: "button", className: "primary", textContent: "Export" });
            const actions = el("div", { className: "modal-actions" }, submit);

            dialogBody.append(
                el("div", { className: "modal-section" }, formatControl.row, scopeControl.row),
                optionsBox,
                actions,
            );

            // Option checkboxes
            const apkgScheduling = checkboxRow("exp-apkg-scheduling", "Include scheduling information", false);
            const apkgDeckConfigs = checkboxRow("exp-apkg-deck-configs", "Include deck presets", false);
            const apkgMedia = checkboxRow("exp-apkg-media", "Include media", true);
            const apkgLegacy = checkboxRow("exp-apkg-legacy", "Support older Anki versions (legacy format)", false);

            const colpkgMedia = checkboxRow("exp-colpkg-media", "Include media", true);
            const colpkgLegacy = checkboxRow("exp-colpkg-legacy", "Support older Anki versions (legacy format)", false);

            const notesHtml = checkboxRow("exp-notes-html", "Include HTML and media references", true);
            const notesTags = checkboxRow("exp-notes-tags", "Include tags", true);
            const notesDeck = checkboxRow("exp-notes-deck", "Include deck name", false);
            const notesNotetype = checkboxRow("exp-notes-notetype", "Include note type", false);
            const notesGuid = checkboxRow("exp-notes-guid", "Include unique identifier (GUID)", false);

            const cardsHtml = checkboxRow("exp-cards-html", "Include HTML and media references", true);

            function renderOptions(): void {
                optionsBox.replaceChildren();
                const fmt = formatControl.select.value;
                scopeControl.row.hidden = fmt === "colpkg";
                if (fmt === "apkg") {
                    optionsBox.append(apkgScheduling.row, apkgDeckConfigs.row, apkgMedia.row, apkgLegacy.row);
                } else if (fmt === "colpkg") {
                    optionsBox.append(colpkgMedia.row, colpkgLegacy.row);
                } else if (fmt === "notes-csv") {
                    optionsBox.append(notesHtml.row, notesTags.row, notesDeck.row, notesNotetype.row, notesGuid.row);
                } else {
                    optionsBox.append(cardsHtml.row);
                }
            }

            formatControl.select.onchange = renderOptions;
            renderOptions();

            submit.onclick = () => void runModal(async () => {
                const fmt = formatControl.select.value;
                const scopeVal = scopeControl.select.value;
                const selectedDeck = decks.find((d) => d.id.toString() === scopeVal);
                const limit = scopeVal === "all"
                    ? { limit: { case: "wholeCollection" as const, value: {} } }
                    : { limit: { case: "deckId" as const, value: BigInt(scopeVal) } };
                const baseName = selectedDeck ? sanitizeFilename(selectedDeck.name) : "collection";

                if (fmt === "colpkg") {
                    const bytes = await exportColpkgFile(colpkgMedia.input.checked, colpkgLegacy.input.checked);
                    const filename = "collection.colpkg";
                    triggerDownload(bytes, filename);
                    showStatus(`Exported ${filename} (${formatBytes(bytes.length)}).`);
                    return;
                }

                if (fmt === "apkg") {
                    const outPath = await allocTempPath(`${baseName}.apkg`);
                    try {
                        const { val: count } = await exportAnkiPackage({
                            outPath,
                            options: {
                                withScheduling: apkgScheduling.input.checked,
                                withDeckConfigs: apkgDeckConfigs.input.checked,
                                withMedia: apkgMedia.input.checked,
                                legacy: apkgLegacy.input.checked,
                            },
                            limit,
                        }, readOnly);
                        const bytes = await readTempFile(outPath);
                        const filename = `${baseName}.apkg`;
                        triggerDownload(bytes, filename);
                        showStatus(`Exported ${count} card${count === 1 ? "" : "s"} to ${filename} (${formatBytes(bytes.length)}).`);
                    } catch (error) {
                        await removeTempFile(outPath).catch(() => {});
                        throw error;
                    }
                    return;
                }

                if (fmt === "notes-csv") {
                    const outPath = await allocTempPath(`${baseName}-notes.txt`);
                    try {
                        const { val: count } = await exportNoteCsv({
                            outPath,
                            withHtml: notesHtml.input.checked,
                            withTags: notesTags.input.checked,
                            withDeck: notesDeck.input.checked,
                            withNotetype: notesNotetype.input.checked,
                            withGuid: notesGuid.input.checked,
                            limit,
                        }, readOnly);
                        const bytes = await readTempFile(outPath);
                        const filename = `${baseName}-notes.txt`;
                        triggerDownload(bytes, filename, "text/plain;charset=utf-8");
                        showStatus(`Exported ${count} note${count === 1 ? "" : "s"} to ${filename} (${formatBytes(bytes.length)}).`);
                    } catch (error) {
                        await removeTempFile(outPath).catch(() => {});
                        throw error;
                    }
                    return;
                }

                const outPath = await allocTempPath(`${baseName}-cards.txt`);
                try {
                    const { val: count } = await exportCardCsv({
                        outPath,
                        withHtml: cardsHtml.input.checked,
                        limit,
                    }, readOnly);
                    const bytes = await readTempFile(outPath);
                    const filename = `${baseName}-cards.txt`;
                    triggerDownload(bytes, filename, "text/plain;charset=utf-8");
                    showStatus(`Exported ${count} card${count === 1 ? "" : "s"} to ${filename} (${formatBytes(bytes.length)}).`);
                } catch (error) {
                    await removeTempFile(outPath).catch(() => {});
                    throw error;
                }
            });
        });
    }

    // -------------------------------------------------------------------------
    // BACKUPS WORKFLOW (CREATE, LIST, DOWNLOAD, RESTORE, DELETE)
    // -------------------------------------------------------------------------

    function openBackupsDialog(): void {
        openShell("Local backups");
        const hint = el("p", {
            className: "modal-hint",
            textContent: "Backups are Anki .colpkg snapshots (without media) stored in this browser's IndexedDB. Download a .colpkg export if you also need media.",
        });
        const createBtn = el("button", { id: "backup-create", type: "button", className: "primary", textContent: "Create backup now" });
        const topActions = el("div", { className: "modal-actions modal-actions-start" }, createBtn);
        const listContainer = el("div", { id: "backup-list" });
        dialogBody.append(hint, topActions, listContainer);

        let pendingRestore: string | undefined;

        function renderList(backups: BackupInfo[]): void {
            listContainer.replaceChildren();
            if (backups.length === 0) {
                listContainer.append(el("p", { className: "modal-empty", textContent: "No local backups yet." }));
                return;
            }
            const ul = el("ul", { className: "backup-items" });
            for (const item of backups) {
                const li = el("li", { className: "backup-item" });
                const meta = el(
                    "div",
                    { className: "backup-meta" },
                    el("strong", { textContent: item.name }),
                    el("small", { textContent: `${formatBytes(item.size)} · ${new Date(item.mtimeMs).toLocaleString()}` }),
                );
                const btns = el("div", { className: "backup-btns" });

                if (pendingRestore === item.name) {
                    const confirmBtn = el("button", { type: "button", className: "primary btn-sm", textContent: "Confirm restore" });
                    const cancelBtn = el("button", { type: "button", className: "outlined btn-sm", textContent: "Cancel" });
                    confirmBtn.onclick = () => void runModal(async () => {
                        pendingRestore = undefined;
                        await restoreCollectionBackup(item.name, true);
                        await host.onCollectionChanged(`Restored backup ${item.name}`, "replace");
                        const updated = await listCollectionBackups();
                        renderList(updated);
                        showStatus(`Restored collection from ${item.name}.`);
                    });
                    cancelBtn.onclick = () => {
                        pendingRestore = undefined;
                        renderList(backups);
                    };
                    btns.append(confirmBtn, cancelBtn);
                } else {
                    const restoreBtn = el("button", { type: "button", className: "outlined btn-sm", textContent: "Restore" });
                    const downloadBtn = el("button", { type: "button", className: "outlined btn-sm", textContent: "Download" });
                    const deleteBtn = el("button", { type: "button", className: "outlined btn-sm btn-danger", textContent: "Delete" });

                    restoreBtn.onclick = () => {
                        pendingRestore = item.name;
                        renderList(backups);
                    };
                    downloadBtn.onclick = () => void runModal(async () => {
                        const bytes = await readCollectionBackup(item.name);
                        triggerDownload(bytes, item.name);
                        showStatus(`Downloaded ${item.name} (${formatBytes(bytes.length)}).`);
                    });
                    deleteBtn.onclick = () => void runModal(async () => {
                        const updated = await deleteCollectionBackup(item.name);
                        renderList(updated);
                        showStatus(`Deleted ${item.name}.`);
                    });
                    btns.append(restoreBtn, downloadBtn, deleteBtn);
                }

                li.append(meta, btns);
                ul.append(li);
            }
            listContainer.append(ul);
        }

        createBtn.onclick = () => void runModal(async () => {
            const { created, backups } = await createCollectionBackup(true);
            renderList(backups);
            showStatus(created ? `Backup created (${backups[0]?.name ?? ""}).` : "No changes since the last backup.");
        });

        void runModal(async () => {
            const backups = await listCollectionBackups();
            renderList(backups);
        });
    }

    return { openImportDialog, openExportDialog, openBackupsDialog };
}
