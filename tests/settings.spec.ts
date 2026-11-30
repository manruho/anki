import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));

async function screenshot(page: Page, name: string) {
    if (process.env.ANKI_SETTINGS_SCREENSHOTS) {
        await page.screenshot({ path: join(process.env.ANKI_SETTINGS_SCREENSHOTS, name), fullPage: true });
    }
}

test("persists scheduling and reviewer preferences and applies them to study", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("link", { name: "Preferences", exact: true }).click();
    const form = page.getByRole("form", { name: "Preferences", exact: true });
    const rollover = form.getByRole("spinbutton", { name: /Next day starts at/ });
    const learnAhead = form.getByRole("spinbutton", { name: /Learn ahead limit/ });
    const counts = form.getByRole("checkbox", { name: "Show remaining card count" });
    const intervals = form.getByRole("checkbox", { name: "Show next review time above answer buttons" });
    await rollover.fill("9");
    await learnAhead.fill("17");
    await counts.uncheck();
    await intervals.uncheck();
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form.getByRole("status")).toHaveText("Changes saved.");
    await page.reload();
    await expect(rollover).toHaveValue("9");
    await expect(learnAhead).toHaveValue("17");
    await expect(counts).not.toBeChecked();
    await expect(intervals).not.toBeChecked();
    await screenshot(page, "preferences.png");
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page.locator("#counts")).toBeVisible();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(page.getByRole("button", { name: "Good" })).toBeVisible();
    await expect(page.locator("#counts")).toBeHidden();
    await expect(page.locator("#ratings small")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Good" }).locator("kbd")).toHaveText("3");
});

test("loads the selected Fluent locale across reloads and applies RTL", async ({ page }) => {
    await page.goto("./#preferences");
    const language = page.locator("#screen-content form").first();
    await language.getByRole("combobox").selectOption("ar");
    await language.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", /^ar/);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.locator("#screen-title")).toHaveText(/\p{Script=Arabic}/u);
    await expect(language.getByRole("combobox")).toHaveValue("ar");
    await screenshot(page, "preferences-rtl.png");

    await language.getByRole("combobox").selectOption("en");
    await language.getByRole("button").click();
    await expect(page.locator("html")).toHaveAttribute("lang", /^en/);
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.locator("#screen-title")).toHaveText("Preferences");
});

for (const locale of ["ug", "ur", "yi"]) {
    test(`sets RTL for the selected ${locale} locale`, async ({ page }) => {
        await page.goto("./#preferences");
        const language = page.locator("#screen-content form").first();
        await language.getByRole("combobox").selectOption(locale);
        await language.getByRole("button").click();
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    });
}

for (const [locale, script] of [
    ["hi-IN", /\p{Script=Devanagari}/u],
    ["tzm-MA", /\p{Script=Tifinagh}/u],
] as const) {
    test(`loads the bundled ${locale} translations`, async ({ page }) => {
        await page.goto("./#preferences");
        const language = page.locator("#screen-content form").first();
        await language.getByRole("combobox").selectOption(locale);
        await language.getByRole("button").click();
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(language.getByRole("button")).toHaveText(script);
    });
}

test("localizes custom study shell controls in Japanese", async ({ browser }) => {
    const context = await browser.newContext({ locale: "ja-JP" });
    const page = await context.newPage();
    await page.goto("./");
    await expect(page.locator("#new-deck")).toHaveText("デッキを作成");
    await expect(page.locator("#new-filtered")).toHaveText("フィルターデッキを作成");
    await expect(page.locator("#import")).toContainText(".apkg をインポート");
    await expect(page.locator("#deck-title")).toHaveText("コレクション");
    await expect(page.locator("#phase")).toHaveText("デッキホーム");
    await page.locator("#package").setInputFiles(sample);
    await expect(page.locator(".deck-number.new").first()).toBeVisible();
    await context.close();
});

test("uses English when it outranks Japanese in browser languages", async ({ browser }) => {
    const context = await browser.newContext({ locale: "en-US" });
    const page = await context.newPage();
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "languages", { get: () => ["en-US", "ja-JP"] });
    });
    await page.goto("./");
    await expect(page.locator("#new-deck")).toHaveText("Create deck");
    await context.close();
});

test("localizes the add-profile heading and the deletion confirmation", async ({ page }) => {
    await page.goto("./#profiles");
    await page.getByRole("textbox", { name: "Name:" }).fill("Temporary");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.locator("#import")).toBeEnabled();
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    const profiles = page.locator("#screen-content form select");
    await profiles.selectOption({ label: "Default" });
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.locator("#import")).toBeEnabled();

    await page.getByRole("link", { name: "Preferences", exact: true }).click();
    const language = page.locator("#screen-content form").first();
    await language.getByRole("combobox").selectOption("ja");
    await language.getByRole("button").click();
    await expect(page.locator("html")).toHaveAttribute("lang", /^ja/);
    await page.goto("./#profiles");
    await expect(page.locator("#screen-content legend").last()).toHaveText("追加");
    await profiles.selectOption({ label: "Temporary" });
    const confirmation = page.waitForEvent("dialog");
    await Promise.all([
        confirmation.then(async (dialog) => {
            await dialog.dismiss();
            expect(dialog.type()).toBe("confirm");
            expect(dialog.message()).toContain("Temporary");
            expect(dialog.message()).toMatch(/\p{Script=Han}/u);
        }),
        page.getByRole("button", { name: "削除", exact: true }).click(),
    ]);
    await expect(profiles.locator("option:checked")).toHaveText("Temporary");
});

test("renames a profile without losing data and deletes its storage only after switching", async ({ page, context }) => {
    await page.goto("./#profiles");
    const profiles = page.getByRole("combobox", { name: "Profiles" });
    const remove = page.getByRole("button", { name: "Delete", exact: true });
    await expect(remove).toBeDisabled();
    await page.getByRole("textbox", { name: "Name:" }).fill("Temporary");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.locator("#import")).toBeEnabled();
    await page.locator("#package").setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.locator("#open-backups").click();
    await page.locator("#backup-create").click();
    await expect(page.locator(".backup-item")).toHaveCount(1);
    await page.locator("#tools-dialog-close").click();

    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await expect(remove).toBeDisabled();
    const id = await profiles.inputValue();
    const storage = (owner: Page) => owner.evaluate(async (id) => ({
        database: (await indexedDB.databases()).some(({ name }) => name?.endsWith(`-profile-${id}`)),
        sentinel: Object.keys(localStorage).some((key) => key.startsWith("anki:collection-meta:") && key.endsWith(`:${id}`)),
    }), id);
    await expect.poll(() => storage(page)).toEqual({ database: true, sentinel: true });
    page.once("dialog", (dialog) => dialog.accept("Renamed"));
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(profiles.locator("option:checked")).toHaveText("Renamed");
    await page.reload();
    await expect(profiles.locator("option:checked")).toHaveText("Renamed");
    await expect(profiles).toHaveValue(id);
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible();
    await page.locator("#open-backups").click();
    await expect(page.locator(".backup-item")).toHaveCount(1);
    await page.locator("#tools-dialog-close").click();

    const other = await context.newPage();
    await other.goto("./#profiles");
    const otherProfiles = other.getByRole("combobox", { name: "Profiles" });
    await otherProfiles.selectOption({ label: "Default" });
    await other.getByRole("button", { name: "Open", exact: true }).click();
    await expect(other.locator("#import")).toBeEnabled();
    await other.getByRole("link", { name: "Profiles", exact: true }).click();
    await otherProfiles.selectOption({ label: "Renamed" });
    const otherRemove = other.getByRole("button", { name: "Delete", exact: true });
    other.once("dialog", (dialog) => dialog.dismiss());
    await otherRemove.click();
    await expect(otherProfiles.locator("option:checked")).toHaveText("Renamed");
    other.once("dialog", (dialog) => dialog.accept());
    await otherRemove.click();
    await expect(other.getByRole("alert")).toHaveText(/collection is open in another tab/);
    expect(await storage(page)).toEqual({ database: true, sentinel: true });

    await page.close();
    await expect.poll(() => other.evaluate(async (id) =>
        (await navigator.locks.query()).held?.some(({ name }) => name?.endsWith(`-profile-${id}`)), id)).toBe(false);
    other.once("dialog", (dialog) => dialog.accept());
    await otherRemove.click();
    await expect(otherProfiles.locator("option", { hasText: "Renamed" })).toHaveCount(0);
    await expect(otherRemove).toBeDisabled();
    expect(await storage(other)).toEqual({ database: false, sentinel: false });
});

test("keeps Default and named profiles isolated while both collections are open", async ({ page, context }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.locator("#open-backups").click();
    await page.locator("#backup-create").click();
    await expect(page.locator(".backup-item")).toHaveCount(1);
    await page.locator("#tools-dialog-close").click();

    const other = await context.newPage();
    await other.goto("./");
    await expect(other.getByText(/collection is open in another tab/i)).toBeVisible({ timeout: 30_000 });
    await other.getByRole("link", { name: "Profiles", exact: true }).click();
    await other.getByRole("textbox", { name: "Name:" }).fill("Language Study");
    await other.getByRole("button", { name: "Add", exact: true }).click();
    await expect(other.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await expect(other.getByRole("button", { name: "Sample · Geography" })).toHaveCount(0);
    await expect(other.locator("#eviction-banner")).toBeHidden();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible();
    await other.locator("#open-backups").click();
    await expect(other.getByText("No local backups yet.")).toBeVisible();
    await other.locator("#tools-dialog-close").click();

    await other.getByRole("link", { name: "Profiles", exact: true }).click();
    const profiles = other.getByRole("combobox", { name: "Profiles" });
    await expect(profiles.locator("option:checked")).toHaveText("Language Study");
    await screenshot(other, "profiles.png");
    await page.getByRole("link", { name: "Preferences", exact: true }).click();
    const language = page.locator("#screen-content form").first();
    await language.getByRole("combobox").selectOption("ar");
    await language.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await page.goto("./#study");
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible();
    await page.goto("./#preferences");
    await language.getByRole("combobox").selectOption("en");
    await language.getByRole("button").click();
    await expect(page.locator("#screen-title")).toHaveText("Preferences");
    await page.close();
    await profiles.selectOption({ label: "Default" });
    await other.getByRole("button", { name: "Open", exact: true }).click();
    await expect(other.getByRole("button", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
    await other.getByRole("link", { name: "Profiles", exact: true }).click();
    await profiles.selectOption({ label: "Language Study" });
    await other.getByRole("button", { name: "Open", exact: true }).click();
    await expect(other.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await expect(other.getByRole("button", { name: "Sample · Geography" })).toHaveCount(0);
});

test("blocks settings reloads during an import", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        window.addEventListener("finish-test-import", release, { once: true });
        File.prototype.arrayBuffer = async function () {
            await gate;
            return read.call(this);
        };
    });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("link", { name: "Preferences", exact: true }).click();
    const language = page.locator("#screen-content form").first();
    await language.getByRole("combobox").selectOption("ar");
    await language.getByRole("button").click();
    await expect(language.getByRole("alert")).toHaveText(/Wait for the collection operation/);
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await page.getByRole("textbox", { name: "Name:" }).fill("Wait for import");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.locator("#screen-content").getByRole("alert").last()).toHaveText(/Wait for the collection operation/);
    await page.evaluate(() => window.dispatchEvent(new Event("finish-test-import")));
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toBeVisible();
});

test("blocks profile changes until a failed review save is retried", async ({ page, context }) => {
    await context.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: `const put = IDBObjectStore.prototype.put;
                let failReviewSave = false;
                self.addEventListener("message", ({ data }) => {
                    if (data.method === "answerCard") failReviewSave = true;
                });
                IDBObjectStore.prototype.put = function (value, key) {
                    if (failReviewSave && String(key).endsWith('/collection.anki2')) {
                        failReviewSave = false;
                        throw new DOMException('Test quota failure', 'QuotaExceededError');
                    }
                    return put.call(this, value, key);
                };
                ${await response.text()}`,
        });
    });
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByRole("alert")).toContainText("Could not save the collection to this browser.");
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await page.getByRole("textbox", { name: "Name:" }).fill("Next profile");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.locator("#screen-content").getByRole("alert")).toHaveText(/Retry saving the collection/);
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await page.getByRole("button", { name: "Easy · Retry saving" }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await page.getByRole("textbox", { name: "Name:" }).fill("Next profile");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Ready when you are" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await page.getByRole("combobox", { name: "Profiles" }).selectOption({ label: "Default" });
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await page.getByRole("button", { name: "Sample · Geography" }).click({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible({ timeout: 30_000 });
});

test("can switch away from a profile whose first save failed", async ({ page, context }) => {
    await context.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: `const put = IDBObjectStore.prototype.put;
                IDBObjectStore.prototype.put = function (value, key) {
                    if (String(key).endsWith('/collection.anki2') && !String(key).includes('-profile-')) {
                        throw new DOMException('Test quota failure', 'QuotaExceededError');
                    }
                    return put.call(this, value, key);
                };
                ${await response.text()}`,
        });
    });
    await page.goto("./");
    await expect(page.getByRole("heading", { name: "Collection unavailable" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("alert")).toContainText("Could not save the collection to this browser.");
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await page.getByRole("textbox", { name: "Name:" }).fill("Working profile");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole("link", { name: "Profiles", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Profiles" }).locator("option:checked")).toHaveText("Working profile");
});
