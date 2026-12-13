import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));

for (const width of [1280, 320]) {
    test(`uses the restored collection and Add layouts at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto("./");
        const navigation = page.getByRole("navigation", { name: "Main actions" });
        await expect(navigation).toBeVisible();
        await expect(page.locator("#home-commands").getByRole("button", { name: "Import File" }))
            .toBeEnabled({ timeout: 30_000 });
        await page.locator("#package").setInputFiles(sample);
        await page.getByRole("button", { name: "Sample · Geography", exact: true }).click();
        await page.getByRole("button", { name: "Study now", exact: true }).click();
        const card = page.frameLocator("#card-content");
        await expect(card.getByText("What is the capital of Japan?")).toBeVisible();
        await expect(page.locator("#study-view > aside")).toBeHidden();
        const reveal = await page.locator("#reveal").boundingBox();
        const edit = await page.locator("#edit-note").boundingBox();
        const more = page.locator("#review-more");
        const menu = await more.boundingBox();
        expect(edit!.x + edit!.width).toBeLessThanOrEqual(reveal!.x);
        expect(reveal!.x + reveal!.width).toBeLessThanOrEqual(menu!.x);
        await page.getByRole("button", { name: "Show answer", exact: true }).click();
        await expect(card.getByText("Tokyo")).toBeVisible();
        if (width === 320) {
            const ratings = await page.locator("#ratings").boundingBox();
            expect(ratings!.y + ratings!.height).toBeLessThanOrEqual(Math.min(edit!.y, menu!.y));
        }
        await page.screenshot({ path: testInfo.outputPath("review-controls.png") });
        await more.locator(":scope > summary").click();
        await more.getByText("Bury or suspend").click();
        await page.keyboard.press("Escape");
        await expect(more.getByText("Bury or suspend")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(more.locator(":scope > summary")).toBeFocused();
        await more.locator(":scope > summary").click();
        await more.getByRole("link", { name: "Card Info", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Card Info", exact: true })).toBeVisible();

        await navigation.getByRole("link", { name: "Add", exact: true }).click();
        const front = page.getByRole("textbox", { name: "Front", exact: true });
        await expect(front).toBeFocused();
        await expect(navigation).toBeHidden();
        await front.fill("A note from the restored editor");
        await front.press("Control+a");
        await page.getByRole("button", { name: "Bold", exact: true }).click();
        await expect(front).toHaveValue("<b>A note from the restored editor</b>");
        await page.keyboard.press("Control+Enter");
        await expect(page.getByText(/^Note added · ID /)).toBeVisible();
        await page.getByRole("button", { name: "History", exact: true }).click();
        await expect(page.getByRole("link", { name: /^Note \d+$/ })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(page).toHaveURL(/#deck-home$/);
        await expect(navigation).toBeVisible();
    });
}
