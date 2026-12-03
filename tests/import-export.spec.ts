import { clickCollectionCommand, openCollectionRoute, setQuickImportScheduling } from "./collection-navigation";
import { expect, test } from "@playwright/test";
import fs from "node:fs";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const sampleApkg = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const cardContentApkg = fileURLToPath(new URL("./card-content.apkg", import.meta.url));
const cardIframe = 'iframe[title="Study card"]';

// Valid 2x2 red PNG (differs in dimensions from the 1x1 PNG in tests/card-content.apkg).
const png2x2 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==",
    "base64",
);

function buildStoredZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;
    for (const { name, data } of entries) {
        const nameBuf = Buffer.from(name, "utf-8");
        const crc = zlib.crc32(data) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(0, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        localParts.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBuf);

        offset += local.length + nameBuf.length + data.length;
    }
    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function replaceZipEntry(zipBytes: Buffer, targetName: string, replacement: Buffer): Buffer {
    // Locate End of Central Directory
    let eocdOffset = zipBytes.length - 22;
    while (eocdOffset >= 0 && zipBytes.readUInt32LE(eocdOffset) !== 0x06054b50) eocdOffset--;
    const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10);
    let cdOffset = zipBytes.readUInt32LE(eocdOffset + 16);
    const entries: Array<{ name: string; data: Buffer }> = [];
    for (let i = 0; i < totalEntries; i++) {
        const method = zipBytes.readUInt16LE(cdOffset + 10);
        const compSize = zipBytes.readUInt32LE(cdOffset + 20);
        const nameLen = zipBytes.readUInt16LE(cdOffset + 28);
        const extraLen = zipBytes.readUInt16LE(cdOffset + 30);
        const commentLen = zipBytes.readUInt16LE(cdOffset + 32);
        const localOffset = zipBytes.readUInt32LE(cdOffset + 42);
        const name = zipBytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf-8");
        cdOffset += 46 + nameLen + extraLen + commentLen;
        if (name === targetName) {
            entries.push({ name, data: replacement });
            continue;
        }
        const localNameLen = zipBytes.readUInt16LE(localOffset + 26);
        const localExtraLen = zipBytes.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const raw = zipBytes.subarray(dataStart, dataStart + compSize);
        const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
        entries.push({ name, data });
    }
    return buildStoredZip(entries);
}

async function waitForReady(page: import("@playwright/test").Page): Promise<void> {
    await page.goto("./");
    await expect(page.locator("#open-import")).toBeEnabled({ timeout: 20_000 });
}

async function openDeckStudy(page: import("@playwright/test").Page, deckName = "Default"): Promise<void> {
    await page.getByRole("button", { name: deckName }).first().click();
    await page.getByRole("button", { name: "Study now" }).click();
}

test("imports an APKG with options & log, then exports and re-imports it cleanly", async ({ browser }) => {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await waitForReady(page);

    // Import via Import dialog with options
    await clickCollectionCommand(page, "open-import");
    await expect(page.locator("#tools-dialog")).toBeVisible();
    await page.locator("#import-file-input").setInputFiles(sampleApkg);
    await expect(page.locator("#apkg-import-submit")).toBeVisible();
    await expect(page.locator("#apkg-with-scheduling")).toBeChecked();
    await page.click("#apkg-import-submit");

    // Verify import log shows notes found & added
    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await expect(page.locator("#import-result")).toContainText("Import complete");
    await expect(page.locator("#import-result")).toContainText("Notes found");
    await page.click("#tools-dialog-close");

    // Verify deck and card appear
    await expect(page.locator("#decks")).toContainText("Sample");
    await openDeckStudy(page, "Sample · Geography");
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("What is the capital of Japan?");

    // Export .apkg
    await clickCollectionCommand(page, "open-export");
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
    await clickCollectionCommand(freshPage, "open-import");
    await freshPage.locator("#import-file-input").setInputFiles({
        name: download.suggestedFilename(),
        mimeType: "application/octet-stream",
        buffer: fs.readFileSync(exportedPath!),
    });
    await expect(freshPage.locator("#apkg-import-submit")).toBeVisible();
    await freshPage.click("#apkg-import-submit");
    await expect(freshPage.locator("#import-result .import-log")).toBeVisible();
    await freshPage.click("#tools-dialog-close");
    await openDeckStudy(freshPage, "Sample · Geography");
    await expect(freshPage.frameLocator(cardIframe).locator("body")).toContainText("What is the capital of Japan?");

    await freshContext.close();
    await context.close();
});

test("defaults APKG scheduling to on despite a legacy saved off value", async ({ page }) => {
    await waitForReady(page);
    await page.locator("#import-scheduling").evaluate((input: HTMLInputElement) => { input.checked = false; });
    await page.locator("#package").setInputFiles(sampleApkg);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.reload();
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles(cardContentApkg);
    await expect(page.locator("#apkg-with-scheduling")).toBeChecked();
});

test("remembers an APKG scheduling opt-out when selecting another package after reload", async ({ page }) => {
    await waitForReady(page);
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles(sampleApkg);
    const scheduling = page.locator("#apkg-with-scheduling");
    await expect(scheduling).toBeChecked();
    await scheduling.evaluate((input: HTMLInputElement) => {
        input.checked = false;
        input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.click("#apkg-import-submit");
    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await page.click("#tools-dialog-close");
    await page.reload();
    await expect(page.locator("#import-scheduling")).not.toBeChecked();
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles(cardContentApkg);
    await expect(scheduling).toBeVisible();
    await expect(scheduling).not.toBeChecked();
});

test("does not remember a scheduling opt-out from a failed APKG import", async ({ page }) => {
    await waitForReady(page);
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles({
        name: "invalid.apkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("not an Anki package"),
    });
    await page.locator("#apkg-with-scheduling").uncheck();
    await page.click("#apkg-import-submit");
    await expect(page.locator("#tools-dialog-error")).not.toBeEmpty();
    await expect(page.locator("#tools-dialog-error")).toBeVisible();
    await page.click("#tools-dialog-close");
    await page.reload();
    await expect(page.locator("#import-scheduling")).toBeChecked();
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles(sampleApkg);
    await expect(page.locator("#apkg-with-scheduling")).toBeChecked();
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
    await clickCollectionCommand(page, "open-import");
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
    await openDeckStudy(page, "Default");
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Capital of");
    await page.reload();
    await expect(page.locator("#open-import")).toBeEnabled({ timeout: 20_000 });
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Capital of");

    // 2. Re-import updated CSV with UPDATE duplicate mode
    const csvV2 = Buffer.from(
        "Capital of Japan,Tokyo (Edo),geo\nCapital of Italy,Rome,geo\nCapital of France,Paris,geo\n",
        "utf-8",
    );
    await clickCollectionCommand(page, "open-import");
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
    await clickCollectionCommand(page, "open-export");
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

    // Import a variant of card-content.apkg whose 50%.png is 2x2, and export as .colpkg with media
    const cardContent2x2 = replaceZipEntry(fs.readFileSync(cardContentApkg), "0", png2x2);
    await page.locator("#package").setInputFiles({
        name: "card-content-2x2.apkg",
        mimeType: "application/octet-stream",
        buffer: cardContent2x2,
    });
    await openDeckStudy(page, "Card content test");
    await expect(page.frameLocator(cardIframe).getByAltText("Test image")).toHaveJSProperty("naturalWidth", 2);

    await clickCollectionCommand(page, "open-export");
    await page.selectOption("#export-format", "colpkg");
    const [colpkgDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.click("#export-submit"),
    ]);
    expect(colpkgDownload.suggestedFilename()).toBe("collection.colpkg");
    const colpkgPath = (await colpkgDownload.path())!;
    expect(fs.statSync(colpkgPath).size).toBeGreaterThan(500);
    await page.click("#tools-dialog-close");

    // In a fresh browser context, first import the original card-content.apkg (1x1 50%.png)
    const targetContext = await browser.newContext();
    const targetPage = await targetContext.newPage();
    await waitForReady(targetPage);

    const scheduling = targetPage.locator("#import-scheduling");
    await setQuickImportScheduling(targetPage, false);
    await targetPage.locator("#package").setInputFiles(cardContentApkg);
    await openDeckStudy(targetPage, "Card content test");
    await expect(targetPage.frameLocator(cardIframe).getByAltText("Test image")).toHaveJSProperty("naturalWidth", 1);

    // Now import the 2x2 .colpkg (with safety backup enabled by default)
    await clickCollectionCommand(targetPage, "open-import");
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
    await expect(scheduling).toBeChecked();

    // Verify collection & 2x2 media were imported and persist across reload
    await openDeckStudy(targetPage, "Card content test");
    await expect(targetPage.frameLocator(cardIframe).getByAltText("Test image")).toHaveJSProperty("naturalWidth", 2);
    await targetPage.reload();
    await expect(targetPage.locator("#open-backups")).toBeEnabled({ timeout: 20_000 });
    await expect(targetPage.frameLocator(cardIframe).getByAltText("Test image")).toHaveJSProperty("naturalWidth", 2);

    // Restore the pre-import safety backup and verify the original 1x1 50%.png is restored too.
    // First create an ordinary backup to verify ordinary backup pruning leaves safety backups intact.
    await clickCollectionCommand(targetPage, "open-backups");
    await expect(targetPage.locator(".backup-item")).toHaveCount(1);
    const safetyName = (await targetPage.locator(".backup-item strong").first().textContent())!;
    expect(safetyName).toMatch(/^safety-backup-.*\.colpkg$/);
    await targetPage.click("#backup-create");
    await expect(targetPage.locator(".backup-item")).toHaveCount(2);
    const safetyRow = targetPage.locator(".backup-item", { hasText: safetyName });
    await safetyRow.locator("button", { hasText: "Restore" }).click();
    await safetyRow.locator("button", { hasText: "Confirm restore" }).click();
    await expect(targetPage.locator("#tools-dialog-status")).toContainText("Restored collection");
    await targetPage.click("#tools-dialog-close");
    await expect(scheduling).not.toBeChecked();

    await openDeckStudy(targetPage, "Card content test");
    await expect(targetPage.frameLocator(cardIframe).getByAltText("Test image")).toHaveJSProperty("naturalWidth", 1);

    await targetContext.close();
    await context.close();
});

test("rolls back .colpkg import atomically on IndexedDB save failure and exports decks with '..' in name", async ({ browser }) => {
    // 1. Export a .colpkg from sample.apkg AND verify exporting a deck named "Unit..Review"
    const sourceContext = await browser.newContext({ acceptDownloads: true });
    const sourcePage = await sourceContext.newPage();
    await waitForReady(sourcePage);

    await clickCollectionCommand(sourcePage, "open-import");
    await sourcePage.locator("#import-file-input").setInputFiles({
        name: "dotted-deck.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("#separator:comma\n#deck column:3\nDotted Question,Dotted Answer,Unit..Review\n", "utf-8"),
    });
    await expect(sourcePage.locator("#csv-import-submit")).toBeVisible();
    await sourcePage.click("#csv-import-submit");
    await expect(sourcePage.locator("#import-result .import-log")).toBeVisible();
    await sourcePage.click("#tools-dialog-close");

    await clickCollectionCommand(sourcePage, "open-export");
    await sourcePage.selectOption("#export-format", "apkg");
    const dottedOption = sourcePage.locator("#export-scope option", { hasText: "Unit..Review" });
    const dottedDeckId = await dottedOption.getAttribute("value");
    expect(dottedDeckId).toBeTruthy();
    await sourcePage.selectOption("#export-scope", dottedDeckId!);
    const [dottedDownload] = await Promise.all([
        sourcePage.waitForEvent("download"),
        sourcePage.click("#export-submit"),
    ]);
    expect(fs.statSync((await dottedDownload.path())!).size).toBeGreaterThan(200);

    // Also export as .colpkg for the quota rollback test
    await sourcePage.selectOption("#export-format", "colpkg");
    const [colpkgDownload] = await Promise.all([
        sourcePage.waitForEvent("download"),
        sourcePage.click("#export-submit"),
    ]);
    const colpkgBytes = fs.readFileSync((await colpkgDownload.path())!);
    await sourceContext.close();

    // 2. Inject a one-shot QuotaExceededError during importColpkg save
    const targetContext = await browser.newContext();
    await targetContext.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: `const put = IDBObjectStore.prototype.put;
                let failNextImportSave = false;
                self.addEventListener("message", ({ data }) => {
                    if (data.action === "importColpkg") failNextImportSave = true;
                });
                IDBObjectStore.prototype.put = function (value, key) {
                    if (failNextImportSave && String(key).endsWith("/collection.anki2")) {
                        failNextImportSave = false;
                        throw new DOMException("Test quota failure", "QuotaExceededError");
                    }
                    return put.call(this, value, key);
                };
                ${await response.text()}`,
        });
    });
    const targetPage = await targetContext.newPage();
    await waitForReady(targetPage);

    // Seed original collection
    await clickCollectionCommand(targetPage, "open-import");
    await targetPage.locator("#import-file-input").setInputFiles({
        name: "original.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Original Keep Question,Original Keep Answer\n", "utf-8"),
    });
    await expect(targetPage.locator("#csv-import-submit")).toBeVisible();
    await targetPage.click("#csv-import-submit");
    await expect(targetPage.locator("#import-result .import-log")).toBeVisible();
    await targetPage.click("#tools-dialog-close");
    await openDeckStudy(targetPage, "Default");
    await expect(targetPage.frameLocator(cardIframe).locator("body")).toContainText("Original Keep Question");

    // Attempt .colpkg import (without safety backup so failure hits the swap save) -> must fail
    await clickCollectionCommand(targetPage, "open-import");
    await targetPage.locator("#import-file-input").setInputFiles({
        name: "incoming.colpkg",
        mimeType: "application/octet-stream",
        buffer: colpkgBytes,
    });
    await expect(targetPage.locator("#colpkg-import-submit")).toBeVisible();
    await targetPage.locator("#colpkg-backup-before").uncheck();
    await targetPage.click("#colpkg-import-submit");
    await expect(targetPage.locator("#tools-dialog-error")).toContainText("Could not save the collection to this browser.");
    await targetPage.click("#tools-dialog-close");

    // Without reloading, trigger an unrelated worker request that saves (create a backup)
    await clickCollectionCommand(targetPage, "open-backups");
    await targetPage.click("#backup-create");
    await expect(targetPage.locator(".backup-item")).toHaveCount(1);
    await targetPage.click("#tools-dialog-close");

    // Reload and verify the rejected .colpkg ("Unit..Review") was NEVER saved
    await targetPage.reload();
    await expect(targetPage.locator("#open-backups")).toBeEnabled({ timeout: 20_000 });
    await expect(targetPage.locator("#decks")).not.toContainText("Unit..Review");
    await expect(targetPage.frameLocator(cardIframe).locator("body")).toContainText("Original Keep Question");

    await targetContext.close();
});

test("creates, lists, downloads, restores, and deletes persistent local backups", async ({ browser }) => {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await waitForReady(page);

    // 1. Seed initial state ("Before Backup")
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles({
        name: "before.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Before Backup Question,Before Backup Answer\n", "utf-8"),
    });
    await expect(page.locator("#csv-import-submit")).toBeVisible();
    await page.click("#csv-import-submit");
    await expect(page.locator("#import-result .import-log")).toBeVisible();
    await page.click("#tools-dialog-close");
    await openDeckStudy(page, "Default");
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Before Backup Question");

    // 2. Create two backups immediately (even within the same second) and verify both exist
    await clickCollectionCommand(page, "open-backups");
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
    await clickCollectionCommand(page, "open-backups");
    const targetRow = page.locator(".backup-item", { hasText: backupName });
    await targetRow.locator("button", { hasText: "Restore" }).click();
    await targetRow.locator("button", { hasText: "Confirm restore" }).click();
    await expect(page.locator("#tools-dialog-status")).toContainText(`Restored collection from ${backupName}`);
    await page.click("#tools-dialog-close");

    // Verify Sample deck is gone and original card is restored
    await expect(page.locator("#decks")).not.toContainText("Sample");
    await openDeckStudy(page, "Default");
    await expect(page.frameLocator(cardIframe).locator("body")).toContainText("Before Backup Question");

    // 6. Delete a backup and confirm removal persists across reload
    await clickCollectionCommand(page, "open-backups");
    await expect(page.locator(".backup-item").first()).toBeVisible();
    const countBefore = await page.locator(".backup-item").count();
    expect(countBefore).toBeGreaterThanOrEqual(1);
    await page.locator(".backup-item button", { hasText: "Delete" }).first().click();
    await expect(page.locator(".backup-item")).toHaveCount(countBefore - 1);
    await page.click("#tools-dialog-close");

    await page.reload();
    await expect(page.locator("#open-backups")).toBeEnabled({ timeout: 20_000 });
    await clickCollectionCommand(page, "open-backups");
    await expect(page.locator(".backup-item")).toHaveCount(countBefore - 1);

    await context.close();
});

test("keeps tools dialog open on Escape and blocks PWA reload while a dialog import is running", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    // Pause the importColpkg worker message so we can test Escape + Update now mid-operation.
    await page.addInitScript(() => {
        const OrigWorker = window.Worker;
        let releaseImport: (() => void) | null = null;
        (window as unknown as { __releaseImport?: () => void; __importPaused?: boolean }).__releaseImport = () => {
            releaseImport?.();
            releaseImport = null;
        };
        class PausedImportWorker extends OrigWorker {
            override postMessage(message: unknown, transfer?: StructuredSerializeOptions | Transferable[]): void {
                const msg = message as { action?: string } | null;
                if (msg && msg.action === "importColpkg" && !releaseImport) {
                    (window as unknown as { __importPaused?: boolean }).__importPaused = true;
                    releaseImport = () => {
                        if (Array.isArray(transfer)) super.postMessage(message, transfer);
                        else if (transfer) super.postMessage(message, transfer);
                        else super.postMessage(message);
                    };
                    return;
                }
                if (Array.isArray(transfer)) super.postMessage(message, transfer);
                else if (transfer) super.postMessage(message, transfer);
                else super.postMessage(message);
            }
        }
        window.Worker = PausedImportWorker;
    });

    await waitForReady(page);
    await clickCollectionCommand(page, "open-import");
    await page.locator("#import-file-input").setInputFiles({
        name: "dummy.colpkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("not-a-zip"),
    });
    await expect(page.locator("#colpkg-import-submit")).toBeVisible();
    await page.click("#colpkg-import-submit");

    // Wait until the worker call is paused mid-flight (modalBusy + toolsBusy are true)
    await page.waitForFunction(() => (window as unknown as { __importPaused?: boolean }).__importPaused === true);

    // 1. Escape must NOT close the busy tools dialog
    await page.keyboard.press("Escape");
    await expect(page.locator("#tools-dialog")).toHaveAttribute("open", "");

    // 2. Clicking PWA "Update now" must be blocked by canReload() without reloading the page
    await page.evaluate(() => {
        const banner = document.getElementById("update-banner");
        if (banner) banner.hidden = false;
        const btn = document.getElementById("update-now") as HTMLButtonElement | null;
        btn?.click();
    });
    await expect(page.locator("#update-message")).toContainText("Wait for the current import or save to finish, then try updating again.");
    await expect(page.locator("#tools-dialog")).toHaveAttribute("open", "");

    // 3. Release the paused worker message; it fails cleanly on the dummy bytes and unlocks the dialog
    await page.evaluate(() => (window as unknown as { __releaseImport?: () => void }).__releaseImport?.());
    await expect(page.locator("#tools-dialog-error")).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(page.locator("#tools-dialog")).not.toHaveAttribute("open", "");

    await context.close();
});

test("notifies an open note editor when a backup is restored from collection tools", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await waitForReady(page);

    // 1. Add a note and create a backup capturing its original fields
    await page.getByRole("link", { name: "Add", exact: true }).click();
    await page.getByLabel("Front", { exact: true }).fill("Editor Restore Front", { timeout: 20_000 });
    await page.getByLabel("Back", { exact: true }).fill("Original Restored Back");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();

    await clickCollectionCommand(page, "open-backups");
    await page.click("#backup-create");
    await expect(page.locator(".backup-item")).toHaveCount(1);
    const backupName = (await page.locator(".backup-item strong").first().textContent())!;
    await page.click("#tools-dialog-close");

    // 2. Open the note in the editor and make an unsaved edit
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await openDeckStudy(page, "Default");
    await expect(page.locator("#edit-note")).toBeVisible({ timeout: 20_000 });
    await page.locator("#edit-note").click();
    await expect(page.getByLabel("Back", { exact: true })).toHaveValue("Original Restored Back", { timeout: 20_000 });
    await page.getByLabel("Back", { exact: true }).fill("Stale Unsaved Edit");

    // 3. Restore the backup via collection tools while the editor is open and dirty
    await clickCollectionCommand(page, "open-backups");
    const targetRow = page.locator(".backup-item", { hasText: backupName });
    await targetRow.locator("button", { hasText: "Restore" }).click();
    await targetRow.locator("button", { hasText: "Confirm restore" }).click();
    await expect(page.locator("#tools-dialog-status")).toContainText("Restored collection");
    await page.click("#tools-dialog-close");

    // 4. The open editor must be marked stale and prevent overwriting the restored note
    await expect(page.getByText("The collection changed while this form had unsaved edits. Reload the form before saving.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

    // 5. Reloading the editor brings back the restored note content
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Reload form" }).click();
    await expect(page.getByLabel("Back", { exact: true })).toHaveValue("Original Restored Back", { timeout: 20_000 });

    await context.close();
});

test("clears browser selection/preview and queues refresh on collection replacement while idle or busy", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    // Hook Worker.prototype.postMessage so we can pause one browserRowForId RPC (after searchCards already returned)
    await page.addInitScript(() => {
        const origPostMessage = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message: unknown, ...rest: unknown[]) {
            const msg = message as { action?: string; method?: string } | null;
            const win = window as unknown as {
                __pauseNextRowLoad?: boolean;
                __rowLoadPaused?: boolean;
                __releaseRowLoad?: () => void;
            };
            if (win.__pauseNextRowLoad && msg?.action === "rpc" && msg?.method === "browserRowForId") {
                win.__pauseNextRowLoad = false;
                win.__rowLoadPaused = true;
                win.__releaseRowLoad = () => {
                    win.__releaseRowLoad = undefined;
                    origPostMessage.apply(this, [message, ...rest] as Parameters<typeof origPostMessage>);
                };
                return;
            }
            return origPostMessage.apply(this, [message, ...rest] as Parameters<typeof origPostMessage>);
        };
    });

    await waitForReady(page);

    // 1. Add a note and create a backup capturing only this note
    await page.getByRole("link", { name: "Add", exact: true }).click();
    await page.getByLabel("Front", { exact: true }).fill("Before Backup Browser Card", { timeout: 20_000 });
    await page.getByLabel("Back", { exact: true }).fill("Before Backup Back");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();

    await clickCollectionCommand(page, "open-backups");
    await page.click("#backup-create");
    await expect(page.locator(".backup-item")).toHaveCount(1);
    const backupName = (await page.locator(".backup-item strong").first().textContent())!;
    await page.click("#tools-dialog-close");

    // 2. Add a second note after the backup
    await page.getByLabel("Front", { exact: true }).fill("After Backup Browser Card");
    await page.getByLabel("Back", { exact: true }).fill("After Backup Back");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();

    // 3. Open Browse, select the post-backup card, and verify preview is showing it
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("link", { name: "Browse", exact: true }).click();
    const results = page.getByRole("region", { name: "Search results" });
    await expect(results.getByText("After Backup Browser Card")).toBeVisible({ timeout: 20_000 });
    await results.getByRole("button", { name: "After Backup Browser Card" }).click();
    const frame = page.locator('iframe[title="Preview"]');
    await expect(frame).toBeVisible();
    await expect(frame.contentFrame().getByText("After Backup Browser Card")).toBeVisible();

    // 4. Restore the backup while Browser is idle: selection and preview must clear and rows update
    await clickCollectionCommand(page, "open-backups");
    const targetRow = page.locator(".backup-item", { hasText: backupName });
    await targetRow.locator("button", { hasText: "Restore" }).click();
    await targetRow.locator("button", { hasText: "Confirm restore" }).click();
    await expect(page.locator("#tools-dialog-status")).toContainText("Restored collection");
    await page.click("#tools-dialog-close");

    await expect(results.getByText("Before Backup Browser Card")).toBeVisible({ timeout: 20_000 });
    await expect(results.getByText("After Backup Browser Card")).toHaveCount(0);
    await expect(results.locator('tbody input[type="checkbox"]:checked')).toHaveCount(0);
    await expect(frame).toHaveCount(0);

    // 5. Pause browserRowForId after searchCards has already returned the old 1-card ID list, then import sample.apkg
    await page.evaluate(() => {
        (window as unknown as { __pauseNextRowLoad?: boolean; __rowLoadPaused?: boolean }).__pauseNextRowLoad = true;
        (window as unknown as { __pauseNextRowLoad?: boolean; __rowLoadPaused?: boolean }).__rowLoadPaused = false;
    });
    const searchInput = page.getByRole("searchbox", { name: "Search" });
    await searchInput.fill("");
    await searchInput.press("Enter");
    await page.waitForFunction(() => (window as unknown as { __rowLoadPaused?: boolean }).__rowLoadPaused === true);

    await page.locator('input[type="file"]').setInputFiles(sampleApkg);
    await expect(page.locator("#notice")).toContainText("Imported sample.apkg", { timeout: 20_000 });

    // 6. Release the paused row load: the queued import refresh must run and show the newly imported cards
    await page.evaluate(() => (window as unknown as { __releaseRowLoad?: () => void }).__releaseRowLoad?.());
    await expect(results.getByText("What is the capital of Japan?")).toBeVisible({ timeout: 20_000 });

    await context.close();
});

test("invalidates an open Image Occlusion editor on backup restore and requires reload before saving", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await waitForReady(page);

    // 1. Create an Image Occlusion note with one mask
    await openCollectionRoute(page, "#image-occlusion");
    await expect(page.locator("#io-sample-image")).toBeVisible({ timeout: 20_000 });
    await page.locator("#io-sample-image").click();
    await expect(page.locator(".io-editor-stage[data-loaded='true']")).toBeVisible({ timeout: 20_000 });

    const canvas = page.locator(".io-editor-stage canvas.upper-canvas");
    const box = (await canvas.boundingBox())!;
    await page.locator(".io-editor-stage .tool-bar-container button").nth(1).click();
    await page.mouse.move(box.x + box.width * 0.30, box.y + box.height * 0.34);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.44, box.y + box.height * 0.41, { steps: 6 });
    await page.mouse.up();

    await page.locator("#io-save-btn").click();
    await expect(page.locator("#io-status")).toContainText("Added image occlusion note", { timeout: 20_000 });

    // 2. Create a backup capturing the saved IO note
    await clickCollectionCommand(page, "open-backups");
    await page.click("#backup-create");
    await expect(page.locator(".backup-item")).toHaveCount(1);
    const backupName = (await page.locator(".backup-item strong").first().textContent())!;
    await page.click("#tools-dialog-close");

    // 3. Open the IO note in edit mode
    const existingSelect = page.locator("#io-existing-select");
    await expect(existingSelect).toBeVisible({ timeout: 20_000 });
    const noteOptionValue = await existingSelect.locator("option").nth(1).getAttribute("value");
    expect(noteOptionValue).toBeTruthy();
    await existingSelect.selectOption(noteOptionValue!);
    await expect(page.locator(".io-editor-stage[data-loaded='true']")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#io-save-btn")).toHaveText("Update note");
    await expect(page.locator("#io-save-btn")).toBeEnabled();

    // 4. Restore the backup while the IO editor is open
    await clickCollectionCommand(page, "open-backups");
    const targetRow = page.locator(".backup-item", { hasText: backupName });
    await targetRow.locator("button", { hasText: "Restore" }).click();
    await targetRow.locator("button", { hasText: "Confirm restore" }).click();
    await expect(page.locator("#tools-dialog-status")).toContainText("Restored collection");
    await page.click("#tools-dialog-close");

    // 5. The open IO editor must be marked stale and prevent overwriting the restored note
    await expect(page.locator("#io-stale-banner")).toBeVisible();
    await expect(page.locator("#io-save-btn")).toBeDisabled();

    // 6. Reloading the note from the restored collection clears stale state and re-enables saving
    await page.locator("#io-reload-btn").click();
    await expect(page.locator("#io-stale-banner")).toHaveCount(0);
    await expect(page.locator(".io-editor-stage[data-loaded='true']")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#io-save-btn")).toBeEnabled();

    await context.close();
});
