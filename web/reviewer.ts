import {
    answerCard, buryOrSuspendCards, congratsInfo, describeNextStates, getConfigBool, getDeck, getDeckConfig,
    getQueuedCards, renderExistingCard, setFlag,
} from "../.build/generated/backend";
import type { Card } from "../.build/generated/anki/cards_pb";
import { ConfigKey_Bool } from "../.build/generated/anki/config_pb";
import {
    BuryOrSuspendCardsRequest_Mode, CardAnswer_Rating, type CongratsInfoResponse, type SchedulingStates,
} from "../.build/generated/anki/scheduler_pb";
import { renderCardContent, type Playback } from "./card-content";
import { createReviewerAudio } from "./reviewer-audio";
import { routeHref } from "./shell";
import { action, byId, element, readOnly, type StudyActions } from "./study-ui";
import { uiText } from "./ui-i18n";

interface ReviewerOptions extends StudyActions {
    finished: (info: CongratsInfoResponse) => void;
    counts: (newCount: number, learning: number, review: number) => void;
    showIntervals: () => boolean;
    changed: (notice: string) => Promise<void>;
    updateUndo: () => Promise<void>;
    undo: () => void;
    back: () => void;
    onKeydown: (event: KeyboardEvent) => void;
}

const flagNames = () => [
    uiText("No flag", "フラグなし"), uiText("Red", "赤"), uiText("Orange", "橙"), uiText("Green", "緑"),
    uiText("Blue", "青"), uiText("Pink", "ピンク"), uiText("Turquoise", "ターコイズ"), uiText("Purple", "紫"),
];
const reviews = [
    { name: () => uiText("Again", "もう一度"), state: "again", rating: CardAnswer_Rating.AGAIN },
    { name: () => uiText("Hard", "難しい"), state: "hard", rating: CardAnswer_Rating.HARD },
    { name: () => uiText("Good", "良い"), state: "good", rating: CardAnswer_Rating.GOOD },
    { name: () => uiText("Easy", "簡単"), state: "easy", rating: CardAnswer_Rating.EASY },
] as const;

interface ActiveCard {
    card: Card;
    states: SchedulingStates;
    renderAnswer: (provided: string) => Promise<string>;
    startedAt: number;
    questionAudio: (Playback | undefined)[];
    answerAudio: (Playback | undefined)[];
    autoplay: boolean;
    replayQuestion: boolean;
}

function hiddenByDetails(player: HTMLMediaElement): boolean {
    const closedDetails = "details:not([open])";
    for (let details = player.closest(closedDetails); details;
        details = details.parentElement?.closest(closedDetails) ?? null) {
        if (!details.querySelector(":scope > summary")?.contains(player)) return true;
    }
    return false;
}

export function createReviewer({ run, commit, blocked, finished, counts, showIntervals, changed, updateUndo, undo, back, onKeydown }: ReviewerOptions) {
    const reviewer = byId("reviewer");
    let frame = byId<HTMLIFrameElement>("card-content");
    const reveal = byId<HTMLButtonElement>("reveal");
    const editNote = byId<HTMLAnchorElement>("edit-note");
    const editIo = byId<HTMLAnchorElement>("edit-io");
    const cardInfo = byId<HTMLAnchorElement>("card-info");
    const ratings = byId("ratings");
    const typedLabel = byId("typed-label");
    const typed = byId<HTMLInputElement>("typed-answer");
    const tools = byId("review-tools");
    const shortcutHelp = byId("review-shortcuts");
    const undoButton = byId<HTMLButtonElement>("undo");
    let active: ActiveCard | undefined;
    let answerShown = false;
    let replayButton: HTMLButtonElement;
    let flagMenu: HTMLSelectElement;
    const audio = createReviewerAudio();

    async function showFrame(source: string): Promise<void> {
        const replacement = frame.cloneNode(false) as HTMLIFrameElement;
        replacement.removeAttribute("id");
        replacement.removeAttribute("title");
        replacement.hidden = true;
        replacement.srcdoc = source;
        try {
            await new Promise<void>((resolve, reject) => {
                replacement.addEventListener("load", () => {
                    if (replacement.contentDocument?.URL === "about:srcdoc") resolve();
                    else reject(new Error("The study card could not be loaded."));
                }, { once: true });
                frame.before(replacement);
            });
            const doc = replacement.contentDocument!;
            // Use the review surface as the canvas for both sides of the card.
            const pageStyle = doc.createElement("style");
            pageStyle.textContent = `
                html, body.card {
                    background: transparent !important;
                    border: 0 !important;
                    box-shadow: none !important;
                    color-scheme: light;
                }
                /* The imported chemistry template wraps its content in a decorative panel. */
                main.panel:has(> .unit + .prompt) {
                    background: transparent !important;
                    border: 0 !important;
                    border-radius: 0 !important;
                    box-shadow: none !important;
                    padding: 0;
                }
                hr#answer { visibility: hidden; }
            `;
            doc.head.append(pageStyle);
            doc.addEventListener("keydown", onKeydown);
            stopReplay();
            replacement.title = frame.title;
            frame.remove();
            frame = replacement;
            frame.id = "card-content";
            frame.hidden = false;
        } catch (error) {
            replacement.remove();
            throw error;
        }
    }

    function activateFrame(): void {
        if (!active) return;
        if (frame.contentDocument?.querySelector("svg#image-occlusion-svg")) {
            editIo.href = routeHref({ page: "image-occlusion", noteId: active.card.noteId });
            editIo.hidden = false;
        }
        replayButton.hidden = !playlist(true, true).length;
        if (active.autoplay && !reviewer.closest("[hidden]")) audio.play(playlist(false));
    }

    function players(): HTMLMediaElement[] {
        return Array.from(frame.contentDocument?.querySelectorAll<HTMLMediaElement>("audio[src], video[src], audio:has(source[src]), video:has(source[src])") ?? []);
    }

    function stopReplay(): void {
        audio.stop();
        for (const player of players()) player.pause();
    }

    function playlist(replaying: boolean, includeClosed = false): (Playback | { player: HTMLMediaElement })[] {
        if (!active) return [];
        const framePlayers = players();
        const result: (Playback | { player: HTMLMediaElement })[] = [];
        function add(entries: (Playback | undefined)[], side: string): void {
            for (const [index, entry] of entries.entries()) {
                if (!entry) continue;
                const player = framePlayers.find((element) => element.dataset.ankiPlayer === side + ":" + index
                    && element.closest("details"));
                if (!player) result.push(entry);
                else if (includeClosed || !hiddenByDetails(player)) result.push({ player });
            }
        }
        if (!answerShown || (replaying && active.replayQuestion)) add(active.questionAudio, "q");
        if (answerShown) add(active.answerAudio, "a");
        if (replaying) {
            for (const player of framePlayers) {
                if (!player.dataset.ankiPlayer && (includeClosed || !hiddenByDetails(player))) result.push({ player });
            }
        }
        return result;
    }

    function replay(): void {
        if (!active || blocked()) return;
        stopReplay();
        audio.play(playlist(true));
    }

    function clear(): void {
        active = undefined;
        answerShown = false;
        stopReplay();
        reviewer.hidden = true;
        if (frame.hasAttribute("srcdoc")) {
            // Clear with a fresh frame so the blank document does not enter browser history.
            const blank = frame.cloneNode(false) as HTMLIFrameElement;
            blank.removeAttribute("srcdoc");
            frame.replaceWith(blank);
            frame = blank;
        }
        resetControls();
    }

    function resetControls(): void {
        reveal.hidden = true;
        editNote.hidden = true;
        editIo.hidden = true;
        cardInfo.hidden = true;
        typedLabel.hidden = true;
        typed.value = "";
        ratings.hidden = true;
        ratings.replaceChildren();
        tools.replaceChildren();
    }

    async function next(): Promise<void> {
        stopReplay();
        try {
            const queued = await getQueuedCards({ fetchLimit: 1 }, readOnly);
            const item = queued.cards[0];
            if (!item?.card || !item.states) {
                finished(await congratsInfo({}, readOnly));
                return;
            }
            const card = item.card;
            const [rendered, deck, hideButtons] = await Promise.all([
                renderExistingCard({ cardId: card.id, partialRender: true }, readOnly),
                getDeck({ did: card.originalDeckId || card.deckId }, readOnly),
                getConfigBool({ key: ConfigKey_Bool.HIDE_AUDIO_PLAY_BUTTONS }, readOnly),
            ]);
            const config = deck.kind.case === "normal"
                ? (await getDeckConfig({ dcid: deck.kind.value.configId }, readOnly)).config : undefined;
            const { question, requiresTyping, renderAnswer, questionAudio, answerAudio } =
                await renderCardContent(rendered, card.templateIdx, card.noteId, hideButtons.val);
            await showFrame(question);
            resetControls();
            answerShown = false;
            reviewer.hidden = false;
            counts(queued.newCount, queued.learningCount, queued.reviewCount);
            tools.append(action(uiText("Back to overview", "概要へ戻る"), back));
            active = { card, states: item.states, renderAnswer, questionAudio, answerAudio, startedAt: performance.now(),
                autoplay: !config?.disableAutoplay, replayQuestion: !config?.skipQuestionWhenReplayingAnswer };
            showTools(card.flags & 7);
            reveal.hidden = false;
            editNote.href = routeHref({ page: "add-note", noteId: card.noteId });
            editNote.hidden = false;
            cardInfo.href = routeHref({ page: "card-info", id: card.id });
            cardInfo.hidden = false;
            typedLabel.hidden = !requiresTyping;
            activateFrame();
            if (requiresTyping && !reviewer.closest("[hidden]")) typed.focus();
        } catch (error) {
            clear();
            throw error;
        }
    }

    async function revealAnswer(): Promise<void> {
        if (!active || answerShown) return;
        const { card, states, renderAnswer, startedAt } = active;
        const [intervals, source] = await Promise.all([
            showIntervals() ? describeNextStates(states, readOnly) : undefined, renderAnswer(typed.value),
        ]);
        await showFrame(source);
        answerShown = true;
        reveal.hidden = true;
        typedLabel.hidden = true;
        ratings.replaceChildren();
        for (const [index, { name, state, rating }] of reviews.entries()) {
            const label = name();
            const button = action(label, () => void run(() => commit(() => answerCard({
                cardId: card.id,
                currentState: states.current,
                newState: states[state],
                rating,
                answeredAtMillis: BigInt(Date.now()),
                millisecondsTaken: Math.min(0xffff_ffff, Math.floor(performance.now() - startedAt)),
            }, readOnly), async () => changed(uiText(`Answer saved · ${label}`, `回答を保存しました · ${label}`)), button)), "rating");
            const shortcut = String(index + 1);
            button.setAttribute("aria-keyshortcuts", shortcut);
            const keyHint = element("kbd", shortcut);
            keyHint.setAttribute("aria-hidden", "true");
            button.append(" ", keyHint);
            if (intervals) button.append(element("small", intervals.vals[index] ?? ""));
            ratings.append(button);
        }
        ratings.hidden = false;
        activateFrame();
        ratings.focus();
    }

    function mark(actionName: "Bury" | "Suspend", scope: "card" | "note", button?: HTMLButtonElement): void {
        if (!active) return;
        const { id, noteId } = active.card;
        void run(() => commit(() => buryOrSuspendCards({
            cardIds: scope === "card" ? [id] : [],
            noteIds: scope === "note" ? [noteId] : [],
            mode: actionName === "Bury" ? BuryOrSuspendCardsRequest_Mode.BURY_USER : BuryOrSuspendCardsRequest_Mode.SUSPEND,
        }, readOnly), async () => changed(uiText(`${scope === "card" ? "Card" : "Note"} ${actionName === "Bury" ? "buried" : "suspended"}`, `${scope === "card" ? "カード" : "ノート"}を${actionName === "Bury" ? "延期" : "休止"}しました`)), button));
    }

    function flag(index: number): void {
        if (!active || blocked()) return;
        const card = active.card;
        void run(() => commit(() => setFlag({ cardIds: [card.id], flag: index }, readOnly), async () => {
            card.flags = (card.flags & ~7) | index;
            flagMenu.value = String(index);
            byId("notice").textContent = index ? uiText(`${flagNames()[index]} flag set`, `${flagNames()[index]}フラグを設定しました`) : uiText("Flag cleared", "フラグを解除しました");
            await updateUndo();
        }));
    }

    function showTools(flagIndex: number): void {
        replayButton = action(uiText("Replay audio", "音声を再生"), replay);
        replayButton.setAttribute("aria-keyshortcuts", "R");
        replayButton.hidden = true;
        flagMenu = element("select");
        for (const [i, label] of flagNames().entries()) {
            const option = element("option", label);
            option.value = String(i);
            flagMenu.append(option);
        }
        flagMenu.value = String(flagIndex);
        flagMenu.onchange = () => flag(Number(flagMenu.value));
        const flagLabel = element("label", uiText("Flag", "フラグ"));
        flagLabel.className = "flag-control";
        flagLabel.append(flagMenu);
        const more = element("details");
        more.className = "review-menu";
        more.append(element("summary", uiText("Bury or suspend", "延期または休止")));
        const menu = element("div");
        for (const operation of ["Bury", "Suspend"] as const) {
            for (const scope of ["card", "note"] as const) {
                const button = action(uiText(`${operation} ${scope}`, `${operation === "Bury" ? "延期" : "休止"} · ${scope === "card" ? "カード" : "ノート"}`), () => mark(operation, scope, button));
                menu.append(button);
            }
        }
        more.append(menu);
        tools.append(replayButton, flagLabel, more);
        shortcutHelp.textContent = uiText("Space / Enter: reveal or rate Good · 1–4: rate · Z: undo · R: replay"
            + " · − / =: bury card / note · @ / !: suspend card / note · Ctrl+1–7: flag",
            "Space / Enter: 答えの表示または「良い」 · 1–4: 評価 · Z: 取り消し · R: 音声再生"
            + " · − / =: カード／ノートを延期 · @ / !: カード／ノートを休止 · Ctrl+1–7: フラグ");
    }

    function shortcuts(event: KeyboardEvent): void {
        if (blocked()) return;
        const target = event.target as Element | null;
        const editing = target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
        const key = event.key.toLowerCase();
        const control = event.ctrlKey || event.metaKey;
        const flagCode = /^Digit([1-7])$/.exec(event.code)?.[1];
        let invoke: (() => void) | undefined;
        if (key === "z" && !event.shiftKey && !editing && !undoButton.hidden) invoke = undo;
        else if (!active) return;
        else if (key === "enter" && target === typed && !control) invoke = () => reveal.click();
        else if (editing) return;
        else if (control && !event.shiftKey && /^[1-7]$/.test(flagCode ?? key)) {
            const index = Number(flagCode ?? key);
            invoke = () => { if (active) flag((active.card.flags & 7) === index ? 0 : index); };
        } else if (!control) {
            if ((key === " " || key === "enter") && !event.shiftKey
                && !target?.closest?.("button, a, summary, audio, video, [role='button']")) {
                invoke = () => answerShown ? (ratings.children[2] as HTMLButtonElement).click() : reveal.click();
            } else if (answerShown && /^[1-4]$/.test(key)) invoke = () => (ratings.children[Number(key) - 1] as HTMLButtonElement).click();
            else if (key === "-") invoke = () => mark("Bury", "card");
            else if (key === "=") invoke = () => mark("Bury", "note");
            else if (key === "@") invoke = () => mark("Suspend", "card");
            else if (key === "!") invoke = () => mark("Suspend", "note");
            else if (key === "r" && !event.shiftKey && !replayButton.hidden) invoke = replay;
        }
        if (invoke) {
            event.preventDefault();
            invoke();
        }
    }

    reveal.onclick = () => void run(revealAnswer);
    return { next, clear, shortcuts, stopReplay };
}
