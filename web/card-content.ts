import katex, { type KatexOptions } from "katex";
import "katex/contrib/mhchem";

import { extractAvTags, extractLatex } from "../.build/generated/backend";
import type { AVTag, RenderCardResponse, RenderedTemplateNode, TTSTag } from "../.build/generated/anki/card_rendering_pb";
import { createMathJaxRenderer } from "./mathjax";
import { createMediaResolver } from "./media";
import { IO_CARD_EXTRA_CSS, enhanceImageOcclusionCard } from "./io-review";
import { runTemplateScripts } from "./template-scripts";

type ResolveMedia = ReturnType<typeof createMediaResolver>;
export type Playback = { url: string; type: string; name: string } | { speech: TTSTag };
const readOnly = { persist: false };
const svgFragmentElements = new Set(["use", "linearGradient", "radialGradient", "pattern", "textPath", "mpath", "filter"]);
const mathIgnoredTags = new Set(["script", "noscript", "style", "textarea", "pre", "code", "option"]);

function renderNodes(nodes: RenderedTemplateNode[], frontSide = ""): string {
    return nodes.map(({ value }) => value.case === "text" ? value.value
        : value.case === "replacement" ? value.value.fieldName === "FrontSide" ? frontSide : value.value.currentText : "").join("");
}

function disableNavigation(content: ParentNode): void {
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

    function createPlayer(source: Playback | undefined): HTMLMediaElement | undefined {
        if (!source || "speech" in source) return;
        const player = doc.createElement(source.type.startsWith("video/") ? "video" : "audio");
        player.src = source.url;
        player.controls = true;
        player.preload = "metadata";
        player.setAttribute("aria-label", source.name);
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
            if (!canPlaceInline) continue;
            const player = createPlayer((side === "q" ? question : answer)[Number(index)]);
            if (player) replacement.append(player);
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
    disableNavigation(content);
    await runTemplateScripts(content, scripts);
    await resolveMediaAttributes(content, resolveMedia);
    insertAvPlayers(content, question, answer, hideButtons);
    renderCardMath(content);
    const isIo = await enhanceImageOcclusionCard(content, css);

    const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'; form-action 'none'";
    const safeCss = css.replace(/<\/style/gi, "<\\/style");
    const extraCss = isIo ? IO_CARD_EXTRA_CSS : "";
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html{font-family:system-ui,sans-serif}body{margin:18px}img,video,audio{max-width:100%}${safeCss}${extraCss}</style></head><body class="card card${ordinal + 1}">${template.innerHTML}</body></html>`;
}

async function prepareSides(card: RenderCardResponse, resolveMedia: ResolveMedia, includeAnswer = true) {
    const front = await extractAvTags({ text: renderNodes(card.questionNodes), questionSide: true }, readOnly);
    const back = includeAnswer
        ? await extractAvTags({ text: renderNodes(card.answerNodes, front.text), questionSide: false }, readOnly)
        : undefined;
    const [questionAudio, answerAudio] = await Promise.all([
        resolvePlayback(front.avTags, resolveMedia),
        back ? resolvePlayback(back.avTags, resolveMedia) : [],
    ]);
    return { front: front.text, back: back?.text ?? "", questionAudio, answerAudio };
}

export async function renderCardContent(card: RenderCardResponse, ordinal: number, hideButtons: boolean) {
    const resolveMedia = createMediaResolver();
    const { front, back, questionAudio, answerAudio } = await prepareSides(card, resolveMedia);
    const [question, answer] = await Promise.all([
        frameSource(front, card, ordinal, resolveMedia, questionAudio, [], hideButtons),
        frameSource(back, card, ordinal, resolveMedia, questionAudio, answerAudio, hideButtons),
    ]);
    const defined = (entry: Playback | undefined): entry is Playback => entry !== undefined;
    return { question, answer, questionAudio: questionAudio.filter(defined), answerAudio: answerAudio.filter(defined) };
}

export async function renderCardSide(card: RenderCardResponse, ordinal: number, questionSide: boolean): Promise<string> {
    const resolveMedia = createMediaResolver();
    const { front, back, questionAudio, answerAudio } = await prepareSides(card, resolveMedia, !questionSide);
    return frameSource(questionSide ? front : back, card, ordinal, resolveMedia, questionAudio, answerAudio, false);
}
