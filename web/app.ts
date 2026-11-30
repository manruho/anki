import "@anki/routes/base.scss";
import "./style.css";
import { emptyTrash, getCurrentDeck, getPreferences, getUndoStatus, setCurrentDeck, unburyDeck, undo } from "../.build/generated/backend";
import type { Deck } from "../.build/generated/anki/decks_pb";
import type { CongratsInfoResponse } from "../.build/generated/anki/scheduler_pb";
import { activeProfileId } from "./browser-settings";
import { renderCardSide } from "./card-content";
import { createDeckHome } from "./deck-home";
import { mount as mountEditor, type AddSelection } from "./editor";
import { errors, showError, type EditorSession } from "./editor/ui";
import { initImportExportUI } from "./import-export";
import { readApkgScheduling, saveApkgScheduling } from "./import-scheduling";
import { initMediaCheck } from "./media-check";
import { mount as mountNotetypes } from "./notetypes";
import { initPwa } from "./pwa";
import { createReviewer } from "./reviewer";
import { initSyncUI } from "./sync-ui";
import { collectionChanges, collectionDidChange, isStudyRoute, startShell, routeHref, upstreamReady, type CollectionChange, type Route, type StudyRoute } from "./shell";
import { action, byId, readOnly, type Commit } from "./study-ui";
import { hasPendingCollectionWrite, importPackage, saveCollection, type CollectionStorageIdentity } from "../.build/generated/post";

type StudyDestination = Exclude<StudyRoute, { page: "study" }>;
type View = StudyDestination["page"];
const study = byId("study-section");
const editorPanel = byId("editor-panel");
const deckTree = byId("decks");
const deckControls = byId("deck-controls");
const title = byId("deck-title");
const errorBox = byId("error");
const notice = byId("notice");
const deckDialog = byId<HTMLDialogElement>("deck-dialog");
const dialogError = byId("dialog-error");
const retrySave = byId<HTMLButtonElement>("retry-save");
const importButton = byId<HTMLButtonElement>("import");
const openImportButton = byId<HTMLButtonElement>("open-import");
const openExportButton = byId<HTMLButtonElement>("open-export");
const openBackupsButton = byId<HTMLButtonElement>("open-backups");
const openSyncButton = byId<HTMLButtonElement>("open-sync");
const packageInput = byId<HTMLInputElement>("package");
const importScheduling = byId<HTMLInputElement>("import-scheduling");
const mediaCheck = byId<HTMLButtonElement>("check-media");
const undoButton = byId<HTMLButtonElement>("undo");
const deckOptions = byId<HTMLAnchorElement>("deck-options");

let view: View = "deck-home";
let viewDeckId: bigint | undefined;
let current: Deck;
let reviewingPreferences: Awaited<ReturnType<typeof getPreferences>>["reviewing"];
let ready = false;
let busy = false;
let toolsBusy = false;
let quickSchedulingChanged = false;
let pending: { save: () => Promise<void>; button: HTMLButtonElement } | undefined;
let collectionChanged = false;
let requestedView: StudyDestination | undefined;
let mountedEditor: Promise<EditorSession | undefined> | undefined;
let activeEditor: EditorSession | undefined;
let panelLifetime: AbortController | undefined;
let collectionQueue = Promise.resolve();
let collectionActions = 0;

function withCollection<T>(action: () => Promise<T>): Promise<T> {
    collectionActions++;
    const result = collectionQueue.then(action).finally(() => { collectionActions--; });
    collectionQueue = result.then(() => undefined, () => undefined);
    return result;
}

async function refreshQuickImportScheduling(): Promise<void> {
    importScheduling.checked = await readApkgScheduling();
    quickSchedulingChanged = false;
}

const blocked = () => busy || !!pending;
const pwa = initPwa({
    profileId: activeProfileId,
    announce: (text) => { notice.textContent = text; },
    canReload: () => !blocked() && !toolsBusy && collectionActions === 0 && !hasPendingCollectionWrite() && !activeEditor?.isDirty(),
    async emptyMediaTrash() {
        await withCollection(() => emptyTrash({}, { alertOnError: false }));
    },
});
initMediaCheck((operation) => run(() => withCollection(operation)), async () => {
    await (await mountedEditor)?.mediaChecked?.();
});

function setBusy(value: boolean): void {
    busy = value;
    study.setAttribute("aria-busy", String(value));
    const toolsDisabled = !ready || blocked();
    importButton.disabled = toolsDisabled;
    importScheduling.disabled = toolsDisabled;
    openImportButton.disabled = toolsDisabled;
    openExportButton.disabled = toolsDisabled;
    openBackupsButton.disabled = toolsDisabled;
    openSyncButton.disabled = toolsDisabled;
    mediaCheck.disabled = toolsDisabled;
    deckOptions.inert = blocked();
    for (const control of document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
        "#study-view aside button:not(#import, #open-import, #open-export, #open-backups, #check-media), #study-section button, #study-section select, #deck-dialog button, #media-dialog .pwa-dialog-actions button",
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
    const hash = location.hash;
    collectionChanged = false;
    requestedView = undefined;
    if (!refreshNeeded && requested && "deckId" in requested
        && requested.page === view && requested.deckId === viewDeckId && requested.deckId === current.id) return;
    void run(async () => {
        if (refreshNeeded) await refresh();
        const target = requested?.page ?? view;
        if (requested && "deckId" in requested && !deckHome.get(requested.deckId)) {
            showHome();
            title.focus();
            return;
        }
        if (requested && "deckId" in requested && requested.deckId !== current.id) {
            await commit(() => setCurrentDeck({ did: requested.deckId }, readOnly), async () => {
                await refresh();
                collectionDidChange("current-deck");
                if (!study.hidden && location.hash === hash) await showTarget();
            });
        } else {
            await showTarget();
        }

        async function showTarget(): Promise<void> {
            if (target === "review" || target === "congrats") await startReview();
            else if (target === "overview") showOverview();
            else showHome();
            if (requested?.page === "deck-home") title.focus();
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
        await commit(() => setCurrentDeck({ did: id }, readOnly), async () => {
            collectionDidChange("current-deck");
            await changed("", "overview");
        });
        title.focus();
    },
    changed,
});

const collectionToolsHost = {
    onApkgSchedulingSaved(includeScheduling: boolean) {
        if (!quickSchedulingChanged) importScheduling.checked = includeScheduling;
    },
    async onCollectionChanged(noticeText: string, kind?: "replace"): Promise<void> {
        pwa.acknowledgeCollection();
        collectionDidChange("import");
        await (await mountedEditor)?.collectionChanged();
        if (kind === "replace") await refreshQuickImportScheduling();
        await changed(noticeText, "home");
    },
    isReady: () => ready && !pending,
    isBusy: () => busy,
    onBusyChange(value: boolean) {
        toolsBusy = value;
    },
    withCollection,
};
const toolsUI = initImportExportUI(collectionToolsHost);
const syncUI = initSyncUI(collectionToolsHost);
openImportButton.onclick = () => toolsUI.openImportDialog();
openExportButton.onclick = () => toolsUI.openExportDialog();
openBackupsButton.onclick = () => toolsUI.openBackupsDialog();
openSyncButton.onclick = () => syncUI.openSyncDialog();

const reviewer = createReviewer({
    run, commit, blocked: () => blocked() || study.hidden,
    finished: showCompletion,
    counts: updateCounts,
    showIntervals: () => reviewingPreferences?.showIntervalsOnButtons !== false,
    changed: async (notice) => {
        collectionDidChange("review");
        await refresh();
        await reviewer.next();
        byId("notice").textContent = notice;
    },
    updateUndo: async () => {
        collectionDidChange("review");
        await updateUndo();
    },
    undo: () => undoButton.click(),
    back: () => void run(async () => {
        showOverview();
        title.focus();
    }),
    onKeydown: studyShortcut,
});

function updateCounts(newCount: number, learning: number, review: number): void {
    byId("counts").hidden = view === "review" && reviewingPreferences?.showRemainingDueCounts === false;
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
    reviewingPreferences = (await getPreferences({}, readOnly)).reviewing;
    current = await getCurrentDeck({}, readOnly);
    deckOptions.href = routeHref({ page: "deck-options", id: current.id });
    deckOptions.hidden = current.kind.case !== "normal";
    await deckHome.refresh(current.id);
    await updateUndo();
}

async function changed(notice: string, target?: "home" | "overview"): Promise<void> {
    await refresh();
    if ((target ?? view) === "overview") showOverview();
    else if (target === "home" || (!target && view === "deck-home")) showHome();
    byId("notice").textContent = notice;
}

function setView(target: View): void {
    view = target;
    viewDeckId = target === "deck-home" ? undefined : current.id;
    if (!ready || study.hidden) return;
    shell.replaceStudyRoute(target === "deck-home" ? { page: target } : { page: target, deckId: current.id });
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
    showSummary("deck-home", "Your collection", "DECK HOME", hasDecks ? "Choose a deck to study" : "Ready when you are",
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
    title.textContent = current.name;
    byId("phase").textContent = "REVIEWER";
    byId("counts").hidden = true;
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
    showSummary("congrats", current.name, "SESSION COMPLETE", "No cards due",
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
    collectionDidChange("review");
    await refresh();
    if (view === "review" || view === "congrats") await startReview();
    else if (view === "overview") showOverview();
    else showHome();
    byId("notice").textContent = `Undid ${operation}`;
}));
importButton.onclick = () => packageInput.click();
importScheduling.onchange = () => { quickSchedulingChanged = true; };
packageInput.onchange = () => {
    const file = packageInput.files?.[0];
    packageInput.value = "";
    if (!file) return;
    void run(async () => {
        if (!file.name.toLowerCase().endsWith(".apkg")) throw new Error("Choose an Anki .apkg package.");
        const withScheduling = importScheduling.checked;
        let preferenceFailure: unknown;
        const log = await withCollection(async () => {
            const result = await importPackage(file, withScheduling);
            if (quickSchedulingChanged) {
                try {
                    await saveApkgScheduling(withScheduling);
                    quickSchedulingChanged = false;
                } catch (error) {
                    preferenceFailure = error;
                }
            }
            pwa.acknowledgeCollection();
            collectionDidChange("import");
            await (await mountedEditor)?.collectionChanged();
            return result;
        });
        await changed(`Imported ${file.name}`, "home");
        if (!study.hidden) study.focus({ preventScroll: true });
        const existing = log ? log.duplicate.length + log.updated.length + log.conflicting.length : 0;
        if (withScheduling && existing) {
            const notes = existing === 1 ? "note already existed" : "notes already existed";
            notice.textContent += `. ${existing} ${notes}. Existing cards kept their scheduling and review history.`;
        }
        if (preferenceFailure) throw preferenceFailure;
    });
};

collectionChanges.addEventListener("change", (event) => {
    const detail = (event as CustomEvent<CollectionChange>).detail;
    if (detail === "browser" || detail === "deck-options" || detail === "preferences") {
        collectionChanged = true;
        refreshStudyIfNeeded();
    } else if ((detail === "import" || detail === "current-deck" || detail === "edit") && study.hidden) {
        collectionChanged = true;
    }
});

function replaceEditorPanel(...children: HTMLElement[]): void {
    panelLifetime?.abort();
    panelLifetime = undefined;
    activeEditor = undefined;
    mountedEditor = undefined;
    editorPanel.replaceChildren(...children);
}

function renderCollectionRoute(route: Route | undefined, moveFocus: boolean, opened: Promise<CollectionStorageIdentity>): void {
    requestedView = undefined;
    const studying = isStudyRoute(route);
    if (!studying) reviewer.stopReplay();
    const editing = route?.page === "add-note" || route?.page === "note-types";
    study.hidden = !studying;
    editorPanel.hidden = !editing;
    deckTree.inert = deckControls.inert = !studying;
    study.append(notice);
    replaceEditorPanel();
    if (studying) {
        if (route.page !== "study") requestedView = route;
        else if (view !== "deck-home") setView(view);
        refreshStudyIfNeeded();
        return;
    }
    if (!editing) return;
    const editorRoute = route;
    if (moveFocus) editorPanel.focus();
    function mountPanel(selection?: AddSelection) {
        const panel = document.createElement("div");
        replaceEditorPanel(panel, notice);
        const lifetime = panelLifetime = new AbortController();
        const changed = () => {
            collectionChanged = true;
            collectionDidChange("edit");
            refreshStudyIfNeeded();
        };
        const deps = { changed, withCollection };
        const mounted = opened.then(async () => {
            if (editorRoute.page === "add-note") await upstreamReady();
            if (!panel.isConnected) return;
            return editorRoute.page === "note-types" ? mountNotetypes(panel, {
                ...deps,
                renderPreview: renderCardSide,
            }) : mountEditor(panel, {
                ...deps,
                noteId: editorRoute.noteId,
                selection,
                signal: lifetime.signal,
                refresh: async (selection) => {
                    if (panel.isConnected) await mountPanel(selection);
                },
            });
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

function studyShortcut(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (event.key === "?" && !event.ctrlKey && !event.metaKey
        && !target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])")
        && !document.querySelector("dialog[open]:not(#shortcuts-dialog)")) {
        event.preventDefault();
        pwa.toggleShortcutsDialog();
        return;
    }
    if (!ready || study.hidden || target?.closest?.("audio, video") || document.querySelector("dialog[open]")) return;
    reviewer.shortcuts(event);
}

document.addEventListener("keydown", studyShortcut);

const shell = startShell({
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
        await pwa.collectionOpened(await shell.opened);
        await refreshQuickImportScheduling();
        await refresh();
        deckControls.hidden = false;
        showHome();
        ready = true;
    } catch (error) {
        showSummary("deck-home", "Your collection", "DECK HOME", "Collection unavailable", "Reload this page to try again.");
        pwa.notifyBootFailure();
        throw error;
    }
});
