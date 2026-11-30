import { addMediaFile, getNote, getNotetype, updateNotes } from "../.build/generated/backend";
import { saveCollection } from "../.build/generated/post";
import { checkStorageSpace } from "./storage-quota";

const readOnly = { persist: false };

function mediaMarkup(name: string, type: string): string {
    if (!type.startsWith("image/")) return `[sound:${name}]`;
    return `<img src="${encodeURIComponent(name)}">`;
}

function audioExtension(type: string): string {
    if (type.startsWith("audio/mp4")) return "m4a";
    if (type.startsWith("audio/ogg")) return "ogg";
    if (type.startsWith("audio/wav")) return "wav";
    return "weba";
}

export function initMediaEditor(run: (action: () => Promise<void>) => Promise<void>, onSave: () => Promise<void>) {
    const dialog = document.querySelector<HTMLDialogElement>("#edit-dialog")!;
    const fields = dialog.querySelector<HTMLElement>("#edit-fields")!;
    const error = dialog.querySelector<HTMLElement>("#edit-feedback")!;
    const save = dialog.querySelector<HTMLButtonElement>("#edit-save")!;
    const close = dialog.querySelector<HTMLButtonElement>("[data-close-dialog]")!;
    let saving = false;
    let pendingSave = false;
    let note: Awaited<ReturnType<typeof getNote>>;
    const assets = new Map<string, { file: File; name?: string }>();
    let session = 0;
    let recording: MediaRecorder | undefined;
    let starting = false;

    function addFile(field: HTMLTextAreaElement, file: File) {
        const token = `[media draft ${crypto.randomUUID()}]`;
        assets.set(token, { file });
        field.setRangeText(token, field.selectionStart, field.selectionEnd, "end");
        error.textContent = `Attached ${file.name}. Save to add it to the collection.`;
    }

    function setRecordingButtons() {
        for (const button of fields.querySelectorAll<HTMLButtonElement>("button")) {
            button.disabled = saving || pendingSave || starting;
        }
        save.disabled = saving || starting || !!recording;
    }

    async function record(field: HTMLTextAreaElement, button: HTMLButtonElement) {
        if (recording) {
            if (button.textContent === "Stop recording" && recording.state !== "inactive") recording.stop();
            return;
        }
        const activeSession = session;
        starting = true;
        setRecordingButtons();
        let stream: MediaStream | undefined;
        try {
            if (!navigator.mediaDevices?.getUserMedia || !("MediaRecorder" in window)) {
                throw new Error("Microphone recording is not available in this browser.");
            }
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const tracks = stream.getTracks();
            if (activeSession !== session) {
                tracks.forEach((track) => track.stop());
                return;
            }
            const recorder = new MediaRecorder(stream);
            const chunks: Blob[] = [];
            let failed = false;
            recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
            recorder.onerror = () => {
                failed = true;
                error.textContent = "Microphone recording failed.";
            };
            recorder.onstop = () => {
                tracks.forEach((track) => track.stop());
                if (recording === recorder) recording = undefined;
                if (activeSession !== session) return;
                button.textContent = "Record audio";
                setRecordingButtons();
                if (failed || !chunks.length) return;
                const type = recorder.mimeType || chunks[0].type;
                addFile(field, new File(chunks, `recording-${Date.now()}.${audioExtension(type)}`, { type }));
            };
            recorder.start();
            recording = recorder;
            button.textContent = "Stop recording";
            error.textContent = "Recording from the microphone…";
        } catch (cause) {
            stream?.getTracks().forEach((track) => track.stop());
            if (activeSession === session) error.textContent = cause instanceof Error ? cause.message : String(cause);
        } finally {
            if (activeSession === session) {
                starting = false;
                setRecordingButtons();
            }
        }
    }

    async function open(noteId: bigint) {
        note = await getNote({ nid: noteId }, readOnly);
        const type = await getNotetype({ ntid: note.notetypeId }, readOnly);
        fields.replaceChildren();
        error.textContent = "";
        assets.clear();
        for (const [index, field] of type.fields.entries()) {
            const label = document.createElement("label");
            const input = document.createElement("textarea");
            label.textContent = field.name;
            input.id = `edit-field-${index}`;
            label.htmlFor = input.id;
            input.value = note.fields[index] ?? "";
            input.onpaste = (event) => {
                const files = Array.from(event.clipboardData?.files ?? [])
                    .filter((file) => /^(image|audio|video)\//.test(file.type));
                if (!files.length) return;
                event.preventDefault();
                for (const file of files) addFile(input, file);
            };
            const button = document.createElement("button");
            button.type = "button";
            button.className = "outlined small-button";
            button.textContent = "Record audio";
            button.setAttribute("aria-describedby", input.id);
            button.onclick = () => void record(input, button);
            const row = document.createElement("div");
            row.append(label, input, button);
            fields.append(row);
        }
        dialog.showModal();
    }

    save.onclick = () => void run(async () => {
        saving = true;
        close.disabled = true;
        error.textContent = "";
        const inputs = Array.from(fields.querySelectorAll("textarea"));
        for (const input of inputs) input.readOnly = true;
        setRecordingButtons();
        try {
            if (!pendingSave) {
                let values = inputs.map((input) => input.value);
                const used = [...assets].filter(([token]) => values.some((value) => value.includes(token)));
                await checkStorageSpace(used.reduce((bytes, [, { file, name }]) => bytes + (name ? 0 : file.size), 0));
                for (const [token, asset] of used) {
                    asset.name ??= (await addMediaFile({
                        desiredName: asset.file.name,
                        data: new Uint8Array(await asset.file.arrayBuffer()),
                    }, readOnly)).val;
                    const markup = mediaMarkup(asset.name, asset.file.type);
                    values = values.map((value) => value.replaceAll(token, markup));
                }
                note.fields = values;
                await updateNotes({ notes: [note] }, readOnly);
                pendingSave = true;
            }
            await saveCollection();
            pendingSave = false;
            dialog.close();
            await onSave();
        } catch (cause) {
            error.textContent = cause instanceof Error ? cause.message : String(cause);
            throw cause;
        } finally {
            saving = false;
            close.disabled = pendingSave;
            for (const input of inputs) input.readOnly = pendingSave;
            save.textContent = pendingSave ? "Retry saving" : "Save note";
            setRecordingButtons();
        }
    });
    dialog.oncancel = (event) => {
        if (saving || pendingSave) event.preventDefault();
    };
    dialog.onclose = () => {
        session++;
        starting = false;
        if (recording?.state === "recording") recording.stop();
        recording = undefined;
        setRecordingButtons();
    };
    close.onclick = () => dialog.close();
    return { open, canReload: () => !dialog.open };
}
