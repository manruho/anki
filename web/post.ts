import type { Message } from "@bufbuild/protobuf";
import { ImportResponse } from "./anki/import_export_pb";

type WorkerAction =
    | { action: "init"; languages: readonly string[] }
    | { action: "save" }
    | { action: "rpc"; method: string; bytes: Uint8Array; persist: boolean; editorWrite: boolean }
    | { action: "import"; bytes: Uint8Array; withScheduling: boolean }
    | { action: "media"; name: string }
    | { action: "stage-image"; name: string; bytes: Uint8Array }
    | { action: "unstage-image"; path: string };

export interface CollectionStorageIdentity {
    id: string;
    hadCollection: boolean;
    hadMarker: boolean;
}

type BinaryResult = Uint8Array | null | undefined;
type WorkerResult = BinaryResult | CollectionStorageIdentity;
type Reply = { id: number; data?: WorkerResult; error?: string; retryEditorWrite?: boolean; mutationApplied?: boolean };
export class RetryEditorWrite extends Error {}
export class RpcSaveError extends Error {}
const pending = new Map<number, {
    resolve: (value: WorkerResult) => void;
    reject: (reason: Error) => void;
    writes: boolean;
}>();
let worker: Worker | undefined;
let sequence = 0;
let fatal: Error | undefined;

function send(input: Extract<WorkerAction, { action: "init" }>): Promise<CollectionStorageIdentity>;
function send(input: Exclude<WorkerAction, { action: "init" }>, transfer?: Transferable[]): Promise<BinaryResult>;
function send(input: WorkerAction, transfer: Transferable[] = []): Promise<WorkerResult> {
    if (fatal) return Promise.reject(fatal);
    if (!worker) {
        worker = new Worker(new URL("./core-worker.js", document.baseURI), { type: "module" });
        worker.onmessage = ({ data }: MessageEvent<Reply>) => {
            const request = pending.get(data.id);
            if (!request) return;
            pending.delete(data.id);
            if (data.error !== undefined) {
                const ErrorType = data.retryEditorWrite ? RetryEditorWrite : data.mutationApplied ? RpcSaveError : Error;
                request.reject(new ErrorType(data.error));
            } else request.resolve(data.data);
        };
        worker.onerror = (event) => {
            fatal = new Error(event.message || "The Anki worker stopped. Reload to recover.");
            for (const request of pending.values()) request.reject(fatal);
            pending.clear();
            worker?.terminate();
        };
    }
    const id = ++sequence;
    return new Promise((resolve, reject) => {
        worker!.postMessage({ id, ...input }, transfer);
        const writes = input.action === "save" || input.action === "import" || (input.action === "rpc" && input.persist);
        pending.set(id, { resolve, reject, writes });
    });
}

export function hasPendingCollectionWrite(): boolean {
    for (const request of pending.values()) {
        if (request.writes) return true;
    }
    return false;
}

export interface PostProtoOptions {
    alertOnError?: boolean;
    persist?: boolean;
    editorWrite?: boolean;
}

const readOnlyMethods = new Set([
    "allBrowserColumns",
    "allTags",
    "browserRowForId",
    "buildSearchString",
    "cardStats",
    "cardsOfNote",
    "completeTag",
    "computeFsrsParams",
    "computeOptimalRetention",
    "evaluateParamsLegacy",
    "extractAvTags",
    "findNotes",
    "getAllConfig",
    "getCard",
    "getConfigBool",
    "getDeckConfigsForUpdate",
    "getDeckNames",
    "getEmptyCards",
    "getFieldNames",
    "getGraphPreferences",
    "getIgnoredBeforeCount",
    "getImageForOcclusion",
    "getImageOcclusionFields",
    "getImageOcclusionNote",
    "getNote",
    "getNotetype",
    "getNotetypeById",
    "getNotetypeNames",
    "getRetentionWorkload",
    "getUndoStatus",
    "graphs",
    "i18nResources",
    "joinSearchNodes",
    "renderExistingCard",
    "renderUncommittedCard",
    "searchCards",
    "searchNotes",
    "simulateFsrsReview",
    "simulateFsrsWorkload",
    "stripHtml",
]);

export async function postProto<T>(
    method: string,
    input: Message,
    outputType: { fromBinary(bytes: Uint8Array): T },
    options: PostProtoOptions = {},
): Promise<T> {
    try {
        const bytes = input.toBinary();
        const persist = options.persist ?? !readOnlyMethods.has(method);
        const output = await send({ action: "rpc", method, bytes, persist, editorWrite: options.editorWrite === true }, [bytes.buffer]);
        return outputType.fromBinary(output!);
    } catch (error) {
        if (options.alertOnError !== false) {
            window.dispatchEvent(new CustomEvent("anki:rpc-error", { detail: error }));
        }
        throw error;
    }
}

export function openCollection(): Promise<CollectionStorageIdentity> {
    return send({ action: "init", languages: navigator.languages });
}

export async function saveCollection(): Promise<void> {
    await send({ action: "save" });
}

export async function importPackage(file: File, withScheduling = false): Promise<ImportResponse["log"]> {
    const buffer = await file.arrayBuffer();
    const output = await send({ action: "import", bytes: new Uint8Array(buffer), withScheduling }, [buffer]);
    return ImportResponse.fromBinary(output!).log;
}

export async function readMedia(name: string): Promise<Uint8Array | null> {
    return (await send({ action: "media", name })) ?? null;
}

export async function stageImageForOcclusion(file: Blob, filename = "image.png"): Promise<string> {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const encodedPath = await send({ action: "stage-image", name: filename, bytes }, [bytes.buffer]);
    if (!encodedPath) throw new Error("Could not stage image for occlusion.");
    return new TextDecoder().decode(encodedPath);
}

export async function unstageImageForOcclusion(path: string): Promise<void> {
    await send({ action: "unstage-image", path });
}
