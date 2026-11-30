import {
    answerCard, describeNextStates, extractAvTags, getCurrentDeck, getDeckNames,
    getQueuedCards, renderExistingCard, setCurrentDeck,
} from "@generated/backend";
import type { RenderedTemplateNode } from "@generated/anki/card_rendering_pb";
import type { SchedulingStates } from "@generated/anki/scheduler_pb";
import { importPackage, readMedia, saveCollection } from "@generated/post";
import "@anki/routes/base.scss";
import "./style.css";
import { IO_CARD_EXTRA_CSS, enhanceImageOcclusionCard } from "./io-review";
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
const svgFragmentElements = new Set(["use", "linearGradient", "radialGradient", "pattern", "textPath", "mpath", "filter"]);
const mimeTypes: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    svg: "image/svg+xml", webp: "image/webp", avif: "image/avif",
    mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
    mp4: "video/mp4", webm: "video/webm",
};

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

function renderNodes(nodes: RenderedTemplateNode[]): string {
    return nodes.map(({ value }) => value.case === "text" ? value.value
        : value.case === "replacement" ? value.value.currentText : "").join("");
}

async function mediaUrl(source: string): Promise<string | undefined> {
    const names = new Set([source]);
    try {
        names.add(decodeURIComponent(source));
    } catch {
        // Anki also stores literal percent signs in media references.
    }
    for (const name of names) {
        const type = mimeTypes[name.split(".").at(-1)?.toLowerCase() ?? ""];
        if (!type || /[:/\\\0]/.test(name)) continue;
        const bytes = await readMedia(name);
        if (!bytes) continue;
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(new Blob([bytes], { type }));
        });
    }
}

function disableNavigation(content: DocumentFragment): void {
    for (const node of content.querySelectorAll("iframe, object, embed, script, link, meta, base, animate, set")) {
        node.remove();
    }
    for (const node of content.querySelectorAll("*")) {
        for (const attr of Array.from(node.attributes)) {
            if (attr.localName === "href" && node.namespaceURI === "http://www.w3.org/2000/svg"
                && svgFragmentElements.has(node.localName) && /^#[^\s]+$/.test(attr.value)) continue;
            if (["href", "action", "formaction", "ping"].includes(attr.localName)) node.removeAttributeNode(attr);
        }
        if (node instanceof HTMLTemplateElement) disableNavigation(node.content);
    }
}

async function frameSource(text: string, css: string, questionSide: boolean): Promise<{ html: string; isIo: boolean }> {
    const side = await extractAvTags({ text, questionSide }, readOnly);
    const template = document.createElement("template");
    template.innerHTML = side.text;
    disableNavigation(template.content);
    const mediaAttributes = template.content.querySelectorAll("[src], [poster], [srcset]");
    await Promise.all(Array.from(mediaAttributes, async (node) => {
        node.removeAttribute("srcset");
        for (const attr of ["src", "poster"]) {
            const value = node.getAttribute(attr);
            if (value === null) continue;
            const url = await mediaUrl(value);
            if (url) node.setAttribute(attr, url);
            else node.removeAttribute(attr);
        }
    }));
    const isIo = await enhanceImageOcclusionCard(template.content, css);
    for (const { value } of side.avTags) {
        if (value.case !== "soundOrVideo") continue;
        const url = await mediaUrl(value.value);
        if (url) {
            const player = document.createElement(url.startsWith("data:video/") ? "video" : "audio");
            player.src = url;
            player.controls = true;
            template.content.append(player);
        }
    }

    const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'; form-action 'none'";
    const safeCss = css.replace(/<\/style/gi, "<\\/style");
    const extraCss = isIo ? IO_CARD_EXTRA_CSS : "";
    return {
        html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html{font-family:system-ui,sans-serif}body{margin:18px}img,video{max-width:100%}${safeCss}${extraCss}</style></head><body class="card">${template.innerHTML}</body></html>`,
        isIo,
    };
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
            byId("deck-title").focus();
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
    const [question, answer] = await Promise.all([
        frameSource(renderNodes(rendered.questionNodes), rendered.css, true),
        frameSource(renderNodes(rendered.answerNodes), rendered.css, false),
    ]);
    card = { id, states: next.states, startedAt: performance.now(), answer: answer.html };
    frame.srcdoc = question.html;
    frame.hidden = false;
    empty.hidden = true;
    reveal.hidden = false;
    cardInfo.href = routeHref({ page: "card-info", id });
    cardInfo.hidden = false;
    if (question.isIo || answer.isIo) {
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
