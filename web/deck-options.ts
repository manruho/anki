import type { UpdateDeckConfigsMode } from "@generated/anki/deck_config_pb";
import { getDeckConfigsForUpdate } from "@generated/backend";
import DeckOptionsPage from "@anki/routes/deck-options/DeckOptionsPage.svelte";
import { commitEditing, DeckOptionsState } from "@anki/routes/deck-options/lib";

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
            await this.runWithProgress(async () => {
                await super.save(mode);
                await host.onSaved();
            });
        }
    }

    return { component: DeckOptionsPage, state: new BrowserDeckOptionsState(id, configs), commitEditing };
}
