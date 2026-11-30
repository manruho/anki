import { mediaExtension } from "../media";
import { button, collectionWrite } from "./ui";
import { uiText } from "../ui-i18n";

const audioFormats = ["audio/webm", "audio/ogg", "audio/mp4"];

interface Recording {
    fieldIndex: number;
    setLabel(text: string): void;
    stream?: MediaStream;
    recorder?: MediaRecorder;
}

export function createFieldRecorder(report: (error: unknown) => void, started: () => void) {
    let active: Recording | undefined;

    function cancel() {
        const session = active;
        if (!session) return;
        active = undefined;
        session.setLabel(uiText("Record audio", "音声を録音"));
        if (session.recorder && session.recorder.state !== "inactive") session.recorder.stop();
        session.stream?.getTracks().forEach((track) => track.stop());
    }

    function control(fieldIndex: number, field: string, canEdit: () => boolean, attach: (file: File) => void): HTMLButtonElement {
        let session: Recording | undefined;
        const record = collectionWrite(button(uiText("Record audio", "音声を録音"), () => {
            if (!canEdit()) return;
            if (active) {
                if (active !== session) {
                    report(new Error(uiText("Stop the other field’s recording first.", "先に他のフィールドの録音を停止してください。")));
                } else if (!active.recorder) {
                    cancel();
                } else if (active.recorder.state === "recording") {
                    active.recorder.stop();
                }
                return;
            }
            void start();
        }));
        function setLabel(text: string) {
            record.textContent = text;
            record.setAttribute("aria-label", uiText(`${text} for ${field}`, `${field} の${text}`));
        }
        setLabel(uiText("Record audio", "音声を録音"));
        record.hidden = !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined";

        async function start() {
            const mimeType = audioFormats.find((type) => MediaRecorder.isTypeSupported(type));
            const extension = mimeType && mediaExtension(mimeType);
            if (!extension) {
                report(new Error(uiText("This browser does not support recording audio in a playable format.", "このブラウザーは再生可能な形式での音声録音に対応していません。")));
                return;
            }
            const current: Recording = { fieldIndex, setLabel };
            session = active = current;
            setLabel(uiText("Cancel recording", "録音をキャンセル"));
            try {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                if (active !== current) {
                    stream.getTracks().forEach((track) => track.stop());
                    return;
                }
                current.stream = stream;
                const recorder = current.recorder = new MediaRecorder(stream, { mimeType });
                const chunks: Blob[] = [];
                recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
                recorder.onerror = () => {
                    if (active !== current) return;
                    cancel();
                    report(new Error(uiText("Could not record audio.", "音声を録音できませんでした。")));
                };
                recorder.onstop = () => {
                    if (active !== current) return;
                    cancel();
                    if (!chunks.length) {
                        report(new Error(uiText("No audio was captured. Try recording again.", "音声を取得できませんでした。もう一度録音してください。")));
                        return;
                    }
                    attach(new File(chunks, `recording.${extension}`, { type: recorder.mimeType }));
                };
                recorder.start();
                setLabel(uiText("Stop recording", "録音を停止"));
                started();
            } catch (error) {
                if (active !== current) return;
                cancel();
                report(error);
            }
        }
        return record;
    }

    return {
        control,
        cancel,
        isRecordingField: (fieldIndex: number) => active?.fieldIndex === fieldIndex,
        get active() { return active !== undefined; },
    };
}
