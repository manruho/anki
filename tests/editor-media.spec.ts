import { openCollectionRoute } from "./collection-navigation";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test.use({
    permissions: ["microphone"],
    launchOptions: {
        executablePath: process.env.ANKI_CHROME_PATH,
        args: ["--in-process-gpu", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    },
});

async function screenshot(page: Page, name: string) {
    if (process.env.ANKI_MEDIA_SCREEN_DIR) {
        await page.screenshot({ path: join(process.env.ANKI_MEDIA_SCREEN_DIR, name), fullPage: true });
    }
}

async function insertImage(field: Locator, kind: "paste" | "drop", color: string, text: string, point?: { x: number; y: number }) {
    await field.evaluate(async (input, { kind, color, text, point }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 240;
        canvas.height = 100;
        const drawing = canvas.getContext("2d")!;
        drawing.fillStyle = color;
        drawing.fillRect(0, 0, canvas.width, canvas.height);
        drawing.fillStyle = "white";
        drawing.font = "bold 22px sans-serif";
        drawing.textAlign = "center";
        drawing.fillText(text, 120, 58);
        const image = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
        const transfer = new DataTransfer();
        transfer.items.add(new File([image], `image[&] <"' sample.png`, { type: image.type }));
        input.dispatchEvent(kind === "paste"
            ? new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer })
            : new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: point?.x, clientY: point?.y }));
    }, { kind, color, text, point });
}

function wave() {
    const sampleRate = 8000;
    const samples = sampleRate / 2;
    const wav = Buffer.alloc(44 + 2 * samples);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(2 * samples, 40);
    for (let i = 0; i < samples; i++) {
        wav.writeInt16LE(Math.round(5000 * Math.sin(i * 2 * Math.PI * 440 / sampleRate)), 44 + 2 * i);
    }
    return wav;
}

test("rolls back an attachment when its storage write exceeds quota", async ({ page, context }) => {
    await context.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: `const put = IDBObjectStore.prototype.put;
                IDBObjectStore.prototype.put = function (value, key) {
                    if (String(key).endsWith('/quota-attachment.wav')) {
                        throw new DOMException('Test quota failure', 'QuotaExceededError');
                    }
                    return put.call(this, value, key);
                };
                ${await response.text()}`,
        });
    });
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    await front.fill("Draft survives attachment failure", { timeout: 30_000 });
    const [picker] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "Attach media to Front", exact: true }).click(),
    ]);
    await picker.setFiles({ name: "quota-attachment.wav", mimeType: "audio/wav", buffer: wave() });
    const draft = await front.inputValue();
    expect(draft).toMatch(/^Draft survives attachment failure\[media draft /);
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not save the collection to this browser." }).first()).toBeVisible();
    await expect(front).toHaveValue(draft);

    await front.fill("Draft survives attachment failure");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByRole("button", { name: "Open note", exact: true }).click();
    await page.reload();
    await expect(front).toHaveValue("Draft survives attachment failure");
});

for (const repeatedAudio of [false, true]) {
test(repeatedAudio
    ? "retries a video save without recounting identical audio in both fields"
    : "retries an attachment save with room for only the file not yet stored", async ({ page, context }) => {
    const first = { name: "first-attachment.wav", mimeType: "audio/wav", buffer: wave() };
    const second = repeatedAudio
        ? { name: "second-attachment.webm", mimeType: "video/webm", buffer: readFileSync(join(import.meta.dirname, "hidden-video.webm")) }
        : { name: "second-attachment.wav", mimeType: "audio/wav", buffer: wave() };
    await page.addInitScript(({ quota, bytes }) => {
        navigator.storage.estimate = async () => ({
            quota,
            usage: localStorage.getItem("partial-attachment-save") ? quota - bytes : 0,
        });
    }, { quota: 2 * first.buffer.length + second.buffer.length, bytes: second.buffer.length });
    await context.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: `const put = IDBObjectStore.prototype.put;
                let fail = true;
                let firstSaved = false;
                IDBObjectStore.prototype.put = function (value, key) {
                    if (String(key).endsWith('/first-attachment.wav')) {
                        this.transaction.addEventListener('complete', () => { firstSaved = true; });
                    }
                    if (firstSaved && fail && String(key).endsWith(${JSON.stringify("/" + second.name)})) {
                        fail = false;
                        throw new DOMException('Test quota failure', 'QuotaExceededError');
                    }
                    return put.call(this, value, key);
                };
                ${await response.text()}`,
        });
    });
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    await front.fill("Partial save ", { timeout: 30_000 });
    async function attach(field: string, files: typeof first[]) {
        await page.getByRole("textbox", { name: field, exact: true }).focus();
        const [picker] = await Promise.all([
            page.waitForEvent("filechooser"),
            page.getByRole("button", { name: `Attach media to ${field}`, exact: true }).click(),
        ]);
        await picker.setFiles(files);
    }
    await attach("Front", [first, second]);
    if (repeatedAudio) await attach("Back", [first]);
    const save = page.getByRole("button", { name: "Add note", exact: true });
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not save the collection to this browser." })).toBeVisible();
    await page.evaluate(() => localStorage.setItem("partial-attachment-save", "true"));
    await save.click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByRole("button", { name: "Open note", exact: true }).click();
    await page.reload();
    await expect(front).toHaveValue(`Partial save [sound:first-attachment.wav][sound:${second.name}]`);
    if (repeatedAudio) await expect(page.getByLabel("Back", { exact: true })).toHaveValue("[sound:first-attachment.wav]");
});
}

test("pastes and drops images, attaches audio, and renders stored media after reload", async ({ page }) => {
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    const back = page.getByLabel("Back", { exact: true });
    await front.fill("Media note ", { timeout: 30_000 });
    await insertImage(front, "paste", "#2456ac", "Pasted image");
    await expect(front).toHaveValue(/^Media note \[media draft [\da-f-]+\]$/);
    await insertImage(front, "drop", "#287b55", "Dropped image");
    await expect(front).toHaveValue(/^Media note (?:\[media draft [\da-f-]+\]){2}$/);
    const images = page.locator(".editing-field-images img");
    await expect(images).toHaveCount(2);
    await expect(images.first()).toHaveAttribute("alt", `image[&] <"' sample.png`);
    await expect(images.last()).toHaveAttribute("alt", `image[&] <"' sample.png`);
    for (const image of await images.all()) {
        await expect(image).toHaveAttribute("src", /^blob:/);
        await expect(image).toHaveJSProperty("naturalWidth", 240);
    }

    await back.fill("Audio answer ");
    const [picker] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "Attach media to Back", exact: true }).click(),
    ]);
    await picker.setFiles({ name: "bell[1]&amp;.wav", mimeType: "audio/wav", buffer: wave() });
    await expect(back).toHaveValue(/^Audio answer \[media draft [\da-f-]+\]$/);
    await screenshot(page, "editor-attachments.png");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    const noteId = await page.getByLabel("Note ID").inputValue();
    await page.goto(`./#edit-note/${noteId}`);
    await page.reload();
    await expect(front).toHaveValue(/image&amp; ' sample\.png.*image&amp; ' sample-\w{40}\.png/, { timeout: 30_000 });
    expect(await front.inputValue()).not.toContain("blob:");
    await expect(back).toHaveValue("Audio answer [sound:bell1&amp;amp;.wav]");
    await expect(images).toHaveCount(2);
    await expect(images.first()).toHaveAttribute("alt", "image& ' sample.png");
    await expect(images.last()).toHaveAttribute("alt", /^image& ' sample-[a-f0-9]{40}\.png$/);
    await expect(images.first()).toHaveJSProperty("naturalWidth", 240);

    await openCollectionRoute(page, "#study");
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const card = page.frameLocator('[title="Study card"]');
    await expect(card.locator("img")).toHaveCount(2);
    await expect(card.locator("img").first()).toHaveJSProperty("naturalWidth", 240);
    await expect(card.locator("img").last()).toHaveJSProperty("naturalWidth", 240);
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(card.getByText("Audio answer")).toBeVisible();
    await expect(card.locator("audio")).toHaveAttribute("aria-label", "bell1&amp;.wav");
    await expect(card.locator("audio")).toHaveJSProperty("duration", 0.5);
    await screenshot(page, "study-media.png");

    await openCollectionRoute(page, "#note-types");
    await page.getByLabel("Preview note ID").fill(noteId);
    await page.getByRole("combobox", { name: "Preview side" }).selectOption("back");
    const preview = page.frameLocator('[title="Card preview"]');
    await expect(preview.locator("img")).toHaveCount(2);
    await expect(preview.locator("img").first()).toHaveJSProperty("naturalWidth", 240);
    await expect(preview.locator("audio")).toHaveJSProperty("duration", 0.5);
    if (process.env.ANKI_MEDIA_SCREEN_DIR) {
        await page.locator('[title="Card preview"]').scrollIntoViewIfNeeded();
    }
    await screenshot(page, "note-type-preview-media.png");
});

test("drops media at the pointer without replacing an earlier field selection", async ({ page }) => {
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    await front.fill("Keep this\nDrop here\nAnd keep this");
    const point = await front.evaluate((field: HTMLTextAreaElement) => {
        field.setSelectionRange(0, 9);
        field.style.font = "20px/28px monospace";
        field.style.height = "105px";
        const bounds = field.getBoundingClientRect();
        const style = getComputedStyle(field);
        return {
            x: bounds.left + bounds.width / 2,
            y: bounds.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + 42,
        };
    });
    await insertImage(front, "drop", "#287b55", "Dropped image", point);
    await expect(front).toHaveValue(/^Keep this\nDrop here\[media draft [\da-f-]+\]\nAnd keep this$/);
});

test("keeps Stop recording accessible when collapsing the active field", async ({ page }) => {
    await page.goto("./#add-note");
    const editor = page.locator(".note-editor");
    const frontToggle = editor.getByRole("button", { name: "Front", exact: true });
    const backToggle = editor.getByRole("button", { name: "Back", exact: true });
    await editor.getByRole("textbox", { name: "Back", exact: true }).focus();
    const record = page.getByRole("button", { name: "Record audio for Back" });
    await record.click({ timeout: 30_000 });
    const stop = page.getByRole("button", { name: "Stop recording for Back" });
    await expect(stop).toBeVisible();

    await backToggle.press("Enter");
    await expect(backToggle).toHaveAttribute("aria-expanded", "true");
    await expect(stop).toBeVisible();
    await frontToggle.click();
    await expect(frontToggle).toHaveAttribute("aria-expanded", "false");

    await stop.click();
    await expect(record).toBeVisible();
    await backToggle.click();
    await expect(backToggle).toHaveAttribute("aria-expanded", "false");
});

test("records audio into a field and reliably stores its playable bytes", async ({ page }) => {
    await page.goto("./#add-note");
    await page.getByLabel("Front", { exact: true }).fill("Recording note", { timeout: 30_000 });
    await page.getByRole("textbox", { name: "Back", exact: true }).focus();
    const record = page.getByRole("button", { name: "Record audio for Back" });
    await record.click();
    const stop = page.getByRole("button", { name: "Stop recording for Back" });
    await expect(stop).toBeVisible();
    await screenshot(page, "recording-audio.png");
    // Give the real MediaRecorder time to collect microphone frames.
    await page.waitForTimeout(500);
    await stop.click();
    const back = page.getByLabel("Back", { exact: true });
    await expect(back).toHaveValue(/^\[media draft [\da-f-]+\]$/);
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.reload();
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("button", { name: "Show answer" }).click({ timeout: 30_000 });
    const player = page.frameLocator('[title="Study card"]').locator("audio");
    await expect(player).toBeVisible();
    await expect(player).toHaveAttribute("aria-label", /^recording\.(weba|ogg|m4a)$/);
    await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.readyState)).toBeGreaterThan(0);
    await player.click({ position: { x: 24, y: 20 } });
    await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0);
});
