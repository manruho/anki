import type { Playback } from "./card-content";

export function createReviewerAudio() {
    let playback: AbortController | undefined;

    function stop(): void {
        playback?.abort();
        playback = undefined;
    }

    function play(entries: Playback[]): void {
        stop();
        const { signal } = playback = new AbortController();
        void (async () => {
            for (const entry of entries) {
                if (signal.aborted) break;
                const started = await (("speech" in entry)
                    ? speak(entry.speech, signal)
                    : playFile(entry.url, signal));
                if (!started) break;
            }
        })();
    }

    return { play, stop };
}

function playFile(url: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
        const audio = new Audio(url);
        function finish(advance: boolean) {
            signal.removeEventListener("abort", cancel);
            audio.onended = audio.onerror = null;
            resolve(advance);
        }
        function cancel() {
            audio.pause();
            finish(false);
        }
        signal.addEventListener("abort", cancel, { once: true });
        audio.onended = audio.onerror = () => finish(true);
        void audio.play().catch((error: DOMException) => finish(error.name !== "NotAllowedError"));
    });
}

function speak(tag: Extract<Playback, { speech: unknown }>["speech"], signal: AbortSignal): Promise<boolean> {
    if (!("speechSynthesis" in window) || !tag.fieldText.trim()) return Promise.resolve(true);
    return new Promise((resolve) => {
        const utterance = new SpeechSynthesisUtterance(tag.fieldText);
        utterance.lang = tag.lang.replaceAll("_", "-");
        utterance.rate = Math.max(0.1, Math.min(10, tag.speed || 1));
        const voices = speechSynthesis.getVoices();
        for (const name of tag.voices) {
            const voice = voices.find((item) => item.name.replaceAll(" ", "_") === name || item.name === name);
            if (voice) {
                utterance.voice = voice;
                break;
            }
        }
        function finish(advance: boolean) {
            signal.removeEventListener("abort", cancel);
            utterance.onend = utterance.onerror = null;
            resolve(advance);
        }
        function cancel() {
            finish(false);
            speechSynthesis.cancel();
        }
        signal.addEventListener("abort", cancel, { once: true });
        utterance.onend = () => finish(true);
        utterance.onerror = ({ error }) => finish(error !== "not-allowed");
        speechSynthesis.speak(utterance);
    });
}
