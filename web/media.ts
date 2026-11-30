import { readMedia } from "../.build/generated/post";

const mimeTypes = new Map([
    ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["gif", "image/gif"],
    ["svg", "image/svg+xml"], ["webp", "image/webp"], ["avif", "image/avif"], ["bmp", "image/bmp"],
    ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["ogg", "audio/ogg"], ["oga", "audio/ogg"],
    ["opus", "audio/ogg"], ["m4a", "audio/mp4"], ["aac", "audio/aac"], ["flac", "audio/flac"], ["weba", "audio/webm"],
    ["mp4", "video/mp4"], ["webm", "video/webm"], ["ogv", "video/ogg"],
]);

export function mediaType(name: string): string | undefined {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? undefined : mimeTypes.get(name.slice(dot + 1).toLowerCase());
}

export function mediaExtension(type: string): string | undefined {
    return Array.from(mimeTypes).find(([, mime]) => mime === type)?.[0];
}

export function createMediaBlobResolver() {
    const cache = new Map<string, Promise<Blob | undefined>>();

    async function readFile(name: string): Promise<Blob | undefined> {
        if (!name || /[:/\\\0]/.test(name)) return;
        const type = mediaType(name);
        if (!type) return;
        const bytes = await readMedia(name);
        if (!bytes) return;
        return new Blob([bytes], { type });
    }

    return async (source: string): Promise<Media | undefined> => {
        const names = new Set([source]);
        try {
            names.add(decodeURIComponent(source));
        } catch {
            // Anki also stores literal percent signs in media references.
        }
        for (const name of names) {
            let file = cache.get(name);
            if (!file) {
                file = readFile(name);
                cache.set(name, file);
            }
            const media = await file;
            if (media) return media;
        }
    };
}

export function createMediaResolver() {
    const resolveBlob = createMediaBlobResolver();
    const urls = new Map<Blob, Promise<string>>();
    return async (source: string) => {
        const blob = await resolveBlob(source);
        if (!blob) return;
        let url = urls.get(blob);
        if (!url) {
            url = new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
            });
            urls.set(blob, url);
        }
        return { type: blob.type, url: await url };
    };
}
