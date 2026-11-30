<script lang="ts">
    import { onMount, tick } from "svelte";
    import {
        actionsCancel, actionsClose, actionsDelete, actionsEmptyCards, actionsForgetCard, actionsReposition,
        actionsSearch, actionsSetDueDate, actionsSetFlag, actionsSuspendCard, browsingAddTags2, browsingAllFields,
        browsingChangeDeck, browsingDeleteNotes, browsingEnterTagsToAdd, browsingEnterTagsToDelete,
        browsingFind, browsingFindAndReplace, browsingFindDuplicates,
        browsingFlag, browsingIgnoreCase, browsingMoveCardsToDeck, browsingOptionalFilter, browsingRandomizeOrder, browsingRemoveTags,
        browsingNoteCount, browsingReplaceWith, browsingShiftPositionOfExistingCards, browsingStartPosition, browsingStep,
        browsingTreatInputAsRegularExpression, browsingWindowTitle, browsingWindowTitleNotes, cardTemplatesChangesSaved,
        databaseCheckRebuilt, databaseCheckTitle,
        emptyCardsDeletedCount, emptyCardsDeleteEmptyCards, emptyCardsNotFound, emptyCardsPreserveNotesCheckbox,
        fieldsFieldName, helpOk, mediaCheckCheckMediaAction, qtMiscProcessing, schedulingResetCounts, schedulingRestorePosition,
        schedulingSetDueDatePrompt, schedulingSetDueDatePromptHint,
    } from "@generated/ftl";
    import { checkDatabase, checkMedia, getEmptyCards, removeCards } from "@generated/backend";
    import type { EmptyCardsReport_NoteWithEmptyCards } from "@generated/anki/card_rendering_pb";
    import { RpcSaveError, saveCollection } from "@generated/post";
    import { applyAction, findDuplicates, flags, localErrors, selectedCards } from "./backend";
    import type { Action } from "./backend";
    import { uiText } from "../ui-i18n";

    type Tool = "duplicates" | "empty" | "database" | "media";
    type Operation = Action | Tool;
    type Deck = { id: bigint; name: string };
    let { operation, ids, total, notesMode, decks, search, close, changed, showGroup }: {
        operation: Operation; ids: bigint[]; total: number; notesMode: boolean; decks: Deck[]; search: string;
        close: () => void; changed: (message: string) => void; showGroup: (ids: bigint[]) => void;
    } = $props();

    const titles: Record<Operation, () => string> = {
        deck: browsingChangeDeck, suspend: actionsSuspendCard, unsuspend: () => uiText("Unsuspend", "休止解除"),
        flag: actionsSetFlag, "add-tags": browsingAddTags2, "remove-tags": browsingRemoveTags,
        replace: browsingFindAndReplace, due: actionsSetDueDate, reposition: actionsReposition,
        reset: actionsForgetCard, delete: browsingDeleteNotes, duplicates: browsingFindDuplicates,
        empty: actionsEmptyCards, database: databaseCheckTitle, media: mediaCheckCheckMediaAction,
    };
    const plainLabel = (label: string) => label.replace(/<\s*\/?\s*b\s*>|‹\s*\/?\s*b\s*›/gi, "");
    let dialog: HTMLDialogElement;
    let busy = $state(false);
    let pendingSave = $state(false);
    let error = $state("");
    let report = $state<string[]>();
    let emptyNotes = $state<EmptyCardsReport_NoteWithEmptyCards[]>();
    let duplicates = $state<[string, bigint[]][]>();
    let keepNotes = $state(true);
    let dueNoteCards = $state<bigint[]>();
    const dueCards = $derived(notesMode ? dueNoteCards : ids);
    const isTool = $derived(["duplicates", "empty", "database", "media"].includes(operation));
    const deleteIds = $derived(emptyNotes?.flatMap(({ cardIds, willDeleteNote }) =>
        keepNotes && willDeleteNote ? cardIds.slice(1) : cardIds) ?? []);

    onMount(() => {
        dialog.showModal();
        if (operation === "empty") void submit(new FormData());
        if (operation === "due" && notesMode) void loadDueNoteCards();
    });

    async function loadDueNoteCards() {
        await run(async () => { dueNoteCards = await selectedCards(ids, true); });
        await tick();
        dialog?.querySelector<HTMLInputElement>('input[name="days"]')?.focus();
    }

    async function run(task: () => Promise<void>) {
        if (busy) return;
        busy = true;
        error = "";
        try { await task(); }
        catch (reason) {
            if (reason instanceof RpcSaveError) pendingSave = true;
            error = reason instanceof Error ? reason.message : String(reason);
        }
        finally { busy = false; }
    }

    function submit(form: FormData) {
        if (pendingSave) return retrySave();
        return run(async () => {
            switch (operation) {
                case "database": {
                    const { problems } = await checkDatabase({}, localErrors);
                    report = [databaseCheckRebuilt(), ...problems];
                    changed("");
                    break;
                }
                case "media":
                    report = [(await checkMedia({}, localErrors)).report];
                    changed("");
                    break;
                case "empty":
                    emptyNotes = (await getEmptyCards({}, localErrors)).notes;
                    break;
                case "duplicates":
                    duplicates = await findDuplicates(String(form.get("field")).trim(), String(form.get("scope")));
                    break;
                default:
                    await applyAction(operation, operation === "due" ? dueCards ?? [] : ids, operation !== "due" && notesMode, form);
                    changed(uiText(`${titles[operation]()} completed.`, `${titles[operation]()}が完了しました。`));
                    close();
            }
        });
    }

    function retrySave() {
        return run(async () => {
            await saveCollection();
            pendingSave = false;
            changed(cardTemplatesChangesSaved());
            close();
        });
    }

    function deleteEmpty() {
        return run(async () => {
            const { count } = await removeCards({ cardIds: deleteIds }, localErrors);
            changed(emptyCardsDeletedCount({ cards: count }));
            close();
        });
    }
</script>

<dialog bind:this={dialog} aria-labelledby="browser-dialog-title" oncancel={(event) => { event.preventDefault(); if (!busy && !pendingSave) close(); }}>
    <h2 id="browser-dialog-title">{titles[operation]()}</h2>
    {#if !isTool}<p>{(notesMode ? browsingWindowTitleNotes : browsingWindowTitle)({ selected: ids.length, total })}</p>{/if}
    {#if (operation === "database" || operation === "media") && !report}
        <p>{uiText("This check may repair the collection. Anki clears undo history when you run it.", "このチェックはコレクションを修復する場合があります。実行すると Anki は取り消し履歴を消去します。")}</p>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if busy}<p role="status">{qtMiscProcessing()}</p>{/if}
    {#if report}
        <div class="report" role="status">{#each report as line}<p>{line}</p>{/each}</div>
    {:else if emptyNotes}
        {#if emptyNotes.length}
            <p>{uiText(`Found empty cards on ${emptyNotes.length} notes.`, `${emptyNotes.length} 件のノートで空のカードが見つかりました。`)}</p>
            <label class="check"><input type="checkbox" bind:checked={keepNotes} disabled={busy || pendingSave}> {emptyCardsPreserveNotesCheckbox()}</label>
            {#if !keepNotes}<p>{uiText("Notes with no cards left will also be deleted.", "カードが残らないノートも削除されます。")}</p>{/if}
        {:else}
            <p role="status">{emptyCardsNotFound()}</p>
        {/if}
    {/if}

    <form onsubmit={(event) => { event.preventDefault(); void submit(new FormData(event.currentTarget)); }}>
        <fieldset disabled={busy || pendingSave}>
            {#if operation === "deck"}
                <label>{browsingMoveCardsToDeck()}
                    <select name="deck" required>{#each decks as deck}<option value={String(deck.id)}>{deck.name}</option>{/each}</select>
                </label>
            {:else if operation === "flag"}
                <label>{browsingFlag()}<select name="flag">{#each flags as flag, index}<option value={index}>{flag()}</option>{/each}</select></label>
            {:else if operation === "add-tags" || operation === "remove-tags"}
                <label>{operation === "add-tags" ? browsingEnterTagsToAdd() : browsingEnterTagsToDelete()} <input name="tags" placeholder="tag-one tag-two" required></label>
                <small>{uiText("Separate tags with spaces.", "タグはスペースで区切ります。")}</small>
            {:else if operation === "replace"}
                <label>{plainLabel(browsingFind())} <input name="find" required></label>
                <label>{plainLabel(browsingReplaceWith())} <input name="replacement"></label>
                <label>{fieldsFieldName()} <input name="field" placeholder={browsingAllFields()}></label>
                <label class="check"><input type="checkbox" name="regex"> {browsingTreatInputAsRegularExpression()}</label>
                <label class="check"><input type="checkbox" name="ignoreCase" checked> {browsingIgnoreCase()}</label>
            {:else if operation === "due"}
                {#if dueCards}
                    <label>{schedulingSetDueDatePrompt({ cards: dueCards.length })} <input name="days" required placeholder="0, 1!, 3-7" aria-describedby="browser-due-hint"></label>
                {/if}
                <small id="browser-due-hint">{schedulingSetDueDatePromptHint()}</small>
            {:else if operation === "reposition"}
                <label>{browsingStartPosition()} <input type="number" name="start" min="0" max="4294967295" value="0" required></label>
                <label>{browsingStep()} <input type="number" name="step" min="1" max="4294967295" value="1" required></label>
                <label class="check"><input type="checkbox" name="randomize"> {browsingRandomizeOrder()}</label>
                <label class="check"><input type="checkbox" name="shift"> {browsingShiftPositionOfExistingCards()}</label>
            {:else if operation === "reset"}
                <p>{uiText("Return these cards to the new queue.", "これらのカードを新規キューへ戻します。")}</p>
                <label class="check"><input type="checkbox" name="restore" checked> {schedulingRestorePosition()}</label>
                <label class="check"><input type="checkbox" name="counts" checked> {schedulingResetCounts()}</label>
            {:else if operation === "delete"}
                <p>{uiText("This deletes the selected notes and all of their cards.", "選択したノートとそのすべてのカードを削除します。")}</p>
            {:else if operation === "duplicates"}
                <label>{fieldsFieldName()} <input name="field" value="Front" required></label>
                <label>{browsingOptionalFilter()} <input name="scope" value={search}></label>
            {/if}
        </fieldset>
        {#if duplicates}
            {#if duplicates.length}
                <ul class="report">
                    {#each duplicates as [text, group]}
                        <li><button type="button" onclick={() => showGroup(group)}>{text} · {browsingNoteCount({ count: group.length })}</button></li>
                    {/each}
                </ul>
            {:else}
                <p role="status">{uiText("No duplicates found.", "重複は見つかりませんでした。")}</p>
            {/if}
        {/if}
        <div class="buttons">
            <button type="button" onclick={close} disabled={busy || pendingSave}>{isTool ? actionsClose() : actionsCancel()}</button>
            {#if pendingSave}
                <button class="accent" type="submit" disabled={busy}>{uiText("Retry save", "保存を再試行")}</button>
            {:else if operation === "duplicates"}
                <button class="accent" type="submit" disabled={busy}>{actionsSearch()}</button>
            {:else if (operation === "database" || operation === "media") && !report}
                <button class="accent" type="submit" disabled={busy}>{titles[operation]()}</button>
            {:else if !isTool}
                <button class="accent" type="submit" disabled={busy || (operation === "due" && !dueCards)}>
                    {operation === "delete" ? actionsDelete() : helpOk()}
                </button>
            {:else if deleteIds.length}
                <button class="accent" type="button" onclick={deleteEmpty} disabled={busy}>{emptyCardsDeleteEmptyCards()}</button>
            {/if}
        </div>
    </form>
</dialog>

<style>
    dialog { background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 14px;
        width: min(440px, calc(100% - 24px)); padding: 22px; }
    dialog::backdrop { background: #10182899; }
    h2 { font-size: 1.25rem; margin: 0 0 10px; }
    p { margin: 0 0 10px; overflow-wrap: anywhere; }
    fieldset { display: grid; gap: 8px; border: 0; padding: 0; margin: 0; }
    label { display: grid; gap: 3px; font-weight: 600; }
    .check { display: flex; align-items: baseline; gap: 6px; font-weight: 400; }
    input:not([type="checkbox"]), select { width: 100%; }
    input:not([type="checkbox"]), select, button { color: var(--ink); background: var(--control);
        border: 1px solid var(--line); border-radius: 7px; padding: 6px 10px; }
    button:hover { background: var(--blue-soft); }
    .accent { background: #2d55d9; color: white; }
    .accent:hover { background: #2046b8; }
    .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
    .report { white-space: pre-wrap; max-height: 300px; overflow: auto; }
    small { color: var(--muted); }
    #browser-due-hint { white-space: pre-line; }
</style>
