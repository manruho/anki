import { clickCollectionCommand } from "./collection-navigation";
import { expect, test } from "@playwright/test";

test("opens cloud sync setup guidance without affecting local study", async ({ page }) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto("./");
    await expect(page.locator("#import")).toBeEnabled({ timeout: 30_000 });

    await clickCollectionCommand(page, "open-sync");
    const dialog = page.getByRole("dialog", { name: "Cloud sync" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Firebase sync is not configured|Sign in with Google/);
    await page.getByRole("button", { name: "Close cloud sync" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("#import")).toBeEnabled();
    expect(errors).toEqual([]);
});

test.describe("Japanese cloud sync", () => {
    test.use({ locale: "ja-JP", viewport: { width: 320, height: 720 }, serviceWorkers: "block" });

    test("shows localized setup and sign-in guidance on a narrow screen", async ({ page }, testInfo) => {
        await page.goto("./");
        await clickCollectionCommand(page, "open-sync");
        const dialog = page.getByRole("dialog", { name: "クラウド同期" });
        await expect(dialog).toContainText(/Firebase 同期が設定されていません|Google でログイン/);
        expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath("sync-ja.png") });
        await dialog.getByRole("button", { name: "クラウド同期を閉じる" }).click();
        await expect(dialog).toBeHidden();
    });

    test("late metadata reads preserve the slot draft and the newer upload", async ({ page }) => {
        await page.route("**/firebase-sync-*.js", (route) => route.fulfill({
            contentType: "text/javascript",
            body: `
                export const firebaseConfigState = () => ({ configured: true });
                export function observeSyncUser(callback) {
                    callback({ uid: "test", displayName: "Test" });
                    return () => {};
                }
                export const normalizeSyncSlot = value => value;
                export const readSnapshotMetadata = () => new Promise(resolve => {
                    window.addEventListener("finish-read", () => resolve(null), { once: true });
                });
                export const uploadSnapshot = async slot => ({
                    slot, size: 123, uploadedAtMs: Date.now(), sha256: "new-snapshot",
                });
            `,
        }));
        await page.goto("./");
        await clickCollectionCommand(page, "open-sync");
        const slot = page.getByLabel("同期先の名前");
        await slot.fill("mobile");
        await page.evaluate(() => window.dispatchEvent(new Event("finish-read")));
        await expect(slot).toBeFocused();
        await expect(slot).toHaveValue("mobile");
        await slot.press("Enter");
        await page.getByRole("button", { name: "現在のコレクションをアップロード" }).click();
        await expect(page.getByText("「mobile」に 123 B をアップロードしました。")).toBeVisible();
        await page.evaluate(() => window.dispatchEvent(new Event("finish-read")));
        await expect(page.getByText("SHA-256 new-snapshot…")).toBeVisible();
        await expect(page.getByRole("button", { name: "クラウドから復元" })).toBeEnabled();
    });
});
