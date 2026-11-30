import { getDeckNames } from "../.build/generated/backend";
import type { CollectionStorageIdentity } from "./post";
import { collectionSentinelKey } from "./profile-storage";
import { readOnly } from "./study-ui";
import { uiText } from "./ui-i18n";

export interface SwStatus {
    version: string;
    activeVersion: string;
    previousVersion: string | null;
    rolledBackFrom: string | null;
    assetCount: number;
    uniqueBlobCount?: number;
}

interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<void>;
    userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface CollectionSentinel {
    id?: string | null;
    hadDecks?: boolean;
}

export interface PwaController {
    collectionOpened(identity: CollectionStorageIdentity): Promise<void>;
    acknowledgeCollection(): void;
    notifyQuotaError(): void;
    notifyBootFailure(): void;
    openStorageDialog(): void;
    toggleShortcutsDialog(): void;
    getSwStatus(): Promise<SwStatus | null>;
}

const LOW_SPACE_RATIO = 0.8;

function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return document.getElementById(id) as T | null;
}

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function readSentinel(key: string): CollectionSentinel | null {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as CollectionSentinel) : null;
    } catch {
        return null;
    }
}

function writeSentinel(key: string, id: string | null): void {
    try {
        localStorage.setItem(key, JSON.stringify({ id }));
    } catch {
        // Ignore storage errors in restricted private browsing modes.
    }
}

function sendSwMessage<T>(worker: ServiceWorker, message: Record<string, unknown>, timeoutMs = 4000): Promise<T | null> {
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = window.setTimeout(() => resolve(null), timeoutMs);
        channel.port1.onmessage = (event) => {
            window.clearTimeout(timer);
            resolve((event.data ?? null) as T | null);
        };
        try {
            worker.postMessage(message, [channel.port2]);
        } catch {
            window.clearTimeout(timer);
            resolve(null);
        }
    });
}

function isStandalone(): boolean {
    return window.matchMedia("(display-mode: standalone)").matches
        || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function setupDialogClose(dialog: HTMLDialogElement | null): void {
    if (!dialog) return;
    dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
    });
    const closeButtons = dialog.querySelectorAll<HTMLButtonElement>("[data-close-dialog]");
    for (const btn of closeButtons) {
        btn.addEventListener("click", () => dialog.close());
    }
}

export function initPwa(options: {
    announce?: (text: string) => void;
    canReload?: () => boolean;
    emptyMediaTrash?: () => Promise<void>;
    profileId?: string;
} = {}): PwaController {
    const collectionKey = collectionSentinelKey(new URL(".", document.baseURI).pathname, options.profileId);
    const announce = options.announce ?? (() => {});
    const canReload = options.canReload ?? (() => true);

    const connectionStatus = byId("connection-status");
    const connectionLabel = byId("connection-label");
    const installButton = byId<HTMLButtonElement>("install-app");
    const storageTrigger = byId<HTMLButtonElement>("storage-trigger");
    const shortcutsTrigger = byId<HTMLButtonElement>("shortcuts-trigger");
    const storageDialog = byId<HTMLDialogElement>("storage-dialog");
    const shortcutsDialog = byId<HTMLDialogElement>("shortcuts-dialog");

    const updateBanner = byId("update-banner");
    const updateMessage = byId("update-message");
    const updateNowButton = byId<HTMLButtonElement>("update-now");
    const updateDismissButton = byId<HTMLButtonElement>("update-dismiss");

    const evictionBanner = byId("eviction-banner");
    const evictionPersistButton = byId<HTMLButtonElement>("eviction-persist");
    const evictionDismissButton = byId<HTMLButtonElement>("eviction-dismiss");
    let collectionId: string | undefined;

    const storageWarning = byId("storage-warning");
    const storageWarningText = byId("storage-warning-text");
    const storageWarningOpen = byId<HTMLButtonElement>("storage-warning-open");
    const trashButtons = [
        byId<HTMLButtonElement>("storage-warning-empty-trash"),
        byId<HTMLButtonElement>("storage-empty-trash"),
    ];

    const persistStatusEl = byId("persist-status");
    const requestPersistButton = byId<HTMLButtonElement>("request-persist");
    const quotaSummaryEl = byId("quota-summary");
    const quotaBarEl = byId("quota-bar");
    const quotaBarFillEl = byId("quota-bar-fill");
    const swVersionEl = byId("sw-version");
    const swCacheStatusEl = byId("sw-cache-status");
    const checkUpdateButton = byId<HTMLButtonElement>("check-update");
    const reapplyButton = byId<HTMLButtonElement>("reapply-version");
    const rollbackButton = byId<HTMLButtonElement>("rollback-version");
    const resetCacheButton = byId<HTMLButtonElement>("reset-cache");
    const storageFeedbackEl = byId("storage-feedback");

    setupDialogClose(storageDialog);
    setupDialogClose(shortcutsDialog);

    let deferredPrompt: BeforeInstallPromptEvent | null = null;
    let swRegistration: ServiceWorkerRegistration | null = null;
    let swReady = false;
    let pendingUserUpdate = false;
    let pendingRolledBackVersion: string | null = null;
    let reloadingForSw = false;

    function updateConnectionIndicator(): void {
        if (!connectionStatus || !connectionLabel) return;
        const online = navigator.onLine;
        connectionStatus.dataset.state = !online ? "offline" : swReady ? "ready" : "local";
        connectionLabel.textContent = !online
            ? uiText("Offline mode", "オフラインモード")
            : swReady
                ? uiText("Offline ready", "オフライン準備完了")
                : uiText("Local collection", "ローカルコレクション");
    }

    window.addEventListener("online", () => {
        updateConnectionIndicator();
        announce(uiText("Back online.", "オンラインに戻りました。"));
    });
    window.addEventListener("offline", () => {
        updateConnectionIndicator();
        announce(uiText("You are offline. Cached decks and reviews still work locally.", "オフラインです。キャッシュ済みのデッキと復習はローカルで利用できます。"));
    });
    updateConnectionIndicator();

    // Install prompt handling
    window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        deferredPrompt = event as BeforeInstallPromptEvent;
        if (installButton && !isStandalone()) {
            installButton.hidden = false;
        }
    });

    window.addEventListener("appinstalled", () => {
        deferredPrompt = null;
        if (installButton) installButton.hidden = true;
        announce(uiText("Anki Study Room installed.", "Anki Study Room をインストールしました。"));
    });

    installButton?.addEventListener("click", async () => {
        if (!deferredPrompt) return;
        installButton.disabled = true;
        try {
            await deferredPrompt.prompt();
            const choice = await deferredPrompt.userChoice;
            if (choice.outcome === "accepted") {
                installButton.hidden = true;
                announce(uiText("Installing Anki Study Room…", "Anki Study Room をインストールしています…"));
            }
        } finally {
            deferredPrompt = null;
            installButton.disabled = false;
        }
    });

    async function getActiveWorker(): Promise<ServiceWorker | null> {
        if (!("serviceWorker" in navigator)) return null;
        if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
        if (swRegistration?.active) return swRegistration.active;
        try {
            const reg = await navigator.serviceWorker.getRegistration();
            return reg?.active ?? null;
        } catch {
            return null;
        }
    }

    async function getSwStatus(): Promise<SwStatus | null> {
        const worker = await getActiveWorker();
        if (!worker) return null;
        return sendSwMessage<SwStatus>(worker, { type: "GET_STATUS" });
    }

    function showUpdateBanner(): void {
        if (!updateBanner) return;
        if (updateMessage) updateMessage.textContent = uiText("A new version of Anki Study Room is ready.", "Anki Study Room の新しいバージョンがあります。");
        updateBanner.hidden = false;
        announce(uiText("A new version of Anki Study Room is ready.", "Anki Study Room の新しいバージョンがあります。"));
    }

    async function refreshSwUi(): Promise<SwStatus | null> {
        const status = await getSwStatus();
        if (swVersionEl) {
            if (!("serviceWorker" in navigator)) {
                swVersionEl.textContent = uiText("Unavailable", "利用できません");
            } else if (status) {
                const suffix = status.rolledBackFrom ? uiText(` (rolled back from ${status.rolledBackFrom})`, `（${status.rolledBackFrom} からロールバック）`) : "";
                swVersionEl.textContent = `v${status.activeVersion}${suffix}`;
            } else {
                swVersionEl.textContent = uiText("Installing…", "インストール中…");
            }
        }
        if (swCacheStatusEl) {
            if (!("serviceWorker" in navigator)) {
                swCacheStatusEl.textContent = uiText("Service workers are not supported in this browser.", "このブラウザーはサービスワーカーに対応していません。");
            } else if (status) {
                swCacheStatusEl.textContent = uiText(`${status.assetCount} app files cached for offline launch.`, `オフライン起動用に ${status.assetCount} 個のアプリファイルをキャッシュしました。`);
            } else {
                swCacheStatusEl.textContent = uiText("Preparing offline cache…", "オフラインキャッシュを準備しています…");
            }
        }
        if (reapplyButton) {
            reapplyButton.hidden = !status?.rolledBackFrom;
            if (status?.rolledBackFrom) {
                reapplyButton.textContent = uiText(`Update to v${status.rolledBackFrom}`, `v${status.rolledBackFrom} へ更新`);
            }
        }
        if (rollbackButton) {
            rollbackButton.hidden = !status?.previousVersion;
            if (status?.previousVersion) {
                rollbackButton.textContent = uiText(`Roll back to v${status.previousVersion}`, `v${status.previousVersion} へロールバック`);
            }
        }
        return status;
    }

    async function refreshStorageUi(): Promise<void> {
        if (!navigator.storage) {
            if (persistStatusEl) persistStatusEl.textContent = uiText("Browser Storage API unavailable.", "ブラウザーストレージ API を利用できません。");
            if (requestPersistButton) requestPersistButton.hidden = true;
            if (quotaSummaryEl) quotaSummaryEl.textContent = uiText("Storage quota estimate unavailable.", "ストレージ容量の推定を利用できません。");
            return;
        }

        try {
            const persisted = typeof navigator.storage.persisted === "function"
                ? await navigator.storage.persisted()
                : false;
            if (persistStatusEl) {
                persistStatusEl.textContent = persisted
                    ? uiText("Protected from automatic eviction.", "自動削除から保護されています。")
                    : uiText("Best-effort storage (browser may clear data when disk space is low).", "ベストエフォートストレージです（ディスク容量が少ないとブラウザーがデータを削除する場合があります）。");
            }
            if (requestPersistButton) {
                requestPersistButton.hidden = persisted || typeof navigator.storage.persist !== "function";
            }
        } catch {
            if (persistStatusEl) persistStatusEl.textContent = uiText("Could not check persistence status.", "永続化状態を確認できませんでした。");
        }

        try {
            if (typeof navigator.storage.estimate === "function") {
                const { usage = 0, quota = 0 } = await navigator.storage.estimate();
                const ratio = quota > 0 ? Math.min(1, usage / quota) : 0;
                const percent = Math.round(ratio * 100);
                if (quotaSummaryEl) {
                    quotaSummaryEl.textContent = quota > 0
                        ? uiText(`${formatBytes(usage)} used of ${formatBytes(quota)} (${percent}%)`, `${formatBytes(quota)} 中 ${formatBytes(usage)} を使用（${percent}%）`)
                        : uiText(`${formatBytes(usage)} used`, `${formatBytes(usage)} を使用`);
                }
                if (quotaBarEl) {
                    quotaBarEl.setAttribute("aria-valuenow", String(percent));
                }
                if (quotaBarFillEl) {
                    quotaBarFillEl.style.width = `${percent}%`;
                    quotaBarFillEl.dataset.level = ratio >= LOW_SPACE_RATIO ? "high" : "normal";
                }
                if (ratio >= LOW_SPACE_RATIO && storageWarning && storageWarningText) {
                    storageWarningText.textContent = uiText(`Browser storage is ${percent}% full (${formatBytes(usage)} of ${formatBytes(quota)}). Free space or keep an .apkg backup to avoid data loss.`, `ブラウザーストレージが ${percent}% 使用されています（${formatBytes(quota)} 中 ${formatBytes(usage)}）。データ損失を防ぐため、空き容量を確保するか .apkg バックアップを保管してください。`);
                    storageWarning.hidden = false;
                }
            }
        } catch {
            if (quotaSummaryEl) quotaSummaryEl.textContent = uiText("Could not estimate browser storage.", "ブラウザーストレージを推定できませんでした。");
        }
    }

    async function requestPersistence(): Promise<void> {
        if (!navigator.storage?.persist) return;
        if (storageFeedbackEl) storageFeedbackEl.textContent = "";
        try {
            const granted = await navigator.storage.persist();
            await refreshStorageUi();
            const message = granted
                ? uiText("Persistent storage enabled. Your browser will not automatically evict your collection.", "永続ストレージが有効です。ブラウザーはコレクションを自動削除しません。")
                : uiText("Browser kept best-effort storage. Installing the app or keeping an .apkg backup helps protect your decks.", "ブラウザーはベストエフォートストレージのままです。アプリをインストールするか .apkg バックアップを保管するとデッキを保護しやすくなります。");
            if (storageFeedbackEl) storageFeedbackEl.textContent = message;
            announce(message);
        } catch {
            if (storageFeedbackEl) storageFeedbackEl.textContent = uiText("Could not request persistent storage.", "永続ストレージを要求できませんでした。");
        }
    }

    requestPersistButton?.addEventListener("click", () => void requestPersistence());
    evictionPersistButton?.addEventListener("click", () => {
        storageDialog?.showModal();
        void refreshStorageUi();
        void refreshSwUi();
        void requestPersistence();
    });
    function acknowledgeCollection(): void {
        if (collectionId) writeSentinel(collectionKey, collectionId);
        if (evictionBanner) evictionBanner.hidden = true;
        void refreshStorageUi();
    }
    evictionDismissButton?.addEventListener("click", acknowledgeCollection);
    storageWarningOpen?.addEventListener("click", () => openStorageDialog());
    for (const button of trashButtons) {
        button?.addEventListener("click", async () => {
            if (!options.emptyMediaTrash || !confirm(uiText("Permanently delete all files in the media trash? This cannot be undone.", "メディアのゴミ箱内のすべてのファイルを完全に削除しますか？この操作は元に戻せません。"))) return;
            openStorageDialog();
            for (const control of trashButtons) if (control) control.disabled = true;
            try {
                await options.emptyMediaTrash();
                await refreshStorageUi();
                if (storageFeedbackEl) storageFeedbackEl.textContent = uiText("Media trash emptied.", "メディアのゴミ箱を空にしました。");
            } catch (error) {
                if (storageFeedbackEl) storageFeedbackEl.textContent = error instanceof Error ? error.message : String(error);
            } finally {
                for (const control of trashButtons) if (control) control.disabled = false;
            }
        });
    }

    function openStorageDialog(): void {
        if (!storageDialog) return;
        if (storageFeedbackEl) storageFeedbackEl.textContent = "";
        if (!storageDialog.open) storageDialog.showModal();
        void refreshStorageUi();
        void refreshSwUi();
    }

    function toggleShortcutsDialog(): void {
        if (!shortcutsDialog) return;
        if (shortcutsDialog.open) shortcutsDialog.close();
        else shortcutsDialog.showModal();
    }

    storageTrigger?.addEventListener("click", openStorageDialog);
    shortcutsTrigger?.addEventListener("click", toggleShortcutsDialog);

    function blockUpdateDuringSave(): boolean {
        if (canReload()) return false;
        if (updateBanner) updateBanner.hidden = false;
        if (updateMessage) updateMessage.textContent = uiText("Wait for the current import or save to finish, then try updating again.", "現在のインポートまたは保存が完了してから、もう一度更新してください。");
        if (updateNowButton) updateNowButton.disabled = false;
        return true;
    }

    async function applyRolledBackUpdate(): Promise<void> {
        if (!canReload()) {
            announce(uiText("Wait for the current import or save to finish before updating.", "現在のインポートまたは保存が完了してから更新してください。"));
            if (storageFeedbackEl) {
                storageFeedbackEl.textContent = uiText("Wait for the current import or save to finish before updating.", "現在のインポートまたは保存が完了してから更新してください。");
            }
            return;
        }
        const worker = await getActiveWorker();
        if (!worker) return;
        if (reapplyButton) reapplyButton.disabled = true;
        if (updateNowButton) updateNowButton.disabled = true;
        const result = await sendSwMessage<{ ok: boolean; activeVersion?: string; reason?: string }>(worker, { type: "REAPPLY_UPDATE" });
        if (result?.ok) {
            pendingRolledBackVersion = null;
            if (blockUpdateDuringSave()) {
                void refreshSwUi();
                if (storageFeedbackEl) storageFeedbackEl.textContent = uiText("Wait for the current import or save to finish, then close this dialog and select Update now.", "現在のインポートまたは保存が完了してから、このダイアログを閉じて「今すぐ更新」を選択してください。");
                return;
            }
            announce(uiText(`Updated to version ${result.activeVersion}. Reloading…`, `バージョン ${result.activeVersion} に更新しました。再読み込みしています…`));
            window.location.reload();
        } else {
            if (reapplyButton) reapplyButton.disabled = false;
            if (updateNowButton) updateNowButton.disabled = false;
            if (storageFeedbackEl) storageFeedbackEl.textContent = result?.reason ?? uiText("Could not re-apply update.", "更新を再適用できませんでした。");
        }
    }

    updateNowButton?.addEventListener("click", () => {
        if (blockUpdateDuringSave()) return;
        const waiting = swRegistration?.waiting;
        if (waiting) {
            updateNowButton.disabled = true;
            pendingUserUpdate = true;
            waiting.postMessage({ type: "SKIP_WAITING" });
            return;
        }
        if (pendingRolledBackVersion) {
            void applyRolledBackUpdate();
            return;
        }
        window.location.reload();
    });

    updateDismissButton?.addEventListener("click", () => {
        if (updateBanner) updateBanner.hidden = true;
    });

    checkUpdateButton?.addEventListener("click", async () => {
        if (!swRegistration) return;
        checkUpdateButton.disabled = true;
        if (storageFeedbackEl) storageFeedbackEl.textContent = uiText("Checking for updates…", "更新を確認しています…");
        try {
            await swRegistration.update();
            if (swRegistration.waiting) {
                pendingRolledBackVersion = null;
                showUpdateBanner();
                if (storageFeedbackEl) storageFeedbackEl.textContent = uiText("A new version is ready to install.", "新しいバージョンをインストールできます。");
            } else {
                const status = await refreshSwUi();
                if (status?.rolledBackFrom) {
                    pendingRolledBackVersion = status.rolledBackFrom;
                    showUpdateBanner();
                    if (storageFeedbackEl) {
                        storageFeedbackEl.textContent = uiText(`Version v${status.rolledBackFrom} is cached and ready to re-apply.`, `バージョン v${status.rolledBackFrom} はキャッシュ済みで、再適用できます。`);
                    }
                } else {
                    if (storageFeedbackEl) storageFeedbackEl.textContent = uiText("You are on the latest cached version.", "キャッシュ済みの最新バージョンを利用しています。");
                }
            }
        } catch {
            const status = await refreshSwUi();
            if (status?.rolledBackFrom) {
                pendingRolledBackVersion = status.rolledBackFrom;
                showUpdateBanner();
                if (storageFeedbackEl) {
                    storageFeedbackEl.textContent = uiText(`Offline, but version v${status.rolledBackFrom} is cached and ready to re-apply.`, `オフラインですが、バージョン v${status.rolledBackFrom} はキャッシュ済みで再適用できます。`);
                }
            } else if (storageFeedbackEl) {
                storageFeedbackEl.textContent = uiText("Could not check for updates right now (offline or unreachable).", "現在更新を確認できません（オフラインまたは接続できません）。");
            }
        } finally {
            checkUpdateButton.disabled = false;
        }
    });

    reapplyButton?.addEventListener("click", () => void applyRolledBackUpdate());

    rollbackButton?.addEventListener("click", async () => {
        if (!canReload()) {
            if (storageFeedbackEl) {
                storageFeedbackEl.textContent = uiText("Wait for the current import or save to finish before rolling back.", "現在のインポートまたは保存が完了してからロールバックしてください。");
            }
            return;
        }
        const worker = await getActiveWorker();
        if (!worker) return;
        rollbackButton.disabled = true;
        const result = await sendSwMessage<{ ok: boolean; activeVersion?: string; reason?: string }>(worker, { type: "ROLLBACK" });
        if (result?.ok) {
            announce(uiText(`Rolled back to version ${result.activeVersion}. Reloading…`, `バージョン ${result.activeVersion} にロールバックしました。再読み込みしています…`));
            window.location.reload();
        } else {
            rollbackButton.disabled = false;
            if (storageFeedbackEl) storageFeedbackEl.textContent = result?.reason ?? uiText("Rollback unavailable.", "ロールバックできません。");
        }
    });

    resetCacheButton?.addEventListener("click", async () => {
        if (!canReload()) {
            if (storageFeedbackEl) {
                storageFeedbackEl.textContent = uiText("Wait for the current import or save to finish before resetting the cache.", "現在のインポートまたは保存が完了してからキャッシュをリセットしてください。");
            }
            return;
        }
        if (!navigator.onLine) {
            if (storageFeedbackEl) {
                storageFeedbackEl.textContent = uiText("Reconnect to the internet before resetting the app cache so the app can reload.", "アプリを再読み込みできるよう、アプリキャッシュをリセットする前にインターネットへ再接続してください。");
            }
            return;
        }
        resetCacheButton.disabled = true;
        const worker = await getActiveWorker();
        if (worker) {
            await sendSwMessage(worker, { type: "CLEAR_CACHES" });
        }
        if ("caches" in window) {
            const scopeId = encodeURIComponent(new URL(".", window.location.href).pathname);
            const legacyPrefix = `anki-app::${scopeId}::`;
            const blobsName = `anki-blobs::${scopeId}`;
            const metaName = `anki-sw-meta::${scopeId}`;
            const keys = await caches.keys();
            await Promise.all(
                keys
                    .filter((key) => key.startsWith(legacyPrefix) || key === blobsName || key === metaName)
                    .map((key) => caches.delete(key)),
            );
        }
        if (swRegistration) {
            await swRegistration.unregister();
        }
        announce(uiText("App cache cleared. Your decks are kept in browser storage. Reloading…", "アプリキャッシュを削除しました。デッキはブラウザーストレージに保持されています。再読み込みしています…"));
        window.location.reload();
    });

    // Register Service Worker
    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (reloadingForSw) return;
            if (pendingUserUpdate) {
                pendingUserUpdate = false;
                if (!blockUpdateDuringSave()) {
                    reloadingForSw = true;
                    window.location.reload();
                    return;
                }
            }
            swReady = true;
            updateConnectionIndicator();
            void refreshSwUi();
        });

        void (async () => {
            try {
                const reg = await navigator.serviceWorker.register("./sw.js", {
                    scope: "./",
                    updateViaCache: "none",
                });
                swRegistration = reg;

                if (reg.waiting && navigator.serviceWorker.controller) {
                    showUpdateBanner();
                }

                reg.addEventListener("updatefound", () => {
                    const installing = reg.installing;
                    if (!installing) return;
                    installing.addEventListener("statechange", () => {
                        if (installing.state === "installed") {
                            if (navigator.serviceWorker.controller) {
                                showUpdateBanner();
                            } else {
                                swReady = true;
                                updateConnectionIndicator();
                                void refreshSwUi();
                            }
                        }
                    });
                });

                await navigator.serviceWorker.ready;
                swReady = true;
                updateConnectionIndicator();
                await refreshSwUi();
            } catch {
                // Keep working cleanly when SW registration is unavailable or blocked.
                updateConnectionIndicator();
            }
        })();
    }

    void refreshStorageUi();

    return {
        async collectionOpened({ id, hadCollection, hadMarker }): Promise<void> {
            collectionId = id;
            const previous = readSentinel(collectionKey);
            const evicted = previous?.id !== undefined ? previous.id !== id
                : previous?.hadDecks && (!hadCollection || (!hadMarker
                    && !(await getDeckNames({ includeFiltered: true, skipEmptyDefault: true }, readOnly)).entries.length));
            if (evicted) {
                if (previous?.id === undefined) writeSentinel(collectionKey, null);
                if (evictionBanner) evictionBanner.hidden = false;
                announce(uiText("Your browser cleared local collection storage. Re-import a backup or enable persistent storage.", "ブラウザーがローカルコレクションのストレージを削除しました。バックアップを再インポートするか永続ストレージを有効にしてください。"));
                void refreshStorageUi();
            } else {
                acknowledgeCollection();
            }
        },
        acknowledgeCollection,
        notifyQuotaError(): void {
            if (storageWarning && storageWarningText) {
                storageWarningText.textContent = uiText("Browser storage is full or blocked. Empty media trash or free up space, then retry saving.", "ブラウザーストレージがいっぱいかブロックされています。メディアのゴミ箱を空にするか空き容量を確保して、保存を再試行してください。");
                storageWarning.hidden = false;
            }
            void refreshStorageUi();
        },
        notifyBootFailure(): void {
            void (async () => {
                const status = await refreshSwUi();
                if (status?.previousVersion && storageWarning && storageWarningText) {
                    storageWarningText.textContent = uiText(`App version v${status.activeVersion} could not open your collection. Open Offline & storage to roll back to v${status.previousVersion}.`, `アプリバージョン v${status.activeVersion} ではコレクションを開けませんでした。オフラインとストレージを開き、v${status.previousVersion} へロールバックしてください。`);
                    storageWarning.hidden = false;
                }
            })();
        },
        openStorageDialog,
        toggleShortcutsDialog,
        getSwStatus,
    };
}
