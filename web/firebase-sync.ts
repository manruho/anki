import { getApps, initializeApp, type FirebaseApp } from "@firebase/app";
import {
    connectAuthEmulator,
    getAuth,
    GoogleAuthProvider,
    onAuthStateChanged,
    signInWithPopup,
    signOut,
    type Auth,
    type User,
} from "@firebase/auth";
import {
    connectFirestoreEmulator,
    collection,
    deleteDoc,
    doc,
    getDoc,
    getDocFromServer,
    getDocsFromServer,
    getFirestore,
    limit,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    Timestamp,
    where,
    type Firestore,
} from "@firebase/firestore";
import { connectStorageEmulator, deleteObject, getBytes, getStorage, ref, uploadBytes, type FirebaseStorage } from "@firebase/storage";
import { uiText } from "./ui-i18n";

const env: Record<string, string | undefined> = {
    VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
    VITE_FIREBASE_STORAGE_BUCKET: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    VITE_FIREBASE_EMULATOR_HOST: import.meta.env.VITE_FIREBASE_EMULATOR_HOST,
};

const envNames = {
    apiKey: "VITE_FIREBASE_API_KEY",
    authDomain: "VITE_FIREBASE_AUTH_DOMAIN",
    projectId: "VITE_FIREBASE_PROJECT_ID",
    appId: "VITE_FIREBASE_APP_ID",
    storageBucket: "VITE_FIREBASE_STORAGE_BUCKET",
    messagingSenderId: "VITE_FIREBASE_MESSAGING_SENDER_ID",
    emulatorHost: "VITE_FIREBASE_EMULATOR_HOST",
} as const;

type RequiredConfigKey = "apiKey" | "projectId" | "appId" | "storageBucket";

function envValue(key: keyof typeof envNames): string {
    return env[envNames[key]]?.trim() ?? "";
}

export function firebaseConfigState(): { configured: boolean; missing: string[] } {
    const required: RequiredConfigKey[] = ["apiKey", "projectId", "appId", "storageBucket"];
    const missing = required.filter((key) => !envValue(key)).map((key) => envNames[key]);
    return { configured: missing.length === 0, missing };
}

function firebaseConfig(): Record<string, string> {
    const projectId = envValue("projectId");
    const config: Record<string, string> = {
        apiKey: envValue("apiKey"),
        authDomain: envValue("authDomain") || `${projectId}.firebaseapp.com`,
        projectId,
        appId: envValue("appId"),
        storageBucket: envValue("storageBucket"),
    };
    if (envValue("messagingSenderId")) config.messagingSenderId = envValue("messagingSenderId");
    return config;
}

interface FirebaseServices {
    app: FirebaseApp;
    auth: Auth;
    firestore: Firestore;
    storage: FirebaseStorage;
}

let services: FirebaseServices | undefined;

function firebaseServices(): FirebaseServices {
    if (!firebaseConfigState().configured) {
        throw new Error(uiText("Firebase sync is not configured for this deployment.", "このサイトでは Firebase 同期が設定されていません。"));
    }
    if (!services) {
        const app = getApps()[0] ?? initializeApp(firebaseConfig());
        services = {
            app,
            auth: getAuth(app),
            firestore: getFirestore(app),
            storage: getStorage(app),
        };
        const emulatorHost = envValue("emulatorHost");
        if (emulatorHost) {
            connectAuthEmulator(services.auth, `http://${emulatorHost}:9099`, { disableWarnings: true });
            connectFirestoreEmulator(services.firestore, emulatorHost, 8080);
            connectStorageEmulator(services.storage, emulatorHost, 9199);
        }
    }
    return services;
}

export interface SyncUser {
    uid: string;
    email: string;
    displayName: string;
}

function publicUser(user: User): SyncUser {
    return {
        uid: user.uid,
        email: user.email ?? "",
        displayName: user.displayName ?? user.email ?? user.uid,
    };
}

export function observeSyncUser(callback: (user: SyncUser | null) => void): () => void {
    return onAuthStateChanged(firebaseServices().auth, (user) => callback(user ? publicUser(user) : null));
}

export async function signInWithGoogle(): Promise<void> {
    const provider = new GoogleAuthProvider();
    provider.addScope("email");
    provider.addScope("profile");
    await signInWithPopup(firebaseServices().auth, provider);
}

export async function signOutOfSync(): Promise<void> {
    await signOut(firebaseServices().auth);
}

export interface SnapshotMetadata {
    formatVersion: number;
    slot: string;
    size: number;
    sha256: string;
    uploadedAtMs: number;
    uploaderUid: string;
    uploaderEmail: string;
    objectName?: string;
}

function requireUser(expectedUid?: string): SyncUser {
    const user = firebaseServices().auth.currentUser;
    if (!user) throw new Error(uiText("Sign in with Google before syncing.", "同期するには Google でログインしてください。"));
    if (expectedUid && user.uid !== expectedUid) {
        throw new Error(uiText("The signed-in Google account changed during sync. Try the operation again.", "同期中に Google アカウントが切り替わりました。もう一度お試しください。"));
    }
    return publicUser(user);
}

export function normalizeSyncSlot(value: string): string {
    const slot = value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slot)) {
        throw new Error(uiText("Use 1–64 letters (a–z), numbers, hyphens, or underscores. Start with a letter or number.",
            "同期先は半角英数字から始め、半角英数字・ハイフン・アンダースコアの1〜64文字で入力してください。"));
    }
    return slot;
}

function snapshotDocument(slot: string, user = requireUser()) {
    return doc(firebaseServices().firestore, "users", user.uid, "syncSlots", slot);
}

function snapshotObject(slot: string, user = requireUser(), objectName = "latest.colpkg") {
    return ref(firebaseServices().storage, `users/${user.uid}/syncSlots/${slot}/${objectName}`);
}

function validSnapshotObjectName(value: unknown): value is string {
    return typeof value === "string" && (value === "latest.colpkg" || /^[a-f0-9]{64}[.]colpkg$/.test(value));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseSnapshotMetadata(data: unknown, slot: string): SnapshotMetadata {
    const value = data as Partial<SnapshotMetadata> | undefined;
    if (!value || value.formatVersion !== 1 || value.slot !== slot
        || typeof value.size !== "number" || typeof value.sha256 !== "string"
        || typeof value.uploadedAtMs !== "number" || typeof value.uploaderUid !== "string"
        || (value.objectName !== undefined && !validSnapshotObjectName(value.objectName))) {
        throw new Error(uiText("The cloud snapshot metadata is missing or uses an unsupported format.", "クラウドのスナップショット情報がないか、対応していない形式です。"));
    }
    return {
        formatVersion: 1,
        slot,
        size: value.size,
        sha256: value.sha256,
        uploadedAtMs: value.uploadedAtMs,
        uploaderUid: value.uploaderUid,
        uploaderEmail: typeof value.uploaderEmail === "string" ? value.uploaderEmail : "",
        objectName: value.objectName,
    };
}

export async function readSnapshotMetadata(slotInput: string): Promise<SnapshotMetadata | null> {
    const slot = normalizeSyncSlot(slotInput);
    const snapshot = await getDoc(snapshotDocument(slot));
    if (!snapshot.exists()) return null;
    return parseSnapshotMetadata(snapshot.data(), slot);
}

const retiredSnapshotGraceMs = 7 * 24 * 60 * 60 * 1000;

// Older clients accept 64 hexadecimal characters and verify content against
// sha256 separately. A fresh name ensures a retired object is never republished.
function newSnapshotObjectName(): string {
    const random = crypto.getRandomValues(new Uint8Array(32));
    return [...random].map((byte) => byte.toString(16).padStart(2, "0")).join("") + ".colpkg";
}

async function pruneRetiredSnapshots(slot: string, user: SyncUser): Promise<void> {
    const pointer = snapshotDocument(slot, user);
    const retired = collection(pointer, "retiredSnapshots");
    const publishedAt: unknown = (await getDocFromServer(pointer)).data()?.publishedAt;
    if (!(publishedAt instanceof Timestamp)) return;
    const cutoff = Timestamp.fromMillis(publishedAt.toMillis() - retiredSnapshotGraceMs);
    const expired = await getDocsFromServer(query(retired,
        where("retiredAt", "<=", cutoff),
        limit(20),
    ));
    for (const entry of expired.docs) {
        const objectName = entry.id;
        if (!validSnapshotObjectName(objectName) || objectName === "latest.colpkg") continue;
        requireUser(user.uid);
        const current = await getDocFromServer(pointer);
        if (current.data()?.objectName === objectName) continue;
        try {
            await deleteObject(snapshotObject(slot, user, objectName));
        } catch (error) {
            if ((error as { code?: string }).code !== "storage/object-not-found") throw error;
        }
        await deleteDoc(entry.ref);
    }
}

export async function uploadSnapshot(slotInput: string, bytes: Uint8Array, expectedUid?: string): Promise<SnapshotMetadata> {
    const user = requireUser(expectedUid);
    const slot = normalizeSyncSlot(slotInput);
    const sha256 = await sha256Hex(bytes);
    const objectName = newSnapshotObjectName();
    const metadata: SnapshotMetadata = {
        formatVersion: 1,
        slot,
        size: bytes.byteLength,
        sha256,
        uploadedAtMs: Date.now(),
        uploaderUid: user.uid,
        uploaderEmail: user.email,
        objectName,
    };
    await uploadBytes(snapshotObject(slot, user, objectName), bytes, {
        contentType: "application/octet-stream",
        customMetadata: {
            formatVersion: "1",
            sha256,
            slot,
        },
    });
    const pointer = snapshotDocument(slot, user);
    const retired = collection(pointer, "retiredSnapshots");
    const published = { ...metadata, publishedAt: serverTimestamp() };
    try {
        await runTransaction(pointer.firestore, async (transaction) => {
            const previous = (await transaction.get(pointer)).data();
            const previousName: unknown = previous?.objectName;
            // Legacy clients can republish their content-addressed objects.
            if (validSnapshotObjectName(previousName)
                && previousName !== "latest.colpkg"
                && previousName !== `${previous?.sha256}.colpkg`) {
                transaction.set(doc(retired, previousName), { retiredAt: serverTimestamp() });
            }
            transaction.set(pointer, published);
        });
    } catch (error) {
        if ((error as { code?: string }).code !== "permission-denied") throw error;
        // Older rules permit the pointer write but deny access to retirement records.
        requireUser(user.uid);
        await setDoc(pointer, published);
        return metadata;
    }
    // Cleanup failure does not undo a published snapshot.
    await pruneRetiredSnapshots(slot, user).catch(() => {});
    return metadata;
}

export async function downloadSnapshot(metadata: SnapshotMetadata): Promise<Uint8Array> {
    const user = requireUser(metadata.uploaderUid);
    const buffer = await getBytes(snapshotObject(metadata.slot, user, metadata.objectName));
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength !== metadata.size) {
        throw new Error(uiText("The downloaded cloud snapshot size does not match its metadata.", "ダウンロードしたスナップショットのサイズが記録と一致しません。"));
    }
    if (await sha256Hex(bytes) !== metadata.sha256) {
        throw new Error(uiText("The downloaded cloud snapshot failed its integrity check.", "ダウンロードしたスナップショットの整合性を確認できませんでした。"));
    }
    requireUser(user.uid);
    return bytes;
}
