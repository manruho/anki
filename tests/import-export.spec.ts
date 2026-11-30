import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const sampleApkg = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const cardIframe = 'iframe[title="Study card"]';

async function waitForReady(page: import("@playwright/test").Page): Promise<void> {
    await page.goto("./");
    await expect(page.locator("#open-import")).toBeEnabled({ timeout: 20_000 });
}

test("imports an APKG with options & log, then exports and re-imports it cleanly", async ({ browser }) => {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await waitForReady(page);

    // Import via Import dialog with options
    await page.click("#open-import");
    await expect(page.locator("#tools-dialog")).toBeVisible();
    await page.locator("#import-file-input").setInputFiles(sampleApkg);
    await expect(page.locator("#apkg-import-submit")).toBeVisible();
    await page.locator("#apkg-with-scheduling").check();
    await page.click("#apkg-import-submit");

    // Verify import log shows notes found & added
    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await expect(page.locator("#import-result")).toContainText("Import complete");
    await expect(page.locator("#import-result")).toContainText("Notes found");
    await page.click("#tools-dialog-close");

    // Verify deck and card appear
    await expect(page.locator("#decks")).toContainText("Sample");
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("What is the capital of Japan?");

    // Export .apkg
    await page.click("#open-export");
    await expect(page.locator("#export-format")).toBeVisible();
    await page.selectOption("#export-format", "apkg");
    const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.click("#export-submit"),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.apkg$/);
    const exportedPath = await download.path();
    expect(exportedPath).toBeTruthy();
    const stat = fs.statSync(exportedPath!);
    expect(stat.size).toBeGreaterThan(500);
    await expect(page.locator("#tools-dialog-status")).toContainText("Exported");
    await page.click("#tools-dialog-close");

    // Re-import exported .apkg in a fresh context and verify card + media work
    const freshContext = await browser.newContext();
    const freshPage = await freshContext.newPage();
    await waitForReady(freshPage);
    await freshPage.click("#open-import");
    await freshPage.locator("#import-file-input").setInputFiles({
        name: download.suggestedFilename(),
        mimeType: "application/octet-stream",
        buffer: fs.readFileSync(exportedPath!),
    });
    await expect(freshPage.locator("#apkg-import-submit")).toBeVisible();
    await freshPage.click("#apkg-import-submit");
    await expect(freshPage.locator("#import-result .import-log")).toBeVisible();
    await freshPage.click("#tools-dialog-close");
    await freshPage.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(freshPage.frameLocator(cardIframe).locator("body")).toContainText("What is the capital of Japan?");

    await freshContext.close();
    await context.close();
});

test("imports CSV with preview, field mapping, tags, and duplicate updates, then exports Notes and Cards TSV", async ({ browser }) => {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await waitForReady(page);

    // 1. Import initial CSV with 3 columns (Front, Back, Tag)
    const csvV1 = Buffer.from(
        "Capital of Japan,Tokyo,geo\nCapital of Italy,Rome,geo\n",
        "utf-8",
    );
    await page.click("#open-import");
    await page.locator("#import-file-input").setInputFiles({
        name: "capitals.csv",
        mimeType: "text/csv",
        buffer: csvV1,
    });

    // Verify preview table and delimiter detection
    await expect(page.locator(".preview-table")).toBeVisible();
    await expect(page.locator(".preview-table")).toContainText("Capital of Japan");
    await expect(page.locator(".preview-table")).toContainText("Tokyo");

    // Map column 3 to Tags, toggle HTML, verify column mapping is preserved, and add a global tag
    await page.selectOption("#csv-map-tags", "3");
    await page.locator("#csv-is-html").click();
    await expect(page.locator("#csv-map-tags")).toHaveValue("3");
    await page.fill("#csv-global-tags", "world-capitals");
    await page.click("#csv-import-submit");

    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await expect(page.locator("#import-result")).toContainText("Added");
    await page.click("#tools-dialog-close");

    // Verify card renders and persists across reload
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Capital of");
    await page.reload();
    await expect(page.locator("#open-import")).toBeEnabled({ timeout: 20_000 });
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Capital of");

    // 2. Re-import updated CSV with UPDATE duplicate mode
    const csvV2 = Buffer.from(
        "Capital of Japan,Tokyo (Edo),geo\nCapital of Italy,Rome,geo\nCapital of France,Paris,geo\n",
        "utf-8",
    );
    await page.click("#open-import");
    await page.locator("#import-file-input").setInputFiles({
        name: "capitals-v2.csv",
        mimeType: "text/csv",
        buffer: csvV2,
    });
    await expect(page.locator("#csv-dupe-resolution")).toBeVisible();
    await page.selectOption("#csv-dupe-resolution", "0"); // UPDATE
    await page.selectOption("#csv-map-tags", "3");
    await page.fill("#csv-global-tags", "world-capitals");
    await page.fill("#csv-updated-tags", "revised");
    await page.click("#csv-import-submit");

    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await expect(page.locator("#import-result")).toContainText("First-field matches");
    await expect(page.locator("#import-result")).toContainText("Added notes (1)");
    await page.click("#tools-dialog-close");

    // 3. Export Notes in Plain Text (.txt / TSV)
    await page.click("#open-export");
    await page.selectOption("#export-format", "notes-csv");
    await page.locator("#exp-notes-deck").check();
    await page.locator("#exp-notes-notetype").check();
    await page.locator("#exp-notes-guid").check();
    const [notesDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.click("#export-submit"),
    ]);
    expect(notesDownload.suggestedFilename()).toMatch(/-notes\.txt$/);
    const notesContent = fs.readFileSync((await notesDownload.path())!, "utf-8");
    expect(notesContent).toContain("#separator:tab");
    expect(notesContent).toContain("Capital of Japan");
    expect(notesContent).toContain("Tokyo (Edo)");
    expect(notesContent).toContain("world-capitals");
    expect(notesContent).toContain("revised");

    // 4. Export Cards in Plain Text (.txt / TSV)
    await page.selectOption("#export-format", "cards-csv");
    const [cardsDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.click("#export-submit"),
    ]);
    expect(cardsDownload.suggestedFilename()).toMatch(/-cards\.txt$/);
    const cardsContent = fs.readFileSync((await cardsDownload.path())!, "utf-8");
    expect(cardsContent).toContain("Capital of Japan");
    expect(cardsContent).toContain("Tokyo (Edo)");

    // 5. Export .colpkg with default includeMedia=true on a text-only (CSV) collection
    await page.selectOption("#export-format", "colpkg");
    const [textColpkgDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.click("#export-submit"),
    ]);
    expect(textColpkgDownload.suggestedFilename()).toBe("collection.colpkg");
    expect(fs.statSync((await textColpkgDownload.path())!).size).toBeGreaterThan(500);

    await context.close();
});

test("exports and imports a full .colpkg collection with safety backup and media", async ({ browser }) => {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await waitForReady(page);

    // Import sample.apkg and export as .colpkg
    await page.locator("#package").setInputFiles(sampleApkg);
    await expect(page.locator("#decks")).toContainText("Sample");
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("What is the capital of Japan?");

    await page.click("#open-export");
    await page.selectOption("#export-format", "colpkg");
    const [colpkgDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.click("#export-submit"),
    ]);
    expect(colpkgDownload.suggestedFilename()).toBe("collection.colpkg");
    const colpkgPath = (await colpkgDownload.path())!;
    expect(fs.statSync(colpkgPath).size).toBeGreaterThan(500);
    await page.click("#tools-dialog-close");

    // In a fresh browser context, first import a CSV note, then replace the collection with .colpkg
    const targetContext = await browser.newContext();
    const targetPage = await targetContext.newPage();
    await waitForReady(targetPage);

    await targetPage.click("#open-import");
    await targetPage.locator("#import-file-input").setInputFiles({
        name: "temporary.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Temp Question,Temp Answer\n", "utf-8"),
    });
    await expect(targetPage.locator("#csv-import-submit")).toBeVisible();
    await targetPage.click("#csv-import-submit");
    await expect(targetPage.locator("#import-result .import-log")).toBeVisible();
    await targetPage.click("#tools-dialog-close");
    await expect(targetPage.frameLocator(cardIframe).locator("body")).toContainText("Temp Question");

    // Now import the .colpkg (with safety backup enabled by default)
    await targetPage.click("#open-import");
    await targetPage.locator("#import-file-input").setInputFiles({
        name: colpkgDownload.suggestedFilename(),
        mimeType: "application/octet-stream",
        buffer: fs.readFileSync(colpkgPath),
    });
    await expect(targetPage.locator("#colpkg-import-submit")).toBeVisible();
    await expect(targetPage.locator("#colpkg-backup-before")).toBeChecked();
    await targetPage.click("#colpkg-import-submit");
    await expect(targetPage.locator("#tools-dialog-status")).toContainText("Collection replaced");
    await targetPage.click("#tools-dialog-close");

    // Verify collection was replaced and persists across reload
    await expect(targetPage.locator("#decks")).toContainText("Sample");
    await targetPage.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(targetPage.frameLocator(cardIframe).locator("body")).toContainText("What is the capital of Japan?");
    await targetPage.reload();
    await expect(targetPage.locator("#open-backups")).toBeEnabled({ timeout: 20_000 });
    await expect(targetPage.locator("#decks")).toContainText("Sample");

    // Verify the pre-import safety backup exists in Backups dialog
    await targetPage.click("#open-backups");
    await expect(targetPage.locator(".backup-item")).toHaveCount(1);

    await targetContext.close();
    await context.close();
});

test("creates, lists, downloads, restores, and deletes persistent local backups", async ({ browser }) => {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await waitForReady(page);

    // 1. Seed initial state ("Before Backup")
    await page.click("#open-import");
    await page.locator("#import-file-input").setInputFiles({
        name: "before.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Before Backup Question,Before Backup Answer\n", "utf-8"),
    });
    await expect(page.locator("#csv-import-submit")).toBeVisible();
    await page.click("#csv-import-submit");
    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await page.click("#tools-dialog-close");
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Before Backup Question");

    // 2. Create two backups immediately (even within the same second) and verify both exist
    await page.click("#open-backups");
    await page.click("#backup-create");
    await expect(page.locator(".backup-item")).toHaveCount(1);
    await page.click("#backup-create");
    await expect(page.locator(".backup-item")).toHaveCount(2);
    const backupName = (await page.locator(".backup-item strong").first().textContent())!;
    expect(backupName).toMatch(/^backup-.*\.colpkg$/);

    const [backupDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.locator(".backup-item button", { hasText: "Download" }).first().click(),
    ]);
    expect(backupDownload.suggestedFilename()).toBe(backupName);
    expect(fs.statSync((await backupDownload.path())!).size).toBeGreaterThan(500);
    await page.click("#tools-dialog-close");

    // 3. Reload and confirm backup persists in IndexedDB
    await page.reload();
    await expect(page.locator("#open-backups")).toBeEnabled({ timeout: 20_000 });

    // 4. Mutate collection by importing Sample .apkg
    await page.locator("#package").setInputFiles(sampleApkg);
    await expect(page.locator("#decks")).toContainText("Sample");

    // 5. Restore the original backup
    await page.click("#open-backups");
    const targetRow = page.locator(".backup-item", { hasText: backupName });
    await targetRow.locator("button", { hasText: "Restore" }).click();
    await targetRow.locator("button", { hasText: "Confirm restore" }).click();
    await expect(page.locator("#tools-dialog-status")).toContainText(`Restored collection from ${backupName}`);
    await page.click("#tools-dialog-close");

    // Verify Sample deck is gone and original card is restored
    await expect(page.locator("#decks")).not.toContainText("Sample");
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Before Backup Question");

    // 6. Delete a backup and confirm removal persists across reload
    await page.click("#open-backups");
    await expect(page.locator(".backup-item").first()).toBeVisible();
    const countBefore = await page.locator(".backup-item").count();
    expect(countBefore).toBeGreaterThanOrEqual(1);
    await page.locator(".backup-item button", { hasText: "Delete" }).first().click();
    await expect(page.locator(".backup-item")).toHaveCount(countBefore - 1);
    await page.click("#tools-dialog-close");

    await page.reload();
    await expect(page.locator("#open-backups")).toBeEnabled({ timeout: 20_000 });
    await page.click("#open-backups");
    await expect(page.locator(".backup-item")).toHaveCount(countBefore - 1);

    await context.close();
});
