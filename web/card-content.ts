import { compareAnswer, extractAvTags, extractClozeForTyping, getNote, getNotetype } from "../.build/generated/backend";
import type { RenderedTemplateNode } from "../.build/generated/anki/card_rendering_pb";
import { readMedia } from "../.build/generated/post";
import { readOnly } from "./study-ui";

const svgFragmentElements = new Set(["use", "linearGradient", "radialGradient", "pattern", "textPath", "mpath", "filter"]);
const mimeTypes: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    svg: "image/svg+xml", webp: "image/webp", avif: "image/avif",
    mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
    mp4: "video/mp4", webm: "video/webm",
};
const typeMarker = /\[\[type:([^\]]+)\]\]/g;

export function renderNodes(nodes: RenderedTemplateNode[]): string {
    return nodes.map(({ value }) => value.case === "text" ? value.value
        : value.case === "replacement" ? value.value.currentText : "").join("");
}

export interface TypedAnswer {
    expected: string;
    combining: boolean;
    font?: string;
    size?: number;
}

export async function prepareTyping(question: string, noteId: bigint, cardOrdinal: number): Promise<{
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

export async function insertComparison(answer: string, typed: TypedAnswer | undefined, provided: string): Promise<string> {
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

function convertHints(content: DocumentFragment): void {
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

function disableNavigation(content: DocumentFragment): void {
    for (const node of content.querySelectorAll("iframe, frame, object, embed, script, link, meta, base, animate, set")) {
        node.remove();
    }
    for (const node of content.querySelectorAll("*")) {
        for (const attr of Array.from(node.attributes)) {
            if (attr.localName === "href" && node.namespaceURI === "http://www.w3.org/2000/svg"
                && svgFragmentElements.has(node.localName) && /^#[^\s]+$/.test(attr.value)) continue;
            if (attr.localName.startsWith("on")
                || ["href", "action", "formaction", "ping", "autofocus", "autoplay"].includes(attr.localName)) {
                node.removeAttributeNode(attr);
            }
        }
        if (node.localName === "template") disableNavigation((node as HTMLTemplateElement).content);
    }
}

export async function frameSource(text: string, css: string, ordinal: number, questionSide: boolean): Promise<string> {
    const side = await extractAvTags({ text, questionSide }, readOnly);
    const template = document.createElement("template");
    template.innerHTML = side.text;
    convertHints(template.content);
    disableNavigation(template.content);
    const mediaAttributes = template.content.querySelectorAll("[src], [poster], [srcset]");
    const urls = new Map<string, Promise<string | undefined>>();
    function resolve(name: string): Promise<string | undefined> {
        const cached = urls.get(name);
        if (cached) return cached;
        const url = mediaUrl(name);
        urls.set(name, url);
        return url;
    }
    const [localAudio] = await Promise.all([
        Promise.all(side.avTags.map(({ value }) => value.case === "soundOrVideo" ? resolve(value.value) : undefined)),
        Promise.all(Array.from(mediaAttributes, async (node) => {
            node.removeAttribute("srcset");
            for (const attr of ["src", "poster"]) {
                const value = node.getAttribute(attr);
                if (value === null) continue;
                const url = await resolve(value);
                if (url) node.setAttribute(attr, url);
                else node.removeAttribute(attr);
            }
        })),
    ]);
    const doc = template.content.ownerDocument;
    const marker = new RegExp(`\\[anki:play:${questionSide ? "q" : "a"}:(\\d+)\\]`, "g");
    const walker = doc.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const node of texts) {
        if (node.parentElement?.closest("style, textarea, select")) continue;
        const matches = Array.from(node.data.matchAll(marker));
        if (!matches.length) continue;
        const replacement = doc.createDocumentFragment();
        let offset = 0;
        for (const match of matches) {
            replacement.append(node.data.slice(offset, match.index));
            offset = match.index + match[0].length;
            const index = Number(match[1]);
            const url = localAudio[index];
            if (!url || !/^data:(audio|video)\//.test(url)) continue;
            const player = doc.createElement(url.startsWith("data:video/") ? "video" : "audio");
            player.src = url;
            player.controls = true;
            player.preload = "metadata";
            const AV = side.avTags[index]?.value;
            if (AV?.case === "soundOrVideo") player.setAttribute("aria-label", AV.value);
            replacement.append(player);
        }
        replacement.append(node.data.slice(offset));
        node.replaceWith(replacement);
    }
    const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'; form-action 'none'";
    const safeCss = css.replace(/<\/style/gi, "<\\/style");
    const styles = "html{font-family:system-ui,sans-serif}body{margin:18px}img,video,audio{max-width:100%}"
        + "summary{cursor:pointer}.typed-comparison{margin-block:1em}.typeGood{background:#b7ebc9;color:#133f2c}"
        + ".typeBad{background:#ffc9cd;color:#721f25}.typeMissed{background:#eee;color:#303947}";
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${styles}${safeCss}</style></head><body class="card card${ordinal + 1}"><div id="qa">${template.innerHTML}</div></body></html>`;
}
