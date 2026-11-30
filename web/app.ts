import {
    answerCard, describeNextStates, getCurrentDeck, getDeckNames,
    getQueuedCards, renderExistingCard, setCurrentDeck,
} from "@generated/backend";
import type { SchedulingStates } from "@generated/anki/scheduler_pb";
import { importPackage, saveCollection } from "@generated/post";
import "@anki/routes/base.scss";
import "./style.css";
import { renderCardContent } from "./card-content";
import { initPwa } from "./pwa";
import { collectionChanges, collectionDidChange, routeHref, startShell } from "./shell";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

const decks = byId("decks");
const study = document.querySelector(".study")!;
const importButton = byId<HTMLButtonElement>("import");
const packageInput = byId<HTMLInputElement>("package");
const reveal = byId<HTMLButtonElement>("reveal");
const ratings = byId("ratings");
const cardInfo = byId<HTMLAnchorElement>("card-info");
const editIo = byId<HTMLAnchorElement>("edit-io");
const errorBox = byId("error");
const notice = byId("notice");
const empty = byId("empty");
const frame = byId<HTMLIFrameElement>("card-content");
const readOnly = { alertOnError: false, persist: false };
const labels = ["Again", "Hard", "Good", "Easy"] as const;

let card: { id: bigint; states: SchedulingStates; startedAt: number; answer: string } | undefined;
let ready = false;
let busy = false;
let pendingRating: HTMLButtonElement | undefined;
const pwa = initPwa({
    announce(text: string) {
        notice.textContent = text;
    },
    canReload() {
        return !busy && !pendingRating;
    },
});

function setBusy(value: boolean): void {
    busy = value;
    study.setAttribute("aria-busy", String(value));
    importButton.disabled = value || !ready || !!pendingRating;
    for (const button of document.querySelectorAll<HTMLButtonElement>("#decks button, .study-actions button")) {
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
    }
}

function showEmpty(title: string, description: string): void {
    card = undefined;
    frame.hidden = true;
    frame.removeAttribute("srcdoc");
    empty.hidden = false;
    byId("empty-title").textContent = title;
    byId("empty-body").textContent = description;
    reveal.hidden = true;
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
    const rendered = await renderExistingCard({ cardId: id }, readOnly);
    const [question, answer] = await renderCardContent(rendered, next.card.templateIdx);
    card = { id, states: next.states, startedAt: performance.now(), answer };
    frame.srcdoc = question;
    frame.hidden = false;
    empty.hidden = true;
    reveal.hidden = false;
    cardInfo.href = routeHref({ page: "card-info", id });
    cardInfo.hidden = false;
    const isIo = question.includes('id="image-occlusion-svg"') || answer.includes('id="image-occlusion-svg"');
    if (isIo) {
        editIo.href = routeHref({ page: "image-occlusion", noteId: next.card.noteId });
        editIo.hidden = false;
    } else {
        editIo.hidden = true;
    }
}

reveal.onclick = () => void run(async () => {
    if (!card) return;
    const active = card;
    const { vals } = await describeNextStates(active.states, readOnly);
    frame.srcdoc = active.answer;
    reveal.hidden = true;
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
    if (event.shiftKey || byId("study-view").hidden || !ready || busy || document.querySelector("dialog[open]")) return;

    let button: HTMLButtonElement | null | undefined;
    if (event.key === " " || event.key === "Enter") {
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
        await importPackage(file);
        collectionDidChange("import");
        await refreshDecks();
        await nextCard();
        study.focus({ preventScroll: true });
        notice.textContent = `Imported ${file.name}`;
    });
};

let studyDirty = false;
collectionChanges.addEventListener("change", (event) => {
    const detail = (event as CustomEvent<string>).detail;
    if (detail === "import" || detail === "current-deck") {
        if (location.hash !== "" && location.hash !== "#study") {
            studyDirty = true;
        }
    }
});

const opened = startShell();
window.addEventListener("hashchange", () => {
    if (ready && studyDirty && (location.hash === "" || location.hash === "#study")) {
        studyDirty = false;
        void run(async () => {
            await refreshDecks();
            await nextCard();
        });
    }
});
void run(async () => {
    try {
        await opened;
        ready = true;
        await refreshDecks();
        await nextCard();
    } catch (error) {
        showEmpty("Collection unavailable", "Reload this page to try again.");
        pwa.notifyBootFailure();
        throw error;
    }
});
