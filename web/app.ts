import { getCurrentDeck, getUndoStatus, setCurrentDeck, unburyDeck, undo } from "../.build/generated/backend";
import type { Deck } from "../.build/generated/anki/decks_pb";
import type { CongratsInfoResponse } from "../.build/generated/anki/scheduler_pb";
import { createDeckHome } from "./deck-home";
import { initPwa, type CollectionStateSource } from "./pwa";
import { createReviewer } from "./reviewer";
import { action, byId, readOnly, type Commit } from "./study-ui";
import { importPackage, openCollection, saveCollection } from "../.build/generated/post";

type View = "home" | "overview" | "review" | "completion";
const study = document.querySelector(".study")!;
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
let current: Deck;
let ready = false;
let busy = false;
let pending: { save: () => Promise<void>; button: HTMLButtonElement } | undefined;
const blocked = () => busy || !!pending;
const pwa = initPwa({
    announce: (text) => { notice.textContent = text; },
    canReload: () => !blocked(),
});

function setBusy(value: boolean): void {
    busy = value;
    study.setAttribute("aria-busy", String(value));
    importButton.disabled = !ready || blocked();
    for (const control of document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("main button:not(#import), main select, #deck-dialog button")) {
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
    }
}

async function run(operation: () => Promise<void>): Promise<void> {
    if (!blocked()) await perform(operation);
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
    run, commit, blocked,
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

async function refresh(source: CollectionStateSource = "refresh"): Promise<void> {
    current = await getCurrentDeck({}, readOnly);
    pwa.recordCollectionState(await deckHome.refresh(current.id), source);
    await updateUndo();
}

async function changed(notice: string, target?: "home" | "overview", source?: "delete" | "import"): Promise<void> {
    await refresh(source);
    if ((target ?? view) === "overview") showOverview();
    else if ((target ?? view) === "home") showHome();
    byId("notice").textContent = notice;
}

function showSummary(target: View, heading: string, phase: string, subtitle: string, body: string): void {
    reviewer.clear();
    view = target;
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
    view = "review";
    byId("phase").textContent = "REVIEWER";
    byId("summary").hidden = true;
    byId("deck-actions").replaceChildren();
    await reviewer.next();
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

byId("home").onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (ready) void run(async () => { showHome(); title.focus(); });
};
importButton.onclick = () => packageInput.click();
packageInput.onchange = () => {
    const file = packageInput.files?.[0];
    packageInput.value = "";
    if (!file) return;
    void run(async () => {
        if (!file.name.toLowerCase().endsWith(".apkg")) throw new Error("Choose an Anki .apkg package.");
        await importPackage(file);
        await changed(`Imported ${file.name}`, "home", "import");
    });
};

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
        await openCollection();
        await refresh("open");
        ready = true;
        byId("deck-controls").hidden = false;
        showHome();
    } catch (error) {
        showSummary("home", "Your collection", "DECK HOME", "Collection unavailable", "Reload this page to try again.");
        pwa.notifyBootFailure();
        throw error;
    }
});
