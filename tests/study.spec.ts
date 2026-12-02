import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const cardContent = fileURLToPath(new URL("./card-content.apkg", import.meta.url));
const reviewHistory = fileURLToPath(new URL("./fsrs-history.apkg", import.meta.url));

test("serves the bundled JavaScript license notices from the footer", async ({ page }) => {
    await page.goto("./");
    const link = page.getByRole("link", { name: "Third-party notices" });
    const href = await link.getAttribute("href");
    const response = await page.request.get(new URL(href!, page.url()).href);
    expect(response.ok()).toBe(true);
    const text = await response.text();
    expect(text).toContain("@bufbuild/protobuf@");
    expect(text).toContain("Buf Technologies, Inc.");
    expect(text).toContain("Copyright 2008 Google Inc.");
});

test("imports a real Anki package, reviews a card, and retains the answer on reload", async ({ page }, testInfo) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });

    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();

    const card = page.frameLocator('iframe[title="Study card"]');
    await expect(card.getByText("What is the capital of Japan?")).toBeVisible();
    await expect(card.getByText("Tokyo")).toHaveCount(0);
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(card.getByText("Tokyo")).toBeVisible();
    for (const label of ["Again", "Hard", "Good", "Easy"]) {
        await expect(page.getByRole("button", { name: new RegExp(`^${label}`) })).toBeEnabled();
    }

    await page.screenshot({ path: testInfo.outputPath("revealed-answer.png") });
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await expect(page.locator("#home-today")).toContainText(/Studied.*1.*card/s);
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: "Sample · Geography" }).click({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toHaveAttribute("aria-current", "true");
    await page.screenshot({ path: testInfo.outputPath("persisted-review.png") });
});

test("keeps review cards as reviews by default when importing a package through the UI", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByRole("checkbox", { name: "Keep scheduling and review history" })).toBeChecked();
    await page.locator('input[type="file"]').setInputFiles(reviewHistory);
    await expect(page.getByText("Imported fsrs-history.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page).toHaveURL(/#overview\/\d+$/);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#new-count")).toHaveText("0");
    await expect(page.locator("#review-count")).toHaveText(/^[1-9]\d*$/);
});

test("can import review cards as new by turning off scheduling", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole("checkbox", { name: "Keep scheduling and review history" }).uncheck();
    await page.locator('input[type="file"]').setInputFiles(reviewHistory);
    await expect(page.getByText("Imported fsrs-history.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await expect(page.locator("#new-count")).toHaveText(/^[1-9]\d*$/);
    await expect(page.locator("#review-count")).toHaveText("0");
    await page.reload();
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled();
    await expect(page.getByRole("checkbox", { name: "Keep scheduling and review history" })).not.toBeChecked();
});

test("does not let a second tab overwrite the same browser collection", async ({ page, context }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    const other = await context.newPage();
    await other.goto("./");
    await expect(other.getByRole("alert")).toHaveText(/collection is open in another tab/);
    await expect(other.getByRole("button", { name: "Import .apkg" })).toBeDisabled();
});

test("neutralizes navigation without breaking local SVG references", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(cardContent);
    await page.getByRole("button", { name: "Card content test" }).click();
    await page.getByRole("button", { name: "Study now" }).click();

    const card = page.frameLocator('iframe[title="Study card"]');
    await expect(card.locator("area")).toHaveAttribute("alt", "Map link");
    await expect(card.locator("form button")).toHaveText("Submit");
    await expect(card.getByText("SVG link", { exact: true })).toBeAttached();
    await expect(card.locator('[*|href]:not(#local-shape, #gradient), [action], [formaction]')).toHaveCount(0);
    await expect(card.locator("#gradient")).toHaveAttribute("href", "#colors");
    await expect(card.locator("#local-shape")).toHaveAttribute("xlink:href", "#shape");
    await expect.poll(() => card.locator("#local-shape").evaluate((use) => (use as SVGUseElement).getBBox().width)).toBe(20);
});

test("keeps imports atomic and retries review saves without re-answering after quota errors", async ({ page, context }) => {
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
                    if (String(key).endsWith('/50%.png')) throw new DOMException('Test quota failure', 'QuotaExceededError');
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
    await page.locator('input[type="file"]').setInputFiles(cardContent);
    await expect(page.getByRole("alert")).toContainText("Could not save the collection to this browser.");

    await page.reload();
    await expect(page.getByRole("heading", { name: "Ready when you are" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Card content test" })).toHaveCount(0);

    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    const easy = page.getByRole("button", { name: /^Easy/ });
    await easy.click();
    await expect(page.getByRole("alert")).toContainText("Could not save the collection to this browser.");
    await expect(page.getByRole("button", { name: /^Good/ })).toBeDisabled();
    await easy.click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Sample · Geography" }).click({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible({ timeout: 30_000 });
});

test("loads both literal and percent-encoded references to the same media file", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(cardContent);
    await page.getByRole("button", { name: "Card content test" }).click();
    await page.getByRole("button", { name: "Study now" }).click();

    const card = page.frameLocator('iframe[title="Study card"]');
    for (const name of ["Test image", "Literal percent image"]) {
        await expect(card.getByAltText(name)).toHaveJSProperty("naturalWidth", 1);
    }
});
