import { addMediaFile, previewMediaFiles } from "../../.build/generated/backend";
import { checkStorageSpace } from "../storage-quota";
import { button, readOnly } from "./ui";

function mediaMarkup(name: string, type: string): string {
    if (!type.startsWith("image/")) return `[sound:${name}]`;
    const image = document.createElement("img");
    image.setAttribute("src", name);
    return image.outerHTML;
}

function audioExtension(type: string): string {
    if (type.startsWith("audio/mp4")) return "m4a";
    if (type.startsWith("audio/ogg")) return "ogg";
    if (type.startsWith("audio/wav")) return "wav";
    return "weba";
}

export function createMediaDraft(message: HTMLElement) {
    const assets = new Map<string, File>();
    let recording: MediaRecorder | undefined;
    let starting = false;
    let generation = 0;
    let stopTracks: (() => void) | undefined;

    function attach(input: HTMLTextAreaElement, file: File) {
        const token = `[media draft ${crypto.randomUUID()}]`;
        assets.set(token, file);
        input.setRangeText(token, input.selectionStart, input.selectionEnd, "end");
        message.textContent = `Attached ${file.name}. Save to add it to the collection.`;
    }

    function mount(input: HTMLTextAreaElement) {
        input.onpaste = (event) => {
            const files = Array.from(event.clipboardData?.files ?? [])
                .filter((file) => /^(image|audio|video)\//.test(file.type));
            if (!files.length || input.readOnly) return;
            event.preventDefault();
            for (const file of files) attach(input, file);
        };
        const record = button("Record audio", () => void toggleRecording());
        async function toggleRecording() {
            if (input.readOnly || starting) return;
            if (recording) {
                if (record.textContent === "Stop recording" && recording.state === "recording") recording.stop();
                return;
            }
            const current = generation;
            starting = true;
            let stream: MediaStream | undefined;
            try {
                if (!navigator.mediaDevices?.getUserMedia || !("MediaRecorder" in window)) {
                    throw new Error("Microphone recording is not available in this browser.");
                }
                stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                const tracks = stream.getTracks();
                if (generation !== current || !input.isConnected || input.readOnly) {
                    tracks.forEach((track) => track.stop());
                    return;
                }
                stopTracks = () => tracks.forEach((track) => track.stop());
                const recorder = new MediaRecorder(stream);
                const chunks: Blob[] = [];
                let failed = false;
                recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
                recorder.onerror = () => {
                    failed = true;
                    message.textContent = "Microphone recording failed.";
                };
                recorder.onstop = () => {
                    tracks.forEach((track) => track.stop());
                    if (recording === recorder) {
                        recording = undefined;
                        stopTracks = undefined;
                    }
                    record.textContent = "Record audio";
                    if (failed || !chunks.length || generation !== current || !input.isConnected || input.readOnly) return;
                    const type = recorder.mimeType || chunks[0].type;
                    attach(input, new File(chunks, `recording-${Date.now()}.${audioExtension(type)}`, { type }));
                };
                recorder.start();
                recording = recorder;
                record.textContent = "Stop recording";
                message.textContent = "Recording from the microphone…";
            } catch (cause) {
                stream?.getTracks().forEach((track) => track.stop());
                if (generation === current) message.textContent = cause instanceof Error ? cause.message : String(cause);
            } finally {
                if (generation === current) starting = false;
            }
        }
        return record;
    }

    async function prepare(fields: string[]) {
        const used = [...assets].filter(([token]) => fields.some((value) => value.includes(token)));
        const files = await Promise.all(used.map(async ([, file]) => ({
            desiredName: file.name,
            data: new Uint8Array(await file.arrayBuffer()),
        })));
        const withNames = (names: string[]) => used.reduce((result, [token, file], index) =>
            result.map((value) => value.replaceAll(token, mediaMarkup(names[index], file.type))), fields);
        return {
            async preview() {
                return files.length ? withNames((await previewMediaFiles({ files }, readOnly)).vals) : fields;
            },
            async materialize() {
                await checkStorageSpace(files.reduce((bytes, file) => bytes + file.data.length, 0));
                const names = [];
                for (const file of files) names.push((await addMediaFile(file, readOnly)).val);
                return withNames(names);
            },
        };
    }

    function stop() {
        generation++;
        starting = false;
        if (recording?.state === "recording") recording.stop();
        recording = undefined;
        stopTracks?.();
        stopTracks = undefined;
    }
    return { mount, prepare, stop, clear: () => assets.clear(), isRecording: () => starting || !!recording };
}
