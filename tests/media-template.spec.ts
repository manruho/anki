import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./media-template.apkg", import.meta.url));
const video = fileURLToPath(new URL("./hidden-video.webm", import.meta.url));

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
    await expect(card.locator("#script-result")).toHaveText("Template script ran in isolation");
    await expect(card.locator("script")).toHaveCount(0);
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
    await expect(card.locator("audio")).toHaveCount(1);
    if (await page.locator("#review-more:not([open])").count()) await page.locator("#review-more > summary").click();
    await expect(page.getByRole("button", { name: "Replay audio" })).toBeVisible();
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
    await expect(card.locator(".physics-math .mathjax math mfrac")).toHaveCount(1);
    await card.locator(".physics-math").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("h2-mathjax.png") });

    await page.reload();
    await page.getByRole("button", { name: "Media · Geometry" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(question).toBeVisible({ timeout: 30_000 });
    await expect(diagram).toHaveJSProperty("naturalWidth", 225);
    await expect(player).toHaveJSProperty("duration", 1);
});

test("autoplays and replays hidden sound tags without adding inline controls, and reads answer TTS", async ({ page }) => {
    await page.addInitScript(() => {
        const log: string[] = [];
        Object.defineProperty(window, "playbackLog", { value: log });
        window.Audio = class extends Audio {
            override async play() {
                log.push("audio");
                queueMicrotask(() => this.dispatchEvent(new Event("ended")));
            }
        } as typeof Audio;
        speechSynthesis.speak = (utterance) => {
            log.push(`${utterance.lang} ${utterance.rate.toFixed(1)} ${utterance.text}`);
            queueMicrotask(() => utterance.dispatchEvent(new Event("end")));
        };
    });
    const logged = (clear = false) => page.evaluate((clear) => {
        const log = (window as unknown as { playbackLog: string[] }).playbackLog;
        return clear ? log.splice(0) : log;
    }, clear);
    const question = Array<string>(4).fill("audio");
    const answer = "en-US 1.2 The hypotenuse is five.";
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(fixture);
    const deck = page.getByRole("button", { name: "Media · Geometry" });
    await deck.click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect.poll(async () => (await logged()).slice(-4)).toEqual(question);
    await logged(true);
    if (await page.locator("#review-more:not([open])").count()) await page.locator("#review-more > summary").click();
    await page.getByRole("button", { name: "Replay audio" }).click();
    await expect.poll(() => logged()).toEqual(question);
    await logged(true);
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect.poll(() => logged()).toEqual([answer]);
    await logged(true);
    if (await page.locator("#review-more:not([open])").count()) await page.locator("#review-more > summary").click();
    await page.getByRole("button", { name: "Replay audio" }).click();
    await expect.poll(() => logged()).toEqual([...question, answer]);
});

test("plays a hidden video in an overlay without showing an inline player", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url)));
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("link", { name: "Edit note" }).click();
    const editor = page.getByRole("region", { name: "Collection editor" });
    const field = editor.getByLabel("Front", { exact: true });
    await field.fill("Video playback question");
    await field.evaluate((input: HTMLTextAreaElement) => {
        const file = document.createElement("input");
        file.type = "file";
        file.hidden = true;
        file.id = "video-paste-fixture";
        file.onchange = () => {
            const data = new DataTransfer();
            data.items.add(file.files![0]);
            input.setSelectionRange(input.value.length, input.value.length);
            input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        };
        document.body.append(file);
    });
    await page.locator("#video-paste-fixture").setInputFiles(video);
    await field.fill((await field.inputValue()).replace(/\[media draft [^\]]+\]/, "<span hidden>$&</span>"));
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await page.getByRole("link", { name: "Study", exact: true }).click();
    const card = page.frameLocator("#card-content");
    await expect(card.getByText("Video playback question")).toBeVisible();
    await expect(card.locator("video:visible")).toHaveCount(0);
    const overlay = page.getByRole("dialog", { name: "Card video" });
    await expect(overlay).toBeVisible();
    const player = overlay.locator("video");
    await expect(player).toHaveJSProperty("videoWidth", 64);
    await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0);
    await expect(overlay).toBeHidden();
    if (await page.locator("#review-more:not([open])").count()) await page.locator("#review-more > summary").click();
    await page.getByRole("button", { name: "Replay audio" }).click();
    await expect(overlay).toBeVisible();
    await overlay.getByRole("button", { name: "Close video" }).click();
    await expect(overlay).toBeHidden();
});
