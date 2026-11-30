import katex, { type KatexOptions } from "katex";
import "katex/contrib/mhchem";

import { compareAnswer, extractAvTags, extractClozeForTyping, extractLatex, getNote, getNotetype } from "../.build/generated/backend";
import type { AVTag, RenderCardResponse, RenderedTemplateNode, TTSTag } from "../.build/generated/anki/card_rendering_pb";
import { createMathJaxRenderer } from "./mathjax";
import { createMediaResolver } from "./media";
import { IO_CARD_EXTRA_CSS, enhanceImageOcclusionCard } from "./io-review";
import { runTemplateScripts } from "./template-scripts";
import { readOnly } from "./study-ui";

type ResolveMedia = ReturnType<typeof createMediaResolver>;
export type Playback = { url: string; type: string; name: string } | { speech: TTSTag };
const svgFragmentElements = new Set(["use", "linearGradient", "radialGradient", "pattern", "textPath", "mpath", "filter"]);
const mathIgnoredTags = new Set(["script", "noscript", "style", "textarea", "pre", "code", "option"]);
const typeMarker = /\[\[type:([^\]]+)\]\]/g;

function renderNodes(nodes: RenderedTemplateNode[], frontSide = ""): string {
    return nodes.map(({ value }) => value.case === "text" ? value.value
        : value.case === "replacement" ? value.value.fieldName === "FrontSide" ? frontSide : value.value.currentText : "").join("");
}

interface TypedAnswer {
    expected: string;
    combining: boolean;
    font?: string;
    size?: number;
}

async function prepareTyping(question: string, noteId: bigint, cardOrdinal: number): Promise<{
    question: string; typed?: TypedAnswer;
}> {
    const first = Array.from(question.matchAll(typeMarker))[0];
    if (!first) return { question };
    const marker = first[1];
    const cloze = marker.startsWith("cloze:");
    const combining = !marker.startsWith("nc:");
    const name = cloze || !combining ? marker.slice(marker.indexOf(":") + 1) : marker;
    const note = await getNote({ nid: noteId }, readOnly);
    const type = await getNotetype({ ntid: note.notetypeId }, readOnly);
    const index = type.fields.findIndex((field) => field.name === name);
    const field = type.fields[index];
    let expected = field ? note.fields[index] ?? "" : "";
    if (cloze && expected) {
        const result = await extractClozeForTyping({ text: expected, ordinal: cardOrdinal + 1 }, readOnly);
        expected = result.val;
    }
    return {
        question: question.replace(typeMarker, !field || (!expected && cloze) ? "Typed answer field is unavailable." : ""),
        typed: expected ? { expected, combining, font: field.config?.fontName, size: field.config?.fontSize } : undefined,
    };
}

async function insertComparison(answer: string, typed: TypedAnswer | undefined, provided: string): Promise<string> {
    if (!typed) return answer.replace(typeMarker, "");
    const { val } = await compareAnswer({ expected: typed.expected, provided, combining: typed.combining }, readOnly);
    const template = document.createElement("template");
    template.innerHTML = val;
    const comparison = template.content.ownerDocument.createElement("div");
    comparison.className = "typed-comparison";
    comparison.setAttribute("aria-label", "Typed answer comparison");
    if (typed.font) comparison.style.fontFamily = typed.font;
    if (typed.size) comparison.style.fontSize = `${typed.size}px`;
    comparison.append(template.content);
    const html = comparison.outerHTML;
    const separator = /<hr\b[^>]*\bid=(?:"answer"|'answer'|answer)(?=\s|\/?>)[^>]*>/i.exec(answer);
    if (separator) {
        const end = separator.index + separator[0].length;
        const body = answer.slice(end);
        if (Array.from(body.matchAll(typeMarker)).length) {
            return answer.slice(0, end).replace(typeMarker, "") + body.replace(typeMarker, () => html);
        }
    }
    if (Array.from(answer.matchAll(typeMarker)).length) return answer.replace(typeMarker, () => html);
    return answer + html;
}

function convertHints(content: HTMLElement): void {
    for (const link of content.querySelectorAll("a.hint[onclick]")) {
        const targetId = /getElementById\('(hint[0-9a-f]{16})'\)/.exec(link.getAttribute("onclick") ?? "")?.[1];
        const target = targetId && content.querySelector(`div.hint[id="${targetId}"]`);
        if (!target) continue;
        const details = content.ownerDocument.createElement("details");
        const summary = content.ownerDocument.createElement("summary");
        summary.textContent = link.textContent;
        details.className = "hint";
        details.append(summary, ...target.childNodes);
        target.remove();
        link.replaceWith(details);
    }
}

function disableNavigation(content: ParentNode): void {
    for (const node of content.querySelectorAll("iframe, frame, object, embed, script, link, meta, base, animate, set")) {
        node.remove();
    }
    for (const node of content.querySelectorAll("*")) {
        for (const attr of Array.from(node.attributes)) {
            if (attr.localName === "href" && node.namespaceURI === "http://www.w3.org/2000/svg"
                && svgFragmentElements.has(node.localName) && /^#[^\s]+$/.test(attr.value)) continue;
            if (attr.localName.startsWith("on")
                || ["href", "action", "formaction", "ping", "autofocus", "autoplay", "data-anki-player"].includes(attr.localName)) {
                node.removeAttributeNode(attr);
            }
        }
        if (node instanceof HTMLTemplateElement) disableNavigation(node.content);
    }
}

async function resolveMediaAttributes(content: ParentNode, resolveMedia: ResolveMedia): Promise<void> {
    await Promise.all(Array.from(content.querySelectorAll("[src], [poster], [srcset]"), async (node) => {
        node.removeAttribute("srcset");
        for (const attr of ["src", "poster"]) {
            const value = node.getAttribute(attr);
            if (value === null) continue;
            const media = await resolveMedia(value);
            if (media) node.setAttribute(attr, media.url);
            else node.removeAttribute(attr);
        }
    }));
}

async function resolvePlayback(tags: AVTag[], resolveMedia: ResolveMedia): Promise<(Playback | undefined)[]> {
    return Promise.all(tags.map(async ({ value }) => {
        if (value.case === "tts") return { speech: value.value };
        if (value.case !== "soundOrVideo") return;
        const source = await resolveMedia(value.value);
        if (source && /^(audio|video)\//.test(source.type)) return { ...source, name: value.value };
    }));
}

function insertAvPlayers(
    content: HTMLElement, question: (Playback | undefined)[], answer: (Playback | undefined)[], hideButtons: boolean,
): void {
    const marker = /\[anki:play:([qa]):(\d+)\]/g;
    const doc = content.ownerDocument;

    function createPlayer(side: string, index: string): HTMLMediaElement | undefined {
        const source = (side === "q" ? question : answer)[Number(index)];
        if (!source || "speech" in source) return;
        const player = doc.createElement(source.type.startsWith("video/") ? "video" : "audio");
        player.src = source.url;
        player.controls = true;
        player.preload = "metadata";
        player.setAttribute("aria-label", source.name);
        player.dataset.ankiPlayer = side + ":" + index;
        return player;
    }

    const walker = doc.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
        if (node.parentElement?.closest("style, textarea, select")) continue;
        const matches = Array.from(node.data.matchAll(marker));
        if (!matches.length) continue;
        const replacement = doc.createDocumentFragment();
        const canPlaceInline = !hideButtons && supportsInlinePlayer(node);
        let offset = 0;
        for (const { 0: token, 1: side, 2: index, index: start } of matches) {
            replacement.append(node.data.slice(offset, start));
            offset = start + token.length;
            if (hideButtons) continue;
            const player = createPlayer(side, index);
            if (!player) continue;
            if (canPlaceInline) replacement.append(player);
            else node.parentElement?.closest("details.hint")?.append(player);
        }
        replacement.append(node.data.slice(offset));
        node.replaceWith(replacement);
    }
}

function supportsInlinePlayer(node: Text): boolean {
    for (let element = node.parentElement; element; element = element.parentElement) {
        if (element.matches("[hidden], noscript, audio, video")) return false;
        if (element instanceof HTMLElement && (element.style.display === "none"
            || ["hidden", "collapse"].includes(element.style.visibility))) return false;
    }
    return true;
}

function renderCardMath(content: HTMLElement): void {
    const doc = content.ownerDocument;
    let macros: NonNullable<KatexOptions["macros"]> = Object.create(null);

    function renderRun(nodes: (Text | HTMLBRElement)[]): void {
        let text = "";
        const breaks: { node: HTMLBRElement; offset: number }[] = [];
        for (const node of nodes) {
            if (node instanceof Text) {
                text += node.data;
            } else {
                breaks.push({ node, offset: text.length });
                text += "\n";
            }
        }
        if (!text.includes("\\(") && !text.includes("\\[")) return;

        const result = doc.createDocumentFragment();
        let offset = 0;
        let nextBreak = 0;
        let open: { start: number; display: boolean; braces: number } | undefined;

        function appendPlain(end: number): void {
            while (nextBreak < breaks.length && breaks[nextBreak].offset < end) {
                const entry = breaks[nextBreak++];
                if (entry.offset >= offset) {
                    result.append(text.slice(offset, entry.offset), entry.node.cloneNode());
                    offset = entry.offset + 1;
                }
            }
            result.append(text.slice(offset, end));
        }

        for (const { 0: token, index } of text.matchAll(/\\[()[\]{}\\]|[{}]/g)) {
            if (token === "\\(" || token === "\\[") {
                open = { start: index, display: token === "\\[", braces: 0 };
            } else if (open && (token === "{" || token === "}")) {
                open.braces += token === "{" ? 1 : -1;
            } else if (open && open.braces <= 0 && token === (open.display ? "\\]" : "\\)")) {
                const formula = text.slice(open.start + 2, index);
                const span = doc.createElement("span");
                const attempt = Object.assign(Object.create(null), macros);
                let rendered = false;
                try {
                    katex.render(formula, span, {
                        output: "mathml", trust: false, maxExpand: 1000, throwOnError: true,
                        displayMode: open.display, globalGroup: true, macros: attempt,
                    });
                    macros = attempt;
                    rendered = true;
                } catch (error) {
                    if (!(error instanceof katex.ParseError)) throw error;
                    const output = createMathJaxRenderer()(formula, open.display);
                    if (output) {
                        span.className = "mathjax";
                        span.innerHTML = output;
                        rendered = true;
                    }
                }
                if (rendered) {
                    appendPlain(open.start);
                    result.append(span);
                    offset = index + token.length;
                }
                open = undefined;
            }
        }
        if (!offset) return;
        appendPlain(text.length);
        nodes[0].before(result);
        for (const node of nodes) node.remove();
    }

    function visit(parent: Element): void {
        let run: (Text | HTMLBRElement)[] = [];
        for (const node of Array.from(parent.childNodes)) {
            if (node instanceof Text || node instanceof HTMLBRElement) {
                run.push(node);
            } else {
                renderRun(run);
                run = [];
                if (node instanceof Element && !mathIgnoredTags.has(node.localName)) visit(node);
            }
        }
        renderRun(run);
    }
    visit(content);
}

async function frameSource(
    text: string, { css, latexSvg }: RenderCardResponse, ordinal: number, resolveMedia: ResolveMedia,
    question: (Playback | undefined)[], answer: (Playback | undefined)[], hideButtons: boolean,
    comparison?: { typed?: TypedAnswer; provided: string },
): Promise<string> {
    const latex = await extractLatex({ text, svg: latexSvg }, readOnly);
    const template = document.createElement("template");
    const content = template.content.ownerDocument.createElement("div");
    content.id = "qa";
    template.content.append(content);
    content.innerHTML = latex.text;
    const scripts = Array.from(content.querySelectorAll("script:not([src])"))
        .filter((script) => ["", "text/javascript", "application/javascript"].includes(script.type.toLowerCase()))
        .map((script) => script.textContent ?? "");
    convertHints(content);
    disableNavigation(content);
    await runTemplateScripts(content, scripts);
    await resolveMediaAttributes(content, resolveMedia);
    insertAvPlayers(content, question, answer, hideButtons);
    renderCardMath(content);
    const isIo = await enhanceImageOcclusionCard(content, css);
    if (comparison) content.innerHTML = await insertComparison(content.innerHTML, comparison.typed, comparison.provided);

    const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'; form-action 'none'";
    const safeCss = css.replace(/<\/style/gi, "<\\/style");
    const styles = "html{font-family:system-ui,sans-serif}body{margin:18px}img,video,audio{max-width:100%}"
        + "summary{cursor:pointer}.typed-comparison{margin-block:1em}.typeGood{background:#b7ebc9;color:#133f2c}"
        + ".typeBad{background:#ffc9cd;color:#721f25}.typeMissed{background:#eee;color:#303947}";
    const extraCss = isIo ? IO_CARD_EXTRA_CSS : "";
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${styles}${safeCss}${extraCss}</style></head><body class="card card${ordinal + 1}">${template.innerHTML}</body></html>`;
}

async function prepareSides(card: RenderCardResponse, question: string, resolveMedia: ResolveMedia, includeAnswer = true) {
    const front = await extractAvTags({ text: question, questionSide: true }, readOnly);
    const back = includeAnswer
        ? await extractAvTags({ text: renderNodes(card.answerNodes, front.text), questionSide: false }, readOnly)
        : undefined;
    const [questionAudio, answerAudio] = await Promise.all([
        resolvePlayback(front.avTags, resolveMedia),
        back ? resolvePlayback(back.avTags, resolveMedia) : [],
    ]);
    return { front: front.text, back: back?.text ?? "", questionAudio, answerAudio };
}

export async function renderCardContent(card: RenderCardResponse, ordinal: number, noteId: bigint, hideButtons: boolean) {
    const resolveMedia = createMediaResolver();
    const { question, typed } = await prepareTyping(renderNodes(card.questionNodes), noteId, ordinal);
    const { front, back, questionAudio, answerAudio } = await prepareSides(card, question, resolveMedia);
    return {
        question: await frameSource(front, card, ordinal, resolveMedia, questionAudio, [], hideButtons),
        requiresTyping: !!typed,
        questionAudio, answerAudio,
        renderAnswer(provided: string): Promise<string> {
            return frameSource(back, card, ordinal, resolveMedia, questionAudio, answerAudio, hideButtons, { typed, provided });
        },
    };
}

export async function renderCardSide(card: RenderCardResponse, ordinal: number, questionSide: boolean): Promise<string> {
    const resolveMedia = createMediaResolver();
    const { front, back, questionAudio, answerAudio } = await prepareSides(card, renderNodes(card.questionNodes), resolveMedia, !questionSide);
    return frameSource(questionSide ? front : back, card, ordinal, resolveMedia, questionAudio, answerAudio, false);
}
