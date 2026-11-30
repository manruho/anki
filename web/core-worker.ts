import { BackendError, BackendInit } from "../.build/generated/anki/backend_pb";
import { OpenCollectionRequest } from "../.build/generated/anki/collection_pb";
import { String as ProtoString } from "../.build/generated/anki/generic_pb";
import { ImportAnkiPackageRequest } from "../.build/generated/anki/import_export_pb";
import { TrashMediaFilesRequest } from "../.build/generated/anki/media_pb";
import routes from "../.build/generated/rpc.json";
import loadCore from "./core.mjs";

type SyncCallback = (error?: unknown) => void;
type IDBEntries = Record<string, { timestamp: Date }>;
type RemoteSet = { type: "remote"; db: IDBDatabase; entries: IDBEntries };

interface CoreModule {
    HEAPU8: Uint8Array;
    FS: {
        mkdir(path: string): void;
        mount(driver: unknown, options: object, path: string): void;
        syncfs(populate: boolean, callback: (error: unknown) => void): void;
        writeFile(path: string, bytes: Uint8Array): void;
        readFile(path: string): Uint8Array;
        unlink(path: string): void;
        analyzePath(path: string): { exists: boolean };
        utime(path: string, atime: number, mtime: number): void;
    };
    IDBFS: {
        getRemoteSet(mount: { mountpoint: string }, callback: (error: unknown, set: RemoteSet) => void): void;
        reconcile(local: { type: "local"; entries: IDBEntries }, remote: RemoteSet, callback: SyncCallback): void;
        storeRemoteEntry(store: IDBObjectStore, path: string, entry: unknown, callback: SyncCallback): void;
        removeRemoteEntry(store: IDBObjectStore, path: string, callback: SyncCallback): void;
    };
    _core_init(): number;
    _core_input(length: number): number;
    _core_call(service: number, method: number): number;
    _core_output(): number;
    _core_output_len(): number;
}

type Request = { id: number } & (
    | { action: "init"; languages: string[] }
    | { action: "save" }
    | { action: "rpc"; method: string; bytes: Uint8Array; persist: boolean; editorWrite: boolean }
    | { action: "import"; bytes: Uint8Array }
    | { action: "media"; name: string }
);

const root = "/anki-" + encodeURIComponent(new URL(".", import.meta.url).pathname);
const collectionPath = root + "/collection.anki2";
const mediaFolderPath = root + "/collection.media";
const trashFolderPath = root + "/media.trash";
const mediaDbPath = root + "/collection.media.db";
let core: CoreModule | undefined;
let lastSave = 0;
let unsaved = false;
let recoveringEditorSave = false;
const mediaRecoveryMethods = new Set(["checkMedia", "trashMediaFiles", "restoreTrash", "emptyTrash"]);
const stagedTrashSources = new Set<string>();
const editorWriteNames = new Map([
    ["addNote", "Add note"], ["updateNotes", "Edit note"], ["changeNotetype", "Change note type"],
]);
class RetryEditorWrite extends Error {}

function copyInput(module: CoreModule, bytes: Uint8Array): void {
    const ptr = module._core_input(bytes.length);
    module.HEAPU8.set(bytes, ptr);
}

function copyOutput(module: CoreModule): Uint8Array {
    const ptr = module._core_output();
    return module.HEAPU8.slice(ptr, ptr + module._core_output_len());
}

function call(module: CoreModule, method: string, bytes: Uint8Array): Uint8Array {
    if (!Object.hasOwn(routes, method)) throw new Error(`Backend method is unavailable: ${method}`);
    const [service, command] = routes[method as keyof typeof routes];
    copyInput(module, bytes);
    const error = module._core_call(service, command);
    const output = copyOutput(module);
    if (error) {
        const detail = BackendError.fromBinary(output);
        throw new Error(detail.context ? `${detail.message}\n${detail.context}` : detail.message);
    }
    return output;
}

function sync(module: CoreModule, populate: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
        module.FS.syncfs(populate, (error) => error ? reject(error) : resolve());
    });
}

function abortOnWriteError(store: IDBObjectStore, operation: (done: SyncCallback) => void, callback: SyncCallback): void {
    const done = (error?: unknown) => {
        if (error) {
            try {
                store.transaction.abort();
            } catch (abortError) {
                if (!(abortError instanceof DOMException) || abortError.name !== "InvalidStateError") {
                    callback(abortError);
                    return;
                }
            }
        }
        callback(error);
    };
    try {
        operation(done);
    } catch (error) {
        done(error);
    }
}

async function save(module: CoreModule): Promise<void> {
    unsaved = true;
    // IDBFS reconciles by mtime. Always advance database mtimes even if
    // SQLite wrote twice in the same millisecond.
    lastSave = Math.max(Date.now(), lastSave + 1);
    for (const path of [collectionPath, mediaDbPath]) {
        if (module.FS.analyzePath(path).exists) module.FS.utime(path, lastSave, lastSave);
    }
    try {
        await sync(module, false);
        unsaved = false;
        recoveringEditorSave = false;
        stagedTrashSources.clear();
    } catch {
        throw new Error("Could not save the collection to this browser. Free up browser storage and retry, or reload to restore the last saved collection.");
    }
}

function persistTrashDeletion(module: CoreModule): Promise<void> {
    return new Promise((resolve, reject) => {
        module.IDBFS.getRemoteSet({ mountpoint: root }, (error, remote) => {
            if (error) return reject(error);
            const entries = Object.fromEntries(Object.entries(remote.entries).filter(([path]) =>
                (path.startsWith(trashFolderPath + "/") || stagedTrashSources.has(path))
                && !module.FS.analyzePath(path).exists,
            ));
            module.IDBFS.reconcile({ type: "local", entries: {} }, { ...remote, entries },
                (error) => error ? reject(error) : resolve());
        });
    });
}

async function saveEditorWrite(module: CoreModule, method: string, bytes: Uint8Array): Promise<Uint8Array> {
    const name = editorWriteNames.get(method);
    if (!name) throw new Error(`Unexpected editor write: ${method}`);
    // Isolate this edit from the preceding undo step, including coalesced note updates.
    const step = call(module, "addCustomUndoEntry", new ProtoString({ val: name }).toBinary());
    let result: Uint8Array;
    try {
        result = call(module, method, bytes);
    } catch (error) {
        call(module, "undo", new Uint8Array());
        throw error;
    }
    call(module, "mergeUndoEntries", step);
    try {
        await save(module);
    } catch (error) {
        call(module, "undo", new Uint8Array());
        unsaved = false;
        recoveringEditorSave = true;
        throw new RetryEditorWrite(error instanceof Error ? error.message : String(error));
    }
    return result;
}

async function open(languages: string[]): Promise<void> {
    if (!navigator.locks) throw new Error("Open this app over HTTPS or localhost to access browser storage.");
    await new Promise<void>((resolve, reject) => {
        void navigator.locks.request(root, { ifAvailable: true }, async (lock) => {
            if (!lock) {
                reject(new Error("The collection is open in another tab. Close that tab and reload."));
                return;
            }
            try {
                const module: CoreModule = await loadCore();
                // IDBFS suppresses individual request errors; abort the transaction instead.
                const { storeRemoteEntry, removeRemoteEntry } = module.IDBFS;
                module.IDBFS.storeRemoteEntry = (store, path, entry, callback) =>
                    abortOnWriteError(store, (done) => storeRemoteEntry(store, path, entry, done), callback);
                module.IDBFS.removeRemoteEntry = (store, path, callback) =>
                    abortOnWriteError(store, (done) => removeRemoteEntry(store, path, done), callback);
                module.FS.mkdir(root);
                module.FS.mount(module.IDBFS, {}, root);
                await sync(module, true);
                module.FS.mkdir("/tmp/anki");
                copyInput(module, new BackendInit({ preferredLangs: languages }).toBinary());
                if (module._core_init()) throw new Error(new TextDecoder().decode(copyOutput(module)));
                call(module, "openCollection", new OpenCollectionRequest({
                    collectionPath,
                    mediaFolderPath,
                    mediaDbPath,
                }).toBinary());
                await save(module);
                core = module;
                resolve();
                // The worker holds the exclusive lock for its lifetime.
                await new Promise<never>(() => {});
            } catch (error) {
                reject(error);
            }
        }).catch(reject);
    });
}

async function dispatch(request: Request): Promise<Uint8Array | null | undefined> {
    if (request.action === "init") {
        if (!core) await open(request.languages);
        return;
    }
    const module = core;
    if (!module) throw new Error("The collection is not open.");
    if (request.action === "save") {
        await save(module);
        return;
    }
    const mediaRecovery = recoveringEditorSave && request.action === "rpc" && mediaRecoveryMethods.has(request.method);
    if (unsaved && !mediaRecovery) await save(module);
    switch (request.action) {
        case "rpc": {
            if (request.editorWrite) return saveEditorWrite(module, request.method, request.bytes);
            const result = call(module, request.method, request.bytes);
            if (mediaRecovery) {
                if (request.method === "trashMediaFiles") {
                    for (const name of TrashMediaFilesRequest.fromBinary(request.bytes).fnames) {
                        stagedTrashSources.add(`${mediaFolderPath}/${name}`);
                    }
                } else if (request.method === "restoreTrash") {
                    stagedTrashSources.clear();
                } else if (request.method === "emptyTrash") {
                    await persistTrashDeletion(module);
                    stagedTrashSources.clear();
                }
            } else if (request.persist) {
                await save(module);
            }
            return result;
        }
        case "import": {
            const packagePath = "/tmp/anki/import.apkg";
            module.FS.writeFile(packagePath, request.bytes);
            try {
                call(module, "importAnkiPackage", new ImportAnkiPackageRequest({ packagePath }).toBinary());
                await save(module);
            } finally {
                module.FS.unlink(packagePath);
            }
            return;
        }
        case "media": {
            if (!request.name || /[\/\\\0]/.test(request.name) || [".", ".."].includes(request.name)) return null;
            const path = `${mediaFolderPath}/${request.name}`;
            return module.FS.analyzePath(path).exists ? module.FS.readFile(path) : null;
        }
    }
}

let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
    queue = queue.then(async () => {
        try {
            const result = await dispatch(data);
            const transfer = result ? [result.buffer] : [];
            self.postMessage({ id: data.id, data: result }, { transfer });
        } catch (error) {
            if (error instanceof WebAssembly.RuntimeError) console.error(error);
            self.postMessage({
                id: data.id, error: error instanceof Error ? error.message : String(error),
                retryEditorWrite: error instanceof RetryEditorWrite,
            });
        }
    });
};
