import { addMediaFile, previewMediaFiles } from "../../.build/generated/backend";
import { readMedia } from "../../.build/generated/post";
import { createMediaBlobResolver, mediaExtension, mediaType } from "../media";
import { checkStorageSpace } from "../storage-quota";
import { button, collectionWrite, element, readOnly } from "./ui";

function isFieldMedia(type: string | undefined): boolean {
    return /^(image|audio|video)\//.test(type ?? "");
}

function normalizeAttachment(file: File): File {
    const declared = file.type.split(";")[0];
    const known = mediaType(file.name);
    const extension = mediaExtension(declared);
    const name = isFieldMedia(known) ? file.name
        : isFieldMedia(declared) && extension ? `${file.name || "attachment"}.${extension}` : undefined;
    if (!name) throw new Error("Choose a supported image, audio, or video file.");
    return new File([file], name, { type: mediaType(name) ?? declared });
}

function mediaMarkup(name: string, type: string, alt?: string): string {
    if (!type.startsWith("image/")) {
        const text = element("span");
        text.textContent = name;
        return `[sound:${text.innerHTML}]`;
    }
    const image = element("img");
    image.setAttribute("src", name);
    if (alt !== undefined) image.alt = alt;
    return image.outerHTML;
}

export function createMediaDraft(message: HTMLElement) {
    const assets = new Map<string, File>();
    const savedNames = new Map<string, string>();

    function attach(input: HTMLTextAreaElement, files: File[], offset?: number) {
        const tokens = files.map(normalizeAttachment).map((file) => {
            const token = `[media draft ${crypto.randomUUID()}]`;
            assets.set(token, file);
            return token;
        });
        input.setRangeText(tokens.join(""), offset ?? input.selectionStart, offset ?? input.selectionEnd, "end");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        message.textContent = `Attached ${files.map((file) => file.name).join(", ")}. Save to add it to the collection.`;
    }

    function previewField(value: string) {
        for (const [token, file] of assets) {
            if (file.type.startsWith("image/")) value = value.replaceAll(token, () => mediaMarkup(token, file.type, file.name));
        }
        return value;
    }

    async function prepare(fields: string[]) {
        const used = [...assets].filter(([token]) => fields.some((value) => value.includes(token)));
        const files = await Promise.all(used.map(async ([, file]) => ({
            desiredName: file.name,
            data: new Uint8Array(await file.arrayBuffer()),
        })));
        const withNames = (names: string[]) => used.reduce((result, [token, file], index) =>
            result.map((value) => value.replaceAll(token, () => mediaMarkup(names[index], file.type))), fields);
        let previewNames: string[] | undefined;
        async function resolveNames(): Promise<string[]> {
            return previewNames ??= files.length ? (await previewMediaFiles({ files }, readOnly)).vals : [];
        }
        return {
            async preview() {
                return withNames(await resolveNames());
            },
            async materialize() {
                const names = [...await resolveNames()];
                const pending = (await Promise.all(files.map(async (file, index) => {
                    const [token] = used[index];
                    if (savedNames.get(token) === names[index]) {
                        const bytes = await readMedia(names[index]);
                        if (bytes?.length === file.data.length && bytes.every((byte, offset) => byte === file.data[offset])) {
                            return undefined;
                        }
                    }
                    return { file, index, token };
                }))).filter((entry) => entry !== undefined);
                const bytesNeeded = pending.reduce((bytes, { file }) => bytes + file.data.length, 0);
                if (bytesNeeded) await checkStorageSpace(bytesNeeded);
                for (const { file, index, token } of pending) {
                    names[index] = (await addMediaFile(file, { alertOnError: false })).val;
                    savedNames.set(token, names[index]);
                }
                return withNames(names);
            },
        };
    }

    function clear() {
        assets.clear();
        savedNames.clear();
    }
    return { attach, prepare, previewField, get: (token: string) => assets.get(token), clear };
}

function dropCaret(input: HTMLTextAreaElement, x: number, y: number): number {
    const rect = input.getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return input.selectionEnd;

    const mirror = element("div");
    const style = getComputedStyle(input);
    for (const property of [
        "border-style", "border-width", "padding", "font", "font-kerning", "font-feature-settings",
        "font-variation-settings", "letter-spacing", "line-height", "text-align", "text-indent",
        "text-transform", "tab-size", "white-space", "overflow-wrap", "word-break", "direction",
    ]) {
        mirror.style.setProperty(property, style.getPropertyValue(property));
    }
    Object.assign(mirror.style, {
        position: "fixed", top: `${rect.top}px`, left: `${rect.left}px`,
        width: `${input.clientWidth + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)}px`,
        height: `${rect.height}px`, boxSizing: "border-box", overflow: "hidden", opacity: "0", zIndex: "2147483647",
    });
    const text = document.createTextNode(input.value + "\u200b");
    mirror.append(text);
    document.body.append(mirror);
    mirror.scrollTop = input.scrollTop;
    mirror.scrollLeft = input.scrollLeft;
    try {
        const caret = document.caretPositionFromPoint?.(x, y);
        if (caret?.offsetNode === text) return Math.min(caret.offset, input.value.length);
        const range = document.caretRangeFromPoint?.(x, y);
        if (range?.startContainer === text) return Math.min(range.startOffset, input.value.length);
        return input.selectionEnd;
    } finally {
        mirror.remove();
    }
}

export function bindAttachments(
    input: HTMLTextAreaElement, toolbar: HTMLElement, fieldName: string, canEdit: () => boolean,
    attach: (files: File[], offset?: number) => void,
): void {
    const picker = element("input");
    picker.type = "file";
    picker.accept = "image/*,audio/*,video/*,.weba,.opus,.oga";
    picker.multiple = true;
    picker.hidden = true;
    picker.onchange = () => {
        if (canEdit()) attach(Array.from(picker.files ?? []));
        picker.value = "";
    };
    const pick = collectionWrite(button("Attach media", () => { if (canEdit()) picker.click(); }));
    pick.setAttribute("aria-label", `Attach media to ${fieldName}`);
    toolbar.append(pick);

    input.addEventListener("dragover", (event) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = canEdit() ? "copy" : "none";
    });
    input.addEventListener("drop", (event) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        if (canEdit()) attach(files, dropCaret(input, event.clientX, event.clientY));
    });
    input.addEventListener("paste", (event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        if (canEdit()) attach(files);
    });
}

export function fieldImages(input: HTMLTextAreaElement, signal: AbortSignal, draft: ReturnType<typeof createMediaDraft>): HTMLElement {
    const preview = element("div");
    preview.className = "editing-field-images";
    let revision = 0;
    let urls: string[] = [];
    let previous: string | undefined;
    function clear() {
        for (const url of urls) URL.revokeObjectURL(url);
        urls = [];
        preview.replaceChildren();
    }
    signal.addEventListener("abort", clear, { once: true });

    async function update() {
        if (signal.aborted) return;
        const template = element("template");
        template.innerHTML = draft.previewField(input.value);
        const images = Array.from(template.content.querySelectorAll("img[src]"), (image) => ({
            name: image.getAttribute("src")!,
            alt: image.alt,
        }));
        const key = JSON.stringify(images);
        if (key === previous) return;
        previous = key;
        const current = ++revision;
        const resolve = createMediaBlobResolver();
        const blobs = await Promise.all(images.map(({ name }) => draft.get(name) ?? resolve(name).catch(() => undefined)));
        if (signal.aborted || current !== revision) return;
        clear();
        blobs.forEach((blob, index) => {
            if (!blob?.type.startsWith("image/")) return;
            const image = element("img");
            image.alt = images[index].alt || images[index].name;
            image.src = URL.createObjectURL(blob);
            urls.push(image.src);
            preview.append(image);
        });
    }
    input.addEventListener("input", () => void update());
    void update();
    return preview;
}
