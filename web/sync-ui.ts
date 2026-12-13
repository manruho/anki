import { exportColpkgFile, importColpkgFile } from "@generated/post";
import { activeProfileId } from "./browser-settings";
import type { SnapshotMetadata, SyncUser } from "./firebase-sync";
import { uiText } from "./ui-i18n";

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
    return new Date(ms).toLocaleString(document.documentElement.lang || undefined, { dateStyle: "medium", timeStyle: "short" });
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
    let metadataRequest = 0;
    const loadingText = uiText("Loading sync…", "同期画面を読み込んでいます…");
    const snapshotSection = el("div", { className: "setting-block", role: "status" });
    const slotInput = el("input", { id: "sync-slot", type: "text", autocomplete: "off", spellcheck: false });
    const upload = el("button", {
        type: "button", className: "primary", textContent: uiText("Upload current collection", "現在のコレクションをアップロード"),
    });
    const restore = el("button", {
        type: "button", className: "outlined", textContent: uiText("Restore cloud snapshot", "クラウドから復元"),
    });
    const refresh = el("button", {
        type: "button", className: "ghost-button", textContent: uiText("Refresh", "再読み込み"),
    });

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
        dialog.setAttribute("aria-busy", String(value));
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
            dialogBody.append(el("p", { className: "modal-hint", textContent: loadingText }));
            return;
        }
        const state = service.firebaseConfigState();
        if (!state.configured) {
            dialogBody.append(
                el("p", {
                    className: "modal-warning",
                    textContent: uiText("Firebase sync is not configured for this deployment.", "このサイトでは Firebase 同期が設定されていません。"),
                }),
                el("p", {
                    className: "modal-hint",
                    textContent: uiText(`Missing build configuration: ${state.missing.join(", ")}. Each deployment must use its own Firebase project; see the Firebase setup section in README.md.`,
                        `未設定の項目は ${state.missing.join("、")} です。サイトごとに Firebase プロジェクトが必要です。README.md の Firebase 設定手順をご確認ください。`),
                }),
            );
            return;
        }
        if (errorText) dialogBody.append(el("p", { className: "modal-warning", role: "alert", textContent: errorText }));
        if (statusText) dialogBody.append(el("p", { className: "modal-status", role: "status", textContent: statusText }));
        if (!authReady) {
            dialogBody.append(el("p", { className: "modal-hint", textContent: uiText("Checking Google sign-in…", "Google のログイン状態を確認しています…") }));
            return;
        }
        if (!user) {
            const signIn = el("button", { type: "button", className: "primary", textContent: uiText("Sign in with Google", "Google でログイン"), disabled: busy });
            signIn.onclick = () => void runUi(async () => {
                await service!.signInWithGoogle();
            });
            dialogBody.append(
                el("p", {
                    className: "modal-hint",
                    textContent: uiText("Sign in with your own Firebase project account to upload or restore a private collection snapshot. Local study does not require sign-in.",
                        "ログインすると、コレクションのスナップショットをクラウドに保存・復元できます。この端末での学習はログインせずに続けられます。"),
                }),
                el("div", { className: "pwa-dialog-actions" }, signIn),
            );
            return;
        }

        const signOut = el("button", { type: "button", className: "ghost-button", textContent: uiText("Sign out", "ログアウト"), disabled: busy });
        signOut.onclick = () => void runUi(async () => {
            await service!.signOutOfSync();
            metadata = undefined;
            statusText = uiText("Signed out. Local collection data was not changed.", "ログアウトしました。この端末のコレクションは保持されています。");
        });
        const name = `${user.displayName}${user.email ? ` (${user.email})` : ""}`;
        const account = el("div", { className: "setting-block" },
            el("h3", { textContent: uiText("Account", "アカウント") }),
            el("p", { className: "muted", textContent: uiText(`Signed in as ${name}`, `${name} でログイン中`) }),
            signOut,
        );

        slotInput.value = slot;
        slotInput.disabled = upload.disabled = refresh.disabled = busy;
        slotInput.removeAttribute("aria-invalid");
        const slotError = el("p", { id: "sync-slot-error", className: "modal-warning", role: "alert", hidden: true });
        slotInput.setAttribute("aria-describedby", slotError.id);
        slotInput.oninput = () => {
            slotInput.removeAttribute("aria-invalid");
            slotError.hidden = true;
            const editing = slotInput.value !== slot;
            snapshotSection.hidden = editing;
            upload.disabled = refresh.disabled = busy || editing;
            restore.disabled = busy || editing || !metadata;
        };
        slotInput.onkeydown = (event) => {
            if (event.key === "Enter" && !event.isComposing) slotInput.blur();
        };
        slotInput.onchange = () => {
            try {
                const nextSlot = service!.normalizeSyncSlot(slotInput.value);
                localStorage.setItem(slotKey, nextSlot);
                slot = nextSlot;
            } catch (error) {
                slotInput.setAttribute("aria-invalid", "true");
                slotError.textContent = error instanceof Error ? error.message : String(error);
                slotError.hidden = false;
                return;
            }
            errorText = statusText = "";
            void refreshMetadata();
        };
        const slotRow = el("div", { className: "field-row" },
            el("label", { htmlFor: "sync-slot", textContent: uiText("Sync slot", "同期先の名前") }),
            slotInput, slotError,
            el("p", {
                className: "muted",
                textContent: uiText("Use the same slot name on each device. Use different slots for independent collections or profiles.",
                    "同期する端末には同じ名前を入力します。別のコレクションやプロファイルには違う名前を使ってください。"),
            }),
        );
        renderSnapshot();
        upload.onclick = () => void runWithCollection(async () => {
            const uploadUid = user?.uid;
            if (!uploadUid) throw new Error(uiText("Sign in with Google before syncing.", "同期するには Google でログインしてください。"));
            const currentSlot = service!.normalizeSyncSlot(slot);
            const bytes = await exportColpkgFile(true, false);
            const uploaded = await service!.uploadSnapshot(currentSlot, bytes, uploadUid);
            if (user?.uid !== uploadUid) return;
            metadataRequest++;
            metadata = uploaded;
            metadataError = "";
            errorText = "";
            statusText = uiText(`Uploaded ${formatBytes(uploaded.size)} to cloud sync slot “${uploaded.slot}”.`,
                `「${uploaded.slot}」に ${formatBytes(uploaded.size)} をアップロードしました。`);
        });
        restore.onclick = () => {
            const displayedSnapshot = metadata;
            if (!displayedSnapshot) return;
            if (!confirm(uiText("Replace the entire local collection with the cloud snapshot? A local safety backup is created first.",
                "この端末のコレクション全体をクラウドのスナップショットで置き換えますか？ 復元前にこの端末にバックアップを作成します。"))) return;
            void runWithCollection(async () => {
                const bytes = await service!.downloadSnapshot(displayedSnapshot);
                const filename = `firebase-sync-${new Date(displayedSnapshot.uploadedAtMs).toISOString().replace(/[:.]/g, "-")}.colpkg`;
                const copy = bytes.slice();
                const file = new File([copy.buffer], filename, { type: "application/octet-stream" });
                await importColpkgFile(file, true, true);
                await host.onCollectionChanged(uiText("Restored cloud snapshot", "クラウドから復元しました"), "replace");
                errorText = "";
                statusText = uiText("Restored the cloud snapshot and replaced the local collection.", "クラウドから復元し、この端末のコレクションを置き換えました。");
            });
        };
        refresh.onclick = () => void refreshMetadata();
        const actions = el("div", { className: "pwa-dialog-actions" }, upload, restore, refresh);

        dialogBody.append(
            account,
            el("div", { className: "setting-block" }, el("h3", { textContent: uiText("Sync location", "同期先") }), slotRow),
            snapshotSection,
            actions,
            el("p", {
                className: "modal-warning",
                textContent: uiText("Snapshot sync does not merge simultaneous edits. Finish studying on one device, upload, then restore on the other device before editing there. Restore replaces all local decks, scheduling, and media.",
                    "複数の端末での変更は統合されません。学習後にアップロードし、別の端末で編集する前に復元してください。復元すると、この端末のデッキ、学習スケジュール、メディアがすべて置き換わります。"),
            }),
        );
    }

    // A read may finish while the user is typing a new slot. Keep the input and its focus intact.
    function renderSnapshot(): void {
        snapshotSection.hidden = slotInput.value !== slot;
        restore.disabled = busy || snapshotSection.hidden || !metadata;
        snapshotSection.replaceChildren(el("h3", { textContent: uiText("Cloud snapshot", "クラウドのスナップショット") }));
        if (metadataError) {
            snapshotSection.append(el("p", { className: "modal-warning", textContent: metadataError }));
        } else if (!metadata) {
            const textContent = metadata === undefined
                ? uiText("Checking cloud snapshot…", "スナップショットを確認しています…")
                : uiText("No snapshot has been uploaded to this slot yet.", "この同期先にはまだスナップショットがありません。");
            snapshotSection.append(el("p", { className: "muted", textContent }));
        } else {
            const date = formatDate(metadata.uploadedAtMs);
            const uploaded = uiText(`uploaded ${date}`, `${date} にアップロード`);
            snapshotSection.append(
                el("p", {
                    className: "muted",
                    textContent: `${formatBytes(metadata.size)} · ${uploaded}${metadata.uploaderEmail ? ` · ${metadata.uploaderEmail}` : ""}`,
                }),
                el("p", { className: "muted", textContent: `SHA-256 ${metadata.sha256.slice(0, 16)}…` }),
            );
        }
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
        const request = ++metadataRequest;
        metadata = undefined;
        metadataError = "";
        render();
        try {
            const result = await service.readSnapshotMetadata(slot);
            if (request !== metadataRequest || !dialog.open) return;
            metadata = result;
        } catch (error) {
            if (request !== metadataRequest || !dialog.open) return;
            metadata = null;
            metadataError = error instanceof Error ? error.message : String(error);
        }
        if (!busy) renderSnapshot();
    }

    function openSyncDialog(): void {
        if (!host.isReady() || host.isBusy() || busy) return;
        if (!dialog.open) dialog.showModal();
        dialogBody.replaceChildren(el("p", { className: "modal-hint", textContent: loadingText }));
        void loadService().then((module) => {
            if (!dialog.open) return;
            if (!module.firebaseConfigState().configured) {
                render();
                return;
            }
            if (!stopAuthObserver) {
                stopAuthObserver = module.observeSyncUser((nextUser) => {
                    metadataRequest++;
                    user = nextUser;
                    authReady = true;
                    metadata = undefined;
                    metadataError = "";
                    if (dialog.open) {
                        if (user) void refreshMetadata();
                        else render();
                    }
                });
            } else {
                if (user) void refreshMetadata();
                else render();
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
        metadataRequest++;
        stopAuthObserver?.();
        stopAuthObserver = undefined;
        authReady = false;
        errorText = "";
        statusText = "";
    });

    return { openSyncDialog };
}
