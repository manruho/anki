import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { BackendError, BackendInit } from "../.build/generated/anki/backend_pb";
import { OpenCollectionRequest } from "../.build/generated/anki/collection_pb";
import {
    DeckConfigsForUpdate,
    GetRetentionWorkloadRequest,
    GetRetentionWorkloadResponse,
    UpdateDeckConfigsMode,
    UpdateDeckConfigsRequest,
} from "../.build/generated/anki/deck_config_pb";
import { DeckId } from "../.build/generated/anki/decks_pb";
import { String as ProtoString } from "../.build/generated/anki/generic_pb";
import { ImportAnkiPackageRequest } from "../.build/generated/anki/import_export_pb";
import {
    ComputeFsrsParamsFromItemsRequest,
    ComputeFsrsParamsRequest,
    ComputeFsrsParamsResponse,
    ComputeOptimalRetentionResponse,
    GetQueuedCardsRequest,
    QueuedCards,
    SimulateFsrsReviewRequest,
    SimulateFsrsWorkloadResponse,
} from "../.build/generated/anki/scheduler_pb";

const workerSource = `
import loadCore from "./core.mjs";

const core = loadCore();
self.onmessage = async ({ data: { route, bytes, fixture } }) => {
    try {
        const module = await core;
        if (fixture) module.FS.writeFile("/history.apkg", Uint8Array.from(fixture));
        const input = module._core_input(bytes.length);
        module.HEAPU8.set(bytes, input);
        const status = route ? module._core_call(...route) : module._core_init();
        const ptr = module._core_output();
        const output = module.HEAPU8.slice(ptr, ptr + module._core_output_len());
        self.postMessage({ status, output }, [output.buffer]);
    } catch (error) {
        self.postMessage({ error: String(error) });
    }
};
`;

test("optimizes and simulates FSRS in WASM without losing the collection", async ({ page }) => {
    const routes: Record<string, [number, number]> = JSON.parse(
        await readFile(new URL("../.build/generated/rpc.json", import.meta.url), "utf8"),
    );
    await page.route("**/anki/fsrs-test-worker.js", route => route.fulfill({
        contentType: "text/javascript",
        body: workerSource,
    }));
    await page.route("**/anki/fsrs-test", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.goto("./fsrs-test");
    const worker = await page.evaluateHandle(() => new Worker("./fsrs-test-worker.js", { type: "module" }));

    async function send(
        method: string | undefined,
        request: { toBinary(): Uint8Array },
        fixture?: number[],
    ): Promise<Uint8Array> {
        if (method !== undefined && !Object.hasOwn(routes, method)) throw new Error(`Missing RPC: ${method}`);
        const result = await worker.evaluate((worker, data) => new Promise<{
            status?: number;
            output?: number[];
            error?: string;
        }>((resolve, reject) => {
            worker.onmessage = ({ data }) => resolve({ ...data, output: data.output && Array.from(data.output) });
            worker.onerror = reject;
            worker.postMessage(data);
        }), { route: method && routes[method], bytes: Array.from(request.toBinary()), fixture });
        if (result.error) throw new Error(`${method}: ${result.error}`);
        const bytes = Uint8Array.from(result.output!);
        if (result.status) throw new Error(`${method}: ${BackendError.fromBinary(bytes).message}`);
        return bytes;
    }

    await send(undefined, new BackendInit({ preferredLangs: ["en-US"] }));
    await send("openCollection", new OpenCollectionRequest({
        collectionPath: "/collection.anki2",
        mediaFolderPath: "/collection.media",
        mediaDbPath: "/collection.media.db",
    }));
    const fixture = await readFile(new URL("./fsrs-history.apkg", import.meta.url));
    await send("importAnkiPackage", new ImportAnkiPackageRequest({
        packagePath: "/history.apkg",
        options: { withScheduling: true },
    }), Array.from(fixture));

    const optimized = await test.step("optimize a deck with review history", async () => {
        const defaults = ComputeFsrsParamsResponse.fromBinary(await send(
            "computeFsrsParamsFromItems", new ComputeFsrsParamsFromItemsRequest(),
        )).params;
        const initialParams = defaults.map((value, index) => index < 4 ? Math.fround(0.01) : value);
        const response = ComputeFsrsParamsResponse.fromBinary(await send(
            "computeFsrsParams", new ComputeFsrsParamsRequest({ currentParams: initialParams, healthCheck: true }),
        ));
        expect(response.fsrsItems).toBeGreaterThan(300);
        expect(response.params).toHaveLength(defaults.length);
        expect(response.params).not.toEqual(defaults);
        expect(response.params).not.toEqual(initialParams);
        expect(response.params.every(Number.isFinite)).toBe(true);
        return { defaults, initialParams, params: response.params };
    });

    const deck = DeckId.fromBinary(await send("getDeckIdByName", new ProtoString({ val: "Sample · Geography" })));
    await test.step("optimize all presets and save", async () => {
        const before = DeckConfigsForUpdate.fromBinary(await send("getDeckConfigsForUpdate", deck));
        const selected = before.allConfig.find(item => item.config?.id === before.currentDeck?.configId)!.config!;
        selected.config!.fsrsParams6 = optimized.initialParams;
        await send("updateDeckConfigs", new UpdateDeckConfigsRequest({
            targetDeckId: deck.did,
            configs: [selected],
            limits: before.currentDeck?.limits,
            fsrs: true,
            mode: UpdateDeckConfigsMode.COMPUTE_ALL_PARAMS,
        }));
        const after = DeckConfigsForUpdate.fromBinary(await send("getDeckConfigsForUpdate", deck));
        const params = after.allConfig.find(item => item.config?.id === selected.id)!.config!.config!.fsrsParams6;
        expect(after.fsrs).toBe(true);
        expect(params).toHaveLength(optimized.defaults.length);
        expect(params).not.toEqual(optimized.defaults);
        expect(params).not.toEqual(optimized.initialParams);
    });

    await test.step("run the three thread-dependent simulations", async () => {
        const simulation = new SimulateFsrsReviewRequest({
            params: optimized.params,
            desiredRetention: 0.9,
            historicalRetention: 0.9,
            deckSize: 60,
            daysToSimulate: 30,
            newLimit: 4,
            reviewLimit: 30,
            maxInterval: 365,
        });
        const workload = SimulateFsrsWorkloadResponse.fromBinary(await send("simulateFsrsWorkload", simulation));
        expect(Object.keys(workload.cost)).toHaveLength(30);
        expect(workload.cost[90]).toBeGreaterThan(0);

        const retention = GetRetentionWorkloadResponse.fromBinary(await send(
            "getRetentionWorkload", new GetRetentionWorkloadRequest({ w: optimized.params }),
        ));
        expect(Object.keys(retention.costs)).toHaveLength(30);
        expect(retention.costs[90]).toBeGreaterThan(0);

        const optimal = ComputeOptimalRetentionResponse.fromBinary(await send("computeOptimalRetention", simulation));
        expect(optimal.optimalRetention).toBeGreaterThanOrEqual(Math.fround(0.7));
        expect(optimal.optimalRetention).toBeLessThanOrEqual(Math.fround(0.95));
    });

    await send("setCurrentDeck", deck);
    const queue = QueuedCards.fromBinary(await send("getQueuedCards", new GetQueuedCardsRequest({ fetchLimit: 1 })));
    expect(queue.cards).toHaveLength(1);
});
