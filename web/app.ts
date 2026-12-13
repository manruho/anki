import "@anki/routes/base.scss";
import "./style.css";
import "./collection-layout.css";
import "./deck-window.css";
import { emptyTrash, getCurrentDeck, getPreferences, getUndoStatus, setCurrentDeck, studiedToday, unburyDeck, undo } from "../.build/generated/backend";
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
import { translateStaticUi, uiText } from "./ui-i18n";
import { hasPendingCollectionWrite, importPackage, saveCollection, type CollectionStorageIdentity } from "../.build/generated/post";

translateStaticUi();

const menuToggle = byId<HTMLButtonElement>("collection-menu-toggle");
function setCollectionMenu(open: boolean): void {
    menuToggle.setAttribute("aria-expanded", String(open));
}
menuToggle.onclick = () => setCollectionMenu(menuToggle.getAttribute("aria-expanded") !== "true");
window.addEventListener("hashchange", () => setCollectionMenu(false));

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
            else button.textContent = `${oldContent[0]?.textContent?.trim()} · ${uiText("Retry saving", "保存を再試行")}`;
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
    async changed(notice, target) {
        collectionDidChange("decks");
        await changed(notice, target);
    },
});

const recentNotes: bigint[] = [];

const collectionToolsHost = {
    onApkgSchedulingSaved(includeScheduling: boolean) {
        if (!quickSchedulingChanged) importScheduling.checked = includeScheduling;
    },
    async onCollectionChanged(noticeText: string, kind?: "replace"): Promise<void> {
        if (kind === "replace") recentNotes.length = 0;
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
    undoButton.textContent = status.undo
        ? uiText(`Undo · ${status.undo}`, `取り消し · ${status.undo}`)
        : uiText("Undo", "取り消し");
}

async function refresh(): Promise<void> {
    reviewingPreferences = (await getPreferences({}, readOnly)).reviewing;
    current = await getCurrentDeck({}, readOnly);
    deckOptions.href = routeHref({ page: "deck-options", id: current.id });
    deckOptions.hidden = current.kind.case !== "normal";
    await deckHome.refresh(current.id);
    await updateUndo();
    const activity = await studiedToday({}, readOnly).catch(() => undefined);
    byId("home-today").textContent = activity?.val ?? "";
}

async function changed(notice: string, target?: "home" | "overview"): Promise<void> {
    await refresh();
    if ((target ?? view) === "overview") showOverview();
    else if (target === "home" || (!target && view === "deck-home")) showHome();
    byId("notice").textContent = notice;
}

function setView(target: View): void {
    view = target;
    study.dataset.page = target;
    const counts = byId("counts");
    if (target === "review") study.querySelector(".study-actions")?.prepend(counts);
    else deckOptions.before(counts);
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
    showSummary("deck-home", uiText("Your collection", "コレクション"), uiText("DECK HOME", "デッキホーム"), hasDecks ? uiText("Choose a deck to study", "学習するデッキを選択") : uiText("Ready when you are", "準備できています"),
        hasDecks ? uiText("Select a deck to see what’s due, manage its cards, or start studying.", "デッキを選択すると、期限のカードの確認・管理・学習ができます。")
            : uiText("Create a deck or import an Anki package to get started.", "デッキを作成するか、Anki パッケージをインポートして始めましょう。"));
    byId("counts").hidden = true;
}

function showOverview(): void {
    const node = deckHome.get(current.id);
    const remaining = (node?.newCount ?? 0) + (node?.learnCount ?? 0) + (node?.reviewCount ?? 0);
    showSummary("overview", current.name, current.kind.case === "filtered" ? uiText("FILTERED DECK", "フィルターデッキ") : uiText("DECK OVERVIEW", "デッキ概要"),
        remaining ? uiText("Ready to study", "学習できます") : uiText("No cards due", "期限のカードはありません"),
        remaining ? uiText("Review the cards available now. Anki schedules them using your deck’s settings.", "現在利用できるカードを復習します。Anki がデッキの設定に従ってスケジュールします。")
            : uiText("You’re caught up for now. You can still open the study session to see what’s next.", "現在はすべて完了しています。学習セッションを開いて次の予定を確認できます。"));
    updateCounts(node?.newCount ?? 0, node?.learnCount ?? 0, node?.reviewCount ?? 0);
    const start = action(uiText("Study now", "今すぐ学習"), () => void run(startReview), "primary");
    start.id = "study-now";
    byId("deck-actions").append(start, ...deckHome.overviewActions(current));
}

async function startReview(): Promise<void> {
    setView("review");
    title.textContent = current.name;
    byId("phase").textContent = uiText("REVIEWER", "復習");
    byId("counts").hidden = true;
    byId("summary").hidden = true;
    byId("deck-actions").replaceChildren();
    study.focus({ preventScroll: true });
    try {
        await reviewer.next();
    } catch (error) {
        showSummary("overview", current.name, uiText("DECK OVERVIEW", "デッキ概要"), uiText("Study card unavailable", "学習カードを利用できません"),
            uiText("You can still add or edit notes and manage note types.", "ノートの追加・編集とノートタイプの管理は引き続き利用できます。"));
        byId("deck-actions").append(action(uiText("Try again", "再試行"), () => void run(startReview), "primary"));
        throw error;
    }
}

function showCompletion(info: CongratsInfoResponse): void {
    const details = [
        info.learnRemaining && info.secsUntilNextLearn < 86_400
            ? uiText(`Cards are still learning. The next one will be ready in about ${Math.ceil(info.secsUntilNextLearn / 60)} min.`, `カードはまだ学習中です。次のカードは約 ${Math.ceil(info.secsUntilNextLearn / 60)} 分後に準備できます。`) : "",
        info.newRemaining ? uiText("You’ve reached today’s new card limit.", "今日の新規カード上限に達しました。") : "",
        info.reviewRemaining ? uiText("You’ve reached today’s review limit.", "今日の復習上限に達しました。") : "",
        info.haveUserBuried || info.haveSchedBuried ? uiText("Some cards are buried.", "延期されたカードがあります。") : "",
    ].filter(Boolean).join(" ");
    showSummary("congrats", current.name, uiText("SESSION COMPLETE", "セッション完了"), uiText("No cards due", "期限のカードはありません"),
        details || uiText("Congratulations! You’ve finished for now.", "おめでとうございます！現在の学習は完了です。"));
    const toolbar = byId("deck-actions");
    toolbar.append(
        action(uiText("Back to overview", "概要へ戻る"), () => void run(async () => { showOverview(); title.focus(); }), "primary"),
        action(uiText("Check for cards", "カードを確認"), () => void run(startReview)),
    );
    if (info.haveUserBuried || info.haveSchedBuried) {
        toolbar.append(action(uiText("Unbury cards", "延期を解除"), () => void run(() => commit(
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
    byId("notice").textContent = uiText(`Undid ${operation}`, `${operation} を取り消しました`);
}));
importButton.onclick = () => packageInput.click();
importScheduling.onchange = () => { quickSchedulingChanged = true; };
packageInput.onchange = () => {
    const file = packageInput.files?.[0];
    packageInput.value = "";
    if (!file) return;
    void run(async () => {
        if (!file.name.toLowerCase().endsWith(".apkg")) throw new Error(uiText("Choose an Anki .apkg package.", "Anki .apkg パッケージを選択してください。"));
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
        await changed(uiText(`Imported ${file.name}`, `${file.name} をインポートしました`), "home");
        if (!study.hidden) study.focus({ preventScroll: true });
        const existing = log ? log.duplicate.length + log.updated.length + log.conflicting.length : 0;
        if (withScheduling && existing) {
            notice.textContent += uiText(`. ${existing} ${existing === 1 ? "note already existed" : "notes already existed"}. Existing cards kept their scheduling and review history.`, `。既存の ${existing} 件のノートは、スケジュールと復習履歴を保持しました。`);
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
    const adding = route?.page === "add-note" && route.noteId === undefined;
    document.body.classList.toggle("adding-note", adding);
    if (adding) mediaCheck.before(openBackupsButton);
    else openSyncButton.before(openBackupsButton);
    editorPanel.removeAttribute("aria-busy");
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
        if (adding) editorPanel.setAttribute("aria-busy", "true");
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
                createDeck: deckHome.create,
                recentNotes,
                selection,
                signal: lifetime.signal,
                refresh: async (selection) => {
                    if (panel.isConnected) await mountPanel(selection);
                },
            });
        });
        mountedEditor = mounted.then((session) => {
            if (panel.isConnected) {
                activeEditor = session;
                editorPanel.removeAttribute("aria-busy");
                if (adding && (document.activeElement === editorPanel || document.activeElement === document.body)) {
                    panel.querySelector("textarea")?.focus();
                }
            }
            return session;
        }, (err) => {
            if (panel.isConnected) editorPanel.removeAttribute("aria-busy");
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
    if (event.key === "Escape" && menuToggle.checkVisibility()
        && menuToggle.getAttribute("aria-expanded") === "true" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setCollectionMenu(false);
        menuToggle.focus();
        return;
    }
    if (event.key === "Escape" && document.body.classList.contains("adding-note")
        && !document.querySelector("dialog[open], :popover-open")) {
        event.preventDefault();
        location.hash = "#deck-home";
        return;
    }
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
    canLeave: () => !activeEditor?.isDirty() || confirm(uiText("Discard your unsaved changes?", "保存されていない変更を破棄しますか？")),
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
        showSummary("deck-home", uiText("Your collection", "コレクション"), uiText("DECK HOME", "デッキホーム"), uiText("Collection unavailable", "コレクションを利用できません"), uiText("Reload this page to try again.", "このページを再読み込みしてもう一度試してください。"));
        pwa.notifyBootFailure();
        throw error;
    }
});
