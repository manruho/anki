import { getCurrentDeck, getUndoStatus, setCurrentDeck, unburyDeck, undo } from "../.build/generated/backend";
import type { Deck } from "../.build/generated/anki/decks_pb";
import type { CongratsInfoResponse } from "../.build/generated/anki/scheduler_pb";
import { renderCardSide } from "./card-content";
import { createDeckHome } from "./deck-home";
import { mount as mountEditor, type AddSelection } from "./editor";
import { errors, showError, type EditorSession } from "./editor/ui";
import { mount as mountNotetypes } from "./notetypes";
import { initPwa } from "./pwa";
import { createReviewer } from "./reviewer";
import { action, byId, readOnly, type Commit } from "./study-ui";
import { importPackage, openCollection, saveCollection } from "../.build/generated/post";

type View = "home" | "overview" | "review" | "completion";
type StudyDestination = { view: "home" } | { view: Exclude<View, "home">; deckId: bigint };
const studyRoutes = {
    home: "#deck-home",
    overview: "#overview",
    review: "#review",
    completion: "#completion",
} satisfies Record<View, string>;
const study = byId("study-section");
const workspace = byId("workspace");
const deckTree = byId("decks");
const deckControls = byId("deck-controls");
const title = byId("deck-title");
const errorBox = byId("error");
const notice = byId("notice");
const deckDialog = byId<HTMLDialogElement>("deck-dialog");
const dialogError = byId("dialog-error");
const retrySave = byId<HTMLButtonElement>("retry-save");
const importButton = byId<HTMLButtonElement>("import");
const packageInput = byId<HTMLInputElement>("package");
const undoButton = byId<HTMLButtonElement>("undo");

let view: View = "home";
let viewDeckId: bigint | undefined;
let current: Deck;
let ready = false;
let busy = false;
let pending: { save: () => Promise<void>; button: HTMLButtonElement } | undefined;
let collectionChanged = false;
let requestedView: StudyDestination | undefined;
let mountedEditor: Promise<EditorSession | undefined> | undefined;
let activeEditor: EditorSession | undefined;
let activeHash: string | undefined;
let activeHistoryIndex = 0;
let collectionQueue = Promise.resolve();
let collectionActions = 0;

function withCollection<T>(action: () => Promise<T>): Promise<T> {
    collectionActions++;
    const result = collectionQueue.then(action).finally(() => { collectionActions--; });
    collectionQueue = result.then(() => undefined, () => undefined);
    return result;
}

const blocked = () => busy || !!pending;
const pwa = initPwa({
    announce: (text) => { notice.textContent = text; },
    canReload: () => !blocked() && collectionActions === 0,
});

function setBusy(value: boolean): void {
    busy = value;
    study.setAttribute("aria-busy", String(value));
    importButton.disabled = !ready || blocked();
    for (const control of document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
        "aside button:not(#import), #study-section button, #study-section select, #deck-dialog button",
    )) {
        control.disabled = value || (!!pending && pending.button !== control);
    }
}

async function perform(operation: () => Promise<void>): Promise<void> {
    setBusy(true);
    errorBox.hidden = dialogError.hidden = true;
    notice.textContent = "";
    try {
        await operation();
    } catch (error) {
        const target = deckDialog.open ? dialogError : errorBox;
        const message = error instanceof Error ? error.message : String(error);
        target.textContent = message;
        target.hidden = false;
        if (/browser storage|quota/i.test(message)) pwa.notifyQuotaError();
    } finally {
        setBusy(false);
        if (pending) pending.button.focus();
        refreshStudyIfNeeded();
    }
}

async function run(operation: () => Promise<void>): Promise<void> {
    if (!blocked()) await perform(operation);
}

function refreshStudyIfNeeded(): void {
    if (!ready || study.hidden || blocked() || (!collectionChanged && !requestedView)) return;
    const refreshNeeded = collectionChanged;
    const requested = requestedView;
    const hash = activeHash;
    collectionChanged = false;
    requestedView = undefined;
    if (!refreshNeeded && requested && "deckId" in requested
        && requested.view === view && requested.deckId === viewDeckId && requested.deckId === current.id) return;
    void run(async () => {
        if (refreshNeeded) await refresh();
        const target = requested?.view ?? view;
        if (requested && "deckId" in requested && !deckHome.get(requested.deckId)) {
            showHome();
            title.focus();
            return;
        }
        if (requested && "deckId" in requested && requested.deckId !== current.id) {
            await commit(() => setCurrentDeck({ did: requested.deckId }, readOnly), async () => {
                await refresh();
                if (!study.hidden && activeHash === hash && location.hash === hash) await showTarget();
            });
        } else {
            await showTarget();
        }

        async function showTarget(): Promise<void> {
            if (target === "review" || target === "completion") await startReview();
            else if (target === "overview") showOverview();
            else showHome();
            if (requested?.view === "home") title.focus();
        }
    });
}

function retry(event: Event): void {
    if (!pending) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!busy) void perform(pending.save);
}

const commit: Commit = async (operation, saved, retryButton) => {
    const result = await operation();
    const button = retryButton ?? retrySave;
    const oldContent = Array.from(button.childNodes);
    const save = async () => {
        await saveCollection();
        pending = undefined;
        button.removeEventListener("click", retry, true);
        button.replaceChildren(...oldContent);
        retrySave.hidden = true;
        await saved(result);
    };
    pending = { save, button };
    try {
        await save();
    } catch (error) {
        if (pending) {
            if (button === retrySave) retrySave.hidden = false;
            else button.textContent = `${oldContent[0]?.textContent?.trim()} · Retry saving`;
            button.addEventListener("click", retry, true);
        }
        throw error;
    }
};

const deckHome = createDeckHome({
    run, commit, blocked,
    select: async (id) => {
        await commit(() => setCurrentDeck({ did: id }, readOnly), async () => changed("", "overview"));
        title.focus();
    },
    changed,
});

const reviewer = createReviewer({
    run, commit, blocked: () => blocked() || study.hidden,
    finished: showCompletion,
    counts: updateCounts,
    changed: async (notice) => {
        await refresh();
        await reviewer.next();
        byId("notice").textContent = notice;
    },
    updateUndo,
    undo: () => undoButton.click(),
    back: () => void run(async () => {
        showOverview();
        title.focus();
    }),
});

function updateCounts(newCount: number, learning: number, review: number): void {
    byId("counts").hidden = false;
    byId("new-count").textContent = String(newCount);
    byId("learn-count").textContent = String(learning);
    byId("review-count").textContent = String(review);
}

async function updateUndo(): Promise<void> {
    const status = await getUndoStatus({}, readOnly);
    undoButton.hidden = !status.undo;
    undoButton.textContent = status.undo ? `Undo · ${status.undo}` : "Undo";
}

async function refresh(): Promise<void> {
    current = await getCurrentDeck({}, readOnly);
    await deckHome.refresh(current.id);
    await updateUndo();
}

async function changed(notice: string, target?: "home" | "overview"): Promise<void> {
    await refresh();
    if ((target ?? view) === "overview") showOverview();
    else if ((target ?? view) === "home") showHome();
    byId("notice").textContent = notice;
}

function setView(target: View): void {
    view = target;
    viewDeckId = target === "home" ? undefined : current.id;
    const hash = target === "home" ? studyRoutes.home : `${studyRoutes[target]}/${viewDeckId}`;
    if (study.hidden || activeHash === undefined || activeHash !== location.hash || activeHash === hash) return;
    history.replaceState(history.state, "", hash);
    activeHash = hash;
}

function showSummary(target: View, heading: string, phase: string, subtitle: string, body: string): void {
    reviewer.clear();
    setView(target);
    title.textContent = heading;
    byId("phase").textContent = phase;
    byId("summary").hidden = false;
    byId("empty-title").textContent = subtitle;
    byId("empty-body").textContent = body;
    byId("deck-actions").replaceChildren();
}

function showHome(): void {
    const hasDecks = deckHome.hasStudyDecks();
    showSummary("home", "Your collection", "DECK HOME", hasDecks ? "Choose a deck to study" : "Ready when you are",
        hasDecks ? "Select a deck to see what’s due, manage its cards, or start studying."
            : "Create a deck or import an Anki package to get started.");
    byId("counts").hidden = true;
}

function showOverview(): void {
    const node = deckHome.get(current.id);
    const remaining = (node?.newCount ?? 0) + (node?.learnCount ?? 0) + (node?.reviewCount ?? 0);
    showSummary("overview", current.name, current.kind.case === "filtered" ? "FILTERED DECK" : "DECK OVERVIEW",
        remaining ? "Ready to study" : "No cards due",
        remaining ? "Review the cards available now. Anki schedules them using your deck’s settings."
            : "You’re caught up for now. You can still open the study session to see what’s next.");
    updateCounts(node?.newCount ?? 0, node?.learnCount ?? 0, node?.reviewCount ?? 0);
    byId("deck-actions").append(action("Study now", () => void run(startReview), "primary"), ...deckHome.overviewActions(current));
}

async function startReview(): Promise<void> {
    setView("review");
    byId("phase").textContent = "REVIEWER";
    byId("summary").hidden = true;
    byId("deck-actions").replaceChildren();
    study.focus({ preventScroll: true });
    try {
        await reviewer.next();
    } catch (error) {
        showSummary("overview", current.name, "DECK OVERVIEW", "Study card unavailable",
            "You can still add or edit notes and manage note types.");
        byId("deck-actions").append(action("Try again", () => void run(startReview), "primary"));
        throw error;
    }
}

function showCompletion(info: CongratsInfoResponse): void {
    const details = [
        info.learnRemaining && info.secsUntilNextLearn < 86_400
            ? `Cards are still learning. The next one will be ready in about ${Math.ceil(info.secsUntilNextLearn / 60)} min.` : "",
        info.newRemaining ? "You’ve reached today’s new card limit." : "",
        info.reviewRemaining ? "You’ve reached today’s review limit." : "",
        info.haveUserBuried || info.haveSchedBuried ? "Some cards are buried." : "",
    ].filter(Boolean).join(" ");
    showSummary("completion", current.name, "SESSION COMPLETE", "No cards due",
        details || "Congratulations! You’ve finished for now.");
    const toolbar = byId("deck-actions");
    toolbar.append(
        action("Back to overview", () => void run(async () => { showOverview(); title.focus(); }), "primary"),
        action("Check for cards", () => void run(startReview)),
    );
    if (info.haveUserBuried || info.haveSchedBuried) {
        toolbar.append(action("Unbury cards", () => void run(() => commit(
            () => unburyDeck({ deckId: current.id }, readOnly), async () => {
                await refresh();
                await startReview();
            },
        ))));
    }
    title.focus();
}

undoButton.onclick = () => void run(() => commit(() => undo({}, readOnly), async ({ operation }) => {
    await refresh();
    if (view === "review" || view === "completion") await startReview();
    else if (view === "overview") showOverview();
    else showHome();
    byId("notice").textContent = `Undid ${operation}`;
}));

importButton.onclick = () => packageInput.click();
packageInput.onchange = () => {
    const file = packageInput.files?.[0];
    packageInput.value = "";
    if (!file) return;
    void run(async () => {
        if (!file.name.toLowerCase().endsWith(".apkg")) throw new Error("Choose an Anki .apkg package.");
        await withCollection(async () => {
            await importPackage(file);
            pwa.acknowledgeCollection();
            await (await mountedEditor)?.collectionChanged();
        });
        await changed(`Imported ${file.name}`, "home");
        if (!study.hidden) study.focus({ preventScroll: true });
    });
};

function route(): void {
    const { hash } = location;
    if (hash === activeHash) return;
    const historyIndex: number | undefined = history.state?.ankiRouteIndex;
    if (activeEditor?.isDirty() && !confirm("Discard your unsaved changes?")) {
        history.go(historyIndex === undefined ? -1 : activeHistoryIndex - historyIndex);
        return;
    }
    activeHistoryIndex = historyIndex ?? activeHistoryIndex + 1;
    if (historyIndex === undefined) {
        history.replaceState({ ...history.state, ankiRouteIndex: activeHistoryIndex }, "");
    }
    activeHash = hash;
    requestedView = undefined;
    const noteId = /^#edit-note\/([1-9]\d*)$/.exec(hash)?.[1];
    const page = hash === "#note-types" ? "note-types" : hash === "#add-note" || noteId ? "add-note" : "study";
    for (const link of document.querySelectorAll<HTMLAnchorElement>(".app-nav a")) {
        if (link.hash === `#${page}`) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    }
    study.toggleAttribute("hidden", page !== "study");
    workspace.hidden = page === "study";
    deckTree.inert = deckControls.inert = page !== "study";
    workspace.replaceChildren();
    mountedEditor = undefined;
    activeEditor = undefined;
    if (page === "study") {
        study.append(notice);
        if (hash === "#study-section") study.focus();
        const destination = /^#(overview|review|completion)\/([1-9]\d*)$/.exec(hash);
        if (hash === studyRoutes.home) requestedView = { view: "home" };
        else if (destination) requestedView = {
            view: destination[1] as Exclude<View, "home">,
            deckId: BigInt(destination[2]),
        };
        else if (view !== "home") setView(view);
        refreshStudyIfNeeded();
        return;
    }
    function mountPanel(selection?: AddSelection) {
        const panel = document.createElement("div");
        workspace.replaceChildren(panel, notice);
        activeEditor = undefined;
        const changed = () => {
            collectionChanged = true;
            refreshStudyIfNeeded();
        };
        const deps = { changed, withCollection };
        const mounted = page === "note-types" ? mountNotetypes(panel, {
            ...deps,
            renderPreview: renderCardSide,
        }) : mountEditor(panel, {
            ...deps,
            noteId: noteId === undefined ? undefined : BigInt(noteId),
            selection,
            refresh: async (selection) => {
                if (panel.isConnected) await mountPanel(selection);
            },
        });
        mountedEditor = mounted.then((session) => {
            if (panel.isConnected) activeEditor = session;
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

document.addEventListener("keydown", (event) => {
    if (event.key !== "?" || event.defaultPrevented || event.isComposing || event.repeat
        || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"))) return;
    if (document.querySelector("dialog[open]:not(#shortcuts-dialog)")) return;
    event.preventDefault();
    pwa.toggleShortcutsDialog();
});

void run(async () => {
    try {
        await pwa.collectionOpened(await openCollection());
        await refresh();
        ready = true;
        deckControls.hidden = false;
        showHome();
    } catch (error) {
        showSummary("home", "Your collection", "DECK HOME", "Collection unavailable", "Reload this page to try again.");
        pwa.notifyBootFailure();
        throw error;
    }
    window.addEventListener("hashchange", route);
    window.addEventListener("beforeunload", (event) => {
        if (activeEditor?.isDirty()) {
            event.preventDefault();
            event.returnValue = "";
        }
    });
    route();
});
