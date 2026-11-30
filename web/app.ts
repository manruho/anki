import {
    answerCard, describeNextStates, emptyTrash, getConfigBool, getCurrentDeck, getDeck, getDeckConfig, getDeckNames,
    getQueuedCards, renderExistingCard, setCurrentDeck,
} from "@generated/backend";
import type { SchedulingStates } from "@generated/anki/scheduler_pb";
import { ConfigKey_Bool } from "@generated/anki/config_pb";
import { hasPendingCollectionWrite, importPackage, saveCollection } from "@generated/post";
import "@anki/routes/base.scss";
import "./style.css";
import { renderCardContent, renderCardSide } from "./card-content";
import { mount as mountEditor, type AddSelection } from "./editor";
import { mount as mountNotetypes } from "./notetypes";
import { errors, showError, type EditorSession } from "./editor/ui";
import { initMediaCheck } from "./media-check";
import { initPwa } from "./pwa";
import { createReviewerAudio } from "./reviewer-audio";
import { collectionChanges, collectionDidChange, routeHref, startShell, type CollectionChange, type Route } from "./shell";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

const decks = byId("decks");
const study = byId("study-section");
const importButton = byId<HTMLButtonElement>("import");
const packageInput = byId<HTMLInputElement>("package");
const importScheduling = byId<HTMLInputElement>("import-scheduling");
const reveal = byId<HTMLButtonElement>("reveal");
const replay = byId<HTMLButtonElement>("replay");
const mediaCheck = byId<HTMLButtonElement>("check-media");
const ratings = byId("ratings");
const cardInfo = byId<HTMLAnchorElement>("card-info");
const deckOptions = byId<HTMLAnchorElement>("deck-options");
const editIo = byId<HTMLAnchorElement>("edit-io");
const errorBox = byId("error");
const notice = byId("notice");
const empty = byId("empty");
const frame = byId<HTMLIFrameElement>("card-content");
const editNote = byId<HTMLAnchorElement>("edit-note");
const editorPanel = byId("editor-panel");
const readOnly = { alertOnError: false, persist: false };
const labels = ["Again", "Hard", "Good", "Easy"] as const;

let card: Awaited<ReturnType<typeof renderCardContent>> & {
    id: bigint; states: SchedulingStates; startedAt: number; autoplay: boolean; replayQuestion: boolean;
} | undefined;
const audio = createReviewerAudio();
let ready = false;
let busy = false;
let pendingRating: HTMLButtonElement | undefined;
let collectionChanged = false;
let mountedEditor: Promise<EditorSession | undefined> | undefined;
let activeEditor: EditorSession | undefined;
let collectionQueue = Promise.resolve();
let collectionActions = 0;

function withCollection<T>(action: () => Promise<T>): Promise<T> {
    collectionActions++;
    const result = collectionQueue.then(action).finally(() => { collectionActions--; });
    collectionQueue = result.then(() => undefined, () => undefined);
    return result;
}

const pwa = initPwa({
    announce(text: string) {
        notice.textContent = text;
    },
    canReload() {
        return !busy && !pendingRating && collectionActions === 0
            && !hasPendingCollectionWrite() && !activeEditor?.isDirty();
    },
    async emptyMediaTrash() {
        await withCollection(() => emptyTrash({}, { alertOnError: false }));
    },
});
initMediaCheck((action) => run(() => withCollection(action)), async () => {
    await (await mountedEditor)?.mediaChecked?.();
});

function setBusy(value: boolean): void {
    busy = value;
    study.setAttribute("aria-busy", String(value));
    importButton.disabled = value || !ready || !!pendingRating;
    mediaCheck.disabled = importButton.disabled;
    importScheduling.disabled = importButton.disabled;
    deckOptions.inert = value || !!pendingRating;
    for (const button of document.querySelectorAll<HTMLButtonElement>("#decks button, .study-actions button, #media-dialog .pwa-dialog-actions button")) {
        button.disabled = value || (!!pendingRating && button !== pendingRating);
    }
}

async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    errorBox.hidden = true;
    notice.textContent = "";
    try {
        await action();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errorBox.textContent = message;
        errorBox.hidden = false;
        if (/browser storage|quota/i.test(message)) {
            pwa.notifyQuotaError();
        }
    } finally {
        setBusy(false);
        refreshStudyIfNeeded();
    }
}

function refreshStudyIfNeeded(): void {
    if (!collectionChanged || study.hidden || busy || pendingRating) return;
    collectionChanged = false;
    void run(async () => {
        await refreshDecks();
        await nextCard();
    });
}

function showEmpty(title: string, description: string): void {
    audio.stop();
    card = undefined;
    editNote.hidden = true;
    frame.hidden = true;
    frame.removeAttribute("srcdoc");
    empty.hidden = false;
    byId("empty-title").textContent = title;
    byId("empty-body").textContent = description;
    reveal.hidden = true;
    replay.hidden = true;
    ratings.hidden = true;
    cardInfo.hidden = true;
    editIo.hidden = true;
}

async function refreshDecks(): Promise<void> {
    const [{ entries }, current] = await Promise.all([
        getDeckNames({ includeFiltered: true, skipEmptyDefault: true }, readOnly),
        getCurrentDeck({}, readOnly),
    ]);
    byId("deck-count").textContent = String(entries.length);
    decks.replaceChildren();
    for (const deck of entries) {
        const button = document.createElement("button");
        button.textContent = deck.name;
        button.type = "button";
        button.disabled = busy;
        if (deck.id === current.id) button.setAttribute("aria-current", "true");
        button.onclick = () => void run(async () => {
            await setCurrentDeck({ did: deck.id });
            collectionDidChange("current-deck");
            await refreshDecks();
            await nextCard();
            byId("deck-title").focus({ preventScroll: true });
        });
        decks.append(button);
    }
    byId("deck-title").textContent = current.name;
    deckOptions.href = routeHref({ page: "deck-options", id: current.id });
    deckOptions.hidden = current.kind.case !== "normal";
    pwa.recordCollectionState(entries.length);
}

async function nextCard(): Promise<void> {
    showEmpty("Preparing the next card…", "Checking the Anki scheduler.");
    const queued = await getQueuedCards({ fetchLimit: 1 }, readOnly);
    byId("counts").hidden = false;
    byId("new-count").textContent = String(queued.newCount);
    byId("learn-count").textContent = String(queued.learningCount);
    byId("review-count").textContent = String(queued.reviewCount);
    const next = queued.cards[0];
    if (!next?.card || !next.states) {
        const imported = decks.children.length > 0;
        showEmpty(imported ? "No cards due" : "Ready when you are",
            imported ? "You’re caught up for now. Try another deck or come back later."
                : "Import an Anki package to add your first deck.");
        return;
    }
    const id = next.card.id;
    const [rendered, deck, hideButtons] = await Promise.all([
        renderExistingCard({ cardId: id, partialRender: true }, readOnly),
        getDeck({ did: next.card.originalDeckId || next.card.deckId }, readOnly),
        getConfigBool({ key: ConfigKey_Bool.HIDE_AUDIO_PLAY_BUTTONS }, readOnly),
    ]);
    const config = deck.kind.case === "normal"
        ? (await getDeckConfig({ dcid: deck.kind.value.configId }, readOnly)).config : undefined;
    const content = await renderCardContent(rendered, next.card.templateIdx, hideButtons.val);
    card = { ...content, id, states: next.states, startedAt: performance.now(),
        autoplay: !config?.disableAutoplay, replayQuestion: !config?.skipQuestionWhenReplayingAnswer };
    editNote.href = routeHref({ page: "add-note", noteId: next.card.noteId });
    editNote.hidden = false;
    frame.srcdoc = card.question;
    frame.hidden = false;
    empty.hidden = true;
    reveal.hidden = false;
    cardInfo.href = routeHref({ page: "card-info", id });
    cardInfo.hidden = false;
    replay.hidden = !card.questionAudio.length;
    if (card.autoplay && !study.hidden) audio.play(card.questionAudio);
    const isIo = card.question.includes('id="image-occlusion-svg"') || card.answer.includes('id="image-occlusion-svg"');
    if (isIo) {
        editIo.href = routeHref({ page: "image-occlusion", noteId: next.card.noteId });
        editIo.hidden = false;
    } else {
        editIo.hidden = true;
    }
}

replay.onclick = () => {
    if (!card) return;
    audio.play(!reveal.hidden ? card.questionAudio
        : [...(card.replayQuestion ? card.questionAudio : []), ...card.answerAudio]);
};

reveal.onclick = () => void run(async () => {
    if (!card) return;
    const active = card;
    const { vals } = await describeNextStates(active.states, readOnly);
    frame.srcdoc = active.answer;
    reveal.hidden = true;
    replay.hidden = !active.answerAudio.length && !(active.replayQuestion && active.questionAudio.length);
    if (active.autoplay) audio.play(active.answerAudio);
    else audio.stop();
    ratings.replaceChildren();
    const states = [active.states.again, active.states.hard, active.states.good, active.states.easy];
    for (const [rating, label] of labels.entries()) {
        const button = document.createElement("button");
        button.type = "button";
        const shortcut = String(rating + 1);
        button.setAttribute("aria-keyshortcuts", shortcut);
        button.dataset.rating = shortcut;
        button.textContent = label;
        const keyHint = document.createElement("kbd");
        keyHint.setAttribute("aria-hidden", "true");
        keyHint.textContent = shortcut;
        const interval = document.createElement("small");
        interval.textContent = vals[rating] ?? "";
        button.append(" ", keyHint, interval);
        button.onclick = () => void run(async () => {
            if (!pendingRating) {
                await answerCard({
                    cardId: active.id,
                    currentState: active.states.current,
                    newState: states[rating],
                    rating,
                    answeredAtMillis: BigInt(Date.now()),
                    millisecondsTaken: Math.min(0xffff_ffff, Math.floor(performance.now() - active.startedAt)),
                }, readOnly);
                pendingRating = button;
                button.textContent = `${label} · Retry saving`;
            }
            await saveCollection();
            pendingRating = undefined;
            collectionDidChange("review");
            await nextCard();
            notice.textContent = `Answer saved · ${label}`;
        });
        ratings.append(button);
    }
    ratings.hidden = false;
});

function studyShortcut(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
        || target?.isContentEditable || target?.closest?.("input, select, textarea, audio, video")) return;

    if (event.key === "?") {
        event.preventDefault();
        pwa.toggleShortcutsDialog();
        return;
    }
    if (event.shiftKey || study.hidden || !ready || busy || document.querySelector("dialog[open]")) return;

    let button: HTMLButtonElement | null | undefined;
    if (event.key.toLowerCase() === "r" && !replay.hidden) {
        button = replay;
    } else if (event.key === " " || event.key === "Enter") {
        if (target?.closest?.("button, a, summary, [role='button']")) return;
        if (!reveal.hidden) button = reveal;
        else if (!ratings.hidden) button = pendingRating ?? ratings.querySelector('button[data-rating="3"]');
    } else if (/^[1-4]$/.test(event.key) && !ratings.hidden) {
        button = ratings.querySelector(`button[data-rating="${event.key}"]`);
    }
    if (button && !button.disabled) {
        event.preventDefault();
        button.click();
    }
}

document.addEventListener("keydown", studyShortcut);
frame.addEventListener("load", () => frame.contentDocument?.addEventListener("keydown", studyShortcut));

importButton.onclick = () => packageInput.click();
packageInput.onchange = () => {
    const file = packageInput.files?.[0];
    packageInput.value = "";
    if (!file) return;
    void run(async () => {
        if (!file.name.toLowerCase().endsWith(".apkg")) throw new Error("Choose an Anki .apkg package.");
        const withScheduling = importScheduling.checked;
        const log = await withCollection(async () => {
            const result = await importPackage(file, withScheduling);
            collectionDidChange("import");
            await (await mountedEditor)?.collectionChanged();
            return result;
        });
        await refreshDecks();
        await nextCard();
        if (!study.hidden) study.focus({ preventScroll: true });
        notice.textContent = `Imported ${file.name}`;
        const existing = log ? log.duplicate.length + log.updated.length + log.conflicting.length : 0;
        if (withScheduling && existing) {
            const notes = existing === 1 ? "note already existed" : "notes already existed";
            notice.textContent += `. ${existing} ${notes}. Existing cards kept their scheduling and review history.`;
        }
    });
};

collectionChanges.addEventListener("change", (event) => {
    const detail = (event as CustomEvent<CollectionChange>).detail;
    if (detail === "browser" || detail === "deck-options") {
        collectionChanged = true;
        refreshStudyIfNeeded();
    } else if ((detail === "import" || detail === "current-deck" || detail === "edit") && study.hidden) {
        collectionChanged = true;
    }
});
function renderCollectionRoute(route: Route | undefined, moveFocus: boolean, opened: Promise<void>): void {
    if (route?.page !== "study") audio.stop();
    activeEditor?.dispose?.();
    const editing = route?.page === "add-note" || route?.page === "note-types";
    study.hidden = route?.page !== "study";
    editorPanel.hidden = !editing;
    study.append(notice);
    editorPanel.replaceChildren();
    mountedEditor = undefined;
    activeEditor = undefined;
    if (!editing) {
        if (!study.hidden) refreshStudyIfNeeded();
        return;
    }
    const editorRoute = route;
    if (moveFocus) editorPanel.focus();
    function mountPanel(selection?: AddSelection) {
        const panel = document.createElement("div");
        activeEditor?.dispose?.();
        editorPanel.replaceChildren(panel, notice);
        activeEditor = undefined;
        const changed = () => {
            collectionChanged = true;
            collectionDidChange("edit");
            refreshStudyIfNeeded();
        };
        const deps = { changed, withCollection };
        const mounted = opened.then(async () => {
            if (!panel.isConnected) return;
            return editorRoute.page === "note-types" ? mountNotetypes(panel, {
                ...deps,
                renderPreview: renderCardSide,
            }) : mountEditor(panel, {
                ...deps,
                noteId: editorRoute.noteId,
                selection,
                refresh: async (selection) => {
                    if (panel.isConnected) await mountPanel(selection);
                },
            });
        });
        mountedEditor = mounted.then((session) => {
            if (panel.isConnected) activeEditor = session;
            else session?.dispose?.();
            return session;
        }, (err) => {
            const error = errors();
            panel.append(error);
            showError(error, err);
            return undefined;
        });
        return mountedEditor;
    }
    void mountPanel();
}

const opened = startShell({
    canLeave: () => !activeEditor?.isDirty() || confirm("Discard your unsaved changes?"),
    onRoute: renderCollectionRoute,
});
window.addEventListener("beforeunload", (event) => {
    if (activeEditor?.isDirty()) {
        event.preventDefault();
        event.returnValue = "";
    }
});
void run(async () => {
    try {
        await opened;
    } catch (error) {
        showEmpty("Collection unavailable", "Reload this page to try again.");
        pwa.notifyBootFailure();
        throw error;
    }
    ready = true;
    try {
        await refreshDecks();
        await nextCard();
    } catch (error) {
        showEmpty("Study card unavailable", "You can still add or edit notes and manage note types.");
        throw error;
    }
});
