import type { Message } from "@bufbuild/protobuf";

type WorkerAction =
    | { action: "init"; languages: readonly string[] }
    | { action: "save" }
    | { action: "rpc"; method: string; bytes: Uint8Array; persist: boolean }
    | { action: "import"; bytes: Uint8Array }
    | { action: "media"; name: string };

export interface CollectionStorageIdentity {
    id: string;
    hadCollection: boolean;
    hadMarker: boolean;
}

type BinaryResult = Uint8Array | null | undefined;
type WorkerResult = BinaryResult | CollectionStorageIdentity;
type Reply = { id: number; data?: WorkerResult; error?: string };
const pending = new Map<number, { resolve: (value: WorkerResult) => void; reject: (reason: Error) => void }>();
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
            if (data.error !== undefined) request.reject(new Error(data.error));
            else request.resolve(data.data);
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
        pending.set(id, { resolve, reject });
        worker!.postMessage({ id, ...input }, transfer);
    });
}

export interface PostProtoOptions {
    alertOnError?: boolean;
    persist?: boolean;
}

const readOnlyMethods = new Set(["cardStats", "getGraphPreferences", "graphs", "i18nResources", "searchCards"]);

export async function postProto<T>(
    method: string,
    input: Message,
    outputType: { fromBinary(bytes: Uint8Array): T },
    options: PostProtoOptions = {},
): Promise<T> {
    try {
        const bytes = input.toBinary();
        const persist = options.persist ?? !readOnlyMethods.has(method);
        const output = await send({ action: "rpc", method, bytes, persist }, [bytes.buffer]);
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

export async function importPackage(file: File): Promise<void> {
    const buffer = await file.arrayBuffer();
    await send({ action: "import", bytes: new Uint8Array(buffer) }, [buffer]);
}

export async function readMedia(name: string): Promise<Uint8Array | null> {
    return (await send({ action: "media", name })) ?? null;
}
