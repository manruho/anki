import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));

test("releases the microphone when reloading a stale editor after import", async ({ page }) => {
    await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
            const audio = new AudioContext();
            const stream = audio.createMediaStreamDestination().stream;
            Object.assign(window, { testRecordingTrack: stream.getAudioTracks()[0] });
            return stream;
        };
    });
    await page.goto("./#add-note");
    const editor = page.getByRole("region", { name: "Collection editor" });
    const trackState = () => page.evaluate(() =>
        (window as Window & { testRecordingTrack: MediaStreamTrack }).testRecordingTrack.readyState);
    const record = editor.getByRole("button", { name: "Record audio" }).first();
    await record.waitFor({ timeout: 30_000 });
    await record.click();
    const stop = editor.getByRole("button", { name: "Stop recording" });
    await expect(stop).toBeVisible();
    expect(await trackState()).toBe("live");

    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled();
    await page.locator('input[type="file"]').setInputFiles(sample);
    const reload = editor.getByRole("button", { name: "Reload form" });
    await expect(reload).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await reload.click();
    await expect(record).toBeVisible();
    await expect(stop).toHaveCount(0);
    await expect.poll(trackState).toBe("ended");
    await expect(editor.getByLabel("Front", { exact: true })).toBeEmpty();
});

test("warns when a pasted image duplicates another note's first field", async ({ page }) => {
    await page.goto("./#add-note");
    await page.getByRole("combobox", { name: "Note type", exact: true }).selectOption({ label: "Basic" }, { timeout: 30_000 });
    const front = page.getByLabel("Front", { exact: true });
    const add = page.getByRole("button", { name: "Add note", exact: true });
    async function paste() {
        await front.evaluate((input) => {
            const data = new DataTransfer();
            data.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'],
                "same image.svg", { type: "image/svg+xml" }));
            input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        });
    }
    await paste();
    await add.click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await expect(front).toBeEmpty();
    const original = await page.getByLabel("Note ID").inputValue();
    await paste();
    await page.getByLabel("Back", { exact: true }).evaluate((input) => {
        const data = new DataTransfer();
        data.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"/>'],
            "cancelled.svg", { type: "image/svg+xml" }));
        input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const duplicate = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.message()).toContain("already has this first field");
        await dialog.dismiss();
    });
    await add.click();
    await duplicate;
    await expect(front).toHaveValue(/media draft/);
    await expect(page.getByLabel("Note ID")).toHaveValue(original);
    await page.getByRole("button", { name: "Check media" }).click();
    const report = page.getByRole("dialog", { name: "Media check" }).locator("pre");
    await expect(report).toContainText(/Unused files: \u20680\u2069/);
    await expect(report).not.toContainText("cancelled.svg");
});

test("pastes and records media into a note, then checks missing and unused media", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
            const audio = new AudioContext();
            const stream = audio.createMediaStreamDestination();
            const oscillator = audio.createOscillator();
            oscillator.connect(stream);
            oscillator.start();
            return stream.stream;
        };
    });
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const card = page.frameLocator("#card-content");
    await page.getByRole("link", { name: "Edit note" }).click();
    const editor = page.getByRole("region", { name: "Collection editor" });
    const field = editor.getByLabel("Front", { exact: true });
    await field.evaluate((input: HTMLTextAreaElement) => {
        const data = new DataTransfer();
        data.items.add(new File([
            '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="blue"/></svg>',
        ], "pasted 日本語 & art.svg", { type: "image/svg+xml" }));
        input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(editor.locator(".editing-status")).toContainText("Attached pasted 日本語 & art.svg");
    await editor.getByRole("button", { name: "Record audio" }).first().click();
    await expect(editor.locator(".editing-status")).toHaveText("Recording from the microphone…");
    await page.screenshot({ path: testInfo.outputPath("h2-recording.png") });
    await editor.getByRole("button", { name: "Stop recording" }).click();
    await expect(editor.locator(".editing-status")).toContainText("Attached recording-");
    await page.screenshot({ path: testInfo.outputPath("h2-paste.png") });
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await expect(editor).not.toBeVisible();
    await expect(card.locator("img")).toHaveJSProperty("naturalWidth", 24);
    await expect(card.locator("audio")).toHaveAttribute("src", /^data:audio\//);
    const check = page.getByRole("dialog", { name: "Media check" });
    await page.getByRole("button", { name: "Check media" }).click();
    await expect(check.locator("pre")).toContainText(/Unused files: \u20680\u2069/);
    await expect(check.locator("pre")).toContainText(/Missing files: \u20680\u2069/);
    await check.getByRole("button", { name: "Close media check" }).click();

    await page.getByRole("link", { name: "Edit note" }).click();
    await field.fill('Missing image <img src="not-present.png">');
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await page.getByRole("button", { name: "Check media" }).click();
    await expect(check.locator("pre")).toContainText("not-present.png");
    await expect(check.locator("pre")).toContainText("pasted 日本語 & art.svg");
    await page.screenshot({ path: testInfo.outputPath("h2-media-check.png") });
    await check.getByRole("button", { name: "Move unused files to trash" }).click();
    await expect(check.getByRole("button", { name: "Restore trash" })).toBeVisible();
    await check.getByRole("button", { name: "Restore trash" }).click();
    await expect(check.locator("pre")).toContainText("pasted 日本語 & art.svg");
});

test("keeps both media files when two unused files have the same name in trash", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const editor = page.getByRole("region", { name: "Collection editor" });
    const field = editor.getByLabel("Front", { exact: true });
    const check = page.getByRole("dialog", { name: "Media check" });
    async function save() {
        await editor.getByRole("button", { name: "Save changes" }).click();
        await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
        await page.getByRole("link", { name: "Study", exact: true }).click();
    }
    for (const width of [10, 20]) {
        await page.getByRole("link", { name: "Edit note" }).click();
        await field.evaluate((input, width) => {
            const data = new DataTransfer();
            data.items.add(new File([`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`],
                "duplicate.svg", { type: "image/svg+xml" }));
            input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        }, width);
        await save();
        await page.getByRole("link", { name: "Edit note" }).click();
        await field.fill("Question without media");
        await save();
        await page.getByRole("button", { name: "Check media" }).click();
        await check.getByRole("button", { name: "Move unused files to trash" }).click();
        await expect(check.locator("pre")).toContainText(/Unused files: \u20680\u2069/);
        if (width === 10) await check.getByRole("button", { name: "Close media check" }).click();
    }
    await check.getByRole("button", { name: "Restore trash" }).click();
    await expect(check.locator("pre")).toContainText(/Unused files: \u20682\u2069/);
    await expect(check.locator("pre")).toContainText("duplicate.svg");
    await expect(check.locator("pre")).toContainText(/duplicate-[0-9a-f]{40}\.svg/);
});

test("keeps media-check repairs and other unsaved fields in an open editor", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("link", { name: "Edit note" }).click();
    const editor = page.getByRole("region", { name: "Collection editor" });
    const front = editor.getByLabel("Front", { exact: true });
    const back = editor.getByLabel("Back", { exact: true });
    const save = editor.getByRole("button", { name: "Save changes" });
    await front.fill('Question <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">');
    await save.click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await back.fill("Unsaved answer alongside the repair");

    const check = page.getByRole("dialog", { name: "Media check" });
    await page.getByRole("button", { name: "Check media" }).click();
    await expect(check).toBeVisible();
    await check.getByRole("button", { name: "Close media check" }).click();
    await expect(front).toHaveValue(/^Question <img src="[^:"]+\.gif">$/);
    const repaired = await front.inputValue();
    await expect(back).toHaveValue("Unsaved answer alongside the repair");
    await save.click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await page.reload();
    await expect(front).toHaveValue(repaired, { timeout: 30_000 });
    await expect(back).toHaveValue("Unsaved answer alongside the repair");
});

test("keeps a pasted draft when quota is low and saves it after space is freed", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
        navigator.storage.estimate = async () => ({
            usage: localStorage.getItem("low-space") ? 9999 : 1,
            quota: 10000,
        });
    });
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("link", { name: "Edit note" }).click();
    const editor = page.getByRole("region", { name: "Collection editor" });
    await editor.getByLabel("Front", { exact: true }).evaluate((input) => {
        const data = new DataTransfer();
        data.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'],
            "draft.svg", { type: "image/svg+xml" }));
        input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        localStorage.setItem("low-space", "true");
    });
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.getByRole("alert")).toContainText("Browser storage quota is too low");
    await expect(editor.getByLabel("Front", { exact: true })).toHaveValue(/media draft/);
    await page.screenshot({ path: testInfo.outputPath("h2-quota.png") });
    await page.evaluate(() => localStorage.removeItem("low-space"));
    await editor.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await expect(page.frameLocator("#card-content").locator("img")).toHaveJSProperty("naturalWidth", 10);
});

for (const action of ["retry", "discard", "recover from storage settings and retry"] as const) {
test(`frees media storage after a quota failure, then can ${action} the edit`, async ({ page, context }) => {
    const recoverInStorage = action === "recover from storage settings and retry";
    await context.route("**/core-worker.js", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: `
            const put = IDBObjectStore.prototype.put;
            const remove = IDBObjectStore.prototype.delete;
            let editingDraft = false;
            let freed = false;
            let trashed = false;
            self.addEventListener("message", ({ data }) => {
                if (data.method === "updateNotes" && new TextDecoder().decode(data.bytes).includes("Quota retry draft")) {
                    editingDraft = true;
                }
                if (data.method === "emptyTrash") trashed = true;
            });
            IDBObjectStore.prototype.delete = function (key) {
                if (trashed && String(key).endsWith('/media.trash/trash-me.svg')) {
                    this.transaction.addEventListener("complete", () => { freed = true; });
                }
                return remove.call(this, key);
            };
            IDBObjectStore.prototype.put = function (value, key) {
                if (editingDraft && !freed && (${recoverInStorage}
                    ? ['/collection.anki2', '/collection.media.db'].some(path => String(key).endsWith(path))
                    : String(key).endsWith('/collection.anki2') && new TextDecoder().decode(value.contents).includes("Quota retry draft"))) {
                    throw new DOMException('Test quota failure', 'QuotaExceededError');
                }
                return put.call(this, value, key);
            };
            ${await response.text()}
        ` });
    });
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
    await page.locator('input[type="file"]').setInputFiles(sample);
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await page.getByRole("link", { name: "Edit note" }).click();
    const editor = page.getByRole("region", { name: "Collection editor" });
    const front = editor.getByLabel("Front", { exact: true });
    await front.evaluate((input) => {
        const data = new DataTransfer();
        data.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'],
            "trash-me.svg", { type: "image/svg+xml" }));
        input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const save = editor.getByRole("button", { name: "Save changes" });
    await save.click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    await front.fill("Before quota retry");
    const back = editor.getByLabel("Back", { exact: true });
    if (action === "discard") {
        await back.fill('Answer <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">');
    }
    await save.click();
    await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    const checkMedia = page.getByRole("button", { name: "Check media" });
    const check = page.getByRole("dialog", { name: "Media check" });
    if (recoverInStorage) {
        await checkMedia.click();
        await check.getByRole("button", { name: "Move unused files to trash" }).click();
        await expect(check.getByRole("button", { name: "Empty trash" })).toBeVisible();
        await check.getByRole("button", { name: "Close media check" }).click();
    }
    await front.fill("Quota retry draft");
    await save.click();
    await expect(editor.getByRole("alert")).toContainText("You can use Check media without leaving the editor");
    const retry = editor.getByRole("button", { name: "Retry saving" });
    await expect(retry).toBeEnabled();
    await expect(front).toHaveValue("Quota retry draft");
    if (action === "retry") {
        await page.getByRole("button", { name: "Check media" }).click();
        await expect(check.locator("pre")).toContainText("trash-me.svg");
        await check.getByRole("button", { name: "Move unused files to trash" }).click();
        await check.getByRole("button", { name: "Restore trash" }).click();
        await expect(check.getByRole("button", { name: "Empty trash" })).toBeHidden();
        await expect(check.locator("pre")).toContainText("trash-me.svg");
        expect(await page.evaluate(async () => {
            const name = "/anki-" + encodeURIComponent(new URL(".", location.href).pathname);
            return new Promise<boolean>((resolve, reject) => {
                const request = indexedDB.open(name);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const db = request.result;
                    const keys = db.transaction("FILE_DATA").objectStore("FILE_DATA").getAllKeys();
                    keys.onerror = () => reject(keys.error);
                    keys.onsuccess = () => resolve(keys.result.includes(name + "/collection.media/trash-me.svg"));
                    db.close();
                };
            });
        })).toBe(true);
        await check.getByRole("button", { name: "Move unused files to trash" }).click();
        page.once("dialog", (dialog) => dialog.accept());
        await check.getByRole("button", { name: "Empty trash" }).click();
        await expect(check.getByRole("button", { name: "Empty trash" })).toBeHidden();
        await check.getByRole("button", { name: "Close media check" }).click();
        await expect(front).toHaveValue("Quota retry draft");
        await retry.click();
        await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    } else if (recoverInStorage) {
        await checkMedia.click();
        await expect(check).toBeHidden();
        await expect(page.locator("#error")).toContainText("Could not save the collection");
        await page.getByRole("button", { name: "Offline & storage" }).click();
        const storage = page.getByRole("dialog", { name: "Offline & storage" });
        page.once("dialog", (dialog) => dialog.accept());
        await storage.getByRole("button", { name: "Empty media trash" }).click();
        await expect(storage.getByRole("status")).toHaveText("Media trash emptied.");
        await storage.getByRole("button", { name: "Close offline and storage dialog" }).click();
        await expect(front).toHaveValue("Quota retry draft");
        await retry.click();
        await expect(editor.locator(".editing-status")).toHaveText("Changes saved.");
    } else {
        page.once("dialog", (dialog) => dialog.accept());
        await page.getByRole("link", { name: "Study", exact: true }).click();
        await expect(editor).toBeHidden();
        await page.getByRole("link", { name: "Edit note" }).click();
        await page.getByRole("button", { name: "Check media" }).click();
        await expect(back).toHaveValue(/^Answer <img src="[^:"]+\.gif">$/);
        await check.getByRole("button", { name: "Close media check" }).click();
    }
    await page.reload();
    await expect(front).toHaveValue(action === "discard" ? "Before quota retry" : "Quota retry draft", { timeout: 30_000 });
    if (action === "discard") await expect(back).toHaveValue(/^Answer <img src="[^:"]+\.gif">$/);
});
}
