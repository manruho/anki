<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { get } from "svelte/store";
    import ImageOcclusionPage from "@anki/routes/image-occlusion/ImageOcclusionPage.svelte";
    import type { IOMode } from "@anki/routes/image-occlusion/lib";
    import { Shape, Text } from "@anki/routes/image-occlusion/shapes";
    import {
        baseShapesFromFabric,
        exportShapesToClozeDeletions,
    } from "@anki/routes/image-occlusion/shapes/to-cloze";
    import {
        hideAllGuessOne,
        ioMaskEditorVisible,
        notesDataStore,
        tagsWritable,
        textEditingState,
    } from "@anki/routes/image-occlusion/store";
    import {
        addImageOcclusionNote,
        getCurrentDeck,
        getDeckNames,
        getNotetype,
        getNotetypeNames,
        searchNotes,
        setCurrentDeck,
        updateImageOcclusionNote,
    } from "@generated/backend";
    import { StockNotetype_OriginalStockKind } from "@generated/anki/notetypes_pb";
    import {
        stageImageForOcclusion,
        unstageImageForOcclusion,
    } from "@generated/post";
    import {
        buildOcclusionSvg,
        parseShapePropertiesFromCss,
        sanitizeNoteHtml,
    } from "./io-review";
    import { collectionChanges, collectionDidChange, routeHref } from "./shell";
    import { uiText } from "./ui-i18n";

    interface Props {
        initialNoteId?: bigint;
    }

    const { initialNoteId }: Props = $props();

    const readOnly = { alertOnError: false, persist: false };

    let decks = $state<Array<{ id: bigint; name: string }>>([]);
    let currentDeckId = $state<string>("");
    let existingNoteIds = $state<bigint[]>([]);
    let selectedNoteId = $state<string>("");

    let mode = $state<IOMode | undefined>(undefined);
    let editorKey = $state(0);
    let stagedPath = $state<string | undefined>(undefined);
    let imageName = $state<string>("");
    let imageLoaded = $state(false);
    let dragging = $state(false);
    let busy = $state(false);
    let statusMessage = $state("");
    let errorMessage = $state("");
    let savedCardCount = $state(0);

    // Live card preview state
    let previewOpen = $state(false);
    let previewSide = $state<"question" | "answer">("question");
    let previewOrdinal = $state(1);
    let previewMasksHidden = $state(false);
    let previewCount = $state(0);
    let previewImageSrc = $state("");
    let previewImageSize = $state({ width: 800, height: 520 });
    let previewHeader = $state("");
    let previewBackExtra = $state("");
    let previewSvgMarkup = $state("");
    let previewHasInactiveMasks = $state(false);

    let fileInput: HTMLInputElement | undefined;
    let occludeInactive = $state(true);
    let stale = $state(false);
    let ignoringOwnChange = false;
    let pendingCollectionRefresh = false;
    let alive = true;

    const unsubHide = hideAllGuessOne.subscribe((value) => {
        occludeInactive = value;
        if (previewOpen) refreshPreview();
    });

    const unsubNotes = notesDataStore.subscribe(() => {
        if (previewOpen) refreshPreview();
    });

    let cleanupCanvasSync: (() => void) | undefined;

    function attachCanvasPreviewSync(): void {
        cleanupCanvasSync?.();
        cleanupCanvasSync = undefined;
        const fabricCanvas = (globalThis as { canvas?: { on: (e: string, cb: () => void) => void; off: (e: string, cb: () => void) => void } }).canvas;
        if (!fabricCanvas) return;
        const onCanvasChange = () => {
            if (previewOpen) refreshPreview();
        };
        const onPointerUp = () => {
            if (!previewOpen) return;
            requestAnimationFrame(() => {
                if (previewOpen) refreshPreview();
            });
        };
        fabricCanvas.on("object:added", onCanvasChange);
        fabricCanvas.on("object:modified", onCanvasChange);
        fabricCanvas.on("object:removed", onCanvasChange);
        window.addEventListener("pointerup", onPointerUp, true);
        window.addEventListener("mouseup", onPointerUp, true);
        cleanupCanvasSync = () => {
            fabricCanvas.off("object:added", onCanvasChange);
            fabricCanvas.off("object:modified", onCanvasChange);
            fabricCanvas.off("object:removed", onCanvasChange);
            window.removeEventListener("pointerup", onPointerUp, true);
            window.removeEventListener("mouseup", onPointerUp, true);
        };
    }

    function clearMessages(): void {
        errorMessage = "";
        statusMessage = "";
    }

    async function loadDecksAndNotes(): Promise<void> {
        const [{ entries }, current, { entries: notetypes }] = await Promise.all([
            getDeckNames({ includeFiltered: false, skipEmptyDefault: false }, readOnly),
            getCurrentDeck({}, readOnly),
            getNotetypeNames({}, readOnly),
        ]);
        decks = entries.map((d) => ({ id: d.id, name: d.name }));
        currentDeckId = String(current.id);

        const ioNoteIds: bigint[] = [];
        for (const nt of notetypes) {
            try {
                const full = await getNotetype({ ntid: nt.id }, readOnly);
                if (full.config?.originalStockKind === StockNotetype_OriginalStockKind.IMAGE_OCCLUSION) {
                    const { ids } = await searchNotes({ search: `mid:${nt.id}` }, readOnly);
                    ioNoteIds.push(...ids);
                }
            } catch {
                // Ignore non-standard notetypes.
            }
        }
        existingNoteIds = ioNoteIds.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    }

    async function handleDeckChange(): Promise<void> {
        if (!currentDeckId) return;
        clearMessages();
        try {
            await setCurrentDeck({ did: BigInt(currentDeckId) });
            collectionDidChange("current-deck");
        } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
        }
    }

    async function releaseStagedImage(): Promise<void> {
        if (!stagedPath) return;
        const path = stagedPath;
        stagedPath = undefined;
        try {
            await unstageImageForOcclusion(path);
        } catch {
            // Best-effort cleanup.
        }
    }

    async function refreshAfterCollectionChange(): Promise<void> {
        try {
            await loadDecksAndNotes();
        } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
        }
    }

    async function reloadFromCollection(): Promise<void> {
        if (busy) return;
        busy = true;
        clearMessages();
        try {
            await refreshAfterCollectionChange();
            if (mode?.kind === "edit") {
                const targetId = BigInt(mode.noteId);
                if (existingNoteIds.includes(targetId)) {
                    await openExistingNote(targetId);
                } else {
                    stale = false;
                    mode = undefined;
                    selectedNoteId = "";
                    imageLoaded = false;
                    previewOpen = false;
                    statusMessage = uiText("The previously open note is no longer in the collection.", "以前開いていたノートはコレクションにありません。");
                }
            } else {
                stale = false;
            }
        } finally {
            busy = false;
            if (pendingCollectionRefresh && alive) {
                pendingCollectionRefresh = false;
                void refreshAfterCollectionChange();
            }
        }
    }

    async function startWithImage(file: Blob, name: string): Promise<void> {
        stale = false;
        clearMessages();
        savedCardCount = 0;
        previewOpen = false;
        imageLoaded = false;
        busy = true;
        try {
            await releaseStagedImage();
            const path = await stageImageForOcclusion(file, name);
            stagedPath = path;
            imageName = name;
            selectedNoteId = "";
            mode = { kind: "add", notetypeId: 0, imagePath: path };
            editorKey += 1;
            if (location.hash !== "#image-occlusion") {
                history.replaceState(null, "", "#image-occlusion");
            }
        } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
            if (pendingCollectionRefresh && alive) {
                pendingCollectionRefresh = false;
                void refreshAfterCollectionChange();
            }
        }
    }

    async function openExistingNote(noteId: bigint): Promise<void> {
        stale = false;
        clearMessages();
        savedCardCount = 0;
        previewOpen = false;
        imageLoaded = false;
        await releaseStagedImage();
        selectedNoteId = String(noteId);
        imageName = uiText(`Note ${noteId}`, `ノート ${noteId}`);
        mode = { kind: "edit", noteId: Number(noteId) };
        editorKey += 1;
    }

    function handleFileInputChange(event: Event): void {
        const input = event.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        input.value = "";
        if (!file) return;
        if (!file.type.startsWith("image/") && !/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(file.name)) {
            errorMessage = uiText("Choose a PNG, JPEG, GIF, WebP, SVG, or AVIF image.", "PNG、JPEG、GIF、WebP、SVG、または AVIF 画像を選択してください。");
            return;
        }
        void startWithImage(file, file.name);
    }

    function handleDrop(event: DragEvent): void {
        event.preventDefault();
        dragging = false;
        const file = event.dataTransfer?.files?.[0];
        if (!file) return;
        if (!file.type.startsWith("image/") && !/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(file.name)) {
            errorMessage = uiText("Drop an image file (PNG, JPEG, GIF, WebP, SVG, or AVIF).", "画像ファイル（PNG、JPEG、GIF、WebP、SVG、または AVIF）をドロップしてください。");
            return;
        }
        void startWithImage(file, file.name);
    }

    function handlePaste(event: ClipboardEvent): void {
        if (get(textEditingState)) return;
        const target = event.target as HTMLElement | null;
        if (target?.isContentEditable || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
        const items = event.clipboardData?.items;
        if (!items) return;
        for (const item of items) {
            if (item.type.startsWith("image/")) {
                const file = item.getAsFile();
                if (file) {
                    event.preventDefault();
                    const ext = item.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
                    void startWithImage(file, `pasted-${Date.now()}.${ext}`);
                    return;
                }
            }
        }
    }

    async function loadSampleDiagram(): Promise<void> {
        const canvas = document.createElement("canvas");
        canvas.width = 800;
        canvas.height = 520;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(0, 0, 800, 520);

        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 24px system-ui, sans-serif";
        ctx.fillText(uiText("Plant Cell Structure", "植物細胞の構造"), 32, 44);

        ctx.fillStyle = "#dcfce7";
        ctx.strokeStyle = "#15803d";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.roundRect(140, 80, 520, 380, 44);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#bae6fd";
        ctx.strokeStyle = "#0284c7";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(190, 140, 220, 210, 36);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#e9d5ff";
        ctx.strokeStyle = "#7e22ce";
        ctx.beginPath();
        ctx.arc(520, 210, 68, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#86efac";
        ctx.strokeStyle = "#166534";
        ctx.beginPath();
        ctx.ellipse(515, 360, 64, 30, -0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#fed7aa";
        ctx.strokeStyle = "#c2410c";
        ctx.beginPath();
        ctx.ellipse(310, 405, 56, 26, 0.12, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const drawLabel = (text: string, x: number, y: number) => {
            ctx.fillStyle = "#ffffff";
            ctx.strokeStyle = "#334155";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(x, y, 138, 34, 6);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "#0f172a";
            ctx.font = "600 15px system-ui, sans-serif";
            ctx.fillText(text, x + 12, y + 22);
        };

        drawLabel(uiText("Vacuole", "液胞"), 230, 228);
        drawLabel(uiText("Nucleus", "核"), 454, 193);
        drawLabel(uiText("Chloroplast", "葉緑体"), 448, 343);
        drawLabel(uiText("Mitochondrion", "ミトコンドリア"), 242, 388);

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) {
            errorMessage = uiText("Could not create sample diagram.", "サンプル図を作成できませんでした。");
            return;
        }
        await startWithImage(blob, "plant-cell-diagram.png");
    }

    function setRevealMode(hideAll: boolean): void {
        hideAllGuessOne.set(hideAll);
    }

    function refreshPreview(): void {
        const imgEl = document.querySelector<HTMLImageElement>(".io-editor-stage #image");
        const shapesWithGroups = baseShapesFromFabric();
        const ordinals: number[] = [];
        const entries: Array<{ ordinal: number; shapes: Shape[] }> = [];

        let nextOrd = 1;
        for (const item of shapesWithGroups) {
            const list = Array.isArray(item) ? item : [item];
            if (list.every((s) => s instanceof Text)) {
                entries.push({ ordinal: 0, shapes: list });
                continue;
            }
            const existingOrd = list.find(
                (s) => !(s instanceof Text) && typeof s.ordinal === "number" && s.ordinal > 0,
            )?.ordinal;
            const ord = typeof existingOrd === "number" && existingOrd > 0 ? existingOrd : nextOrd++;
            if (ord >= nextOrd) nextOrd = ord + 1;
            entries.push({ ordinal: ord, shapes: list });
            if (!ordinals.includes(ord)) ordinals.push(ord);
        }

        ordinals.sort((a, b) => a - b);
        previewCount = ordinals.length;
        if (previewCount === 0) {
            previewSvgMarkup = "";
            previewHasInactiveMasks = false;
            return;
        }
        if (previewOrdinal < 1 || previewOrdinal > previewCount) {
            previewOrdinal = 1;
        }
        const activeOrd = ordinals[previewOrdinal - 1];
        const width = imgEl?.naturalWidth || 800;
        const height = imgEl?.naturalHeight || 520;
        previewImageSrc = imgEl?.src ?? "";
        previewImageSize = { width, height };

        const activeShapes: Shape[] = [];
        const inactiveShapes: Shape[] = [];
        const highlightShapes: Shape[] = [];

        for (const entry of entries) {
            for (const shape of entry.shapes) {
                shape.occludeInactive = occludeInactive;
                if (entry.ordinal === 0 || shape instanceof Text) {
                    activeShapes.push(shape);
                } else if (entry.ordinal === activeOrd) {
                    if (previewSide === "question") {
                        if (!previewMasksHidden) activeShapes.push(shape);
                    } else {
                        if (!previewMasksHidden) highlightShapes.push(shape);
                    }
                } else {
                    if (!previewMasksHidden) inactiveShapes.push(shape);
                }
            }
        }

        previewHasInactiveMasks = occludeInactive && entries.some((e) => e.ordinal > 0 && e.ordinal !== activeOrd);

        const props = parseShapePropertiesFromCss("");
        const svg = buildOcclusionSvg(
            document,
            previewImageSize,
            activeShapes,
            inactiveShapes,
            highlightShapes,
            props,
        );
        previewSvgMarkup = svg.outerHTML;

        const fields = get(notesDataStore) as Array<{ textareaValue: string }> | undefined;
        previewHeader = fields?.[0]?.textareaValue ?? "";
        previewBackExtra = fields?.[1]?.textareaValue ?? "";
    }

    function togglePreview(): void {
        clearMessages();
        if (!previewOpen) {
            previewSide = "question";
            previewMasksHidden = false;
            previewOrdinal = 1;
            refreshPreview();
            if (previewCount === 0) {
                errorMessage = uiText("Draw at least one occlusion mask before previewing cards.", "カードをプレビューする前に、少なくとも 1 つのおおい隠しマスクを描いてください。");
                return;
            }
            previewOpen = true;
        } else {
            previewOpen = false;
        }
    }

    async function saveNote(): Promise<void> {
        if (!mode || busy || stale) return;
        clearMessages();
        const { clozes, noteCount } = exportShapesToClozeDeletions(occludeInactive);
        if (noteCount === 0) {
            errorMessage = uiText("Draw at least one rectangle, ellipse, or polygon mask before saving.", "保存する前に、少なくとも 1 つの長方形、楕円、または多角形マスクを描いてください。");
            return;
        }

        const fieldsData = (get(notesDataStore) as Array<{ textareaValue: string; divValue?: string }> | undefined) ?? [];
        const header = (fieldsData[0]?.textareaValue ?? "").trim();
        const backExtra = (fieldsData[1]?.textareaValue ?? "").trim();
        const tags = (get(tagsWritable) ?? []).filter((t) => Boolean(t && t.trim()));

        busy = true;
        try {
            if (mode.kind === "edit") {
                await updateImageOcclusionNote({
                    noteId: BigInt(mode.noteId),
                    occlusions: clozes,
                    header,
                    backExtra,
                    tags,
                });
                savedCardCount = noteCount;
                statusMessage = uiText(`Updated image occlusion note (${noteCount} card${noteCount === 1 ? "" : "s"}).`, `画像おおい隠しノートを更新しました（${noteCount} 枚のカード）。`);
            } else if ("imagePath" in mode) {
                await addImageOcclusionNote({
                    notetypeId: BigInt(mode.notetypeId),
                    imagePath: mode.imagePath,
                    occlusions: clozes,
                    header,
                    backExtra,
                    tags,
                });
                savedCardCount = noteCount;
                statusMessage = uiText(`Added image occlusion note (${noteCount} card${noteCount === 1 ? "" : "s"}).`, `画像おおい隠しノートを追加しました（${noteCount} 枚のカード）。`);
            }
            ignoringOwnChange = true;
            try {
                collectionDidChange("import");
            } finally {
                ignoringOwnChange = false;
            }
            await loadDecksAndNotes();
        } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
            if (pendingCollectionRefresh && alive) {
                pendingCollectionRefresh = false;
                void refreshAfterCollectionChange();
            }
        }
    }

    function onCollectionChange(event: Event): void {
        if (ignoringOwnChange) return;
        if ((event as CustomEvent<string>).detail !== "import") return;
        if (mode?.kind === "edit") {
            stale = true;
            previewOpen = false;
        }
        if (busy) pendingCollectionRefresh = true;
        else void refreshAfterCollectionChange();
    }

    onMount(() => {
        ioMaskEditorVisible.set(true);
        textEditingState.set(false);
        window.addEventListener("paste", handlePaste);
        collectionChanges.addEventListener("change", onCollectionChange);
        void loadDecksAndNotes().then(() => {
            if (initialNoteId !== undefined) {
                void openExistingNote(initialNoteId);
            }
        });
    });

    onDestroy(() => {
        alive = false;
        unsubHide();
        unsubNotes();
        cleanupCanvasSync?.();
        window.removeEventListener("paste", handlePaste);
        collectionChanges.removeEventListener("change", onCollectionChange);
        void releaseStagedImage();
    });
</script>

<div class="io-screen">
    <div class="io-controls">
        <div class="io-control-group">
            <label class="io-field-label" for="io-deck-select">{uiText("Deck", "デッキ")}</label>
            <select
                id="io-deck-select"
                class="io-select"
                bind:value={currentDeckId}
                onchange={handleDeckChange}
                disabled={busy}
            >
                {#each decks as deck}
                    <option value={String(deck.id)}>{deck.name}</option>
                {/each}
            </select>
        </div>

        <div class="io-control-group">
            <button
                id="io-choose-image"
                type="button"
                class="io-btn"
                onclick={() => fileInput?.click()}
                disabled={busy}
            >
                {uiText("Choose image", "画像を選択")}
            </button>
            <input
                bind:this={fileInput}
                id="io-image-input"
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif"
                hidden
                onchange={handleFileInputChange}
            />
            <button
                id="io-sample-image"
                type="button"
                class="io-btn"
                onclick={loadSampleDiagram}
                disabled={busy}
            >
                {uiText("Sample diagram", "サンプル図")}
            </button>
        </div>

        {#if existingNoteIds.length > 0}
            <div class="io-control-group">
                <label class="io-field-label" for="io-existing-select">{uiText("Edit note", "ノートを編集")}</label>
                <select
                    id="io-existing-select"
                    class="io-select"
                    bind:value={selectedNoteId}
                    onchange={() => {
                        if (selectedNoteId) void openExistingNote(BigInt(selectedNoteId));
                    }}
                    disabled={busy}
                >
                    <option value="">{uiText("New image…", "新しい画像…")}</option>
                    {#each existingNoteIds as id}
                        <option value={String(id)}>{uiText(`Note #${String(id)}`, `ノート #${String(id)}`)}</option>
                    {/each}
                </select>
            </div>
        {/if}

        {#if mode}
            <div class="io-control-group io-reveal-group" role="group" aria-label={uiText("Reveal mode", "表示モード")}>
                <button
                    id="io-mode-hide-all"
                    type="button"
                    class="io-btn io-seg"
                    class:active={occludeInactive}
                    aria-pressed={occludeInactive}
                    onclick={() => setRevealMode(true)}
                >
                    {uiText("Hide All, Guess One", "すべて隠して1つを推測")}
                </button>
                <button
                    id="io-mode-hide-one"
                    type="button"
                    class="io-btn io-seg"
                    class:active={!occludeInactive}
                    aria-pressed={!occludeInactive}
                    onclick={() => setRevealMode(false)}
                >
                    {uiText("Hide One, Guess One", "1つ隠して1つを推測")}
                </button>
            </div>

            <div class="io-control-group io-actions-right">
                <button
                    id="io-preview-btn"
                    type="button"
                    class="io-btn"
                    onclick={togglePreview}
                    disabled={busy || !imageLoaded || stale}
                >
                    {previewOpen ? uiText("Close preview", "プレビューを閉じる") : uiText("Preview cards", "カードをプレビュー")}
                </button>
                <button
                    id="io-save-btn"
                    type="button"
                    class="io-btn io-btn-primary"
                    onclick={saveNote}
                    disabled={busy || !imageLoaded || stale}
                >
                    {mode.kind === "edit" ? uiText("Update note", "ノートを更新") : uiText("Add cards", "カードを追加")}
                </button>
            </div>
        {/if}
    </div>

    {#if stale}
        <div id="io-stale-banner" class="io-banner io-banner-error" role="alert">
            <span>{uiText("The collection changed while this image occlusion editor was open. Reload before saving.", "この画像おおい隠しエディターを開いている間にコレクションが変更されました。保存前に再読み込みしてください。")}</span>
            <button id="io-reload-btn" type="button" class="io-btn" onclick={() => void reloadFromCollection()} disabled={busy}>
                {mode?.kind === "edit" ? uiText("Reload note", "ノートを再読み込み") : uiText("Reload", "再読み込み")}
            </button>
        </div>
    {/if}

    {#if errorMessage}
        <div id="io-error" class="io-banner io-banner-error" role="alert">{errorMessage}</div>
    {/if}

    {#if statusMessage}
        <div id="io-status" class="io-banner io-banner-success" role="status">
            <span>{statusMessage}</span>
            {#if savedCardCount > 0 && currentDeckId}
                <a id="io-study-now" href={routeHref({ page: "review", deckId: BigInt(currentDeckId) })} class="io-study-link">{uiText("Study now →", "今すぐ学習 →")}</a>
            {/if}
        </div>
    {/if}

    {#if previewOpen}
        <section id="io-preview-panel" class="io-preview-panel" aria-label={uiText("Image occlusion card preview", "画像おおい隠しカードのプレビュー")}>
            <header class="io-preview-header">
                <div class="io-preview-nav">
                    <button
                        type="button"
                        class="io-btn"
                        disabled={previewOrdinal <= 1}
                        onclick={() => { previewOrdinal -= 1; previewSide = "question"; previewMasksHidden = false; refreshPreview(); }}
                    >
                        {uiText("Prev", "前へ")}
                    </button>
                    <span id="io-preview-counter">{uiText(`Card ${previewOrdinal} / ${previewCount}`, `カード ${previewOrdinal} / ${previewCount}`)}</span>
                    <button
                        type="button"
                        class="io-btn"
                        disabled={previewOrdinal >= previewCount}
                        onclick={() => { previewOrdinal += 1; previewSide = "question"; previewMasksHidden = false; refreshPreview(); }}
                    >
                        {uiText("Next", "次へ")}
                    </button>
                </div>
                <div class="io-preview-side-toggle">
                    <button
                        id="io-preview-front"
                        type="button"
                        class="io-btn io-seg"
                        class:active={previewSide === "question"}
                        onclick={() => { previewSide = "question"; previewMasksHidden = false; refreshPreview(); }}
                    >
                        {uiText("Front", "表面")}
                    </button>
                    <button
                        id="io-preview-back"
                        type="button"
                        class="io-btn io-seg"
                        class:active={previewSide === "answer"}
                        onclick={() => { previewSide = "answer"; previewMasksHidden = false; refreshPreview(); }}
                    >
                        {uiText("Back", "裏面")}
                    </button>
                    {#if previewSide === "answer" && previewHasInactiveMasks}
                        <button
                            id="io-preview-toggle-masks"
                            type="button"
                            class="io-btn"
                            onclick={() => { previewMasksHidden = !previewMasksHidden; refreshPreview(); }}
                        >
                            {previewMasksHidden ? uiText("Show masks", "マスクを表示") : uiText("Toggle masks", "マスクを切り替え")}
                        </button>
                    {/if}
                </div>
            </header>

            <div class="io-preview-card">
                {#if previewHeader}
                    <div class="io-preview-text">{@html sanitizeNoteHtml(previewHeader)}</div>
                {/if}
                <div
                    class="io-preview-stage"
                    style:aspect-ratio={`${previewImageSize.width} / ${previewImageSize.height}`}
                >
                    <img src={previewImageSrc} alt={uiText("Occlusion preview", "おおい隠しプレビュー")} />
                    {@html previewSvgMarkup}
                </div>
                {#if previewSide === "answer" && previewBackExtra}
                    <div class="io-preview-text io-preview-extra">{@html sanitizeNoteHtml(previewBackExtra)}</div>
                {/if}
            </div>
        </section>
    {/if}

    {#if mode}
        <div class="io-editor-meta">
            <span>{uiText("Image:", "画像:")} <strong>{imageName}</strong></span>
            <span class="io-hint">{uiText("Tools: Rectangle (R), Ellipse (E), Polygon (P), Text label (T), Select (S), Group (G)", "ツール: 長方形 (R)、楕円 (E)、多角形 (P)、テキストラベル (T)、選択 (S)、グループ (G)")}</span>
        </div>
        <div class="io-editor-stage" data-loaded={imageLoaded ? "true" : "false"}>
            {#key editorKey}
                <ImageOcclusionPage
                    {mode}
                    on:image-loaded={() => { imageLoaded = true; attachCanvasPreviewSync(); }}
                />
            {/key}
        </div>
    {:else}
        <div
            id="io-dropzone"
            class="io-dropzone"
            class:dragging
            role="region"
            aria-label={uiText("Image dropzone", "画像ドロップゾーン")}
            ondragover={(e) => { e.preventDefault(); dragging = true; }}
            ondragleave={() => { dragging = false; }}
            ondrop={handleDrop}
        >
            <h2>{uiText("Create Image Occlusion cards", "画像おおい隠しカードを作成")}</h2>
            <p>{uiText("Choose an image, drop one here, paste from clipboard (Ctrl+V), or load the sample diagram.", "画像を選択するか、ここにドロップするか、クリップボードから貼り付け（Ctrl+V）するか、サンプル図を読み込んでください。")}</p>
            <div class="io-dropzone-actions">
                <button type="button" class="io-btn io-btn-primary" onclick={() => fileInput?.click()}>
                    Choose image
                </button>
                <button type="button" class="io-btn" onclick={loadSampleDiagram}>
                    {uiText("Try sample diagram", "サンプル図を試す")}
                </button>
            </div>
        </div>
    {/if}
</div>

<style>
    .io-screen {
        display: flex;
        flex-direction: column;
        gap: 12px;
    }

    .io-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px 14px;
        padding: 10px 12px;
        border: 1px solid var(--line, #e6e2da);
        border-radius: 10px;
        background: var(--surface, #fff);
    }

    .io-control-group {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .io-actions-right {
        margin-left: auto;
    }

    .io-field-label {
        font-size: 13px;
        font-weight: 600;
        color: var(--muted, #6b6860);
    }

    .io-select {
        min-height: 34px;
        padding: 4px 10px;
        border: 1px solid var(--line, #d7d2c8);
        border-radius: 8px;
        background: var(--surface, #fff);
        color: var(--ink, #1b1b18);
        font: inherit;
        font-size: 14px;
    }

    .io-btn {
        min-height: 34px;
        padding: 6px 12px;
        border: 1px solid var(--line, #d7d2c8);
        border-radius: 8px;
        background: var(--surface, #fff);
        color: var(--ink, #1b1b18);
        font: 600 13px/1.2 system-ui, sans-serif;
        cursor: pointer;
    }

    .io-btn:hover:not(:disabled) {
        background: var(--bg, #f4f1ea);
    }

    .io-btn:disabled {
        opacity: 0.55;
        cursor: default;
    }

    .io-btn-primary {
        border-color: var(--accent, #2457d6);
        background: var(--accent, #2457d6);
        color: #fff;
    }

    .io-btn-primary:hover:not(:disabled) {
        filter: brightness(0.95);
        background: var(--accent, #2457d6);
    }

    .io-seg.active {
        border-color: var(--accent, #2457d6);
        background: var(--accent-soft, #ebf1ff);
        color: var(--accent, #2457d6);
    }

    .io-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 14px;
        border-radius: 8px;
        font-size: 14px;
    }

    .io-banner-error {
        background: #fef2f2;
        border: 1px solid #fecaca;
        color: #991b1b;
    }

    .io-banner-success {
        background: #ecfdf5;
        border: 1px solid #a7f3d0;
        color: #065f46;
    }

    .io-study-link {
        font-weight: 700;
        color: inherit;
        text-decoration: underline;
    }

    .io-editor-meta {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 8px;
        font-size: 13px;
        color: var(--muted, #6b6860);
    }

    .io-editor-stage {
        position: relative;
        min-height: 540px;
        height: calc(100vh - 250px);
        border: 1px solid var(--line, #e6e2da);
        border-radius: 10px;
        background: var(--canvas, var(--surface, #fff));
        overflow: hidden;
    }

    /* Keep upstream fixed left toolbar anchored inside the editor stage. */
    .io-editor-stage :global(.tool-bar-container) {
        position: absolute;
        height: calc(100% - 44px);
        padding-bottom: 12px;
    }

    .io-dropzone {
        display: grid;
        place-items: center;
        text-align: center;
        gap: 10px;
        min-height: 360px;
        padding: 36px 24px;
        border: 2px dashed var(--line, #d7d2c8);
        border-radius: 12px;
        background: var(--surface, #fff);
    }

    .io-dropzone.dragging {
        border-color: var(--accent, #2457d6);
        background: var(--accent-soft, #ebf1ff);
    }

    .io-dropzone h2 {
        margin: 0;
        font-size: 20px;
    }

    .io-dropzone p {
        margin: 0;
        color: var(--muted, #6b6860);
        max-width: 480px;
    }

    .io-dropzone-actions {
        display: flex;
        gap: 10px;
        margin-top: 8px;
    }

    .io-preview-panel {
        border: 1px solid var(--line, #e6e2da);
        border-radius: 10px;
        background: var(--surface, #fff);
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 12px;
    }

    .io-preview-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }

    .io-preview-nav,
    .io-preview-side-toggle {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .io-preview-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        padding: 12px;
        border-radius: 8px;
        background: #fff;
        color: #111;
    }

    .io-preview-stage {
        position: relative;
        width: 100%;
        max-width: 680px;
        max-height: 440px;
        margin: 0 auto;
    }

    .io-preview-stage img,
    .io-preview-stage :global(svg) {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: contain;
    }

    .io-preview-text {
        font-size: 16px;
        font-weight: 600;
    }

    .io-preview-extra {
        font-weight: 400;
        color: #334155;
    }
</style>
