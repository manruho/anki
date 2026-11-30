import type { Playback } from "./card-content";

type PlaylistEntry = Playback | { player: HTMLMediaElement };

export function createReviewerAudio() {
    let playback: AbortController | undefined;

    function stop(): void {
        playback?.abort();
        playback = undefined;
    }

    function play(entries: PlaylistEntry[]): void {
        stop();
        const { signal } = playback = new AbortController();
        void (async () => {
            for (const entry of entries) {
                if (signal.aborted) break;
                const started = await ("player" in entry ? playInline(entry.player, signal)
                    : "speech" in entry ? speak(entry.speech, signal) : playFile(entry, signal));
                if (!started) break;
            }
        })();
    }

    return { play, stop };
}

function playInline(player: HTMLMediaElement, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
        function finish(advance: boolean): void {
            signal.removeEventListener("abort", cancel);
            player.removeEventListener("ended", ended);
            player.removeEventListener("error", ended);
            resolve(advance);
        }
        function ended(): void { finish(true); }
        function cancel(): void {
            player.pause();
            finish(false);
        }
        player.currentTime = 0;
        signal.addEventListener("abort", cancel, { once: true });
        player.addEventListener("ended", ended, { once: true });
        player.addEventListener("error", ended, { once: true });
        void player.play().catch((error: DOMException) => finish(error.name !== "NotAllowedError"));
    });
}

function playFile(entry: Extract<Playback, { url: string }>, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
        const video = entry.type.startsWith("video/") ? document.createElement("video") : undefined;
        const player = video ?? new Audio(entry.url);
        const overlay = video ? document.createElement("dialog") : undefined;
        if (video && overlay) {
            video.src = entry.url;
            video.controls = true;
            overlay.className = "pwa-dialog reviewer-video";
            overlay.setAttribute("aria-label", "Card video");
            const close = document.createElement("button");
            close.type = "button";
            close.textContent = "Close video";
            close.onclick = () => finish(true);
            overlay.oncancel = (event) => {
                event.preventDefault();
                finish(true);
            };
            overlay.append(video, close);
            document.body.append(overlay);
            overlay.showModal();
        }
        function finish(advance: boolean) {
            signal.removeEventListener("abort", cancel);
            player.onended = player.onerror = null;
            if (overlay) {
                player.pause();
                overlay.close();
                overlay.remove();
            }
            resolve(advance);
        }
        function cancel() {
            if (!overlay) player.pause();
            finish(false);
        }
        signal.addEventListener("abort", cancel, { once: true });
        player.onended = player.onerror = () => finish(true);
        void player.play().catch((error: DOMException) => finish(error.name !== "NotAllowedError"));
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
