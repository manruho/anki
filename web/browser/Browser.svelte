<script lang="ts">
    import { onMount, tick } from "svelte";
    import {
        allBrowserColumns, browserRowForId, cardsOfNote, getAllConfig, getConfigBool, getUndoStatus,
        renderExistingCard, setActiveBrowserColumns, setConfigBool, setConfigJson, undo,
    } from "@generated/backend";
    import { ConfigKey_Bool } from "@generated/anki/config_pb";
    import { BrowserColumns_Alignment, BrowserColumns_Sorting, BrowserRow_Color } from "@generated/anki/search_pb";
    import type { BrowserColumns_Column, BrowserRow } from "@generated/anki/search_pb";
    import {
        actionsCardInfo, actionsEmptyCards, actionsForgetCard, actionsPreview, actionsReposition, actionsSearch,
        actionsSetDueDate, actionsSetFlag, actionsSuspendCard, browsingAddTags2, browsingAnswer, browsingCard,
        browsingCards, browsingChangeDeck, browsingDeleteNotes, browsingFindAndReplace, browsingFindDuplicates, browsingNotes, browsingQuestion,
        browsingRemoveTags, browsingSearchBarHint, browsingWindowTitle, browsingWindowTitleNotes, cardStatsNoCard,
        databaseCheckTitle, mediaCheckCheckMediaAction, qtAccelSelectAll, qtAccelTools, qtMiscLoading, studyingEdit,
        undoActionUndone, undoUndo,
    } from "@generated/ftl";
    import { frameSource, renderNodes } from "../card-frame";
    import { collectionChanges, collectionDidChange, routeHref } from "../shell";
    import { filterText, localErrors, runSearch, sidebarData } from "./backend";
    import type { Action, Filter } from "./backend";
    import Sidebar from "./Sidebar.svelte";
    import { uiText } from "../ui-i18n";
    import ActionDialog from "./ActionDialog.svelte";

    type Tool = "duplicates" | "empty" | "database" | "media";
    const pageSize = 50;
    const defaultColumns = ["noteFld", "template", "cardDue", "deck"];
    const modeKey = ConfigKey_Bool.BROWSER_TABLE_SHOW_NOTES_MODE;
    const actions: [Action, () => string][] = [
        ["deck", browsingChangeDeck], ["suspend", actionsSuspendCard], ["unsuspend", () => uiText("Unsuspend", "休止解除")],
        ["flag", actionsSetFlag], ["add-tags", browsingAddTags2], ["remove-tags", browsingRemoveTags],
        ["replace", browsingFindAndReplace], ["due", actionsSetDueDate], ["reposition", actionsReposition],
        ["reset", actionsForgetCard], ["delete", browsingDeleteNotes],
    ];
    const tools: [Tool, () => string][] = [
        ["duplicates", browsingFindDuplicates], ["empty", actionsEmptyCards],
        ["database", databaseCheckTitle], ["media", mediaCheckCheckMediaAction],
    ];

    const withoutMnemonic = (label: string) => label.replace(/\s*\(&.\)$/, "").replace(/&(.)/g, "$1");

    let draft = $state("");
    let search = $state("");
    let currentFilter = $state("");
    let notesMode = $state(false);
    let filters = $state<Awaited<ReturnType<typeof sidebarData>>>({ decks: [], movableDecks: [], notetypes: [], tags: [] });
    let columns = $state<BrowserColumns_Column[]>([]);
    let shown = $state<string[]>(defaultColumns);
    let sort = $state("noteFld");
    let reverse = $state(false);
    let ids = $state<bigint[]>([]);
    let rows = $state<{ id: bigint; row: BrowserRow }[]>([]);
    let page = $state(0);
    let selected = $state(new Set<bigint>());
    let focused = $state<bigint>();
    let anchor: bigint | undefined;
    let busy = $state(true);
    let error = $state("");
    let notice = $state("");
    let undoLabel = $state("");
    let operation = $state<Action | Tool>();
    let tableRegion: HTMLDivElement;
    let alive = true;
    let previewVersion = $state(0);
    let cardIds = $state<bigint[]>([]);
    let cardIndex = $state(0);
    let answer = $state(false);
    let preview = $state("");
    let previewError = $state("");
    const cardId = $derived(cardIds[cardIndex]);
    const visible = $derived(shown.map((key) => columns.find((column) => column.key === key)).filter((column) => column !== undefined));
    const pageCount = $derived(Math.ceil(ids.length / pageSize));
    const locked = $derived(busy || operation !== undefined);
    const rowTab = $derived(rows.some(({ id }) => id === focused) ? focused : rows[0]?.id);

    function message(reason: unknown) { return reason instanceof Error ? reason.message : String(reason); }
    function columnLabel(column: BrowserColumns_Column) { return notesMode ? column.notesModeLabel : column.cardsModeLabel; }
    function defaultSort(column: BrowserColumns_Column) { return notesMode ? column.sortingNotes : column.sortingCards; }
    const columnsKey = (notes: boolean) => notes ? "activeNoteCols" : "activeCols";

    async function loadColumns(notes: boolean) {
        const { json } = await getAllConfig({}, localErrors);
        const configured: unknown = JSON.parse(new TextDecoder().decode(json))[columnsKey(notes)];
        const available = Array.isArray(configured)
            ? [...new Set(configured.filter((key): key is string => columns.some((column) => column.key === key)))]
            : [];
        const next = available.length ? available : defaultColumns;
        await setActiveBrowserColumns({ vals: next }, localErrors);
        shown = next;
    }

    async function updateMode(next: boolean) {
        await setConfigBool({ key: modeKey, value: next, undoable: false }, localErrors);
        collectionDidChange("browser");
        notesMode = next;
        await loadColumns(next);
    }

    async function loadPage(index: number) {
        rows = await Promise.all(ids.slice(index * pageSize, (index + 1) * pageSize)
            .map(async (id) => ({ id, row: await browserRowForId({ val: id }, localErrors) })));
        page = index;
    }

    async function refreshResults(preserve = false) {
        const result = await runSearch(search, notesMode, sort, reverse);
        ids = result.ids;
        const matches = new Set(ids);
        selected = preserve ? new Set([...selected].filter((id) => matches.has(id))) : new Set();
        if (!preserve || focused === undefined || !matches.has(focused)) focused = undefined;
        if (!preserve || anchor === undefined || !matches.has(anchor)) anchor = undefined;
        await loadPage(preserve ? Math.min(page, Math.max(0, Math.ceil(ids.length / pageSize) - 1)) : 0);
    }

    async function refreshCollection(preserve = false) {
        const [data, status] = await Promise.all([sidebarData(), getUndoStatus({}, localErrors)]);
        filters = data;
        undoLabel = status.undo;
        await refreshResults(preserve);
    }

    async function reloadCollection() {
        const [available, mode] = await Promise.all([allBrowserColumns({}, localErrors), getConfigBool({ key: modeKey }, localErrors)]);
        columns = available.columns;
        notesMode = mode.val;
        const activeSort = columns.find(({ key }) => key === sort);
        if (!activeSort || !defaultSort(activeSort)) { sort = "noteFld"; reverse = false; }
        await loadColumns(notesMode);
        await refreshCollection(false);
    }

    let pendingRefresh: (() => Promise<void>) | undefined;

    async function run(task: () => Promise<void>) {
        if (busy || !alive) return;
        busy = true;
        error = "";
        try { await task(); }
        catch (reason) { error = message(reason); }
        finally {
            busy = false;
            if (pendingRefresh && alive) {
                const refresh = pendingRefresh;
                pendingRefresh = undefined;
                void run(refresh);
            }
        }
    }

    onMount(() => {
        const changed = (event: Event) => {
            const change = (event as CustomEvent).detail;
            if (change === "decks") {
                // A deck command in the window menu can run while Browse stays mounted.
                const refresh = () => refreshCollection(true);
                if (busy) pendingRefresh ??= refresh;
                else void run(refresh);
                return;
            }
            if (change !== "import") return;
            selected = new Set();
            focused = undefined;
            anchor = undefined;
            operation = undefined;
            previewVersion++;
            if (busy) pendingRefresh = reloadCollection;
            else void run(reloadCollection);
        };
        collectionChanges.addEventListener("change", changed);
        busy = false;
        void run(reloadCollection);
        return () => { alive = false; collectionChanges.removeEventListener("change", changed); };
    });

    function submitSearch() {
        currentFilter = "";
        void run(async () => {
            search = draft;
            try { await refreshResults(); }
            catch (reason) {
                ids = []; rows = []; selected = new Set(); focused = undefined; anchor = undefined; page = 0;
                throw reason;
            }
        });
    }

    function chooseFilter(label: string, filter: Filter) {
        void run(async () => {
            draft = search = await filterText(filter);
            currentFilter = label;
            await refreshResults();
        });
    }

    function switchMode(next: boolean) {
        if (next === notesMode) return;
        void run(async () => {
            await updateMode(next);
            const activeSort = columns.find(({ key }) => key === sort);
            if (activeSort && !defaultSort(activeSort)) { sort = "noteFld"; reverse = false; }
            await refreshResults();
        });
    }

    function toggleColumn(key: string) {
        const next = shown.includes(key) ? shown.filter((item) => item !== key) : [...shown, key];
        if (!next.length) return;
        void run(async () => {
            await setConfigJson({
                key: columnsKey(notesMode), valueJson: new TextEncoder().encode(JSON.stringify(next)), undoable: false,
            }, localErrors);
            collectionDidChange("browser");
            await setActiveBrowserColumns({ vals: next }, localErrors);
            shown = next;
            await loadPage(page);
        });
    }

    function sortColumn(column: BrowserColumns_Column) {
        void run(async () => {
            reverse = column.key === sort ? !reverse : defaultSort(column) === BrowserColumns_Sorting.DESCENDING;
            sort = column.key;
            await refreshResults(true);
        });
    }

    function select(id: bigint, range: boolean, multiple: boolean) {
        if (range && anchor !== undefined) {
            const start = ids.indexOf(anchor);
            const end = ids.indexOf(id);
            selected = new Set([...(multiple ? selected : []), ...ids.slice(Math.min(start, end), Math.max(start, end) + 1)]);
        } else if (multiple) {
            const next = new Set(selected);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            selected = next;
            anchor = id;
        } else {
            selected = new Set([id]);
            anchor = id;
        }
        focused = id;
    }

    function rowKey(event: KeyboardEvent, id: bigint) {
        if (locked) return;
        const multiple = event.ctrlKey || event.metaKey;
        if (multiple && event.key.toLowerCase() === "a") {
            event.preventDefault();
            selected = new Set(ids);
            return;
        }
        if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            select(id, event.shiftKey, event.key === " " || multiple);
            return;
        }
        const index = ids.indexOf(id);
        const target = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1
            : event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : undefined;
        if (target === undefined) return;
        event.preventDefault();
        const next = ids[target];
        if (next === undefined) return;
        void run(async () => {
            if (event.shiftKey && anchor === undefined) anchor = id;
            if (!multiple || event.shiftKey) select(next, event.shiftKey, multiple);
            else focused = next;
            const nextPage = Math.floor(target / pageSize);
            if (page !== nextPage) await loadPage(nextPage);
        }).then(async () => {
            await tick();
            tableRegion?.querySelector<HTMLInputElement>(`[data-row-id="${next}"]`)?.focus();
        });
    }

    function clickRow(event: MouseEvent, id: bigint, checkbox = false) {
        if (locked) return;
        select(id, event.shiftKey, checkbox || event.ctrlKey || event.metaKey);
        if (checkbox && event.currentTarget instanceof HTMLInputElement) {
            event.currentTarget.checked = selected.has(id);
        } else {
            tableRegion.querySelector<HTMLInputElement>(`[data-row-id="${id}"]`)?.focus();
        }
    }

    const previewTarget = $derived(focused !== undefined && selected.has(focused) ? focused : [...selected][0]);
    $effect(() => {
        const id = previewTarget;
        const notes = notesMode;
        previewVersion;
        let active = true;
        cardIds = []; cardIndex = 0; answer = false; previewError = "";
        if (id !== undefined) {
            if (!notes) cardIds = [id];
            else void cardsOfNote({ nid: id }, localErrors).then(({ cids }) => {
                if (active) cardIds = cids;
            }).catch((reason) => { if (active) previewError = message(reason); });
        }
        return () => { active = false; };
    });
    $effect(() => {
        const id = cardId;
        const back = answer;
        previewVersion;
        let active = true;
        preview = "";
        if (id !== undefined) {
            void renderExistingCard({ cardId: id, browser: false, partialRender: false }, localErrors).then((rendered) =>
                frameSource(renderNodes(back ? rendered.answerNodes : rendered.questionNodes), rendered.css, !back)
            ).then((source) => { if (active) preview = source; })
                .catch((reason) => { if (active) previewError = message(reason); });
        }
        return () => { active = false; };
    });

    function changed(text: string) {
        collectionDidChange("browser");
        notice = text;
        previewVersion++;
        void run(() => refreshCollection(true));
    }

    function undoAction() {
        void run(async () => {
            const result = await undo({}, localErrors);
            collectionDidChange("browser");
            notice = undoActionUndone({ action: result.operation });
            previewVersion++;
            await refreshCollection(true);
        });
    }

    function fitMenu(menu: HTMLDetailsElement) {
        const body = menu.querySelector<HTMLElement>(".menu-body")!;
        function position() {
            if (!menu.open || !body.offsetParent) return;
            // On narrow screens the entire wrapping toolbar anchors the menu.
            const anchor = body.offsetParent.getBoundingClientRect();
            const headerBottom = document.getElementById("deck-window-header")!.getBoundingClientRect().bottom;
            const above = anchor.top - Math.max(0, headerBottom) - 8;
            const below = window.innerHeight - anchor.bottom - 8;
            const openAbove = below < Math.min(body.scrollHeight, 300) && above > below;
            body.style.top = openAbove ? "auto" : "";
            body.style.bottom = openAbove ? "100%" : "";
            body.style.maxHeight = `${Math.min(300, Math.max(0, openAbove ? above : below))}px`;
        }
        menu.addEventListener("toggle", position);
        window.addEventListener("resize", position);
        return {
            destroy() {
                menu.removeEventListener("toggle", position);
                window.removeEventListener("resize", position);
            },
        };
    }

    function showGroup(group: bigint[]) {
        operation = undefined;
        void run(async () => {
            if (!notesMode) {
                await updateMode(true);
                sort = "noteFld"; reverse = false;
            }
            draft = search = await filterText({ case: "nids", value: { ids: group } });
            currentFilter = "";
            await refreshResults();
        });
    }
</script>

<div class="workspace">
    <form class="search" onsubmit={(event) => { event.preventDefault(); submitSearch(); }}>
        <label for="browser-search">{actionsSearch()}</label>
        <input id="browser-search" type="search" bind:value={draft} disabled={locked}
            placeholder={uiText('Try deck:"Default", is:new, or tag:marked', '例: deck:"Default"、is:new、tag:marked')} title={browsingSearchBarHint()} autocomplete="off">
        <button type="submit" class="accent" disabled={locked}>{actionsSearch()}</button>
    </form>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="panes">
        <Sidebar data={filters} busy={locked} current={currentFilter} choose={chooseFilter} />
        <section class="results" aria-label={uiText("Search results", "検索結果")}>
            <div class="toolbar">
                <div class="modes" aria-label={uiText("Results mode", "結果モード")} role="group">
                    <button type="button" aria-pressed={!notesMode} disabled={locked} onclick={() => switchMode(false)}>{browsingCards()}</button>
                    <button type="button" aria-pressed={notesMode} disabled={locked} onclick={() => switchMode(true)}>{browsingNotes()}</button>
                </div>
                <details class="menu" name="anki-window-menu" use:fitMenu>
                    <summary>{uiText("Columns", "列")}</summary>
                    <div class="menu-body">
                        {#each columns as column (column.key)}
                            <label><input type="checkbox" checked={shown.includes(column.key)}
                                disabled={locked || (shown.length === 1 && shown[0] === column.key)}
                                onchange={() => toggleColumn(column.key)}>{columnLabel(column)}</label>
                        {/each}
                    </div>
                </details>
                <details class="menu" name="anki-window-menu" use:fitMenu>
                    <summary>{uiText("Actions", "操作")}</summary>
                    <div class="menu-body">
                        {#each actions as [action, title]}
                            <button type="button" disabled={locked || !selected.size || (action === "deck" && !filters.movableDecks.length)}
                                onclick={(event) => { event.currentTarget.closest("details")!.open = false; operation = action; }}>{title()}</button>
                        {/each}
                        <button type="button" disabled title={uiText("Note editing is not available yet", "ノート編集はまだ利用できません")}>{studyingEdit()}</button>
                        <button id="browser-undo" type="button" disabled={locked || !undoLabel} title={undoLabel}
                            onclick={(event) => { event.currentTarget.closest("details")!.open = false; undoAction(); }}>{undoUndo()}</button>
                    </div>
                </details>
                <details class="menu" name="anki-window-menu" use:fitMenu>
                    <summary>{withoutMnemonic(qtAccelTools())}</summary>
                    <div class="menu-body">
                        {#each tools as [tool, title]}
                            <button type="button" disabled={locked}
                                onclick={(event) => { event.currentTarget.closest("details")!.open = false; operation = tool; }}>{title()}</button>
                        {/each}
                    </div>
                </details>
            </div>
            <p class="count" role="status">{busy ? qtMiscLoading() : (notesMode ? browsingWindowTitleNotes : browsingWindowTitle)({ selected: selected.size, total: ids.length })}</p>
            <div class="table-region" bind:this={tableRegion} aria-busy={busy}>
                <table>
                    <thead><tr><th scope="col" class="select-cell">
                        <input type="checkbox" aria-label={withoutMnemonic(qtAccelSelectAll())} checked={ids.length > 0 && selected.size === ids.length}
                            indeterminate={selected.size > 0 && selected.size < ids.length} disabled={locked || !ids.length}
                            onchange={(event) => { selected = new Set(event.currentTarget.checked ? ids : []); anchor = undefined; }}>
                    </th>
                    {#each visible as column (column.key)}
                        <th scope="col" aria-sort={sort === column.key ? (reverse ? "descending" : "ascending") : undefined}>
                            {#if defaultSort(column)}
                                <button type="button" disabled={locked} onclick={() => sortColumn(column)}>{columnLabel(column)}
                                    {#if sort === column.key}<span aria-hidden="true">{reverse ? "↓" : "↑"}</span>{/if}
                                </button>
                            {:else}{columnLabel(column)}{/if}
                        </th>
                    {/each}
                    </tr></thead>
                    <tbody>
                    {#each rows as { id, row } (id)}
                        <tr class:selected={selected.has(id)} class:suspended={row.color === BrowserRow_Color.SUSPENDED}>
                            <td class="select-cell">
                                <input type="checkbox" aria-label={uiText(`Select ${row.cells[0]?.text || id}`, `${row.cells[0]?.text || id} を選択`)}
                                    checked={selected.has(id)} disabled={locked} tabindex={rowTab === id ? 0 : -1} data-row-id={String(id)}
                                    onclick={(event) => clickRow(event, id, true)} onkeydown={(event) => rowKey(event, id)}>
                            </td>
                            {#each row.cells as cell, index}
                                <td class:elide={cell.elideMode !== 3} class:center={visible[index]?.alignment === BrowserColumns_Alignment.CENTER}
                                    dir={cell.isRtl ? "rtl" : undefined} title={cell.text}>
                                    <button type="button" tabindex="-1" onclick={(event) => clickRow(event, id)}
                                        disabled={locked}>{cell.text}</button>
                                </td>
                            {/each}
                        </tr>
                    {/each}
                    </tbody>
                </table>
                {#if !rows.length && !busy && !error}<p class="empty">{uiText("No results. Try a different search or import a deck in Study.", "結果がありません。別の検索を試すか、学習画面でデッキをインポートしてください。")}</p>{/if}
            </div>
            {#if pageCount > 1}
                <div class="pages">
                    <button type="button" disabled={locked || page === 0} onclick={() => run(() => loadPage(page - 1))}>{uiText("Previous", "前へ")}</button>
                    <span>{uiText(`Page ${page + 1} of ${pageCount}`, `${pageCount} ページ中 ${page + 1} ページ`)}</span>
                    <button type="button" disabled={locked || page === pageCount - 1} onclick={() => run(() => loadPage(page + 1))}>{uiText("Next", "次へ")}</button>
                </div>
            {/if}
            {#if notice}<p class="notice" role="status">{notice}</p>{/if}
        </section>
        <section class="preview" aria-label={actionsPreview()}>
            <div class="preview-header">
                <h2>{actionsPreview()}</h2>
                {#if cardId !== undefined}<a href={routeHref({ page: "card-info", id: cardId })}>{actionsCardInfo()}</a>{/if}
            </div>
            {#if previewError}
                <p class="error" role="alert">{previewError}</p>
            {:else if cardId !== undefined}
                <div class="preview-tools">
                    <div class="modes" aria-label={uiText("Preview side", "プレビュー面")} role="group">
                        <button type="button" aria-pressed={!answer} onclick={() => { answer = false; }}>{browsingQuestion()}</button>
                        <button type="button" aria-pressed={answer} onclick={() => { answer = true; }}>{browsingAnswer()}</button>
                    </div>
                    {#if cardIds.length > 1}
                        <label>{browsingCard()} <select bind:value={cardIndex} onchange={() => { answer = false; }}>
                            {#each cardIds as id, index (id)}<option value={index}>{index + 1} / {cardIds.length}</option>{/each}
                        </select></label>
                    {/if}
                </div>
                {#if preview}
                    <iframe title={actionsPreview()} sandbox="" referrerpolicy="no-referrer" srcdoc={preview}></iframe>
                {:else}<p class="empty">{qtMiscLoading()}</p>{/if}
            {:else}
                <p class="empty">{previewTarget === undefined ? uiText("Select a card or note to preview it.", "プレビューするカードまたはノートを選択してください。") : cardStatsNoCard()}</p>
            {/if}
        </section>
    </div>
</div>

{#if operation}
    <ActionDialog {operation} ids={[...selected]} total={ids.length} {notesMode} decks={filters.movableDecks} {search}
        close={() => { operation = undefined; }} {changed} {showGroup} />
{/if}

<style>
    .workspace { padding: 0 16px; }
    .search { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
    .search label { font-weight: 700; }
    button, select, summary, .search input { color: var(--ink); background: var(--control); border: 1px solid var(--line);
        border-radius: 7px; padding: 5px 9px; }
    button:hover:not(:disabled), summary:hover, button[aria-pressed="true"] { background: var(--blue-soft); color: var(--accent); }
    .search input { flex: 1; min-width: 0; background: var(--surface); }
    button.accent { background: #2d55d9; color: #fff; font-weight: 650; }
    button.accent:hover:not(:disabled) { background: #2046b8; color: white; }
    .panes { display: grid; grid-template-columns: 175px minmax(0, 1fr) minmax(230px, 27%); gap: 12px; align-items: start; }
    .results, .preview { border: 1px solid var(--line); background: var(--surface); border-radius: 12px; min-width: 0; }
    .toolbar, .preview-header, .preview-tools, .modes, .pages { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .toolbar, .preview-header, .preview-tools, .pages { padding: 9px; font-size: .85rem; }
    .toolbar { border-bottom: 1px solid var(--line); }
    .preview-header { justify-content: space-between; border-bottom: 1px solid var(--line); min-height: 46px; }
    .preview-header h2 { font-size: 1rem; margin: 0; }
    .preview-tools { justify-content: space-between; }
    .modes { gap: 0; padding: 2px; background: var(--control); border-radius: 7px; border: 1px solid var(--line); }
    .modes button { padding: 3px 7px; background: transparent; border: 0; }
    .modes button[aria-pressed="true"] { font-weight: 700; }
    summary { cursor: pointer; }
    .menu { position: relative; }
    .menu-body { position: absolute; inset-inline-start: 0; top: calc(100% + 3px); z-index: 2; display: grid; gap: 2px;
        width: max-content; max-height: 300px; overflow: auto; padding: 5px; background: var(--surface);
        border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 5px 16px #0002; }
    .menu-body button, .menu-body label { background: transparent; border: 0; text-align: start; padding: 4px 7px; }
    input[type="checkbox"] { accent-color: #2d55d9; vertical-align: middle; margin-inline-end: 4px; }
    .count, .notice, .empty { font-size: .85rem; color: var(--muted); padding: 8px 10px; margin: 0; }
    .table-region { overflow: auto; max-height: 460px; min-height: 180px; }
    table { width: 100%; font-size: .84rem; border-collapse: separate; border-spacing: 0; }
    th { white-space: nowrap; position: sticky; top: 0; background: var(--control); color: var(--muted); text-align: start;
        box-shadow: 0 1px var(--line); z-index: 1; padding: 5px 8px; }
    th button { background: transparent; font-weight: 700; border: 0; padding: 2px 0; color: inherit; }
    td { padding: 0; border-bottom: 1px solid var(--line); }
    td button { display: block; width: 100%; text-align: inherit; padding: 6px 8px; border: 0;
        border-radius: 0; background: transparent; }
    td.elide button { max-width: 32ch; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .center { text-align: center; }
    .select-cell { width: 1%; padding-inline: 8px; text-align: center; }
    .select-cell input { margin: 0; }
    tr.suspended td { background: var(--badge); }
    tr.selected td { background: var(--blue-soft); }
    iframe { display: block; box-sizing: border-box; width: calc(100% - 18px); margin: 0 9px 9px;
        min-height: 238px; border: 1px solid var(--line); border-radius: 8px; background: white; color-scheme: light; }
    .preview .error { margin: 9px; }
    @media (max-width: 880px) {
        .toolbar { position: relative; }
        .menu { position: static; }
        .menu-body { inset-inline: 8px; width: auto; top: 100%; }
        .panes { grid-template-columns: 150px minmax(0, 1fr); }
        .preview { grid-column: 2; }
    }
    @media (max-width: 540px) {
        .panes { grid-template-columns: minmax(0, 1fr); }
        .preview { grid-column: 1; }
        .panes :global(aside) { max-height: 200px; }
    }
</style>
