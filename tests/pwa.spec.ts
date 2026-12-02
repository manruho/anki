import { expect, test, type Locator } from "@playwright/test";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const distDir = fileURLToPath(new URL("../dist", import.meta.url));

async function removePersistedFile(page: import("@playwright/test").Page, filename: string): Promise<void> {
    await page.evaluate((name) => new Promise<void>((resolve, reject) => {
        const root = "/anki-" + encodeURIComponent(new URL(".", location.href).pathname);
        const request = indexedDB.open(root);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction("FILE_DATA", "readwrite");
            const store = transaction.objectStore("FILE_DATA");
            const path = `${root}/${name}`;
            const existing = store.getKey(path);
            existing.onsuccess = () => {
                if (existing.result === undefined) transaction.abort();
                else store.delete(path);
            };
            transaction.oncomplete = () => { db.close(); resolve(); };
            transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error(`Missing ${name}`)); };
        };
    }), filename);
}

async function useLegacyCollectionRecord(page: import("@playwright/test").Page): Promise<void> {
    await removePersistedFile(page, ".collection-id");
    await page.evaluate(() => {
        const scope = new URL(".", location.href).pathname;
        localStorage.setItem(`anki:collection-meta:${scope}`, JSON.stringify({
            hadDecks: true, deckCount: 1, updatedAt: Date.now(),
        }));
    });
}

const contentTypes: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".wasm": "application/wasm",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".txt": "text/plain; charset=utf-8",
    ".apkg": "application/octet-stream",
};

async function waitForSwReady(page: import("@playwright/test").Page): Promise<void> {
    await expect(page.locator("#connection-label")).toHaveText("Offline ready", { timeout: 30_000 });
    await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
    });
}

test("serves a valid installable web app manifest and all icons", async ({ page }) => {
    await page.goto("./");
    const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(manifestHref).toBe("./manifest.webmanifest");

    const manifestUrl = new URL(manifestHref!, page.url()).href;
    const response = await page.request.get(manifestUrl);
    expect(response.ok()).toBe(true);
    const manifest = await response.json();

    expect(manifest.name).toBe("Anki Study Room");
    expect(manifest.short_name).toBe("Anki");
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.icons.length).toBeGreaterThanOrEqual(4);

    for (const icon of manifest.icons as Array<{ src: string }>) {
        const iconResp = await page.request.get(new URL(icon.src, manifestUrl).href);
        expect(iconResp.ok(), `icon ${icon.src} should be served`).toBe(true);
        expect((await iconResp.body()).length).toBeGreaterThan(100);
    }

    // Verify beforeinstallprompt surfaces the Install app button and calls prompt().
    const installButton = page.getByRole("button", { name: "Install app" });
    await expect(installButton).toBeHidden();
    await page.evaluate(() => {
        const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
            prompt: () => Promise<void>;
            userChoice: Promise<{ outcome: string; platform: string }>;
        };
        (window as unknown as { __installPrompted?: boolean }).__installPrompted = false;
        event.prompt = async () => {
            (window as unknown as { __installPrompted?: boolean }).__installPrompted = true;
        };
        event.userChoice = Promise.resolve({ outcome: "accepted", platform: "web" });
        window.dispatchEvent(event);
    });
    await expect(installButton).toBeVisible();
    await installButton.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __installPrompted?: boolean }).__installPrompted)).toBe(true);
    await expect(installButton).toBeHidden();
});

test("launches, studies, and persists reviews while completely offline", async ({ page, context }, testInfo) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await waitForSwReady(page);

    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(page.frameLocator('iframe[title="Study card"]').getByText("What is the capital of Japan?")).toBeVisible();

    // Go completely offline and relaunch from Service Worker cache.
    await context.setOffline(true);
    await page.reload();

    await expect(page.locator("#connection-label")).toHaveText("Offline mode", { timeout: 30_000 });
    await page.getByRole("link", { name: "Anki Study Room" }).click();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page.getByRole("heading", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Study now" }).click();
    const card = page.frameLocator('iframe[title="Study card"]');
    await expect(card.getByText("What is the capital of Japan?")).toBeVisible();

    await page.getByRole("link", { name: "Statistics", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Card Counts", exact: true })).toBeVisible();
    await page.locator("a.skip-link").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#study-section")).toBeFocused();
    await page.getByRole("link", { name: "Card Info", exact: true }).click();
    await expect(page.getByText("Card ID", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Study", exact: true }).click();

    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(card.getByText("Tokyo")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("offline-study.png") });

    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();

    // Reload again while still offline and confirm the review persisted.
    await page.reload();
    await expect(page.locator("#connection-label")).toHaveText("Offline mode", { timeout: 30_000 });
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible({ timeout: 30_000 });

    // Refuses to reset app cache while offline so the user isn't locked out.
    await page.getByRole("button", { name: "Offline & storage" }).click();
    await page.getByRole("button", { name: "Reset app cache (keeps decks)" }).click();
    await expect(page.locator("#storage-feedback")).toContainText("Reconnect to the internet");
    await page.getByRole("button", { name: "Close offline and storage dialog" }).click();

    // Direct navigation to cached footer documents still serves the document, not index.html.
    await page.getByRole("link", { name: "Third-party notices" }).click();
    await expect(page.locator("body")).toContainText("Third-party notices");
    await expect(page.locator("body")).toContainText("Buf Technologies, Inc.");

    await context.setOffline(false);
});

test("supports service worker updates and rollback without losing collection data", async ({ page }, testInfo) => {
    const manifest = JSON.parse(readFileSync(join(distDir, "sw-manifest.json"), "utf8")) as { version: string };
    const v1 = manifest.version;
    const v2 = "v2test000001";
    const swV1 = readFileSync(join(distDir, "sw.js"), "utf8");
    const swV2 = swV1.replace(`"version":"${v1}"`, `"version":"${v2}"`);
    expect(swV2).not.toBe(swV1);

    let serveV2 = false;
    const server = createServer((req, res) => {
        const reqPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (!reqPath.startsWith("/anki/")) {
            res.writeHead(404).end("Not found");
            return;
        }
        const rel = reqPath.slice("/anki/".length) || "index.html";
        if (rel === "sw.js") {
            res.writeHead(200, {
                "content-type": "application/javascript; charset=utf-8",
                "cache-control": "no-cache",
            });
            res.end(serveV2 ? swV2 : swV1);
            return;
        }
        const filePath = resolve(distDir, rel);
        if (!filePath.startsWith(distDir)) {
            res.writeHead(403).end("Forbidden");
            return;
        }
        try {
            if (!statSync(filePath).isFile()) {
                res.writeHead(404).end("Not found");
                return;
            }
            const mime = contentTypes[extname(filePath)] ?? "application/octet-stream";
            res.writeHead(200, { "content-type": mime, "cache-control": "no-cache" });
            if (rel === "core-worker.js") {
                res.end(`${readFileSync(filePath, "utf8")}
                    const dispatchForTest = self.onmessage;
                    self.onmessage = (event) => {
                        if (event.data.method !== "undo") return dispatchForTest.call(self, event);
                        const channel = new BroadcastChannel("hold-undo");
                        channel.onmessage = () => {
                            channel.close();
                            dispatchForTest.call(self, event);
                        };
                        channel.postMessage("held");
                    };`);
                return;
            }
            res.end(readFileSync(filePath));
        } catch {
            res.writeHead(404).end("Not found");
        }
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/anki/`;

    async function clickAndWaitForReload(button: Locator): Promise<void> {
        await Promise.all([
            page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame(), timeout: 15_000 }),
            button.click(),
        ]);
        await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    }

    try {
        await page.goto(baseUrl);
        await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
        await waitForSwReady(page);

        await page.locator('input[type="file"]').setInputFiles(sample);
        await expect(page.getByText("Imported sample.apkg")).toBeVisible();

        // Read initial SW version from Offline & storage dialog.
        await page.getByRole("button", { name: "Offline & storage" }).click();
        const versionEl = page.locator("#sw-version");
        await expect(versionEl).toHaveText(`v${v1}`);
        await page.getByRole("button", { name: "Close offline and storage dialog" }).click();

        // Flip server to serve v2 and trigger update check.
        serveV2 = true;
        await page.getByRole("button", { name: "Offline & storage" }).click();
        await page.getByRole("button", { name: "Check for updates" }).click();
        await page.getByRole("button", { name: "Close offline and storage dialog" }).click();

        await expect(page.locator("#update-banner")).toBeVisible({ timeout: 15_000 });
        await page.getByRole("link", { name: "Browse", exact: true }).click();
        const results = page.getByRole("region", { name: "Search results" });
        const card = results.getByRole("button", { name: "What is the capital of Japan?", exact: true });
        await card.click();
        await page.getByText("Actions", { exact: true }).click();
        await page.getByRole("button", { name: "Delete Notes", exact: true }).click();
        await page.getByRole("dialog", { name: "Delete Notes" }).getByRole("button", { name: "Delete", exact: true }).click();
        await expect(results.getByText(/No results/)).toBeVisible();
        await page.evaluate(() => {
            const channel = new BroadcastChannel("hold-undo");
            channel.onmessage = () => {
                document.documentElement.dataset.undoHeld = "true";
                channel.close();
            };
        });
        await page.getByText("Actions", { exact: true }).click();
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(page.locator("html")).toHaveAttribute("data-undo-held", "true");
        await page.getByRole("button", { name: "Update now" }).click();
        await expect(page.locator("#update-banner")).toContainText("Wait for the current import or save to finish");
        await page.evaluate(() => {
            const channel = new BroadcastChannel("hold-undo");
            channel.postMessage("release");
            channel.close();
        });
        await expect(card).toBeVisible();
        await page.getByRole("link", { name: "Study", exact: true }).click();
        await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled();
        await clickAndWaitForReload(page.getByRole("button", { name: "Update now" }));

        // After update reload, verify v2 is active, rollback to v1 is offered, and unchanged blobs (like WASM) are deduplicated.
        await page.getByRole("button", { name: "Offline & storage" }).click();
        await expect(versionEl).toHaveText(`v${v2}`, { timeout: 15_000 });
        const rollbackBtn = page.getByRole("button", { name: `Roll back to v${v1}` });
        await expect(rollbackBtn).toBeVisible();
        const blobStats = await page.evaluate(async () => {
            const keys = await caches.keys();
            const blobKey = keys.find((k) => k.startsWith("anki-blobs::"));
            const blobCount = blobKey ? (await (await caches.open(blobKey)).keys()).length : 0;
            return { keys, blobCount };
        });
        const manifestAssets = JSON.parse(readFileSync(join(distDir, "sw-manifest.json"), "utf8")) as { assets: { hash: string }[] };
        const uniqueHashes = new Set(manifestAssets.assets.map((a) => a.hash)).size;
        expect(blobStats.blobCount).toBe(uniqueHashes);
        await page.screenshot({ path: testInfo.outputPath("storage-rollback.png") });

        // Trigger rollback and verify v1 is restored while the imported deck stays intact.
        await clickAndWaitForReload(rollbackBtn);
        await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
        await page.getByRole("button", { name: "Offline & storage" }).click();
        await expect(versionEl).toHaveText(`v${v1} (rolled back from ${v2})`, { timeout: 15_000 });

        // After rollback, the newer version can be re-applied without waiting for a new deploy.
        const reapplyBtn = page.getByRole("button", { name: `Update to v${v2}` });
        await expect(reapplyBtn).toBeVisible();
        await page.getByRole("button", { name: "Check for updates" }).click();
        await expect(page.locator("#storage-feedback")).toContainText(`v${v2}`);
        await clickAndWaitForReload(reapplyBtn);
        await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
        await page.getByRole("button", { name: "Offline & storage" }).click();
        await expect(versionEl).toHaveText(`v${v2}`, { timeout: 15_000 });
        await page.getByRole("button", { name: "Close offline and storage dialog" }).click();
        await page.getByRole("link", { name: "Browse", exact: true }).click();
        await expect(card).toBeVisible();
    } finally {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
});

test("detects disk eviction and displays storage persistence controls", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });

    // Check storage dialog shows persistence info and quota progressbar.
    await page.getByRole("button", { name: "Offline & storage" }).click();
    await expect(page.getByRole("progressbar", { name: "Browser storage usage" })).toBeVisible();
    await expect(page.locator("#quota-summary")).toContainText("used");
    await page.getByRole("button", { name: "Close offline and storage dialog" }).click();

    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await removePersistedFile(page, ".collection-id");

    await page.reload();
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    const evictionBanner = page.locator("#eviction-banner");
    await expect(evictionBanner).toBeVisible();
    await expect(evictionBanner).toContainText("cleared local collection storage");
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible();

    await evictionBanner.getByRole("button", { name: "Dismiss" }).click();
    await expect(evictionBanner).toBeHidden();
    await page.reload();
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await expect(evictionBanner).toBeHidden();
});

test("preserves an unacknowledged legacy eviction after the old app recreated the database", async ({ page }) => {
    await page.goto("./");
    const importButton = page.getByRole("button", { name: "Import .apkg" });
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await useLegacyCollectionRecord(page);
    const evictionBanner = page.locator("#eviction-banner");

    await page.reload();
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await expect(evictionBanner).toBeVisible();

    await page.reload();
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await expect(evictionBanner).toBeVisible();
});

test("migrates a legacy record without warning when its collection was preserved", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await useLegacyCollectionRecord(page);

    await page.reload();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#eviction-banner")).toBeHidden();
});

test("preserves the eviction warning when selecting the empty Default deck", async ({ page }) => {
    await page.goto("./");
    const importButton = page.getByRole("button", { name: "Import .apkg" });
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await removePersistedFile(page, "collection.anki2");

    await page.reload();
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    const evictionBanner = page.locator("#eviction-banner");
    await expect(evictionBanner).toBeVisible();
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
    await expect(evictionBanner).toBeVisible();

    await page.reload();
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await expect(evictionBanner).toBeVisible();

    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await expect(evictionBanner).toBeHidden();
});

test("does not report storage eviction after deleting the last deck", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    const evictionBanner = page.locator("#eviction-banner");
    await expect(evictionBanner).toBeHidden();

    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Delete deck" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete deck" }).click();
    await expect(page.getByText("Deck deleted")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Ready when you are" })).toBeVisible();
    await expect(evictionBanner).toBeHidden();

    await page.reload();
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Ready when you are" })).toBeVisible();
    await expect(evictionBanner).toBeHidden();
});

test("does not report storage eviction after creating and undoing the first deck", async ({ page }) => {
    await page.goto("./");
    const importButton = page.getByRole("button", { name: "Import .apkg" });
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await page.getByRole("button", { name: "Create deck", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Deck name").fill("Temporary deck");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    const deck = page.getByRole("button", { name: "Temporary deck" });
    await expect(deck).toBeVisible();
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(deck).toHaveCount(0);

    await page.reload();
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Ready when you are" })).toBeVisible();
    await expect(page.locator("#eviction-banner")).toBeHidden();
});

test("supports keyboard shortcuts and accessibility landmarks", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });

    // Skip link points to main study section.
    await expect(page.locator("a.skip-link")).toHaveAttribute("href", "#study-section");

    // '?' opens the Keyboard shortcuts dialog and Escape closes it.
    await page.keyboard.press("?");
    const shortcutsDialog = page.locator("#shortcuts-dialog");
    await expect(shortcutsDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toBeHidden();

    // Study a card completely via keyboard: Space to reveal, 4 to rate Easy.
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).press("Enter");

    const card = page.frameLocator('iframe[title="Study card"]');
    await expect(card.getByText("What is the capital of Japan?")).toBeVisible();
    await expect(page.locator("#study-section")).toBeFocused();
    await page.keyboard.press("Space");
    await expect(card.getByText("Tokyo")).toBeVisible();
    // Repeated keydown events from holding Space must not auto-rate the card.
    await page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true }));
    });
    await expect(page.getByRole("button", { name: /^Good/ })).toBeVisible();
    await page.keyboard.press("4");
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
});

test("keeps study shortcuts off editor routes and the study skip link usable", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(page.getByRole("button", { name: "Show answer" })).toBeEnabled();

    await page.getByRole("link", { name: "Add note", exact: true }).click();
    await expect(page.getByRole("button", { name: "Add note", exact: true })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: /^Good/, includeHidden: true })).toHaveCount(0);
    const skip = page.getByRole("link", { name: "Skip to study card" });
    await skip.focus();
    await page.keyboard.press("Enter");

    await expect(page.locator("#study-section")).toBeFocused();
    await expect(page.getByRole("button", { name: "Show answer" })).toBeVisible();
});

test("returns to deck home from the editor without changing Study tab resume behavior", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const editNote = page.getByRole("link", { name: "Edit note" });
    await editNote.click();
    await expect(page.getByRole("heading", { name: "Edit note" })).toBeVisible();
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await expect(page).toHaveURL(/#review\/\d+$/);
    await expect(page.getByRole("button", { name: "Show answer" })).toBeVisible();
    await editNote.click();
    await expect(page.getByRole("heading", { name: "Edit note" })).toBeVisible();
    await page.getByRole("link", { name: "Anki Study Room" }).click();
    await expect(page).toHaveURL(/#deck-home$/);
    await expect(page.getByRole("heading", { name: "Your collection" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Show answer" })).toBeHidden();
});

test("renders cleanly with touch-friendly targets on mobile viewports", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });

    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();

    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const theme = page.getByRole("combobox", { name: "Theme" });
    await expect(theme).toBeHidden();
    await menu.click();
    await expect(theme).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(theme).toBeHidden();
    await expect(menu).toBeFocused();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);

    const revealBox = await page.getByRole("button", { name: "Show answer" }).boundingBox();
    expect(revealBox!.height).toBeGreaterThanOrEqual(44);

    await page.getByRole("button", { name: "Show answer" }).click();
    const goodBox = await page.getByRole("button", { name: /^Good/ }).boundingBox();
    expect(goodBox!.height).toBeGreaterThanOrEqual(44);

    await page.screenshot({ path: testInfo.outputPath("mobile-study.png") });
});
