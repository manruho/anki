import {
    answerCard, describeNextStates, extractAvTags, getCurrentDeck, getDeckNames,
    getQueuedCards, renderExistingCard, setCurrentDeck,
} from "../.build/generated/backend";
import type { RenderedTemplateNode } from "../.build/generated/anki/card_rendering_pb";
import type { SchedulingStates } from "../.build/generated/anki/scheduler_pb";
import { importPackage, openCollection, readMedia, saveCollection } from "../.build/generated/post";
import { mount as mountEditor, type AddSelection } from "./editor";
import { mount as mountNotetypes } from "./notetypes";
import { errors, showError, type EditorSession } from "./editor/ui";
import { initPwa } from "./pwa";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

const decks = byId("decks");
const study = byId("study-section");
const importButton = byId<HTMLButtonElement>("import");
const packageInput = byId<HTMLInputElement>("package");
const reveal = byId<HTMLButtonElement>("reveal");
const ratings = byId("ratings");
const errorBox = byId("error");
const notice = byId("notice");
const empty = byId("empty");
const frame = byId<HTMLIFrameElement>("card-content");
const editNote = byId<HTMLAnchorElement>("edit-note");
const workspace = byId("workspace");
const readOnly = { persist: false };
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
let collectionChanged = false;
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

const pwa = initPwa({
    announce(text: string) {
        notice.textContent = text;
    },
    canReload() {
        return !busy && !pendingRating && collectionActions === 0;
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
    card = undefined;
    editNote.hidden = true;
    frame.hidden = true;
    frame.removeAttribute("srcdoc");
    empty.hidden = false;
    byId("empty-title").textContent = title;
    byId("empty-body").textContent = description;
    reveal.hidden = true;
    ratings.hidden = true;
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

async function frameSource(text: string, css: string, questionSide: boolean): Promise<string> {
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
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html{font-family:system-ui,sans-serif}body{margin:18px}img,video{max-width:100%}${safeCss}</style></head><body class="card">${template.innerHTML}</body></html>`;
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
            await refreshDecks();
            await nextCard();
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
    card = { id, states: next.states, startedAt: performance.now(), answer };
    editNote.href = `#edit-note/${next.card.noteId}`;
    editNote.hidden = false;
    frame.srcdoc = question;
    frame.hidden = false;
    empty.hidden = true;
    reveal.hidden = false;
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
                }, { persist: false });
                pendingRating = button;
                button.textContent = `${label} · Retry saving`;
            }
            await saveCollection();
            pendingRating = undefined;
            await nextCard();
            notice.textContent = `Answer saved · ${label}`;
        });
        ratings.append(button);
    }
    ratings.hidden = false;
});

importButton.onclick = () => packageInput.click();
packageInput.onchange = () => {
    const file = packageInput.files?.[0];
    packageInput.value = "";
    if (!file) return;
    void run(async () => {
        if (!file.name.toLowerCase().endsWith(".apkg")) throw new Error("Choose an Anki .apkg package.");
        await withCollection(async () => {
            await importPackage(file);
            await (await mountedEditor)?.collectionChanged();
        });
        await refreshDecks();
        await nextCard();
        notice.textContent = `Imported ${file.name}`;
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
    const noteId = /^#edit-note\/([1-9]\d*)$/.exec(hash)?.[1];
    const page = hash === "#note-types" ? "note-types" : hash === "#add-note" || noteId ? "add-note" : "study";
    for (const link of document.querySelectorAll<HTMLAnchorElement>(".app-nav a")) {
        if (link.hash === `#${page}`) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    }
    study.toggleAttribute("hidden", page !== "study");
    workspace.hidden = page === "study";
    workspace.replaceChildren();
    mountedEditor = undefined;
    activeEditor = undefined;
    if (page === "study") {
        study.append(notice);
        if (hash === "#study-section") study.focus();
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
            renderPreview: (rendered, front, css) => frameSource(
                renderNodes(front ? rendered.questionNodes : rendered.answerNodes), css, front,
            ),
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

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    if (event.key === "?") {
        event.preventDefault();
        pwa.toggleShortcutsDialog();
        return;
    }

    if (document.querySelector("dialog[open]")) return;
    if (!ready || busy || study.hidden) return;

    if (event.key === " " || event.key === "Enter") {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.matches("button, a, summary, [role='button']")) {
            return;
        }
        if (!reveal.hidden && !reveal.disabled) {
            event.preventDefault();
            reveal.click();
            return;
        }
        if (!ratings.hidden) {
            const target = pendingRating ?? ratings.querySelector<HTMLButtonElement>('button[data-rating="3"]');
            if (target && !target.disabled) {
                event.preventDefault();
                target.click();
            }
        }
        return;
    }

    if (!ratings.hidden && ["1", "2", "3", "4"].includes(event.key)) {
        const button = ratings.querySelector<HTMLButtonElement>(`button[data-rating="${event.key}"]`);
        if (button && !button.disabled) {
            event.preventDefault();
            button.click();
        }
    }
});

void run(async () => {
    try {
        await openCollection();
    } catch (error) {
        showEmpty("Collection unavailable", "Reload this page to try again.");
        pwa.notifyBootFailure();
        throw error;
    }
    ready = true;
    window.addEventListener("hashchange", route);
    window.addEventListener("beforeunload", (event) => {
        if (activeEditor?.isDirty()) {
            event.preventDefault();
            event.returnValue = "";
        }
    });
    route();
    try {
        await refreshDecks();
        await nextCard();
    } catch (error) {
        showEmpty("Study card unavailable", "You can still add or edit notes and manage note types.");
        throw error;
    }
});
