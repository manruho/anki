import { clickCollectionCommand, openCollectionRoute, selectCollectionTheme } from "./collection-navigation";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const media = fileURLToPath(new URL("./card-content.apkg", import.meta.url));

test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });

async function importFixtures(page: Page) {
    await page.goto("./");
    await expect(page.locator("#import")).toBeEnabled({ timeout: 30_000 });
    for (const [file, name] of [[sample, "sample.apkg"], [media, "card-content.apkg"]]) {
        await page.locator('input[type="file"]').setInputFiles(file);
        await expect(page.getByText(`Imported ${name}`)).toBeVisible();
    }
    await page.getByRole("link", { name: "Browse", exact: true }).click();
    await expect(page.getByRole("link", { name: "Browse", exact: true })).toHaveAttribute("aria-current", "page");
}

async function search(page: Page, value: string) {
    const input = page.getByRole("searchbox", { name: "Search" });
    await input.fill(value);
    await input.press("Enter");
}

async function openDialog(page: Page, menu: "Actions" | "Tools", name: string) {
    await page.getByText(menu, { exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    return dialog;
}

async function selectSampleCardInBrowse(page: Page) {
    await page.goto("./");
    await expect(page.locator("#import")).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await openCollectionRoute(page, "#browse");
    await page.getByRole("button", { name: "What is the capital of Japan?", exact: true }).click();
}

test("searches, changes columns and modes, previews safely, and reports empty or invalid queries", async ({ page }, testInfo) => {
    await importFixtures(page);
    const results = page.getByRole("region", { name: "Search results" });
    await page.getByRole("complementary", { name: "Sidebar" }).getByRole("button", { name: "Sample · Geography", exact: true }).click();
    await expect(results.locator("tbody tr")).toHaveCount(1);
    await expect(page.getByRole("searchbox")).toHaveValue(/deck:.*Sample · Geography/);
    await results.getByRole("button", { name: "What is the capital of Japan?" }).click();
    const frame = page.locator('iframe[title="Preview"]');
    await expect(frame).toHaveAttribute("sandbox", "");
    const preview = frame.contentFrame();
    await expect(preview.getByText("What is the capital of Japan?")).toBeVisible();
    await page.getByRole("button", { name: "Answer", exact: true }).click();
    await expect(preview.getByText("Tokyo")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("browse-preview.png") });
    await page.getByRole("link", { name: "Card Info", exact: true }).click();
    await expect(page.getByText("Card ID", { exact: true })).toBeVisible();
    await page.goBack();

    await page.getByText("Columns", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Tags", exact: true }).check();
    await expect(results.getByRole("columnheader", { name: "Tags" })).toBeVisible();
    await page.getByText("Columns", { exact: true }).click();
    await page.reload();
    await expect(results.getByRole("columnheader", { name: "Tags" })).toBeVisible();
    await results.getByRole("button", { name: "Sort Field" }).click();
    await expect(results.getByRole("columnheader", { name: "Sort Field" })).toHaveAttribute("aria-sort", "descending");
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(results.getByText(/Browse \(\p{Cf}*0\p{Cf}* of \p{Cf}*2\p{Cf}* notes selected\)/u)).toBeVisible();

    await search(page, "tag:does-not-exist");
    await expect(results.getByText(/No results/)).toBeVisible();
    await search(page, "(");
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Whole Collection" }).click();
    await expect(results.locator("tbody tr")).toHaveCount(2);
    await expect(page.getByRole("alert")).toHaveCount(0);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await sidebar.getByText("Today", { exact: true }).click();
    await sidebar.getByText("Note Types", { exact: true }).click();
    await sidebar.getByText("Tags", { exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("browse-sidebar.png") });
    await selectCollectionTheme(page, "dark");
    await expect(page.locator("html")).toHaveClass(/night-mode/);
    await expect(results.getByRole("button", { name: "What is the capital of Japan?" })).toHaveCSS("color", "rgb(227, 234, 251)");
    await page.screenshot({ path: testInfo.outputPath("browse-dark.png"), animations: "disabled" });

    await results.getByRole("button", { name: "What is the capital of Japan?" }).click();
    const replace = await openDialog(page, "Actions", "Find and Replace");
    await replace.getByRole("textbox", { name: "Find:", exact: true }).fill("japan");
    await expect(replace.getByRole("checkbox", { name: "Ignore case" })).toBeChecked();
    await replace.getByRole("textbox", { name: "Replace With:", exact: true }).fill("$10");
    await replace.getByRole("button", { name: "OK", exact: true }).click();
    await expect(results.getByRole("button", { name: "What is the capital of $10?" })).toBeVisible();
    await page.getByText("Columns", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Tags", exact: true }).check();
    await page.getByText("Columns", { exact: true }).click();
    const pendingCheck = await openDialog(page, "Tools", "Check Database");
    await pendingCheck.getByRole("button", { name: "Close" }).click();
    await page.getByText("Actions", { exact: true }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(results.getByRole("button", { name: "What is the capital of Japan?" })).toBeVisible();
});

test("keeps browser menus on screen and refreshes the selection after Edit > Undo", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 665 });
    await selectSampleCardInBrowse(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    const results = page.getByRole("region", { name: "Search results" });
    for (const label of ["Columns", "Actions"]) {
        await results.getByText(label, { exact: true }).click();
        await expect(results.locator("details[open]")).toHaveCount(1);
        await expect(results.locator("details[open] .menu-body")).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 640, height: 280 });
    await expect.poll(async () => {
        const header = await page.locator("#deck-window-header").boundingBox();
        const menu = await results.locator("details[open] .menu-body").boundingBox();
        return menu!.y >= header!.y + header!.height;
    }).toBe(true);
    await results.getByRole("button", { name: "Change Deck", exact: true }).click({ trial: true });
    await page.setViewportSize({ width: 320, height: 665 });
    await page.keyboard.press("Escape");
    await expect(results.getByText("Actions", { exact: true })).toBeFocused();

    const replace = await openDialog(page, "Actions", "Find and Replace");
    await replace.getByRole("textbox", { name: "Find:", exact: true }).fill("Japan");
    await replace.getByRole("textbox", { name: "Replace With:", exact: true }).fill("Italy");
    await replace.getByRole("button", { name: "OK", exact: true }).click();
    const preview = page.frameLocator('iframe[title="Preview"]');
    await expect(preview.getByText("What is the capital of Italy?")).toBeVisible();
    await clickCollectionCommand(page, "undo");
    await expect(results.getByText("What is the capital of Japan?")).toBeVisible();
    await expect(results.locator("tbody input")).toBeChecked();
    await expect(preview.getByText("What is the capital of Japan?")).toBeVisible();
});

test("undoes a filtered deck created from the window menu while browsing", async ({ page }) => {
    await selectSampleCardInBrowse(page);
    await page.reload();
    await page.getByRole("button", { name: "What is the capital of Japan?", exact: true }).click();
    await expect(page.locator("#browser-undo")).toBeDisabled();
    await clickCollectionCommand(page, "new-filtered");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Deck name").fill("Capital drills");
    await dialog.getByRole("group", { name: "Search", exact: true }).getByLabel("Search query").fill("is:new");
    await dialog.getByRole("button", { name: "Build deck" }).click();
    await expect(dialog).toBeHidden();
    const deck = page.getByRole("complementary", { name: "Sidebar" }).getByRole("button", { name: "Capital drills" });
    await expect(deck).toBeVisible();
    await clickCollectionCommand(page, "undo");
    await expect(deck).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Search results" }).locator("tbody input")).toBeChecked();
});

test("applies bulk changes to a keyboard range and persists them across reload", async ({ page }, testInfo) => {
    await importFixtures(page);
    await search(page, "is:new");
    const results = page.getByRole("region", { name: "Search results" });
    await expect(results.locator("tbody tr")).toHaveCount(2);
    const first = results.locator("tbody input").first();
    await first.focus();
    await first.press("Enter");
    await first.press("Shift+ArrowDown");
    await expect(results.getByRole("checkbox", { name: "Select All", exact: true })).toBeChecked();
    const last = results.locator("tbody input").last();
    await last.click({ modifiers: ["Shift"] });
    await expect(first).toBeChecked();
    await expect(last).toBeChecked();

    const flag = await openDialog(page, "Actions", "Set Flag");
    await flag.getByLabel("Flag").selectOption({ label: "Red" });
    await page.screenshot({ path: testInfo.outputPath("browse-bulk.png") });
    await flag.getByRole("button", { name: "OK", exact: true }).click();
    await expect(results.getByText("Set Flag completed.")).toBeVisible();

    const tags = await openDialog(page, "Actions", "Add Tags...");
    await tags.getByRole("textbox", { name: "Enter tags to add:" }).fill("browser_test");
    await tags.getByRole("button", { name: "OK", exact: true }).click();
    await expect(results.getByText("Add Tags... completed.")).toBeVisible();
    const suspend = await openDialog(page, "Actions", "Suspend Card");
    await suspend.getByRole("button", { name: "OK", exact: true }).click();
    await expect(results.getByText("Suspend Card completed.")).toBeVisible();

    await page.reload();
    await search(page, "is:suspended flag:1 tag:browser_test");
    await expect(results.locator("tbody tr")).toHaveCount(2);
    const database = await openDialog(page, "Tools", "Check Database");
    await database.getByRole("button", { name: "Check Database", exact: true }).click();
    await expect(database.getByText("Database rebuilt and optimized.")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("browse-database.png") });
    await database.getByRole("button", { name: "Close" }).click();
    const mediaReport = await openDialog(page, "Tools", "Check Media");
    await mediaReport.getByRole("button", { name: "Check Media", exact: true }).click();
    await expect(mediaReport.locator(".report")).toContainText(/missing|unused/i);
    await mediaReport.getByRole("button", { name: "Close" }).click();
    const empty = await openDialog(page, "Tools", "Empty Cards");
    await expect(empty.getByText("No empty cards.", { exact: true })).toBeVisible();
    await empty.getByRole("button", { name: "Close" }).click();
    const duplicates = await openDialog(page, "Tools", "Find Duplicates");
    await duplicates.getByRole("button", { name: "Search" }).click();
    await expect(duplicates.getByText("No duplicates found.")).toBeVisible();
});

test("retries only persistence when a bulk edit has already run", async ({ page, context }) => {
    await context.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: `const put = IDBObjectStore.prototype.put;
                let failSave = false;
                let seenEdit = false;
                self.addEventListener("message", ({ data }) => {
                    if (data.method === "findAndReplace" && !seenEdit) {
                        seenEdit = true;
                        failSave = true;
                    }
                });
                IDBObjectStore.prototype.put = function (value, key) {
                    if (failSave && String(key).endsWith('/collection.anki2')) {
                        failSave = false;
                        throw new DOMException('Test quota failure', 'QuotaExceededError');
                    }
                    return put.call(this, value, key);
                };
                ${await response.text()}`,
        });
    });
    await importFixtures(page);
    const results = page.getByRole("region", { name: "Search results" });
    await results.getByRole("button", { name: "What is the capital of Japan?" }).click();
    const replace = await openDialog(page, "Actions", "Find and Replace");
    await replace.getByRole("textbox", { name: "Find:", exact: true }).fill("Japan");
    await replace.getByRole("textbox", { name: "Replace With:", exact: true }).fill("Japan!");
    await replace.getByRole("button", { name: "OK", exact: true }).click();
    await expect(replace.getByRole("alert")).toContainText("Could not save the collection");
    await replace.getByRole("button", { name: "Retry save" }).click();
    await expect(results.getByText("Changes saved.")).toBeVisible();
    await page.reload();
    await expect(results.getByRole("button", { name: "What is the capital of Japan!?", exact: true })).toBeVisible();
});

test("repositions only when the selection contains new cards", async ({ page }) => {
    await importFixtures(page);
    await openCollectionRoute(page, "#study");
    await page.locator("#decks").getByRole("button", { name: "Sample · Geography", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await page.getByRole("link", { name: "Browse", exact: true }).click();

    const results = page.getByRole("region", { name: "Search results" });
    const newCard = results.getByRole("row").filter({ hasText: "Card content test" });
    const due = newCard.getByRole("cell").nth(3);
    await expect(due).toContainText("New");
    const originalPosition = await due.innerText();
    await results.getByRole("button", { name: "What is the capital of Japan?" }).click();
    const noNew = await openDialog(page, "Actions", "Reposition");
    await noNew.getByRole("checkbox", { name: "Shift position of existing cards" }).check();
    await noNew.getByRole("button", { name: "OK", exact: true }).click();
    await expect(noNew.getByRole("alert")).toHaveText("No new cards selected. No positions were changed.");
    await noNew.getByRole("button", { name: "Cancel" }).click();
    await expect(due).toHaveText(originalPosition);

    await newCard.getByRole("button", { name: "Card content test" }).click();
    const reposition = await openDialog(page, "Actions", "Reposition");
    await reposition.getByRole("spinbutton", { name: "Start position" }).fill("25");
    await reposition.getByRole("button", { name: "OK", exact: true }).click();
    await expect(due).toContainText(/New.*25/);
});

test.describe("Afrikaans Browse", () => {
    test.use({ locale: "af-ZA" });

    test("renders Find and Replace labels without bold markers", async ({ page }) => {
        await selectSampleCardInBrowse(page);
        const dialog = await openDialog(page, "Actions", "Vind en vervang");
        await expect(dialog.getByRole("textbox", { name: "Vind:", exact: true })).toBeVisible();
        await expect(dialog.getByRole("textbox", { name: "Vervang met:", exact: true })).toBeVisible();
    });
});

test.describe("German Browse", () => {
    test.use({ locale: "de-DE" });

    test("uses Anki translations for the deep link, sidebar and maintenance menu", async ({ page }) => {
        await page.goto("./#browse");
        await expect(page.getByRole("link", { name: "Kartenverwaltung", exact: true })).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("heading", { name: "Kartenverwaltung", exact: true })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Seitenleiste", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Lernen", exact: true })).toBeVisible();
        await page.getByText("Extras", { exact: true }).click();
        await expect(page.getByRole("button", { name: "Datenbank überprüfen", exact: true })).toBeVisible();
    });

    test("describes the due-date input with localized examples", async ({ page }) => {
        await selectSampleCardInBrowse(page);
        const dialog = await openDialog(page, "Actions", "Fälligkeitsdatum setzen");
        await expect(dialog.getByText(/Kartenverwaltung \(.*Karten ausgewählt\)/)).toBeVisible();
        await expect(dialog.getByRole("textbox", { name: "In wie vielen Tagen soll die Karte fällig werden?" }))
            .toHaveAccessibleDescription(/Heute fällig\..*Zufälliger Wert zwischen 3 und 7/);
        await expect(dialog.getByRole("button", { name: "OK", exact: true })).toBeVisible();
    });

    test("focuses the localized due-date field in notes mode", async ({ page }) => {
        await selectSampleCardInBrowse(page);
        await page.getByRole("button", { name: "Notizen", exact: true }).click();
        const searchbox = page.getByRole("searchbox");
        await searchbox.fill("is:new");
        await searchbox.press("Enter");
        const card = page.getByRole("button", { name: "What is the capital of Japan?", exact: true });
        await card.click();
        const dialog = await openDialog(page, "Actions", "Fälligkeitsdatum setzen");
        const days = dialog.getByRole("textbox", { name: "In wie vielen Tagen soll die Karte fällig werden?" });
        await expect(days).toBeFocused();
        await page.keyboard.type("5");
        await expect(days).toHaveValue("5");
        await expect(dialog.getByText(/Kartenverwaltung \(.*Notizen ausgewählt\)/)).toBeVisible();
        await dialog.getByRole("button", { name: "OK", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(card).toHaveCount(0);
        await searchbox.fill("is:review prop:due=5");
        await searchbox.press("Enter");
        await expect(card).toBeVisible();
    });
});

test.describe("Finnish Browse", () => {
    test.use({ locale: "fi-FI" });

    for (const range of ["3–7", "3—7"]) {
        test(`sets a due date within the range ${range}`, async ({ page }) => {
            await selectSampleCardInBrowse(page);
            const card = page.getByRole("button", { name: "What is the capital of Japan?", exact: true });
            const searchbox = page.getByRole("searchbox");
            await searchbox.fill("is:new");
            await searchbox.press("Enter");
            await expect(searchbox).toBeEnabled();
            await card.click();

            const dialog = await openDialog(page, "Actions", "Aseta eräpäivä");
            const days = dialog.getByRole("textbox");
            await expect(days).toHaveAccessibleDescription(/3–7 = valitaan satunnaisesti/);
            await days.fill(range);
            await dialog.getByRole("button", { name: "OK", exact: true }).click();
            await expect(dialog).toBeHidden();
            await expect(card).toHaveCount(0);

            await searchbox.fill("is:review prop:due>=3 prop:due<=7");
            await searchbox.press("Enter");
            await expect(card).toBeVisible();
        });
    }
});

for (const [locale, group, labels] of [
    ["de-DE", "Kartenstatus", ["Neu", "Lernen", "Wiederholen", "Ausgeschlossen", "Aufgeschoben"]],
    ["sv-SE", "Kortstatus", ["Nya", "Inlärning", "Repetera", "Låst", "Dold"]],
] as const) {
    test.describe(`Browse card states (${locale})`, () => {
        test.use({ locale });

        test("shows distinct labels for all five states", async ({ page }) => {
            await page.goto("./#browse");
            const states = page.locator("aside details").filter({ has: page.getByText(group, { exact: true }) });
            await expect(states.getByRole("button")).toHaveText([...labels]);
        });
    });
}
