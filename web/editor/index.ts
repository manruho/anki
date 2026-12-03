import {
    addNote, changeNotetype, clozeNumbersInNote, defaultsForAdding, getChangeNotetypeInfo,
    getClozeFieldOrds, getDeckNames, getNote, getNotetype, getNotetypeNames, newNote,
    noteFieldsCheck, searchNotes, updateNotes,
} from "../../.build/generated/backend";
import { Note, NoteFieldsCheckResponse_State as FieldState } from "../../.build/generated/anki/notes_pb";
import type { Notetype } from "../../.build/generated/anki/notetypes_pb";
import { RetryEditorWrite } from "../../.build/generated/post";
import { bindAttachments, createMediaDraft, fieldImages } from "./media";
import { createFieldRecorder } from "./recording";
import { button, collectionWrite, element, errors, label, readOnly, row, select, showError, status, watchCollection, type EditorDeps, type EditorSession } from "./ui";
import { uiText } from "../ui-i18n";

export interface AddSelection {
    deck: string;
    noteType: string;
}

const editorWrite = { editorWrite: true, alertOnError: false };

export async function mount(container: HTMLElement, deps: EditorDeps & {
    createDeck(onCreated: (id: bigint) => Promise<void>): void;
    recentNotes: bigint[];
    noteId?: bigint;
    selection?: AddSelection;
    signal: AbortSignal;
    refresh(selection?: AddSelection): Promise<void>;
}): Promise<EditorSession> {
    const error = errors();
    const message = status();
    const media = createMediaDraft(message);
    const heading = element("h1", deps.noteId === undefined ? uiText("Add note", "ノートを追加") : uiText("Edit note", "ノートを編集"));
    const open = element("form");
    const idInput = element("input");
    idInput.required = true;
    idInput.inputMode = "numeric";
    idInput.pattern = "[1-9][0-9]*";
    idInput.placeholder = uiText("e.g. 1700000000000", "例: 1700000000000");
    const openButton = element("button", uiText("Open note", "ノートを開く"));
    open.append(row(label(uiText("Note ID", "ノート ID"), idInput), openButton));
    open.onsubmit = (event) => {
        event.preventDefault();
        location.hash = `#edit-note/${idInput.value}`;
    };
    container.append(heading, open, error, message);

    const [names, defaults, decks, loadedNote] = await Promise.all([
        getNotetypeNames({}, readOnly),
        defaultsForAdding({}, readOnly),
        getDeckNames({ includeFiltered: false }, readOnly),
        deps.noteId === undefined ? undefined : getNote({ nid: deps.noteId }, readOnly),
    ]);
    const selectedType = names.entries.find(({ id }) => String(id) === deps.selection?.noteType);
    let note = loadedNote ?? await newNote({ ntid: selectedType?.id ?? defaults.notetypeId }, readOnly);
    let type: Notetype;
    let clozeFields: number[];
    const loadType = async (ntid: bigint) => {
        [type, { ords: clozeFields }] = await Promise.all([
            getNotetype({ ntid }, readOnly),
            getClozeFieldOrds({ ntid }, readOnly),
        ]);
    };
    await loadType(note.notetypeId);
    const { mountSurface } = await import("./surface");
    if (loadedNote) idInput.value = String(note.id);
    const choices = names.entries.map(({ id, name }) => ({ value: String(id), name }));
    const typeSelect = select(choices, String(note.notetypeId));
    const selectedDeck = decks.entries.find(({ id }) => String(id) === deps.selection?.deck);
    const deckSelect = select(decks.entries.map(({ id, name }) => ({ value: String(id), name })), String(selectedDeck?.id ?? defaults.deckId));
    const newDeck = collectionWrite(button(uiText("New deck…", "新しいデッキ…"), () => deps.createDeck(async (id) => {
        const { entries } = await getDeckNames({ includeFiltered: false }, readOnly);
        if (!container.isConnected) return;
        deckSelect.replaceChildren(...entries.map(({ id, name }) => new Option(name, String(id))));
        deckSelect.value = String(id);
        editors[0]?.focus();
    })));
    const form = element("form");
    const controls = element("fieldset");
    const fields = element("div");
    const fieldToolbar = element("div");
    fieldToolbar.className = "field-toolbar";
    const conversion = element("div");
    const tags = element("input");
    tags.placeholder = uiText("Separate tags with spaces", "タグはスペースで区切ります");
    const tagControl = label(uiText("Tags", "タグ"), tags);
    const submit = collectionWrite(element("button", loadedNote ? uiText("Save changes", "変更を保存") : uiText("Add note", "ノートを追加")));
    submit.className = "primary";
    const selectors = row(label(uiText(loadedNote ? "Change note type" : "Note type", loadedNote ? "ノートタイプを変更" : "ノートタイプ"), typeSelect),
        ...(!loadedNote ? [label(uiText("Deck", "デッキ"), deckSelect), newDeck] : []));
    selectors.classList.add("note-selectors");
    controls.append(selectors, conversion, fieldToolbar, fields, submit);
    controls.addEventListener("input", () => {
        if (!watcher.isStale()) error.hidden = true;
    });
    if (!loadedNote) {
        const recent = element("div");
        const history = element("div");
        history.setAttribute("popover", "auto");
        history.className = "note-history";
        history.append(recent, open);
        let historyRequest = 0;
        history.addEventListener("beforetoggle", async (event) => {
            const request = ++historyRequest;
            if (event.newState !== "open") return;
            recent.replaceChildren();
            const notes = [...deps.recentNotes];
            if (!notes.length) return;
            try {
                const { ids } = await searchNotes({ search: `nid:${notes.join(",")}` }, readOnly);
                if (request !== historyRequest || deps.signal.aborted) return;
                const existing = new Set(ids);
                recent.replaceChildren(...notes.filter((id) => existing.has(id)).map((id) => {
                    const link = element("a", uiText(`Note ${id}`, `ノート ${id}`));
                    link.href = `#edit-note/${id}`;
                    return link;
                }));
            } catch (err) {
                if (request === historyRequest && !deps.signal.aborted) showError(error, err);
            }
        });
        const historyButton = element("button", uiText("History", "履歴"));
        historyButton.type = "button";
        historyButton.popoverTargetElement = history;
        container.append(history);
        const close = element("a", uiText("Close", "閉じる"));
        close.href = "#deck-home";
        const help = element("a", uiText("Help", "ヘルプ"));
        help.href = "https://docs.ankiweb.net/editing.html";
        help.target = "_blank";
        help.rel = "noopener";
        help.className = "add-help";
        const actions = row(help, submit, historyButton, close);
        actions.classList.add("add-actions");
        controls.append(actions);
    }
    form.append(controls);
    container.append(form);

    let editors: HTMLTextAreaElement[] = [];
    let readDraft: () => Pick<Note, "fields" | "tags">;
    let pending: (() => Promise<HTMLElement | void>) | undefined;
    let conversionOpen = false;
    let addFields: string[] = [];
    let fieldLifetime = new AbortController();
    const recorder = createFieldRecorder((err) => showError(error, err), () => {
        message.textContent = uiText("Recording from the microphone…", "マイクから録音しています…");
    });
    deps.signal.addEventListener("abort", () => {
        recorder.cancel();
        fieldLifetime.abort();
    }, { once: true });
    const submitLabel = submit.textContent;
    const watcher = watchCollection(error, controls,
        () => !!pending || recorder.active || conversionOpen || addFields.slice(editors.length).some(Boolean) || !note.equals(draft()),
        () => deps.refresh(loadedNote ? undefined : { deck: deckSelect.value, noteType: typeSelect.value }));
    const run = async (action: () => Promise<HTMLElement | void>, retry = false) => {
        let focusTarget: HTMLElement | void = undefined;
        if (watcher.isStale()) return;
        controls.disabled = true;
        try {
            await deps.withCollection(async () => {
                if (watcher.isStale() || !container.isConnected) return;
                error.hidden = true;
                message.textContent = "";
                if (pending && !retry) return;
                focusTarget = await (pending ?? action)();
                pending = undefined;
            });
        } catch (err) {
            if (err instanceof RetryEditorWrite) {
                pending ??= action;
                showError(error, uiText(`${err.message} You can use Check media without leaving the editor, or empty media trash from Offline & storage, then retry saving.`, `${err.message} エディターを離れずにメディアを確認するか、オフラインとストレージでメディアのゴミ箱を空にしてから保存を再試行できます。`));
            } else {
                pending = undefined;
                showError(error, err);
            }
        } finally {
            controls.disabled = false;
            for (const control of controls.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>("input,select,textarea,button")) {
                if (control !== submit) {
                    control.disabled = control.getAttribute("aria-disabled") === "true" || !watcher.isStale() && !!pending;
                }
            }
            submit.disabled = conversionOpen && !pending;
            submit.textContent = pending ? uiText("Retry saving", "保存を再試行") : submitLabel;
            if (watcher.isStale()) watcher.applyReadOnly();
            else if (focusTarget?.checkVisibility()) focusTarget.focus();
        }
    };
    function draft(): Note {
        const copy = note.clone();
        Object.assign(copy, readDraft());
        return copy;
    }

    function renderFields(values = note.fields, tagValues = note.tags) {
        recorder.cancel();
        fieldLifetime.abort();
        fieldLifetime = new AbortController();
        if (deps.signal.aborted) return;
        typeSelect.value = String(note.notetypeId);
        tags.value = tagValues.join(" ");
        editors = type.fields.map((field, index) => {
            const input = element("textarea");
            input.setAttribute("aria-label", field.name);
            input.rows = 3;
            input.dir = field.config?.rtl ? "rtl" : "auto";
            input.value = values[index] ?? "";
            return input;
        });
        fieldToolbar.replaceChildren();
        const views = editors.map((input, index) => {
            const field = type.fields[index];
            const group = element("div");
            const surround = (before: string, after: string) => {
                if (input.readOnly) return;
                const { selectionStart: start, selectionEnd: end } = input;
                const selection = input.value.slice(start, end);
                input.setRangeText(before + selection + after, start, end, "end");
                input.focus();
                if (!selection) input.setSelectionRange(start + before.length, start + before.length);
                input.dispatchEvent(new Event("input", { bubbles: true }));
            };
            const toolbar = row(
                button(uiText("Bold", "太字"), () => surround("<b>", "</b>")),
                button(uiText("Italic", "斜体"), () => surround("<i>", "</i>")),
                button(uiText("Underline", "下線"), () => surround("<u>", "</u>")),
                button(uiText("Superscript", "上付き文字"), () => surround("<sup>", "</sup>")),
                button(uiText("Subscript", "下付き文字"), () => surround("<sub>", "</sub>")),
                button(uiText("Insert inline math", "数式を挿入"), () => surround("\\(", "\\)")),
            );
            if (!loadedNote) {
                for (const [index, symbol] of ["B", "I", "U", "x²", "x₂", "ƒx"].entries()) {
                    const control = toolbar.children[index] as HTMLButtonElement;
                    const label = control.textContent ?? "";
                    control.setAttribute("aria-label", label);
                    control.title = label;
                    control.textContent = symbol;
                    control.dataset.symbol = symbol;
                }
            }
            const canCloze = clozeFields.includes(index);
            const insertCloze = (reuseNumber: boolean) => void run(async () => {
                const { numbers } = await clozeNumbersInNote(draft(), readOnly);
                const highest = Math.max(0, ...numbers);
                surround(`{{c${reuseNumber ? Math.max(1, highest) : highest + 1}::`, "}}");
                return input;
            });
            if (!loadedNote) {
                toolbar.hidden = index !== 0;
                fieldToolbar.append(toolbar);
                input.addEventListener("focus", () => {
                    if (recorder.active) return;
                    for (const row of fieldToolbar.children) (row as HTMLElement).hidden = row !== toolbar;
                });
            }
            const cloze = button(uiText("Cloze", "穴埋め"), () => insertCloze(false));
            const reuse = button(uiText("Cloze with same number", "同じ番号で穴埋め"), () => insertCloze(true));
            for (const [control, kind, shortcut] of [
                [cloze, "new", "Control+Shift+C Meta+Shift+C"],
                [reuse, "reuse", "Control+Alt+Shift+C Meta+Alt+Shift+C"],
            ] as const) {
                control.dataset.cloze = kind;
                if (!loadedNote) {
                    const label = control.textContent ?? "";
                    control.setAttribute("aria-label", label);
                    control.title = label;
                    control.textContent = kind === "new" ? "[…+]" : "[…]";
                }
                control.setAttribute("aria-keyshortcuts", shortcut);
                if (!canCloze) {
                    control.setAttribute("aria-disabled", "true");
                    control.disabled = true;
                    control.title = uiText("Select a Cloze note type and a cloze field", "穴埋め問題のノートタイプと対象フィールドを選択してください");
                }
                toolbar.append(control);
            }
            input.addEventListener("keydown", (event) => {
                if (!canCloze || input.readOnly || input.disabled || controls.disabled ||
                    event.isComposing || event.repeat || event.defaultPrevented ||
                    !event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c") return;
                event.preventDefault();
                insertCloze(event.altKey);
            });
            const canEdit = () => !controls.disabled && !input.disabled && !input.readOnly && input.isConnected;
            function attach(files: File[], offset?: number) {
                if (!files.length || !canEdit()) return;
                try {
                    media.attach(input, files, offset);
                    input.focus();
                } catch (err) {
                    showError(error, err);
                }
            }
            bindAttachments(input, toolbar, field.name, canEdit, attach);
            toolbar.append(recorder.control(index, field.name, canEdit, (file) => attach([file])));
            group.append(input);
            if (loadedNote) {
                group.append(toolbar);
            } else {
                const tools = button(uiText(`Field tools for ${field.name}`, `${field.name} の編集ツール`), () => {
                    input.focus();
                    fieldToolbar.querySelector<HTMLElement>(":scope > :not([hidden]) button:not([disabled], [hidden])")?.focus();
                });
                tools.classList.add("visually-hidden-focusable");
                group.append(tools);
                toolbar.addEventListener("keydown", (event) => {
                    if (event.key === "Escape") {
                        event.preventDefault();
                        input.focus();
                    }
                });
            }
            group.append(fieldImages(input, fieldLifetime.signal, media));
            return group;
        });
        readDraft = mountSurface(fields, views, editors, tags, tagControl, {
            fields: type.fields.map(({ name }, index) => [name, values[index] ?? ""]),
            cloze: type.fields.map((_, index) => clozeFields.includes(index)),
            rtl: type.fields.map((field) => !!field.config?.rtl),
            tags: tagValues,
            canCollapseField: (index) => !recorder.isRecordingField(index),
        }, fieldLifetime.signal);
    }
    renderFields();

    function closeConversion() {
        conversionOpen = false;
        conversion.replaceChildren();
        typeSelect.value = String(note.notetypeId);
    }

    typeSelect.onchange = () => {
        if (watcher.isStale() || recorder.active) {
            typeSelect.value = String(note.notetypeId);
            if (recorder.active) showError(error, uiText("Stop recording before changing the note type.", "ノートタイプを変更する前に録音を停止してください。"));
            return;
        }
        void run(changeType);
    };
    async function changeType() {
        const next = BigInt(typeSelect.value);
        closeConversion();
        typeSelect.value = String(next);
        if (next === note.notetypeId) return;
        try {
            if (!loadedNote) {
                const previous = draft();
                const replacement = await newNote({ ntid: next }, readOnly);
                await loadType(next);
                addFields.splice(0, previous.fields.length, ...previous.fields);
                replacement.tags = note.tags;
                note = replacement;
                renderFields(addFields, previous.tags);
                return editors[0];
            }
            const info = await getChangeNotetypeInfo({ oldNotetypeId: note.notetypeId, newNotetypeId: next }, readOnly);
            const request = info.input!;
            function mapping(kind: string, from: string[], to: string[], defaults: number[]) {
                return to.map((name, index) => {
                    const choices = [{ value: "-1", name: uiText("Nothing", "なし") }, ...from.map((name, index) => ({ value: String(index), name }))];
                    const picker = select(choices, String(defaults[index] ?? -1));
                    conversion.append(label(`${kind}: ${name}`, picker));
                    return picker;
                });
            }
            conversion.className = "editing-panel";
            conversion.append(element("p", uiText("Map the old fields and cards to the new note type. Unmapped cards may be removed.", "古いフィールドとカードを新しいノートタイプへ対応付けます。対応付けないカードは削除されることがあります。")));
            const fieldMap = mapping(uiText("Field", "フィールド"), info.oldFieldNames, info.newFieldNames, request.newFields);
            const templateMap = request.isCloze ? [] : mapping(uiText("Card", "カード"), info.oldTemplateNames, info.newTemplateNames, request.newTemplates);
            const apply = collectionWrite(button(uiText("Apply note type", "ノートタイプを適用"), () => void run(async () => {
                if (recorder.active) throw new Error(uiText("Stop recording before changing the note type.", "ノートタイプを変更する前に録音を停止してください。"));
                request.noteIds = [note.id];
                request.newFields = fieldMap.map((picker) => Number(picker.value));
                request.newTemplates = templateMap.map((picker) => Number(picker.value));
                const assigned = request.newTemplates.filter((index) => index !== -1);
                if (new Set(assigned).size !== assigned.length) throw new Error(uiText("Map each old card to at most one new card.", "古いカードはそれぞれ最大 1 枚の新しいカードに対応付けてください。"));
                if (!note.equals(draft()) && !confirm(uiText("Discard unsaved edits before changing the note type?", "未保存の変更を破棄してノートタイプを変更しますか？"))) return;
                await changeNotetype(request, editorWrite);
                deps.changed();
                note = await getNote({ nid: note.id }, readOnly);
                await loadType(note.notetypeId);
                closeConversion();
                renderFields();
                message.textContent = uiText("Note type changed.", "ノートタイプを変更しました。");
            })));
            conversion.append(row(apply, button(uiText("Cancel", "キャンセル"), () => void run(async () => closeConversion()))));
            conversionOpen = true;
        } catch (err) {
            closeConversion();
            throw err;
        }
    }

    submit.setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
    form.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.shiftKey ||
            event.altKey || event.repeat || event.isComposing || event.defaultPrevented ||
            submit.disabled || controls.disabled) return;
        event.preventDefault();
        form.requestSubmit(submit);
    });

    form.onsubmit = (event) => {
        event.preventDefault();
        if (recorder.active) {
            showError(error, uiText("Stop recording before saving.", "保存する前に録音を停止してください。"));
            return;
        }
        void run(async () => {
            if (conversionOpen) return;
            const updated = draft();
            const attachments = await media.prepare(updated.fields);
            updated.fields = await attachments.preview();
            const { state } = await noteFieldsCheck(updated, readOnly);
            if (state === FieldState.EMPTY) throw new Error(uiText("The first field is empty.", "最初のフィールドが空です。"));
            if (state === FieldState.MISSING_CLOZE) throw new Error(uiText("Add at least one cloze deletion.", "少なくとも 1 つの穴埋めを追加してください。"));
            if (state === FieldState.NOTETYPE_NOT_CLOZE) throw new Error(uiText("Choose a Cloze note type to use cloze deletions.", "穴埋めを使うには Cloze ノートタイプを選択してください。"));
            if (state === FieldState.FIELD_NOT_CLOZE) throw new Error(uiText("A cloze deletion is in a field that does not support it.", "対応していないフィールドに穴埋めがあります。"));
            if (state === FieldState.DUPLICATE && !confirm(uiText("A note already has this first field. Save anyway?", "この最初のフィールドを持つノートは既にあります。それでも保存しますか？"))) return;
            updated.fields = await attachments.materialize();
            const noteId = loadedNote
                ? (await updateNotes({ notes: [updated] }, editorWrite), updated.id)
                : (await addNote({ note: updated, deckId: BigInt(deckSelect.value) }, editorWrite)).noteId;
            deps.changed();
            message.textContent = loadedNote ? uiText("Changes saved.", "変更を保存しました。") : uiText(`Note added · ID ${noteId}`, `ノートを追加しました · ID ${noteId}`);
            idInput.value = String(noteId);
            if (!loadedNote) {
                deps.recentNotes.unshift(noteId);
                if (deps.recentNotes.length > 10) deps.recentNotes.pop();
            }
            note = loadedNote ? updated : await newNote({ ntid: updated.notetypeId }, readOnly);
            if (!loadedNote) note.tags = updated.tags;
            addFields = [];
            media.clear();
            renderFields();
            return editors[0];
        }, true);
    };
    return {
        ...watcher.session,
        async collectionChanged() {
            try {
                await watcher.session.collectionChanged();
            } finally {
                recorder.cancel();
            }
        },
        async mediaChecked() {
            if (!loadedNote || watcher.isStale()) return;
            const refreshed = await getNote({ nid: note.id }, readOnly);
            if (!container.isConnected) return;
            for (const [index, input] of editors.entries()) {
                if (input.value === note.fields[index] && input.value !== refreshed.fields[index]) {
                    input.value = refreshed.fields[index];
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                }
            }
            note = refreshed;
        },
    };
}
