import { readMedia } from "../.build/generated/post";

const mimeTypes = new Map([
    ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["gif", "image/gif"],
    ["svg", "image/svg+xml"], ["webp", "image/webp"], ["avif", "image/avif"], ["bmp", "image/bmp"],
    ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["ogg", "audio/ogg"], ["oga", "audio/ogg"],
    ["opus", "audio/ogg"], ["m4a", "audio/mp4"], ["aac", "audio/aac"], ["flac", "audio/flac"],
    ["mp4", "video/mp4"], ["webm", "video/webm"], ["weba", "audio/webm"], ["ogv", "video/ogg"],
]);

export function createMediaResolver() {
    type Media = { type: string; url: string };
    const cache = new Map<string, Promise<Media | undefined>>();

    async function readFile(name: string): Promise<Media | undefined> {
        if (!name || /[:/\\\0]/.test(name)) return;
        const type = mimeTypes.get(name.split(".").at(-1)?.toLowerCase() ?? "");
        if (!type) return;
        const bytes = await readMedia(name);
        if (!bytes) return;
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ type, url: String(reader.result) });
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(new Blob([bytes], { type }));
        });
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
