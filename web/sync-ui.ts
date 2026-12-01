import { exportColpkgFile, importColpkgFile } from "@generated/post";
import { activeProfileId } from "./browser-settings";
import type { SnapshotMetadata, SyncUser } from "./firebase-sync";

export interface SyncHost {
    onCollectionChanged(noticeText: string, kind?: "replace"): Promise<void>;
    isReady(): boolean;
    isBusy(): boolean;
    onBusyChange?(busy: boolean): void;
    withCollection?<T>(action: () => Promise<T>): Promise<T>;
}

type FirebaseSyncModule = typeof import("./firebase-sync");

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props?: Partial<HTMLElementTagNameMap[K]> & { className?: string; textContent?: string },
    ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (props) Object.assign(node, props);
    for (const child of children) node.append(child);
    return node;
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function initSyncUI(host: SyncHost): { openSyncDialog: () => void } {
    const dialog = document.getElementById("sync-dialog") as HTMLDialogElement;
    const dialogBody = document.getElementById("sync-dialog-body") as HTMLElement;
    const closeButton = document.getElementById("sync-dialog-close") as HTMLButtonElement;
    const profileKey = activeProfileId ? `:${activeProfileId}` : "";
    const slotKey = `anki-web-sync-slot:${new URL(".", document.baseURI).pathname}${profileKey}`;

    let service: FirebaseSyncModule | undefined;
    let servicePromise: Promise<FirebaseSyncModule> | undefined;
    let stopAuthObserver: (() => void) | undefined;
    let busy = false;
    let authReady = false;
    let user: SyncUser | null = null;
    let slot = "default";
    let metadata: SnapshotMetadata | null | undefined;
    let statusText = "";
    let errorText = "";
    let metadataError = "";

    try {
        slot = localStorage.getItem(slotKey) || "default";
    } catch {
        // Use the default slot when local storage is unavailable.
    }

    function loadService(): Promise<FirebaseSyncModule> {
        servicePromise ??= import("./firebase-sync").then((module) => service = module);
        return servicePromise;
    }

    function setBusy(value: boolean): void {
        busy = value;
        host.onBusyChange?.(value);
        dialog.toggleAttribute("aria-busy", value);
        for (const button of dialog.querySelectorAll("button")) {
            (button as HTMLButtonElement).disabled = value;
        }
        for (const input of dialog.querySelectorAll("input")) {
            (input as HTMLInputElement).disabled = value;
        }
    }

    function render(): void {
        dialogBody.replaceChildren();
        if (!service) {
            dialogBody.append(el("p", { className: "modal-hint", textContent: "Loading sync…" }));
            return;
        }
        const state = service.firebaseConfigState();
        if (!state.configured) {
            dialogBody.append(
                el("p", {
                    className: "modal-warning",
                    textContent: "Firebase sync is not configured for this deployment.",
                }),
                el("p", {
                    className: "modal-hint",
                    textContent: `Missing build configuration: ${state.missing.join(", ")}. Each deployment must use its own Firebase project; see the Firebase setup section in README.md.`,
                }),
            );
            return;
        }
        if (errorText) dialogBody.append(el("p", { className: "modal-warning", textContent: errorText }));
        if (statusText) dialogBody.append(el("p", { className: "modal-status", textContent: statusText }));
        if (!authReady) {
            dialogBody.append(el("p", { className: "modal-hint", textContent: "Checking Google sign-in…" }));
            return;
        }
        if (!user) {
            const signIn = el("button", { type: "button", className: "primary", textContent: "Sign in with Google", disabled: busy });
            signIn.onclick = () => void runUi(async () => {
                await service!.signInWithGoogle();
            });
            dialogBody.append(
                el("p", {
                    className: "modal-hint",
                    textContent: "Sign in with your own Firebase project account to upload or restore a private collection snapshot. Local study does not require sign-in.",
                }),
                el("div", { className: "pwa-dialog-actions" }, signIn),
            );
            return;
        }

        const signOut = el("button", { type: "button", className: "ghost-button", textContent: "Sign out", disabled: busy });
        signOut.onclick = () => void runUi(async () => {
            await service!.signOutOfSync();
            metadata = undefined;
            statusText = "Signed out. Local collection data was not changed.";
        });
        const account = el("div", { className: "setting-block" },
            el("h3", { textContent: "Account" }),
            el("p", { className: "muted", textContent: `Signed in as ${user.displayName}${user.email ? ` (${user.email})` : ""}` }),
            signOut,
        );

        const slotInput = el("input", {
            id: "sync-slot",
            type: "text",
            value: slot,
            autocomplete: "off",
            spellcheck: false,
            disabled: busy,
        });
        slotInput.onchange = () => {
            try {
                slot = service!.normalizeSyncSlot(slotInput.value);
                localStorage.setItem(slotKey, slot);
                slotInput.value = slot;
                errorText = "";
                metadata = undefined;
                void refreshMetadata();
            } catch (error) {
                errorText = error instanceof Error ? error.message : String(error);
                render();
            }
        };
        const slotRow = el("div", { className: "field-row" },
            el("label", { htmlFor: "sync-slot", textContent: "Sync slot" }),
            slotInput,
            el("p", {
                className: "muted",
                textContent: "Use the same slot name on each device. Use different slots for independent collections or profiles.",
            }),
        );

        const snapshotSection = el("div", { className: "setting-block" }, el("h3", { textContent: "Cloud snapshot" }));
        if (metadataError) {
            snapshotSection.append(el("p", { className: "modal-warning", textContent: metadataError }));
        } else if (metadata === undefined) {
            snapshotSection.append(el("p", { className: "muted", textContent: "Checking cloud snapshot…" }));
        } else if (metadata === null) {
            snapshotSection.append(el("p", { className: "muted", textContent: "No snapshot has been uploaded to this slot yet." }));
        } else {
            snapshotSection.append(
                el("p", {
                    className: "muted",
                    textContent: `${formatBytes(metadata.size)} · uploaded ${formatDate(metadata.uploadedAtMs)}${metadata.uploaderEmail ? ` · ${metadata.uploaderEmail}` : ""}`,
                }),
                el("p", { className: "muted", textContent: `SHA-256 ${metadata.sha256.slice(0, 16)}…` }),
            );
        }

        const upload = el("button", { type: "button", className: "primary", textContent: "Upload current collection", disabled: busy });
        upload.onclick = () => void runWithCollection(async () => {
            const uploadUid = user?.uid;
            if (!uploadUid) throw new Error("Sign in with Google before syncing.");
            const currentSlot = service!.normalizeSyncSlot(slot);
            const bytes = await exportColpkgFile(true, false);
            const uploaded = await service!.uploadSnapshot(currentSlot, bytes, uploadUid);
            metadata = uploaded;
            metadataError = "";
            errorText = "";
            statusText = `Uploaded ${formatBytes(uploaded.size)} to cloud sync slot “${uploaded.slot}”.`;
        });
        const displayedSnapshot = metadata;
        const restore = el("button", {
            type: "button",
            className: "outlined",
            textContent: "Restore cloud snapshot",
            disabled: busy || !displayedSnapshot,
        });
        restore.onclick = () => {
            if (!displayedSnapshot) return;
            if (!confirm("Replace the entire local collection with the cloud snapshot? A local safety backup is created first.")) return;
            void runWithCollection(async () => {
                const bytes = await service!.downloadSnapshot(displayedSnapshot);
                const filename = `firebase-sync-${new Date(displayedSnapshot.uploadedAtMs).toISOString().replace(/[:.]/g, "-")}.colpkg`;
                const copy = bytes.slice();
                const file = new File([copy.buffer], filename, { type: "application/octet-stream" });
                await importColpkgFile(file, true, true);
                await host.onCollectionChanged("Restored cloud snapshot", "replace");
                metadata = displayedSnapshot;
                errorText = "";
                statusText = "Restored the cloud snapshot and replaced the local collection.";
            });
        };
        const refresh = el("button", { type: "button", className: "ghost-button", textContent: "Refresh", disabled: busy });
        refresh.onclick = () => void refreshMetadata();
        const actions = el("div", { className: "pwa-dialog-actions" }, upload, restore, refresh);

        dialogBody.append(
            account,
            el("div", { className: "setting-block" }, el("h3", { textContent: "Sync location" }), slotRow),
            snapshotSection,
            actions,
            el("p", {
                className: "modal-warning",
                textContent: "Snapshot sync does not merge simultaneous edits. Finish studying on one device, upload, then restore on the other device before editing there. Restore replaces all local decks, scheduling, and media.",
            }),
        );

    }

    async function runUi(action: () => Promise<void>): Promise<void> {
        if (busy) return;
        setBusy(true);
        errorText = "";
        statusText = "";
        try {
            await action();
        } catch (error) {
            errorText = error instanceof Error ? error.message : String(error);
        } finally {
            setBusy(false);
            render();
        }
    }

    async function runWithCollection(action: () => Promise<void>): Promise<void> {
        await runUi(() => host.withCollection ? host.withCollection(action) : action());
    }

    async function refreshMetadata(): Promise<void> {
        if (!service || !user) return;
        const requestUser = user.uid;
        const currentSlot = slot;
        metadata = undefined;
        metadataError = "";
        render();
        try {
            const result = await service.readSnapshotMetadata(currentSlot);
            if (!dialog.open || user?.uid !== requestUser || slot !== currentSlot) return;
            metadata = result;
        } catch (error) {
            if (!dialog.open || user?.uid !== requestUser || slot !== currentSlot) return;
            metadata = null;
            metadataError = error instanceof Error ? error.message : String(error);
        }
        if (!busy) render();
    }

    function openSyncDialog(): void {
        if (!host.isReady() || host.isBusy() || busy) return;
        if (!dialog.open) dialog.showModal();
        dialogBody.replaceChildren(el("p", { className: "modal-hint", textContent: "Loading sync…" }));
        void loadService().then((module) => {
            if (!dialog.open) return;
            if (!module.firebaseConfigState().configured) {
                render();
                return;
            }
            if (!stopAuthObserver) {
                stopAuthObserver = module.observeSyncUser((nextUser) => {
                    user = nextUser;
                    authReady = true;
                    metadata = undefined;
                    metadataError = "";
                    if (dialog.open) {
                        render();
                        if (user) void refreshMetadata();
                    }
                });
            } else {
                render();
                if (user) void refreshMetadata();
            }
        }).catch((error) => {
            errorText = error instanceof Error ? error.message : String(error);
            if (service) render();
            else dialogBody.replaceChildren(el("p", { className: "modal-warning", textContent: errorText }));
        });
    }

    closeButton.onclick = () => {
        if (!busy) dialog.close();
    };
    dialog.addEventListener("cancel", (event) => {
        if (busy) event.preventDefault();
    });
    dialog.addEventListener("close", () => {
        stopAuthObserver?.();
        stopAuthObserver = undefined;
        authReady = false;
        errorText = "";
        statusText = "";
    });

    return { openSyncDialog };
}
