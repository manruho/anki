import { Ellipse, Polygon, Rectangle, Shape, Text } from "@anki/routes/image-occlusion/shapes";
import { Point } from "@anki/routes/image-occlusion/shapes/polygon";
import { storedToAngle } from "@anki/routes/image-occlusion/shapes/lib";
import {
    SHAPE_MASK_COLOR,
    TEXT_BACKGROUND_COLOR,
    TEXT_FONT_FAMILY,
    TEXT_PADDING,
} from "@anki/routes/image-occlusion/tools/lib";
import type { Size } from "@anki/routes/image-occlusion/types";

const SVG_NS = "http://www.w3.org/2000/svg";
const SAFE_NOTE_TAGS = new Set([
    "B", "STRONG", "I", "EM", "U", "S", "SUB", "SUP", "BR",
    "DIV", "P", "SPAN", "UL", "OL", "LI", "CODE", "PRE",
]);

/**
 * Sanitizes Image Occlusion note field HTML (Header / Back Extra) to a strict
 * formatting-only allowlist with no attributes, preventing XSS when editing or
 * previewing imported third-party APKG notes.
 */
export function sanitizeNoteHtml(html: string): string {
    if (!html) return "";
    const parsed = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
    const root = parsed.body.firstElementChild;
    if (!root) return "";

    const sanitizeNode = (node: Node): Node | null => {
        if (node.nodeType === Node.TEXT_NODE) {
            return parsed.createTextNode(node.textContent ?? "");
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return null;
        const el = node as Element;
        const tag = el.tagName.toUpperCase();
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED" || tag === "SVG" || tag === "MATH") {
            return null;
        }
        if (SAFE_NOTE_TAGS.has(tag)) {
            const clean = parsed.createElement(tag.toLowerCase());
            for (const child of Array.from(el.childNodes)) {
                const safeChild = sanitizeNode(child);
                if (safeChild) clean.append(safeChild);
            }
            return clean;
        }
        const frag = parsed.createDocumentFragment();
        for (const child of Array.from(el.childNodes)) {
            const safeChild = sanitizeNode(child);
            if (safeChild) frag.append(safeChild);
        }
        return frag;
    };

    const out = parsed.createElement("div");
    for (const child of Array.from(root.childNodes)) {
        const safeChild = sanitizeNode(child);
        if (safeChild) out.append(safeChild);
    }
    return out.innerHTML;
}

export interface IoShapeProperties {
    activeShapeColor: string;
    inActiveShapeColor: string;
    highlightShapeColor: string;
    activeBorder: { width: number; color: string };
    inActiveBorder: { width: number; color: string };
    highlightShapeBorder: { width: number; color: string };
}

export const IO_CARD_EXTRA_CSS = `
#image-occlusion-container {
    position: relative;
    margin: 0 auto;
    max-width: 100%;
    max-height: calc(100vh - 96px);
}
#image-occlusion-container img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: unset;
    max-height: unset;
    object-fit: contain;
}
#image-occlusion-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
}
.io-toggle-input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
}
.io-toggle-btn {
    display: inline-block;
    margin-top: 10px;
    padding: 6px 14px;
    border-radius: 8px;
    border: 1px solid #d0d7de;
    background: #f6f8fa;
    color: #24292f;
    font: 600 14px/1.4 system-ui, sans-serif;
    cursor: pointer;
    user-select: none;
}
.io-toggle-btn:hover {
    background: #eaeef2;
}
.io-toggle-input:checked ~ * .io-mask,
.io-toggle-input:checked ~ .io-mask {
    display: none;
}
.io-toggle-input:checked ~ * .io-toggle-btn {
    background: #dbeafe;
    border-color: #60a5fa;
}
`;

function parseBorder(raw: string | undefined, fallbackWidth: number, fallbackColor: string): { width: number; color: string } {
    if (!raw) return { width: fallbackWidth, color: fallbackColor };
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    const width = parseFloat(parts[0] ?? "");
    const color = parts[1];
    return {
        width: Number.isNaN(width) ? fallbackWidth : width,
        color: color || fallbackColor,
    };
}

export function parseShapePropertiesFromCss(css: string): IoShapeProperties {
    const readVar = (name: string): string | undefined => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const match = new RegExp(`${escaped}\\s*:\\s*([^;{}]+)`).exec(css);
        return match?.[1]?.trim();
    };
    return {
        activeShapeColor: readVar("--active-shape-color") || "#ff8e8e",
        inActiveShapeColor: readVar("--inactive-shape-color") || SHAPE_MASK_COLOR,
        highlightShapeColor: readVar("--highlight-shape-color") || "#ff8e8e00",
        activeBorder: parseBorder(readVar("--active-shape-border"), 1, "#212121"),
        inActiveBorder: parseBorder(readVar("--inactive-shape-border"), 1, "#212121"),
        highlightShapeBorder: parseBorder(readVar("--highlight-shape-border"), 1, "#ff8e8e"),
    };
}

function parseClozeElement(el: HTMLElement): Shape | null {
    const type = el.dataset.shape;
    if (type !== "rect" && type !== "ellipse" && type !== "polygon" && type !== "text") {
        return null;
    }
    const left = parseFloat(Number.isNaN(Number(el.dataset.left)) ? "0" : (el.dataset.left ?? "0"));
    const top = parseFloat(Number.isNaN(Number(el.dataset.top)) ? "0" : (el.dataset.top ?? "0"));
    const angle = storedToAngle(el.dataset.angle) ?? 0;
    const base = {
        occludeInactive: el.dataset.occludeinactive === "1",
        ordinal: parseInt(el.dataset.ordinal ?? "0", 10) || 0,
        left,
        top,
        angle,
        ...(el.dataset.fill == null ? {} : { fill: el.dataset.fill }),
    };

    switch (type) {
        case "rect":
            return new Rectangle({
                ...base,
                width: parseFloat(el.dataset.width ?? "0") || 0,
                height: parseFloat(el.dataset.height ?? "0") || 0,
            });
        case "ellipse":
            return new Ellipse({
                ...base,
                rx: parseFloat(el.dataset.rx ?? "0") || 0,
                ry: parseFloat(el.dataset.ry ?? "0") || 0,
            });
        case "polygon": {
            const rawPoints = el.dataset.points?.trim() ?? "";
            const points = rawPoints
                ? rawPoints.split(/\s+/).map((pair) => {
                    const [x, y] = pair.split(",");
                    return new Point({ x: Number(x), y: Number(y) });
                })
                : [new Point({ x: 0, y: 0 })];
            return new Polygon({ ...base, points });
        }
        case "text": {
            const scale = parseFloat(el.dataset.scale ?? "1") || 1;
            const fontSize = el.dataset.fontSize ? parseFloat(el.dataset.fontSize) : undefined;
            return new Text({
                ...base,
                text: el.dataset.text ?? "",
                scaleX: scale,
                scaleY: scale,
                ...(fontSize ? { fontSize } : {}),
            });
        }
    }
}

function extractShapes(root: ParentNode, selector: string): Shape[] {
    const out: Shape[] = [];
    for (const node of root.querySelectorAll<HTMLElement>(selector)) {
        const shape = parseClozeElement(node);
        if (shape) out.push(shape);
    }
    return out;
}

function topLeftOfPoints(points: { x: number; y: number }[]): { x: number; y: number } {
    let top = points[0]?.y ?? 0;
    let left = points[0]?.x ?? 0;
    for (const pt of points) {
        if (pt.y < top) top = pt.y;
        if (pt.x < left) left = pt.x;
    }
    return { x: left, y: top };
}

function createSvgShapeElement(
    doc: Document,
    rawShape: Shape,
    size: Size,
    fill: string,
    stroke: string,
    strokeWidth: number,
    cssClass: string,
): SVGElement | null {
    const shape = rawShape.toAbsolute(size);
    const angle = shape.angle ?? 0;

    if (shape instanceof Rectangle) {
        const el = doc.createElementNS(SVG_NS, "rect");
        el.setAttribute("class", `io-mask ${cssClass}`);
        el.setAttribute("x", String(shape.left));
        el.setAttribute("y", String(shape.top));
        el.setAttribute("width", String(shape.width));
        el.setAttribute("height", String(shape.height));
        el.setAttribute("fill", fill);
        el.setAttribute("stroke", strokeWidth > 0 ? stroke : "none");
        el.setAttribute("stroke-width", String(strokeWidth));
        el.setAttribute("vector-effect", "non-scaling-stroke");
        if (angle) el.setAttribute("transform", `rotate(${angle} ${shape.left} ${shape.top})`);
        return el;
    }

    if (shape instanceof Ellipse) {
        const el = doc.createElementNS(SVG_NS, "ellipse");
        el.setAttribute("class", `io-mask ${cssClass}`);
        el.setAttribute("cx", String(shape.left + shape.rx));
        el.setAttribute("cy", String(shape.top + shape.ry));
        el.setAttribute("rx", String(shape.rx));
        el.setAttribute("ry", String(shape.ry));
        el.setAttribute("fill", fill);
        el.setAttribute("stroke", strokeWidth > 0 ? stroke : "none");
        el.setAttribute("stroke-width", String(strokeWidth));
        el.setAttribute("vector-effect", "non-scaling-stroke");
        if (angle) el.setAttribute("transform", `rotate(${angle} ${shape.left} ${shape.top})`);
        return el;
    }

    if (shape instanceof Polygon) {
        if (!shape.points.length) return null;
        const topLeft = topLeftOfPoints(shape.points);
        const offsetX = shape.left - topLeft.x;
        const offsetY = shape.top - topLeft.y;
        const el = doc.createElementNS(SVG_NS, "polygon");
        el.setAttribute("class", `io-mask ${cssClass}`);
        el.setAttribute("points", shape.points.map((p) => `${p.x},${p.y}`).join(" "));
        el.setAttribute("transform", `translate(${offsetX} ${offsetY})`);
        el.setAttribute("fill", fill);
        el.setAttribute("stroke", strokeWidth > 0 ? stroke : "none");
        el.setAttribute("stroke-width", String(strokeWidth));
        el.setAttribute("vector-effect", "non-scaling-stroke");
        return el;
    }

    if (shape instanceof Text) {
        const g = doc.createElementNS(SVG_NS, "g");
        g.setAttribute("class", "io-label");
        const scaleX = shape.scaleX || 1;
        const scaleY = shape.scaleY || 1;
        const left = shape.left / scaleX;
        const top = shape.top / scaleY;
        const transforms = [`scale(${scaleX} ${scaleY})`];
        if (angle) transforms.push(`rotate(${angle} ${left} ${top})`);
        g.setAttribute("transform", transforms.join(" "));

        const lines = shape.text.split("\n");
        const fontSize = shape.fontSize || 24;
        const lineHeight = fontSize * 1.35;
        const maxChars = Math.max(1, ...lines.map((l) => l.length));
        const estWidth = maxChars * fontSize * 0.62;
        const totalHeight = lines.length * lineHeight;

        const bg = doc.createElementNS(SVG_NS, "rect");
        bg.setAttribute("x", String(left));
        bg.setAttribute("y", String(top));
        bg.setAttribute("width", String(estWidth + TEXT_PADDING * 2));
        bg.setAttribute("height", String(totalHeight + TEXT_PADDING));
        bg.setAttribute("rx", "2");
        bg.setAttribute("fill", TEXT_BACKGROUND_COLOR);
        g.append(bg);

        lines.forEach((line, idx) => {
            const textEl = doc.createElementNS(SVG_NS, "text");
            textEl.setAttribute("x", String(left + TEXT_PADDING / 2));
            textEl.setAttribute("y", String(top + idx * lineHeight + fontSize));
            textEl.setAttribute("font-family", TEXT_FONT_FAMILY);
            textEl.setAttribute("font-size", String(fontSize));
            textEl.setAttribute("fill", shape.fill ?? "#000000");
            textEl.textContent = line;
            g.append(textEl);
        });
        return g;
    }

    return null;
}

export function buildOcclusionSvg(
    doc: Document,
    size: Size,
    activeShapes: Shape[],
    inactiveShapes: Shape[],
    highlightShapes: Shape[],
    properties: IoShapeProperties,
): SVGSVGElement {
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("id", "image-occlusion-svg");
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

    for (const shape of activeShapes) {
        const el = createSvgShapeElement(
            doc,
            shape,
            size,
            properties.activeShapeColor,
            properties.activeBorder.color,
            properties.activeBorder.width,
            "io-active",
        );
        if (el) svg.append(el);
    }

    for (const shape of inactiveShapes) {
        if (!shape.occludeInactive) continue;
        const fill = shape.fill && shape.fill !== SHAPE_MASK_COLOR
            ? shape.fill
            : properties.inActiveShapeColor;
        const el = createSvgShapeElement(
            doc,
            shape,
            size,
            fill,
            properties.inActiveBorder.color,
            properties.inActiveBorder.width,
            "io-inactive",
        );
        if (el) svg.append(el);
    }

    for (const shape of highlightShapes) {
        const el = createSvgShapeElement(
            doc,
            shape,
            size,
            properties.highlightShapeColor,
            properties.highlightShapeBorder.color,
            properties.highlightShapeBorder.width,
            "io-highlight",
        );
        if (el) svg.append(el);
    }

    return svg;
}

function loadImageSize(src: string): Promise<Size> {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({
            width: img.naturalWidth || 1000,
            height: img.naturalHeight || 1000,
        });
        img.onerror = () => resolve({ width: 1000, height: 1000 });
        img.src = src;
    });
}

/**
 * Enhances a rendered card's DOM fragment with a script-free SVG occlusion
 * overlay and pure-CSS Toggle Masks control when the card is an Image
 * Occlusion card. Returns true if the card contained Image Occlusion markup.
 */
export async function enhanceImageOcclusionCard(content: ParentNode, css: string): Promise<boolean> {
    const container = content.querySelector<HTMLElement>("#image-occlusion-container");
    const canvas = content.querySelector<HTMLElement>("#image-occlusion-canvas");
    if (!container || !canvas) return false;

    const img = container.querySelector<HTMLImageElement>("img");
    const doc = container.ownerDocument;
    const size = img?.getAttribute("src")
        ? await loadImageSize(img.getAttribute("src")!)
        : { width: 1000, height: 1000 };

    container.style.aspectRatio = `${size.width} / ${size.height}`;

    const activeShapes = extractShapes(content, ".cloze");
    const inactiveShapes = extractShapes(content, ".cloze-inactive");
    const highlightShapes = extractShapes(content, ".cloze-highlight");
    const properties = parseShapePropertiesFromCss(css);

    const svg = buildOcclusionSvg(doc, size, activeShapes, inactiveShapes, highlightShapes, properties);
    canvas.replaceWith(svg);

    const err = content.querySelector("#err");
    if (err) err.remove();

    const toggleButton = content.querySelector<HTMLElement>("#toggle");
    if (toggleButton) {
        const hasInactiveMasks = Boolean(content.querySelector('[data-occludeinactive="1"]'));
        if (hasInactiveMasks) {
            const checkbox = doc.createElement("input");
            checkbox.type = "checkbox";
            checkbox.id = "io-toggle-masks";
            checkbox.className = "io-toggle-input";
            const label = doc.createElement("label");
            label.htmlFor = "io-toggle-masks";
            label.id = "toggle";
            label.className = "io-toggle-btn";
            label.textContent = toggleButton.textContent || "Toggle Masks";
            toggleButton.replaceWith(label);
            if (content instanceof Element || content instanceof DocumentFragment) {
                content.prepend(checkbox);
            }
        } else {
            toggleButton.style.display = "none";
        }
    }

    return true;
}
