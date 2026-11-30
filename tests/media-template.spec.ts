import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./media-template.apkg", import.meta.url));

test("renders an imported template, plays its local audio and retains media after reload", async ({ page }, testInfo) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(fixture);
    await expect(page.getByText("Imported media-template.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Media · Geometry" }).click();
    await page.getByRole("button", { name: "Study now" }).click();

    const frame = page.locator("#card-content");
    const card = frame.contentFrame();
    const question = card.getByRole("heading", { name: "The Pythagorean theorem" });
    const diagram = card.getByAltText("Right triangle with sides 3 and 4");
    const player = card.locator(".listen audio");
    const math = card.locator("math");
    await expect(frame).toHaveAttribute("sandbox", "allow-same-origin");
    await expect(question).toBeVisible();
    await expect(card.locator("body")).toHaveClass("card card2");
    await expect(card.locator("body")).toHaveCSS("color", "rgb(32, 46, 84)");
    await expect(diagram).toHaveJSProperty("naturalWidth", 225);
    await expect(math).toBeVisible();
    await expect(math.locator("mi")).toHaveText("c");
    await expect(card.locator("b br")).toHaveCount(0);
    await expect(player).toBeVisible();
    await expect(player).toHaveJSProperty("controls", true);
    await expect(player).toHaveJSProperty("duration", 1);
    await player.click({ position: { x: 24, y: 20 } });
    await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0);
    await player.evaluate((audio: HTMLAudioElement) => { audio.pause(); audio.currentTime = 0; });
    const fallbackPlayers = card.locator("#qa > audio");
    await expect(fallbackPlayers).toHaveCount(3);
    for (const fallback of await fallbackPlayers.all()) {
        await expect(fallback).toBeVisible();
        await expect(fallback).toHaveJSProperty("controls", true);
        await expect(fallback).toHaveJSProperty("duration", 1);
    }
    await expect(card.locator("#qa")).not.toContainText("[anki:play:");
    await expect(card.locator(".solution")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("media-question.png") });

    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(question).toBeVisible();
    await expect(card.locator(".solution")).toBeVisible();
    await expect(card.locator("math[display=block] msqrt")).toBeVisible();
    await expect(card.locator(".solution > br")).toHaveCount(1);
    await expect(card.locator("img.latex")).toHaveJSProperty("naturalWidth", 24);
    await page.screenshot({ path: testInfo.outputPath("media-answer.png") });
    const unclosed = card.locator(".unclosed-math");
    await expect(unclosed).toContainText("\\(unfinished");
    await expect(unclosed.locator("br")).toHaveCount(1);
    await expect(unclosed.locator("math msup mi")).toHaveText("x");
    const invalid = card.locator(".invalid-math");
    await expect(invalid.locator("br")).toHaveCount(1);
    await expect(invalid.locator("math")).toHaveCount(0);
    const macro = card.locator(".macro-math");
    await expect(macro.locator("math[display=block] mi")).toHaveText(["x", "y"]);
    await expect(macro.locator("br")).toHaveCount(0);
    const leaked = card.locator(".leaked-macro");
    await expect(leaked.locator("br")).toHaveCount(1);
    await expect(leaked.locator("math")).toHaveCount(0);

    await page.reload();
    await page.getByRole("button", { name: "Media · Geometry" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(question).toBeVisible({ timeout: 30_000 });
    await expect(diagram).toHaveJSProperty("naturalWidth", 225);
    await expect(player).toHaveJSProperty("duration", 1);
});
