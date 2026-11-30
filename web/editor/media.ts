import { addMediaFile } from "../../.build/generated/backend";
import { createMediaBlobResolver, mediaExtension, mediaType } from "../media";
import { button, collectionWrite, element } from "./ui";

function isFieldMedia(type: string | undefined): boolean {
    return /^(image|audio)\//.test(type ?? "");
}

export async function storeAttachment(file: File): Promise<string> {
    const declared = file.type.split(";")[0];
    const known = mediaType(file.name);
    const extension = mediaExtension(declared);
    const name = isFieldMedia(known) ? file.name
        : isFieldMedia(declared) && extension ? `${file.name || "attachment"}.${extension}` : undefined;
    if (!name) throw new Error("Choose a supported image or audio file.");
    const { val } = await addMediaFile({ desiredName: name, data: new Uint8Array(await file.arrayBuffer()) });
    if (mediaType(name)?.startsWith("audio/")) return `[sound:${val}]`;
    const image = element("img");
    image.setAttribute("src", val);
    return image.outerHTML;
}

export function bindAttachments(
    input: HTMLTextAreaElement, toolbar: HTMLElement, fieldName: string, canEdit: () => boolean, attach: (files: File[]) => void,
): void {
    const picker = element("input");
    picker.type = "file";
    picker.accept = "image/*,audio/*,.weba,.opus,.oga";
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
        if (canEdit()) attach(files);
    });
    input.addEventListener("paste", (event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        if (canEdit()) attach(files);
    });
}

export function fieldImages(input: HTMLTextAreaElement, signal: AbortSignal): HTMLElement {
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
        template.innerHTML = input.value;
        const images = Array.from(template.content.querySelectorAll("img[src]"), (image) => ({
            name: image.getAttribute("src")!,
            alt: image.alt,
        }));
        const key = JSON.stringify(images);
        if (key === previous) return;
        previous = key;
        const current = ++revision;
        const resolve = createMediaBlobResolver();
        const blobs = await Promise.all(images.map(({ name }) => resolve(name).catch(() => undefined)));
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
