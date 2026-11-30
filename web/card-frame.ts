import { extractAvTags } from "@generated/backend";
import type { RenderedTemplateNode } from "@generated/anki/card_rendering_pb";
import { readMedia } from "@generated/post";

const readOnly = { alertOnError: false, persist: false };
const svgFragmentElements = new Set(["use", "linearGradient", "radialGradient", "pattern", "textPath", "mpath", "filter"]);
const mimeTypes: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    svg: "image/svg+xml", webp: "image/webp", avif: "image/avif",
    mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
    mp4: "video/mp4", webm: "video/webm",
};

export function renderNodes(nodes: RenderedTemplateNode[]): string {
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
            reader.readAsDataURL(new Blob([bytes.slice()], { type }));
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

export async function frameSource(text: string, css: string, questionSide: boolean): Promise<string> {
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
