import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const cardContent = fileURLToPath(new URL("./card-content.apkg", import.meta.url));

test("routes upstream screens and adapts chart searches to a browser dialog", async ({ page }, testInfo) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("link", { name: "Card Info", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Card Info", exact: true })).toBeFocused();
    await expect(page.getByText("Card ID", { exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Sample · Geography", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("card-info.png") });

    await page.getByRole("link", { name: "Statistics", exact: true }).click();
    await expect(page.getByRole("link", { name: "Statistics", exact: true })).toHaveAttribute("aria-current", "page");
    const counts = page.locator(".graphs-container .container").filter({ has: page.getByRole("heading", { name: "Card Counts" }) });
    await expect(counts).toBeVisible();
    await page.getByRole("combobox", { name: "Theme" }).selectOption("dark");
    await expect(page.locator("html")).toHaveClass(/night-mode/);
    await expect(counts).toHaveClass(/dark/);
    await page.screenshot({ path: testInfo.outputPath("statistics-dark.png") });

    await counts.getByRole("button", { name: "New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Matching cards" });
    await expect(dialog.getByRole("link", { name: /^Card \d+$/ })).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath("chart-search-dialog.png") });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(counts.getByRole("button", { name: "New", exact: true })).toBeFocused();

    await page.goBack();
    await expect(page.getByText("Card ID", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Theme" })).toHaveValue("dark");
    await expect(page.getByText("Card ID", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(errors).toEqual([]);
});

test("removes the Statistics tooltip when going back and recreates it on return", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();

    const statistics = page.getByRole("link", { name: "Statistics", exact: true });
    const reviewedDay = page.locator(".graphs-container g.days rect.graph-element-clickable").first();
    const tooltip = page.locator("body > div > .tooltip");
    await statistics.click();
    await reviewedDay.hover();
    await expect(tooltip).toHaveCSS("opacity", "1");

    await page.goBack();
    await expect(page.getByRole("link", { name: "Study", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(tooltip).toHaveCount(0);

    await statistics.click();
    await reviewedDay.hover();
    await expect(tooltip).toHaveCSS("opacity", "1");
});

test("applies a chart category to every branch of a Statistics search", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles(cardContent);
    await expect(page.getByText("Imported card-content.apkg")).toBeVisible();

    await page.getByRole("link", { name: "Statistics", exact: true }).click();
    const search = page.locator("#statisticsSearchText");
    await search.fill('deck:"Sample · Geography" OR deck:"Card content test"');
    await search.press("Tab");
    const counts = page.locator(".graphs-container .container").filter({ has: page.getByRole("heading", { name: "Card Counts" }) });
    await expect(counts.getByRole("row").filter({ hasText: /Total/ }).getByRole("cell", { name: "2", exact: true })).toBeVisible();
    await counts.getByRole("button", { name: "New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Matching cards" });
    await expect(dialog.getByRole("link", { name: /^Card \d+$/ })).toHaveCount(1);
    await dialog.getByRole("link", { name: /^Card \d+$/ }).click();
    await expect(page.getByRole("cell", { name: "Card content test", exact: true })).toBeVisible();
});

test("supports study shortcuts without dispatching them from shell controls", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(page.getByRole("button", { name: "Show answer" })).toBeEnabled();
    await page.getByRole("heading", { name: "Sample · Geography" }).focus();
    await page.keyboard.press("Space");
    await expect(page.frameLocator('iframe[title="Study card"]').getByText("Tokyo")).toBeVisible();
    await page.getByRole("combobox", { name: "Theme" }).focus();
    await page.keyboard.press("4");
    await expect(page.getByRole("button", { name: /^Easy/ })).toBeEnabled();
    await page.getByRole("heading", { name: "Sample · Geography" }).focus();
    await page.keyboard.press("4");
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await expect(page).toHaveURL(/#congrats\/\d+$/);
});

test("supports study shortcuts while the card frame is focused", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const card = page.frameLocator('iframe[title="Study card"]');
    await card.getByText("What is the capital of Japan?").click();
    await page.keyboard.press("Space");
    await card.getByText("Tokyo").click();
    await page.keyboard.press("4");
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
});

test("removes invalid Statistics results and recovers on the next valid search", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("link", { name: "Statistics", exact: true }).click();
    const counts = page.locator(".graphs-container .container").filter({ has: page.getByRole("heading", { name: "Card Counts" }) });
    const category = counts.getByRole("button", { name: "New", exact: true });
    await expect(category).toBeVisible();
    const reviews = page.locator(".graphs-container .container").filter({ has: page.getByRole("heading", { name: "Reviews", exact: true }) });
    const time = reviews.getByRole("checkbox", { name: "Time", exact: true });
    const threeMonths = reviews.getByRole("radio", { name: /3\p{Cf}* months/u });
    await time.check();
    await threeMonths.check();

    const search = page.locator("#statisticsSearchText");
    const error = page.locator("#workspace").getByRole("alert");
    await search.fill("Japan OR");
    await search.press("Tab");
    await expect(error).toContainText("Invalid search");
    await expect(category).toHaveCount(0);

    await search.fill("Japan");
    await search.press("Tab");
    await expect(category).toBeVisible();
    await expect(error).toHaveCount(0);
    await expect(time).toBeChecked();
    await expect(threeMonths).toBeChecked();
    await category.click();
    await expect(page.getByRole("dialog", { name: "Matching cards" }).getByRole("link", { name: /^Card \d+$/ })).toHaveCount(1);
});

test.describe("right-to-left locale", () => {
    test.use({ locale: "ar" });

    test("uses the browser locale to load upstream Fluent and direction", async ({ page }, testInfo) => {
        await page.goto("./#stats");
        await expect(page.locator("html")).toHaveAttribute("lang", /^ar/, { timeout: 30_000 });
        await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
        await expect(page.locator(".graphs-container svg").first()).toBeVisible();
        await expect(page.locator("#screen-title")).toHaveText(/\p{Script=Arabic}/u);
        await page.screenshot({ path: testInfo.outputPath("statistics-rtl.png") });
    });
});
