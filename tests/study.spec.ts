import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
const cardContent = fileURLToPath(new URL("./card-content.apkg", import.meta.url));

test("imports a real Anki package, reviews a card, and retains the answer on reload", async ({ page }, testInfo) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });

    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByText("Imported sample.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Sample · Geography" }).click();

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
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Sample · Geography" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sample · Geography" })).toHaveAttribute("aria-current", "true");
    await page.screenshot({ path: testInfo.outputPath("persisted-review.png") });
});

test("does not let a second tab overwrite the same browser collection", async ({ page, context }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    const other = await context.newPage();
    await other.goto("./");
    await expect(other.getByRole("alert")).toHaveText(/collection is open in another tab/);
    await expect(other.getByRole("button", { name: "Import .apkg" })).toBeDisabled();
});

test("neutralizes navigation attributes in rendered card content", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(cardContent);
    await page.getByRole("button", { name: "Card content test" }).click();

    const card = page.frameLocator('iframe[title="Study card"]');
    await expect(card.locator("area")).toHaveAttribute("alt", "Map link");
    await expect(card.locator("form button")).toHaveText("Submit");
    await expect(card.locator("svg a")).toHaveText("SVG link");
    await expect(card.locator('[href], [*|href], [action], [formaction]')).toHaveCount(0);
});
