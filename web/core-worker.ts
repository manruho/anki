import { BackendError, BackendInit } from "../.build/generated/anki/backend_pb";
import { OpenCollectionRequest } from "../.build/generated/anki/collection_pb";
import { ImportAnkiPackageRequest } from "../.build/generated/anki/import_export_pb";
import routes from "../.build/generated/rpc.json";
import loadCore from "./core.mjs";
import type { CollectionStorageIdentity } from "./post";

type SyncCallback = (error?: unknown) => void;
type IDBEntries = Record<string, { timestamp: Date }>;
type RemoteSet = { type: "remote"; db: IDBDatabase; entries: IDBEntries };

interface CoreModule {
    HEAPU8: Uint8Array;
    FS: {
        mkdir(path: string): void;
        mount(driver: unknown, options: object, path: string): void;
        unmount(path: string): void;
        syncfs(populate: boolean, callback: (error: unknown) => void): void;
        writeFile(path: string, bytes: Uint8Array): void;
        readFile(path: string): Uint8Array;
        readdir(path: string): string[];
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
    | { action: "import"; bytes: Uint8Array; withScheduling: boolean }
    | { action: "media"; name: string }
    | { action: "stage-image"; name: string; bytes: Uint8Array }
    | { action: "unstage-image"; path: string }
);

const root = "/anki-" + encodeURIComponent(new URL(".", import.meta.url).pathname);
const collectionPath = root + "/collection.anki2";
const markerPath = root + "/.collection-id";
const mediaFolderPath = root + "/collection.media";
const mediaDbPath = root + "/collection.media.db";
const trashFolderPath = root + "/media.trash";
let core: CoreModule | undefined;
let storageIdentity: CollectionStorageIdentity | undefined;
let lastSave = 0;
let unsaved = false;
const mediaWrites = new Set(["checkMedia", "trashMediaFiles", "restoreTrash"]);
class RetryEditorWrite extends Error {}
class RpcSaveError extends Error {}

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

async function save(module: CoreModule, updatedDatabases = [collectionPath, mediaDbPath]): Promise<void> {
    unsaved = true;
    // IDBFS reconciles by mtime. Always advance database mtimes even if
    // SQLite wrote twice in the same millisecond.
    lastSave = Math.max(Date.now(), lastSave + 1);
    for (const path of updatedDatabases) {
        if (module.FS.analyzePath(path).exists) module.FS.utime(path, lastSave, lastSave);
    }
    try {
        await sync(module, false);
        unsaved = false;
    } catch {
        throw new Error("Could not save the collection to this browser. Free up browser storage and retry, or reload to restore the last saved collection.");
    }
}

function openCoreCollection(module: CoreModule): void {
    call(module, "openCollection", new OpenCollectionRequest({
        collectionPath, mediaFolderPath, mediaDbPath,
    }).toBinary());
}

async function restoreSavedCollection(module: CoreModule): Promise<void> {
    core = undefined;
    call(module, "closeCollection", new Uint8Array());
    module.FS.unmount(root);
    module.FS.mount(module.IDBFS, {}, root);
    await sync(module, true);
    openCoreCollection(module);
    unsaved = false;
    core = module;
}

async function emptyMediaTrash(module: CoreModule): Promise<Uint8Array> {
    const prefix = trashFolderPath + "/";
    await new Promise<void>((resolve, reject) => {
        module.IDBFS.getRemoteSet({ mountpoint: root }, (error, remote) => {
            if (error) return reject(error);
            const entries = Object.fromEntries(Object.entries(remote.entries)
                .filter(([path]) => path.startsWith(prefix)));
            module.IDBFS.reconcile({ type: "local", entries: {} }, { ...remote, entries },
                (error) => error ? reject(error) : resolve());
        });
    });
    if (module.FS.analyzePath(trashFolderPath).exists) {
        for (const name of module.FS.readdir(trashFolderPath)) {
            if (name !== "." && name !== "..") module.FS.unlink(prefix + name);
        }
    }
    return new Uint8Array();
}

async function writeCollection(
    module: CoreModule, request: Extract<Request, { action: "rpc" }>,
): Promise<Uint8Array> {
    try {
        const result = call(module, request.method, request.bytes);
        await save(module,
            request.method === "trashMediaFiles" || request.method === "restoreTrash" ? [mediaDbPath]
                : undefined,
        );
        return result;
    } catch (error) {
        const saveFailed = unsaved;
        await restoreSavedCollection(module);
        if (saveFailed && request.editorWrite) {
            throw new RetryEditorWrite(error instanceof Error ? error.message : String(error));
        }
        throw error;
    }
}

async function open(languages: string[]): Promise<CollectionStorageIdentity> {
    if (!navigator.locks) throw new Error("Open this app over HTTPS or localhost to access browser storage.");
    return new Promise<CollectionStorageIdentity>((resolve, reject) => {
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
                const hadCollection = module.FS.analyzePath(collectionPath).exists;
                const existingId = hadCollection && module.FS.analyzePath(markerPath).exists
                    ? new TextDecoder().decode(module.FS.readFile(markerPath)) : "";
                const id = existingId || crypto.randomUUID();
                module.FS.mkdir("/tmp/anki");
                copyInput(module, new BackendInit({ preferredLangs: languages }).toBinary());
                if (module._core_init()) throw new Error(new TextDecoder().decode(copyOutput(module)));
                openCoreCollection(module);
                if (!existingId) module.FS.writeFile(markerPath, new TextEncoder().encode(id));
                await save(module);
                core = module;
                resolve({ id, hadCollection, hadMarker: !!existingId });
                // The worker holds the exclusive lock for its lifetime.
                await new Promise<never>(() => {});
            } catch (error) {
                reject(error);
            }
        }).catch(reject);
    });
}

async function dispatch(request: Request): Promise<Uint8Array | CollectionStorageIdentity | null | undefined> {
    if (request.action === "init") {
        storageIdentity ??= await open(request.languages);
        return storageIdentity;
    }
    const module = core;
    if (!module) throw new Error("The collection is not open.");
    if (request.action === "save") {
        await save(module);
        return;
    }
    if (request.action === "rpc" && request.method === "emptyTrash") return emptyMediaTrash(module);
    if (unsaved) await save(module);
    switch (request.action) {
        case "rpc": {
            if (request.editorWrite || (request.persist && mediaWrites.has(request.method))) {
                return writeCollection(module, request);
            }
            const result = call(module, request.method, request.bytes);
            if (request.persist) {
                try { await save(module); }
                catch (error) { throw new RpcSaveError(error instanceof Error ? error.message : String(error)); }
            }
            return result;
        }
        case "import": {
            const packagePath = "/tmp/anki/import.apkg";
            module.FS.writeFile(packagePath, request.bytes);
            try {
                const result = call(module, "importAnkiPackage", new ImportAnkiPackageRequest({
                    packagePath,
                    options: { withScheduling: request.withScheduling },
                }).toBinary());
                await save(module);
                return result;
            } finally {
                module.FS.unlink(packagePath);
            }
        }
        case "media": {
            if (!request.name || /[\/\\\0]/.test(request.name) || [".", ".."].includes(request.name)) return null;
            const path = `${mediaFolderPath}/${request.name}`;
            return module.FS.analyzePath(path).exists ? module.FS.readFile(path) : null;
        }
        case "stage-image": {
            const dir = "/tmp/anki/io";
            if (!module.FS.analyzePath(dir).exists) module.FS.mkdir(dir);
            const rawName = request.name.split(/[\\/]/).pop() ?? "image.png";
            const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_") || "image.png";
            const extMatch = /\.([a-zA-Z0-9]+)$/.exec(safeName);
            const ext = extMatch?.[1]?.toLowerCase() ?? "";
            const allowed = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "avif"]);
            const baseName = extMatch ? safeName.slice(0, -extMatch[0].length) : safeName;
            const finalName = allowed.has(ext) ? `${baseName}.${ext}` : `${safeName}.png`;
            const uniqueName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${finalName}`;
            const path = `${dir}/${uniqueName}`;
            module.FS.writeFile(path, request.bytes);
            return new TextEncoder().encode(path);
        }
        case "unstage-image": {
            if (request.path.startsWith("/tmp/anki/io/") && !request.path.includes("..") && module.FS.analyzePath(request.path).exists) {
                module.FS.unlink(request.path);
            }
            return;
        }
    }
}

let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
    queue = queue.then(async () => {
        try {
            const result = await dispatch(data);
            const transfer = result instanceof Uint8Array ? [result.buffer] : [];
            self.postMessage({ id: data.id, data: result }, { transfer });
        } catch (error) {
            if (error instanceof WebAssembly.RuntimeError) console.error(error);
            self.postMessage({
                id: data.id, error: error instanceof Error ? error.message : String(error),
                retryEditorWrite: error instanceof RetryEditorWrite,
                mutationApplied: error instanceof RpcSaveError,
            });
        }
    });
};
