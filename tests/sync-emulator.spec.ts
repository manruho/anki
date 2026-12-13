import { clickCollectionCommand } from "./collection-navigation";
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sampleApkg = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const deckReviewApkg = fileURLToPath(new URL("./deck-review.apkg", import.meta.url));
const email = `sync-${Date.now()}@example.com`;

test.skip(!process.env.ANKI_FIREBASE_EMULATOR_TEST, "requires Firebase emulators and an emulator-configured build");

async function waitForReady(page: Page): Promise<void> {
    await page.goto("./");
    await expect(page.locator("#import")).toBeEnabled({ timeout: 30_000 });
}

async function importSample(page: Page): Promise<void> {
    await page.locator("#package").setInputFiles(sampleApkg);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible();
}

async function signIn(page: Page, createAccount: boolean): Promise<void> {
    await clickCollectionCommand(page, "open-sync");
    await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
    const [popup] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: "Sign in with Google" }).click(),
    ]);
    await popup.waitForLoadState("networkidle");
    if (createAccount) {
        await popup.getByRole("button", { name: /add new account/i }).click();
        await popup.locator("#email-input").fill(email);
        await popup.locator("#display-name-input").fill("Sync Test");
        await popup.getByRole("button", { name: /sign in with google\.com/i }).click();
    } else {
        await popup.getByText(email, { exact: true }).click();
    }
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("uploads and restores a collection snapshot with Firebase emulators", async ({ browser }) => {
    test.setTimeout(120_000);
    const sourceContext = await browser.newContext();
    const source = await sourceContext.newPage();
    const sourceErrors: Error[] = [];
    source.on("pageerror", (error) => sourceErrors.push(error));
    await waitForReady(source);
    await importSample(source);
    await signIn(source, true);

    await source.getByRole("button", { name: "Upload current collection" }).click();
    const sourceDialog = source.getByRole("dialog", { name: "Cloud sync" });
    await expect(sourceDialog).toContainText(/Uploaded .+ to cloud sync slot “default”/, { timeout: 30_000 });
    await expect(sourceDialog).toContainText(email);
    const slot = sourceDialog.getByLabel("Sync slot");
    await slot.fill("-invalid");
    await slot.press("Enter");
    await expect(slot).toHaveValue("-invalid");
    await expect(slot).toHaveAttribute("aria-invalid", "true");
    await expect(sourceDialog.getByRole("button", { name: "Restore cloud snapshot" })).toBeDisabled();
    await expect(sourceDialog.getByRole("button", { name: "Upload current collection" })).toBeDisabled();
    await slot.fill("Mobile");
    await slot.press("Enter");
    await expect(slot).toHaveValue("mobile");
    await expect(sourceDialog).toContainText("No snapshot has been uploaded");
    await expect(sourceDialog).not.toContainText("Uploaded");
    await slot.fill("default");
    await slot.press("Enter");
    await expect(sourceDialog.getByRole("button", { name: "Restore cloud snapshot" })).toBeEnabled();
    expect(sourceErrors).toEqual([]);

    const targetContext = await browser.newContext();
    const target = await targetContext.newPage();
    const targetErrors: Error[] = [];
    target.on("pageerror", (error) => targetErrors.push(error));
    await waitForReady(target);
    await signIn(target, false);

    const restore = target.getByRole("button", { name: "Restore cloud snapshot" });
    await expect(restore).toBeEnabled();
    const displayedHash = await target.getByText(/^SHA-256 /).textContent();

    await source.getByRole("button", { name: "Close cloud sync" }).click();
    await source.locator("#package").setInputFiles(deckReviewApkg);
    await expect(source.getByText("Imported deck-review.apkg")).toBeVisible();
    await clickCollectionCommand(source, "open-sync");
    await source.getByRole("button", { name: "Upload current collection" }).click();
    await expect(sourceDialog).toContainText(/Uploaded .+ to cloud sync slot “default”/, { timeout: 30_000 });
    await expect(source.getByText(/^SHA-256 /)).not.toHaveText(displayedHash!);

    target.once("dialog", (dialog) => void dialog.accept());
    await restore.click();
    await expect(target.getByText("Restored the cloud snapshot and replaced the local collection.")).toBeVisible({ timeout: 30_000 });
    await expect(target.getByText(/^SHA-256 /)).toHaveText(displayedHash!);
    await target.getByRole("button", { name: "Close cloud sync" }).click();
    await expect(target.getByRole("button", { name: "Sample · Geography" })).toBeVisible();
    expect(targetErrors).toEqual([]);

    await targetContext.close();
    await sourceContext.close();
});
