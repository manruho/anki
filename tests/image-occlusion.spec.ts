import { openCollectionRoute, openReviewMenu } from "./collection-navigation";
import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { RenderCardResponse, RenderedTemplateNode } from "../.build/generated/anki/card_rendering_pb";

test("keeps the Image Occlusion note tabs usable after visiting Add note", async ({ page }) => {
    await page.goto("./#add-note");
    await expect(page.locator(".note-editor").getByRole("textbox", { name: "Front", exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await openCollectionRoute(page, "#image-occlusion");
    await page.locator("#io-sample-image").click();
    const stage = page.locator(".io-editor-stage[data-loaded='true']");
    const mask = stage.getByRole("button", { name: "Mask", exact: true });
    const note = stage.getByRole("button", { name: "Note", exact: true });
    await expect(mask).toBeVisible();
    await note.click();

    const header = stage.locator("#header--div");
    const backExtra = stage.locator("#back-extra--div");
    const tags = stage.locator(".tag-input");
    await header.fill("Diagram header");
    await backExtra.fill("Diagram explanation");
    await stage.getByRole("button", { name: /^Add tag/ }).click();
    await tags.fill("diagram");
    await tags.press("Enter");
    const savedTag = stage.getByText("diagram", { exact: true });
    await expect(savedTag).toBeVisible();
    await mask.click();
    await expect(header).toBeHidden();
    await note.click();
    await expect(header).toHaveText("Diagram header");
    await expect(backExtra).toHaveText("Diagram explanation");
    await expect(savedTag).toBeVisible();
});

test("creates image occlusion masks (rect, ellipse, polygon, text), previews, saves, and reviews in browser", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/anki/");
    await expect(page.locator("#empty-title")).toHaveText("Ready when you are", { timeout: 30_000 });

    // Navigate to Image Occlusion screen
    await openCollectionRoute(page, "#image-occlusion");
    await expect(page).toHaveURL(/#image-occlusion$/);
    await expect(page.locator("#io-dropzone")).toBeVisible();

    // Load sample diagram
    await page.locator("#io-sample-image").click();
    await expect(page.locator(".io-editor-stage[data-loaded='true']")).toBeVisible({ timeout: 15000 });
    const canvas = page.locator(".io-editor-stage canvas.upper-canvas");
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();

    // Click "Fit to screen" (top toolbar button index 5: Reset zoom) so full image is visible
    await page.locator(".io-editor-stage .top-tool-bar-container button").nth(5).click();

    const dragOnCanvas = async (x1Frac: number, y1Frac: number, x2Frac: number, y2Frac: number) => {
        const startX = box!.x + box!.width * x1Frac;
        const startY = box!.y + box!.height * y1Frac;
        const endX = box!.x + box!.width * x2Frac;
        const endY = box!.y + box!.height * y2Frac;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(endX, endY, { steps: 6 });
        await page.mouse.up();
    };

    // 1) Draw a Rectangle mask (left toolbar index 1)
    const leftTools = page.locator(".io-editor-stage .tool-bar-container button");
    await leftTools.nth(1).click();
    await dragOnCanvas(0.30, 0.34, 0.44, 0.41);

    // 2) Draw an Ellipse mask (left toolbar index 2)
    await leftTools.nth(2).click();
    await dragOnCanvas(0.52, 0.28, 0.66, 0.36);

    // 3) Draw a Polygon mask (left toolbar index 3: click 3 vertices, click first vertex to close)
    await leftTools.nth(3).click();
    const p1 = { x: box!.x + box!.width * 0.52, y: box!.y + box!.height * 0.44 };
    const p2 = { x: box!.x + box!.width * 0.66, y: box!.y + box!.height * 0.44 };
    const p3 = { x: box!.x + box!.width * 0.59, y: box!.y + box!.height * 0.52 };
    await page.mouse.click(p1.x, p1.y);
    await page.mouse.move(p2.x, p2.y);
    await page.mouse.click(p2.x, p2.y);
    await page.mouse.move(p3.x, p3.y);
    await page.mouse.click(p3.x, p3.y);
    await page.mouse.move(p1.x, p1.y);
    await page.mouse.click(p1.x, p1.y);

    // 4) Add a Text label (left toolbar index 4)
    await leftTools.nth(4).click();
    await page.mouse.click(box!.x + box!.width * 0.30, box!.y + box!.height * 0.20);
    await page.keyboard.type("Organelle");
    await page.keyboard.press("Escape");

    // 5) Switch reveal mode to Hide One, Guess One and back to Hide All, Guess One
    await page.locator("#io-mode-hide-one").click();
    await expect(page.locator("#io-mode-hide-one")).toHaveAttribute("aria-pressed", "true");
    await page.locator("#io-mode-hide-all").click();
    await expect(page.locator("#io-mode-hide-all")).toHaveAttribute("aria-pressed", "true");

    // 6) Open live card preview and verify Front / Back / Toggle masks and SVG shape types
    await page.locator("#io-preview-btn").click();
    await expect(page.locator("#io-preview-panel")).toBeVisible();
    await expect(page.locator("#io-preview-counter")).toContainText("Card 1 /");
    await expect(page.locator("#io-preview-panel svg#image-occlusion-svg")).toBeVisible();
    await expect(page.locator("#io-preview-panel svg#image-occlusion-svg rect.io-mask")).toHaveCount(1);
    await expect(page.locator("#io-preview-panel svg#image-occlusion-svg ellipse.io-mask")).toHaveCount(1);
    await expect(page.locator("#io-preview-panel svg#image-occlusion-svg polygon.io-mask")).toHaveCount(1);
    await expect(page.locator("#io-preview-panel svg#image-occlusion-svg g.io-label")).toHaveCount(1);

    await page.locator("#io-preview-back").click();
    await expect(page.locator("#io-preview-toggle-masks")).toBeVisible();
    await page.locator("#io-preview-toggle-masks").click();
    await expect(page.locator("#io-preview-toggle-masks")).toHaveText("Show masks");
    await page.locator("#io-preview-btn").click();

    // 6) Save the Image Occlusion note
    await page.locator("#io-save-btn").click();
    await expect(page.locator("#io-status")).toContainText("Added image occlusion note", { timeout: 15000 });
    await expect(page.locator("#io-study-now")).toBeVisible();

    // 7) Navigate to Study and verify the IO card renders with SVG occlusion masks
    await page.locator("#io-study-now").click();
    await expect(page).toHaveURL(/#review\/\d+$/);
    await expect(page.locator("#card-content")).toBeVisible({ timeout: 15000 });

    const cardFrame = page.frameLocator("#card-content");
    await expect(cardFrame.locator("#image-occlusion-container img")).toBeVisible();
    await expect(cardFrame.locator("svg#image-occlusion-svg")).toBeVisible();
    const maskCount = await cardFrame.locator("svg#image-occlusion-svg .io-active, svg#image-occlusion-svg .io-inactive").count();
    expect(maskCount).toBeGreaterThanOrEqual(2);

    // 8) Reveal answer and verify highlight + CSS-only Toggle Masks works inside sandboxed iframe
    await page.locator("#reveal").click();
    await expect(cardFrame.locator("svg#image-occlusion-svg .io-highlight")).toHaveCount(1);
    const toggleLabel = cardFrame.locator("label.io-toggle-btn");
    await expect(toggleLabel).toBeVisible();
    await toggleLabel.click();
    await expect(cardFrame.locator("input#io-toggle-masks")).toBeChecked();

    // 9) Edit occlusions link opens the existing note in edit mode
    await openReviewMenu(page);
    await expect(page.locator("#edit-io")).toBeVisible();
    await page.locator("#edit-io").click();
    await expect(page).toHaveURL(/#image-occlusion\/\d+$/);
    await expect(page.locator(".io-editor-stage[data-loaded='true']")).toBeVisible({ timeout: 15000 });
    await expect(page.locator("#io-save-btn")).toHaveText("Update note");

    // 10) Reload page and verify persistence in IndexedDB
    await page.reload();
    await expect(page.locator(".io-editor-stage[data-loaded='true']")).toBeVisible({ timeout: 15000 });
    await expect(page.locator("#io-existing-select")).toBeVisible();

    expect(errors).toEqual([]);
});

test("offers Edit occlusions when masks appear only on the answer side", async ({ page }) => {
    const text = (value: string) => new RenderedTemplateNode({ value: { case: "text", value } });
    const rendered = new RenderCardResponse({
        questionNodes: [text("Question without masks")],
        answerNodes: [text('<div id="image-occlusion-container"><canvas id="image-occlusion-canvas"></canvas></div>')],
    });
    await page.addInitScript((bytes) => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, transfer) {
            if (message.action === "rpc" && message.method === "renderExistingCard") {
                queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
                    data: { id: message.id, data: Uint8Array.from(bytes) },
                })));
            } else {
                Reflect.apply(post, this, [message, transfer]);
            }
        };
    }, Array.from(rendered.toBinary()));

    await page.goto("./");
    const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));
    await expect(page.locator("#import")).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const cardFrame = page.frameLocator("#card-content");
    await expect(cardFrame.getByText("Question without masks")).toBeVisible();
    await expect(page.locator("#edit-io")).toBeHidden();
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(cardFrame.locator("svg#image-occlusion-svg")).toBeVisible();
    await openReviewMenu(page);
    await expect(page.getByRole("link", { name: "Edit occlusions" })).toHaveAttribute("href", /^#image-occlusion\/\d+$/);
});
