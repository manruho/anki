import type { UpdateDeckConfigsMode } from "@generated/anki/deck_config_pb";
import { getDeckConfigsForUpdate } from "@generated/backend";
import DeckOptionsPage from "@anki/routes/deck-options/DeckOptionsPage.svelte";
import { commitEditing, DeckOptionsState } from "@anki/routes/deck-options/lib";
import Modal from "bootstrap/js/dist/modal";

export function trackDeckOptionsModals(container: HTMLElement): () => Promise<void> {
    const controller = new AbortController();
    const openModals = new Map<HTMLElement, () => Promise<void>>();
    container.addEventListener("show.bs.modal", (event) => {
        const element = event.target;
        if (!(element instanceof HTMLElement)) return;
        const modal = Modal.getInstance(element);
        if (!modal) return;

        let closing = false;
        element.addEventListener("shown.bs.modal", () => {
            if (closing) modal.hide();
        }, { once: true });
        const hidden = new Promise<void>((resolve) => {
            element.addEventListener("hidden.bs.modal", () => {
                openModals.delete(element);
                resolve();
            }, { once: true });
        });
        openModals.set(element, () => {
            closing = true;
            modal.hide();
            return hidden;
        });
    }, { signal: controller.signal });
    return async () => {
        controller.abort();
        await Promise.all([...openModals.values()].map((close) => close()));
    };
}

interface DeckOptionsHost {
    onBusy(busy: boolean): void;
    onError(error: unknown): void;
    onSaved(): Promise<void>;
}

export async function loadDeckOptions(id: bigint, host: DeckOptionsHost) {
    const configs = await getDeckConfigsForUpdate({ did: id }, { alertOnError: false, persist: false });
    configs.fsrsLegacyEvaluate = true;
    class BrowserDeckOptionsState extends DeckOptionsState {
        override readonly canPollProgress = false;
        busy = false;
        stale = false;

        override async runWithProgress(operation: () => Promise<void>): Promise<void> {
            if (this.busy) return;
            this.busy = true;
            host.onBusy(true);
            try {
                await operation();
            } catch (error) {
                host.onError(error);
            } finally {
                this.busy = false;
                host.onBusy(false);
            }
        }

        override async save(mode: UpdateDeckConfigsMode): Promise<void> {
            if (this.stale) {
                host.onError(new Error("The collection changed while Deck options was open. Reload before saving."));
                return;
            }
            await this.runWithProgress(async () => {
                await super.save(mode);
                await host.onSaved();
            });
        }
    }

    return { component: DeckOptionsPage, state: new BrowserDeckOptionsState(id, configs), commitEditing };
}
