import { BackendError, BackendInit } from "../.build/generated/anki/backend_pb";
import { CloseCollectionRequest, CreateBackupRequest, OpenCollectionRequest } from "../.build/generated/anki/collection_pb";
import { Bool, String as StringResponse } from "../.build/generated/anki/generic_pb";
import {
    ExportCollectionPackageRequest,
    ImportAnkiPackageRequest,
    ImportCollectionPackageRequest,
} from "../.build/generated/anki/import_export_pb";
import routes from "../.build/generated/rpc.json";
import loadCore from "./core.mjs";
import type { CollectionStorageIdentity } from "./post";
import { collectionRoot } from "./profile-storage";

type SyncCallback = (error?: unknown) => void;
type IDBEntries = Record<string, { timestamp: Date }>;
type RemoteSet = { type: "remote"; db: IDBDatabase; entries: IDBEntries };

export interface BackupInfo {
    name: string;
    size: number;
    mtimeMs: number;
}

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
        stat(path: string): { size: number; mode: number; mtime: Date | number };
        isDir(mode: number): boolean;
        unlink(path: string): void;
        rmdir(path: string): void;
        analyzePath(path: string): { exists: boolean };
        utime(path: string, atime: number, mtime: number): void;
    };
    IDBFS: {
        getRemoteSet(mount: { mountpoint: string }, callback: (error: unknown, set: RemoteSet) => void): void;
        reconcile(local: { type: "local"; entries: IDBEntries }, remote: RemoteSet, callback: SyncCallback): void;
        DB_STORE_NAME: string;
        quit(): void;
        getDB(name: string, callback: (error: unknown, db: IDBDatabase) => void): void;
        storeLocalEntry(path: string, entry: unknown, callback: SyncCallback): void;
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
    | { action: "init"; languages: string[]; profileId: string }
    | { action: "save" }
    | { action: "rpc"; method: string; bytes: Uint8Array; persist: boolean; editorWrite: boolean }
    | { action: "import"; bytes: Uint8Array; withScheduling: boolean }
    | { action: "media"; name: string }
    | { action: "stageFile"; name: string; bytes: Uint8Array }
    | { action: "allocTempPath"; name: string }
    | { action: "readTempFile"; path: string; remove?: boolean }
    | { action: "removeTempFile"; path: string }
    | { action: "exportColpkg"; includeMedia: boolean; legacy: boolean }
    | { action: "importColpkg"; bytes: Uint8Array; backupBefore?: boolean; replaceMedia?: boolean }
    | { action: "createBackup"; force: boolean }
    | { action: "listBackups" }
    | { action: "readBackup"; name: string }
    | { action: "deleteBackup"; name: string }
    | { action: "restoreBackup"; name: string; backupBefore?: boolean }
    | { action: "stage-image"; name: string; bytes: Uint8Array }
    | { action: "unstage-image"; path: string }
);

type DispatchResult =
    | Uint8Array
    | string
    | BackupInfo[]
    | { created: boolean; backups: BackupInfo[] }
    | CollectionStorageIdentity
    | null
    | undefined;

const tempDir = "/tmp/anki";
let root: string;
let collectionPath: string;
let mediaFolderPath: string;
let mediaDbPath: string;
let trashFolderPath: string;
let backupsDir: string;
let core: CoreModule | undefined;
let storageIdentity: CollectionStorageIdentity | undefined;
let lastSave = 0;
let unsaved = false;
let rollbackError: Error | undefined;
let tempSequence = 0;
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

function ensureDir(module: CoreModule, path: string): void {
    if (!module.FS.analyzePath(path).exists) module.FS.mkdir(path);
}

function safeUnlink(module: CoreModule, path: string): void {
    if (module.FS.analyzePath(path).exists) module.FS.unlink(path);
}

function makeTempPath(name: string): string {
    const base = name.split(/[/\\]/).pop() || "file.tmp";
    const clean = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, "_").slice(0, 80) || "file.tmp";
    return `${tempDir}/${++tempSequence}-${clean}`;
}

function assertTempPath(path: string): void {
    if (!path.startsWith(tempDir + "/")) {
        throw new Error("Invalid temporary file path.");
    }
    const rest = path.slice(tempDir.length + 1);
    if (!rest || rest.includes("/") || rest.includes("\\") || rest.includes("\0") || rest === "." || rest === "..") {
        throw new Error("Invalid temporary file path.");
    }
}

function assertBackupName(name: string): string {
    if (!name || /[/\\\0]/.test(name) || name === "." || name === ".." || !name.endsWith(".colpkg")) {
        throw new Error("Invalid backup filename.");
    }
    return `${backupsDir}/${name}`;
}

function openBackendCollection(module: CoreModule): void {
    call(module, "openCollection", new OpenCollectionRequest({
        collectionPath,
        mediaFolderPath,
        mediaDbPath,
    }).toBinary());
}

function backupTimestampKey(name: string): string {
    return name.replace(/^(?:safety-)?backup-/, "");
}

function listBackupEntries(module: CoreModule): BackupInfo[] {
    ensureDir(module, backupsDir);
    const entries: BackupInfo[] = [];
    for (const name of module.FS.readdir(backupsDir)) {
        if (!name.endsWith(".colpkg")) continue;
        const fullPath = `${backupsDir}/${name}`;
        const stat = module.FS.stat(fullPath);
        const mtimeMs = stat.mtime instanceof Date ? stat.mtime.getTime() : Number(stat.mtime) * 1000;
        entries.push({ name, size: stat.size, mtimeMs });
    }
    entries.sort((a, b) =>
        backupTimestampKey(b.name).localeCompare(backupTimestampKey(a.name))
        || b.mtimeMs - a.mtimeMs
        || b.name.localeCompare(a.name),
    );
    return entries;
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

async function restoreSavedCollection(module: CoreModule): Promise<void> {
    core = undefined;
    call(module, "closeCollection", new Uint8Array());
    module.FS.unmount(root);
    module.FS.mount(module.IDBFS, {}, root);
    await sync(module, true);
    openBackendCollection(module);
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

async function restoreAttachment(module: CoreModule, name: string): Promise<void> {
    const { IDBFS, FS } = module;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        IDBFS.getDB(root, (error, db) => error ? reject(error) : resolve(db));
    });
    const store = db.transaction(IDBFS.DB_STORE_NAME, "readonly").objectStore(IDBFS.DB_STORE_NAME);
    await Promise.all([mediaDbPath, `${mediaFolderPath}/${name}`].map((path) => new Promise<void>((resolve, reject) => {
        const request = store.get(path);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            try {
                if (request.result) {
                    IDBFS.storeLocalEntry(path, request.result, (error) => error ? reject(error) : resolve());
                } else {
                    if (FS.analyzePath(path).exists) FS.unlink(path);
                    resolve();
                }
            } catch (error) {
                reject(error);
            }
        };
    })));
}

async function open(languages: string[], profileId: string): Promise<CollectionStorageIdentity> {
    if (!navigator.locks) throw new Error("Open this app over HTTPS or localhost to access browser storage.");
    root = collectionRoot(new URL(".", import.meta.url).pathname, profileId);
    collectionPath = root + "/collection.anki2";
    const markerPath = root + "/.collection-id";
    mediaFolderPath = root + "/collection.media";
    mediaDbPath = root + "/collection.media.db";
    trashFolderPath = root + "/media.trash";
    backupsDir = root + "/backups";
    return new Promise<CollectionStorageIdentity>((resolve, reject) => {
        void navigator.locks.request(root, { ifAvailable: true }, async (lock) => {
            if (!lock) {
                reject(new Error("The collection is open in another tab. Close that tab and reload."));
                return;
            }
            let module: CoreModule | undefined;
            try {
                module = await loadCore();
                // IDBFS suppresses individual request errors; abort the transaction instead.
                const { storeRemoteEntry, removeRemoteEntry } = module.IDBFS;
                module.IDBFS.storeRemoteEntry = (store, path, entry, callback) =>
                    abortOnWriteError(store, (done) => storeRemoteEntry(store, path, entry, done), callback);
                module.IDBFS.removeRemoteEntry = (store, path, callback) =>
                    abortOnWriteError(store, (done) => removeRemoteEntry(store, path, done), callback);
                module.FS.mkdir(root);
                module.FS.mount(module.IDBFS, {}, root);
                await sync(module, true);
                ensureDir(module, backupsDir);
                ensureDir(module, tempDir);
                const hadCollection = module.FS.analyzePath(collectionPath).exists;
                const existingId = hadCollection && module.FS.analyzePath(markerPath).exists
                    ? new TextDecoder().decode(module.FS.readFile(markerPath)) : "";
                const id = existingId || crypto.randomUUID();
                copyInput(module, new BackendInit({ preferredLangs: languages }).toBinary());
                if (module._core_init()) throw new Error(new TextDecoder().decode(copyOutput(module)));
                openBackendCollection(module);
                if (!existingId) module.FS.writeFile(markerPath, new TextEncoder().encode(id));
                await save(module);
                core = module;
                resolve({ id, hadCollection, hadMarker: !!existingId });
                // The worker holds the exclusive lock for its lifetime.
                await new Promise<never>(() => {});
            } catch (error) {
                module?.IDBFS.quit();
                unsaved = false;
                reject(error);
            }
        }).catch(reject);
    });
}

function removeTree(module: CoreModule, target: string): void {
    if (!module.FS.analyzePath(target).exists) return;
    const st = module.FS.stat(target);
    if (!module.FS.isDir(st.mode)) {
        safeUnlink(module, target);
        return;
    }
    for (const entry of module.FS.readdir(target)) {
        if (entry === "." || entry === "..") continue;
        removeTree(module, `${target}/${entry}`);
    }
    try {
        module.FS.rmdir(target);
    } catch {
        // ignore if already removed
    }
}

function copyDirectoryContents(module: CoreModule, srcDir: string, dstDir: string): void {
    if (!module.FS.analyzePath(srcDir).exists) return;
    ensureDir(module, dstDir);
    for (const entry of module.FS.readdir(srcDir)) {
        if (entry === "." || entry === "..") continue;
        const srcPath = `${srcDir}/${entry}`;
        const dstPath = `${dstDir}/${entry}`;
        const st = module.FS.stat(srcPath);
        if (module.FS.isDir(st.mode)) {
            copyDirectoryContents(module, srcPath, dstPath);
        } else {
            module.FS.writeFile(dstPath, module.FS.readFile(srcPath));
        }
    }
}

function replaceDirectoryContents(module: CoreModule, srcDir: string, dstDir: string): void {
    removeTree(module, dstDir);
    ensureDir(module, dstDir);
    copyDirectoryContents(module, srcDir, dstDir);
}

const SAFETY_BACKUP_PREFIX = "safety-backup-";
const MAX_SAFETY_BACKUPS = 10;

function nextSafetyBackupPath(module: CoreModule): string {
    ensureDir(module, backupsDir);
    let ms = Date.now();
    const pad = (n: number) => String(n).padStart(2, "0");
    while (true) {
        const d = new Date(ms);
        const name = `${SAFETY_BACKUP_PREFIX}${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.colpkg`;
        const full = `${backupsDir}/${name}`;
        if (!module.FS.analyzePath(full).exists) return full;
        ms += 1000;
    }
}

function pruneOldSafetyBackups(module: CoreModule, keepPaths: Set<string>): boolean {
    const entries = listBackupEntries(module).filter((entry) => entry.name.startsWith(SAFETY_BACKUP_PREFIX));
    if (entries.length <= MAX_SAFETY_BACKUPS) return false;
    let removed = false;
    for (const entry of entries.slice(MAX_SAFETY_BACKUPS)) {
        const full = `${backupsDir}/${entry.name}`;
        if (keepPaths.has(full)) continue;
        safeUnlink(module, full);
        removed = true;
    }
    return removed;
}

async function createFullSafetyBackup(module: CoreModule): Promise<string> {
    ensureDir(module, backupsDir);
    ensureDir(module, mediaFolderPath);
    const outPath = nextSafetyBackupPath(module);
    try {
        call(module, "exportCollectionPackage", new ExportCollectionPackageRequest({
            outPath,
            includeMedia: true,
            legacy: false,
        }).toBinary());
    } finally {
        openBackendCollection(module);
    }
    try {
        await save(module);
    } catch (error) {
        safeUnlink(module, outPath);
        unsaved = false;
        throw error;
    }
    return outPath;
}

async function importColpkgFromPath(module: CoreModule, backupPath: string, backupBefore: boolean, replaceMedia = false): Promise<void> {
    const stageDir = makeTempPath("colpkg-stage");
    const stageCol = `${stageDir}/collection.anki2`;
    const stageMedia = `${stageDir}/collection.media`;
    const stageMediaDb = `${stageDir}/collection.media.db`;
    const rollbackDir = makeTempPath("colpkg-rollback");
    const rollbackCol = `${rollbackDir}/collection.anki2`;
    const rollbackMedia = `${rollbackDir}/collection.media`;
    const rollbackMediaDb = `${rollbackDir}/collection.media.db`;
    ensureDir(module, stageDir);
    ensureDir(module, stageMedia);
    ensureDir(module, rollbackDir);
    ensureDir(module, rollbackMedia);
    let safetyPath: string | null = null;
    let swapped = false;
    let closed = false;
    let hadMediaDb = false;
    try {
        // 1. Validate and extract the package into an isolated staging directory
        //    before creating a safety backup or touching any live files.
        call(module, "closeCollection", new CloseCollectionRequest({ downgradeToSchema11: false }).toBinary());
        closed = true;
        call(module, "importCollectionPackage", new ImportCollectionPackageRequest({
            colPath: stageCol,
            backupPath,
            mediaFolder: stageMedia,
            mediaDb: stageMediaDb,
        }).toBinary());
        openBackendCollection(module);
        closed = false;

        // 2. Package is valid: now create the full-media safety backup if requested.
        if (backupBefore) {
            safetyPath = await createFullSafetyBackup(module);
        }

        // 3. Snapshot live files for atomic rollback, then swap in staged files.
        hadMediaDb = module.FS.analyzePath(mediaDbPath).exists;
        call(module, "closeCollection", new CloseCollectionRequest({ downgradeToSchema11: false }).toBinary());
        closed = true;
        if (module.FS.analyzePath(collectionPath).exists) {
            module.FS.writeFile(rollbackCol, module.FS.readFile(collectionPath));
        }
        copyDirectoryContents(module, mediaFolderPath, rollbackMedia);
        if (hadMediaDb) {
            module.FS.writeFile(rollbackMediaDb, module.FS.readFile(mediaDbPath));
        }

        // Stage succeeded: replace live collection. Cloud snapshots replace media exactly;
        // media-less local backups merge so they leave existing collection.media intact.
        swapped = true;
        safeUnlink(module, `${collectionPath}-journal`);
        safeUnlink(module, `${collectionPath}-wal`);
        safeUnlink(module, `${collectionPath}-shm`);
        module.FS.writeFile(collectionPath, module.FS.readFile(stageCol));
        if (replaceMedia) replaceDirectoryContents(module, stageMedia, mediaFolderPath);
        else copyDirectoryContents(module, stageMedia, mediaFolderPath);
        if (module.FS.analyzePath(stageMediaDb).exists) {
            module.FS.writeFile(mediaDbPath, module.FS.readFile(stageMediaDb));
        } else if (replaceMedia) {
            safeUnlink(module, mediaDbPath);
        }
        openBackendCollection(module);
        closed = false;
        await save(module);
    } catch (error) {
        if (swapped) {
            if (!closed) {
                try {
                    call(module, "closeCollection", new CloseCollectionRequest({ downgradeToSchema11: false }).toBinary());
                    closed = true;
                } catch {
                    // ignore if already closed
                }
            }
            safeUnlink(module, `${collectionPath}-journal`);
            safeUnlink(module, `${collectionPath}-wal`);
            safeUnlink(module, `${collectionPath}-shm`);
            if (module.FS.analyzePath(rollbackCol).exists) {
                module.FS.writeFile(collectionPath, module.FS.readFile(rollbackCol));
            }
            replaceDirectoryContents(module, rollbackMedia, mediaFolderPath);
            if (hadMediaDb && module.FS.analyzePath(rollbackMediaDb).exists) {
                module.FS.writeFile(mediaDbPath, module.FS.readFile(rollbackMediaDb));
            } else {
                safeUnlink(module, mediaDbPath);
            }
            unsaved = false;
        }
        if (closed) {
            openBackendCollection(module);
        }
        throw error;
    } finally {
        removeTree(module, stageDir);
        removeTree(module, rollbackDir);
    }
    if (safetyPath) {
        try {
            if (pruneOldSafetyBackups(module, new Set([safetyPath]))) {
                await save(module);
            }
        } catch {
            // Non-fatal: the collection replacement already persisted.
        }
    }
}

async function dispatch(request: Request): Promise<DispatchResult> {
    if (request.action === "init") {
        storageIdentity ??= await open(request.languages, request.profileId);
        return storageIdentity;
    }
    const module = core;
    if (!module) throw new Error("The collection is not open.");
    if (rollbackError) throw rollbackError;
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
                catch (error) {
                    if (request.method !== "addMediaFile") {
                        throw new RpcSaveError(error instanceof Error ? error.message : String(error));
                    }
                    try {
                        await restoreAttachment(module, StringResponse.fromBinary(result).val);
                        unsaved = false;
                    } catch {
                        rollbackError = new Error("Could not roll back the attachment. Reload to restore the last saved collection.");
                        throw rollbackError;
                    }
                    throw error;
                }
            }
            return result;
        }
        case "import": {
            const packagePath = `${tempDir}/import.apkg`;
            module.FS.writeFile(packagePath, request.bytes);
            try {
                const result = call(module, "importAnkiPackage", new ImportAnkiPackageRequest({
                    packagePath,
                    options: { withScheduling: request.withScheduling },
                }).toBinary());
                await save(module);
                return result;
            } finally {
                safeUnlink(module, packagePath);
            }
        }
        case "media": {
            if (!request.name || /[/\\\0]/.test(request.name) || [".", ".."].includes(request.name)) return null;
            const path = `${mediaFolderPath}/${request.name}`;
            return module.FS.analyzePath(path).exists ? module.FS.readFile(path) : null;
        }
        case "stageFile": {
            ensureDir(module, tempDir);
            const path = makeTempPath(request.name);
            module.FS.writeFile(path, request.bytes);
            return path;
        }
        case "allocTempPath": {
            ensureDir(module, tempDir);
            return makeTempPath(request.name);
        }
        case "readTempFile": {
            assertTempPath(request.path);
            const data = module.FS.readFile(request.path);
            if (request.remove !== false) safeUnlink(module, request.path);
            return data;
        }
        case "removeTempFile": {
            assertTempPath(request.path);
            safeUnlink(module, request.path);
            return;
        }
        case "exportColpkg": {
            ensureDir(module, tempDir);
            ensureDir(module, mediaFolderPath);
            const outPath = makeTempPath("collection.colpkg");
            let data: Uint8Array;
            try {
                call(module, "exportCollectionPackage", new ExportCollectionPackageRequest({
                    outPath,
                    includeMedia: request.includeMedia,
                    legacy: request.legacy,
                }).toBinary());
                data = module.FS.readFile(outPath);
            } finally {
                safeUnlink(module, outPath);
                openBackendCollection(module);
            }
            await save(module);
            return data;
        }
        case "importColpkg": {
            ensureDir(module, tempDir);
            const packagePath = makeTempPath("import.colpkg");
            module.FS.writeFile(packagePath, request.bytes);
            try {
                await importColpkgFromPath(module, packagePath, request.backupBefore !== false, request.replaceMedia === true);
            } finally {
                safeUnlink(module, packagePath);
            }
            return;
        }
        case "createBackup": {
            ensureDir(module, backupsDir);
            const out = call(module, "createBackup", new CreateBackupRequest({
                backupFolder: backupsDir,
                force: request.force,
                waitForCompletion: true,
            }).toBinary());
            const created = Bool.fromBinary(out).val;
            if (created) await save(module);
            return { created, backups: listBackupEntries(module) };
        }
        case "listBackups": {
            return listBackupEntries(module);
        }
        case "readBackup": {
            const path = assertBackupName(request.name);
            if (!module.FS.analyzePath(path).exists) throw new Error(`Backup not found: ${request.name}`);
            return module.FS.readFile(path);
        }
        case "deleteBackup": {
            const path = assertBackupName(request.name);
            safeUnlink(module, path);
            await save(module);
            return listBackupEntries(module);
        }
        case "restoreBackup": {
            const path = assertBackupName(request.name);
            if (!module.FS.analyzePath(path).exists) throw new Error(`Backup not found: ${request.name}`);
            ensureDir(module, tempDir);
            const staged = makeTempPath(request.name);
            module.FS.writeFile(staged, module.FS.readFile(path));
            try {
                await importColpkgFromPath(module, staged, request.backupBefore !== false);
            } finally {
                safeUnlink(module, staged);
            }
            return;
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
            self.postMessage({ id: data.id, data: result, unsaved }, { transfer });
        } catch (error) {
            if (error instanceof WebAssembly.RuntimeError) console.error(error);
            self.postMessage({
                id: data.id, error: error instanceof Error ? error.message : String(error),
                retryEditorWrite: error instanceof RetryEditorWrite,
                mutationApplied: error instanceof RpcSaveError,
                unsaved,
            });
        }
    });
};
