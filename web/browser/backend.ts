import {
    addNoteTags, allTags, buildSearchString, buryOrSuspendCards, cardsOfNote, findAndReplace, getCard, getDeckNames,
    getFieldNames, getNote, getNotetypeNames, joinSearchNodes, removeNoteTags, removeNotes,
    restoreBuriedAndSuspendedCards, scheduleCardsAsNew, searchCards, searchNotes, setDeck,
    setDueDate, setFlag, sortCards, stripHtml,
} from "@generated/backend";
import { SearchNode_Group_Joiner } from "@generated/anki/search_pb";
import type { SearchNode } from "@generated/anki/search_pb";
import { StripHtmlRequest_Mode } from "@generated/anki/card_rendering_pb";
import { BuryOrSuspendCardsRequest_Mode, ScheduleCardsAsNewRequest_Context } from "@generated/anki/scheduler_pb";
import {
    actionsFlagBlue, actionsFlagGreen, actionsFlagOrange, actionsFlagPink, actionsFlagPurple,
    actionsFlagRed, actionsFlagTurquoise, browsingEnterTagsToAdd, browsingEnterTagsToDelete, browsingNoFlag, browsingNoSelection,
} from "@generated/ftl";

export const localErrors = { alertOnError: false };
export type Filter = SearchNode["filter"];

export const flags = [
    browsingNoFlag, actionsFlagRed, actionsFlagOrange, actionsFlagGreen, actionsFlagBlue,
    actionsFlagPink, actionsFlagTurquoise, actionsFlagPurple,
];

export async function sidebarData() {
    const [decks, movableDecks, notetypes, tags] = await Promise.all([
        getDeckNames({ includeFiltered: true, skipEmptyDefault: true }, localErrors),
        getDeckNames({ includeFiltered: false, skipEmptyDefault: false }, localErrors),
        getNotetypeNames({}, localErrors),
        allTags({}, localErrors),
    ]);
    return { decks: decks.entries, movableDecks: movableDecks.entries, notetypes: notetypes.entries, tags: tags.vals };
}

export async function filterText(filter: Filter): Promise<string> {
    return (await buildSearchString({ filter }, localErrors)).val;
}

export async function selectedCards(ids: bigint[], notesMode: boolean): Promise<bigint[]> {
    if (!notesMode) return ids;
    return (await Promise.all(ids.map((nid) => cardsOfNote({ nid }, localErrors)))).flatMap(({ cids }) => cids);
}

async function selectedNotes(ids: bigint[], notesMode: boolean): Promise<bigint[]> {
    if (notesMode) return ids;
    const cards = await Promise.all(ids.map((cid) => getCard({ cid }, localErrors)));
    return [...new Set(cards.map(({ noteId }) => noteId))];
}

export type Action =
    | "deck" | "suspend" | "unsuspend" | "flag" | "add-tags" | "remove-tags"
    | "replace" | "due" | "reposition" | "reset" | "delete";

export async function applyAction(action: Action, ids: bigint[], notesMode: boolean, form: FormData) {
    if (!ids.length) throw new Error(browsingNoSelection());
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const checked = (name: string) => form.has(name);
    switch (action) {
        case "add-tags":
        case "remove-tags": {
            const request = { noteIds: await selectedNotes(ids, notesMode), tags: value("tags") };
            if (!request.tags) throw new Error(action === "add-tags" ? browsingEnterTagsToAdd() : browsingEnterTagsToDelete());
            return action === "add-tags" ? addNoteTags(request, localErrors) : removeNoteTags(request, localErrors);
        }
        case "replace": {
            const search = String(form.get("find") ?? "");
            if (!search) throw new Error("Enter the text to find.");
            const regex = checked("regex");
            const replacement = String(form.get("replacement") ?? "");
            return findAndReplace({
                nids: await selectedNotes(ids, notesMode), search,
                replacement: regex ? replacement : replacement.replaceAll("$", () => "$$"),
                fieldName: value("field"), regex, matchCase: !checked("ignoreCase"),
            }, localErrors);
        }
        case "delete":
            return removeNotes({ noteIds: notesMode ? ids : [], cardIds: notesMode ? [] : ids }, localErrors);
    }
    const cardIds = await selectedCards(ids, notesMode);
    if (!cardIds.length) throw new Error("The selected notes have no cards.");
    switch (action) {
        case "deck":
            return setDeck({ cardIds, deckId: BigInt(value("deck")) }, localErrors);
        case "suspend":
            return buryOrSuspendCards({ cardIds, noteIds: [], mode: BuryOrSuspendCardsRequest_Mode.SUSPEND }, localErrors);
        case "unsuspend": {
            const suspended = await Promise.all(cardIds.map((cid) => getCard({ cid }, localErrors)));
            return restoreBuriedAndSuspendedCards({ cids: suspended.filter(({ queue }) => queue === -1).map(({ id }) => id) }, localErrors);
        }
        case "flag":
            return setFlag({ cardIds, flag: Number(value("flag")) }, localErrors);
        case "due":
            return setDueDate({ cardIds, days: value("days").replace(/[–—]/g, "-") }, localErrors);
        case "reposition": {
            const cards = await Promise.all(cardIds.map((cid) => getCard({ cid }, localErrors)));
            const newIds = cards.filter(({ ctype, queue }) => ctype === 0 || queue === 0).map(({ id }) => id);
            if (!newIds.length) throw new Error("No new cards selected. No positions were changed.");
            return sortCards({
                cardIds: newIds, startingFrom: Number(value("start")), stepSize: Number(value("step")),
                randomize: checked("randomize"), shiftExisting: checked("shift"),
            }, localErrors);
        }
        case "reset":
            return scheduleCardsAsNew({
                cardIds, log: true, restorePosition: checked("restore"), resetCounts: checked("counts"),
                context: ScheduleCardsAsNewRequest_Context.BROWSER,
            }, localErrors);
    }
}

export async function findDuplicates(fieldName: string, search: string) {
    const { val } = await joinSearchNodes({
        joiner: SearchNode_Group_Joiner.AND,
        existingNode: { filter: { case: "parsableText", value: search } },
        additionalNode: { filter: { case: "fieldName", value: fieldName } },
    }, localErrors);
    const { ids } = await searchNotes({ search: val }, localErrors);
    const noteFields = new Map<bigint, Promise<number>>();
    const groups = new Map<string, bigint[]>();
    for (const id of ids) {
        const note = await getNote({ nid: id }, localErrors);
        let index = noteFields.get(note.notetypeId);
        if (!index) {
            index = getFieldNames({ ntid: note.notetypeId }, localErrors)
                .then(({ vals }) => vals.findIndex((name) => name.toLowerCase() === fieldName.toLowerCase()));
            noteFields.set(note.notetypeId, index);
        }
        const text = note.fields[await index];
        if (!text) continue;
        const { val } = await stripHtml({ text, mode: StripHtmlRequest_Mode.PRESERVE_MEDIA_FILENAMES }, localErrors);
        if (!val) continue;
        const bucket = groups.get(val);
        if (bucket) bucket.push(id);
        else groups.set(val, [id]);
    }
    return [...groups].filter(([, ids]) => ids.length > 1);
}

export function runSearch(search: string, notesMode: boolean, column: string, reverse: boolean) {
    return (notesMode ? searchNotes : searchCards)({
        search, order: { value: { case: "builtin", value: { column, reverse } } },
    }, localErrors);
}
