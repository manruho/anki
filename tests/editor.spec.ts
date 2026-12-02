import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";

async function screenshot(page: Page, file: string) {
    if (process.env.ANKI_SCREEN_DIR) {
        await page.screenshot({ path: join(process.env.ANKI_SCREEN_DIR, file), fullPage: true });
    }
}

test("adds and checks a note, edits it from review and reopens it by ID", async ({ page }) => {
    await page.goto("./#add-note");
    const add = page.getByRole("button", { name: "Add note", exact: true });
    const front = page.getByLabel("Front", { exact: true });
    const back = page.getByLabel("Back", { exact: true });
    await page.getByRole("combobox", { name: "Note type", exact: true }).selectOption({ label: "Basic" }, { timeout: 30_000 });
    await expect(page.getByRole("combobox", { name: "Deck", exact: true }).locator("option:checked")).toHaveText("Default");
    await add.click();
    await expect(page.getByRole("alert")).toHaveText("The first field is empty.");
    await front.fill("What is spaced repetition?");
    await back.fill("Reviewing at increasing intervals.");
    await page.getByLabel("Tags", { exact: true }).fill("learning memory");
    await expect(page.getByRole("alert")).toBeHidden();
    await screenshot(page, "add-note.png");
    await add.click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    const id = await page.getByLabel("Note ID").inputValue();
    await front.fill("What is spaced repetition?");
    await back.fill("A duplicate");
    const duplicate = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.message()).toContain("already has this first field");
        await dialog.dismiss();
    });
    await add.click();
    await duplicate;
    await expect(front).toHaveValue("What is spaced repetition?");

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const card = page.frameLocator('[title="Study card"]');
    await expect(card.getByText("What is spaced repetition?")).toBeVisible();
    await page.getByRole("link", { name: "Edit note" }).click();
    await expect(page.getByRole("heading", { name: "Edit note" })).toBeVisible();
    await expect(page.getByLabel("Note ID")).toHaveValue(id);
    await expect(page.getByLabel("Tags")).toHaveValue("learning memory");
    await back.fill("Practice at increasing intervals.");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved.")).toBeVisible();
    await screenshot(page, "edit-note.png");

    await page.goto("./#add-note");
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByLabel("Note ID").fill(id);
    await page.getByRole("button", { name: "Open note" }).click();
    await page.reload();
    await expect(back).toHaveValue("Practice at increasing intervals.", { timeout: 30_000 });
    const change = page.getByRole("combobox", { name: "Change note type" });
    await change.selectOption({ label: "Basic (and reversed card)" });
    await expect(page.getByRole("combobox", { name: "Field: Front" }).locator("option:checked")).toHaveText("Front");
    await screenshot(page, "change-note-type.png");
    await back.fill("Unsaved during mapping");
    const keepDraft = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.message()).toBe("Discard unsaved edits before changing the note type?");
        await dialog.dismiss();
    });
    await page.getByRole("button", { name: "Apply note type" }).click();
    await keepDraft;
    await expect(back).toHaveValue("Unsaved during mapping");
    await expect(page.getByRole("combobox", { name: "Field: Front" })).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Apply note type" }).click();
    await expect(page.getByText("Note type changed.")).toBeVisible();
    await page.reload();
    await expect(change.locator("option:checked")).toHaveText("Basic (and reversed card)");
    await expect(front).toHaveValue("What is spaced repetition?");
    await expect(back).toHaveValue("Practice at increasing intervals.");
});

test("creates cloze markup from a field selection and uses Anki's cloze check", async ({ page }) => {
    await page.goto("./#add-note");
    await page.getByRole("combobox", { name: "Note type", exact: true }).selectOption({ label: "Cloze" }, { timeout: 30_000 });
    const field = page.getByLabel("Text", { exact: true });
    await field.fill("A cloze hides a phrase.");
    const add = page.getByRole("button", { name: "Add note", exact: true });
    await add.click();
    await expect(page.getByRole("alert")).toHaveText("Add at least one cloze deletion.");
    await field.selectText();
    await field.press("Control+Shift+C");
    await expect(field).toHaveValue("{{c1::A cloze hides a phrase.}}");
    await expect(field).toBeFocused();
    await field.press("End");
    await page.getByRole("button", { name: "Cloze with same number", exact: true }).click();
    await expect(field).toBeFocused();
    await page.keyboard.type("extra");
    await expect(field).toHaveValue("{{c1::A cloze hides a phrase.}}{{c1::extra}}");
    await field.fill("{{c1::A cloze hides a phrase.}}");
    await screenshot(page, "cloze-note.png");
    await add.click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const card = page.frameLocator('[title="Study card"]');
    await expect(card.getByText("[...]", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(card.getByText("A cloze hides a phrase.", { exact: true })).toBeVisible();
});

test("reports invalid package imports on the active editor route", async ({ page }) => {
    for (const route of ["add-note", "note-types"]) {
        await page.goto(`./#${route}`);
        await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });
        await page.locator("#package").setInputFiles({
            name: "invalid.apkg", mimeType: "application/octet-stream", buffer: Buffer.from("not an Anki package"),
        });
        await expect(page.getByRole("alert")).toBeVisible();
        await expect(page.getByRole("alert")).not.toBeEmpty();
        await expect(page).toHaveURL(new RegExp(`#${route}$`));
    }
});

test("reloads a clean form after import and blocks saving a dirty form", async ({ page }) => {
    await page.goto("./#add-note");
    const file = page.locator('input[type="file"]');
    const deck = page.getByRole("combobox", { name: "Deck", exact: true });
    const front = page.getByLabel("Front", { exact: true });
    const sample = join(import.meta.dirname, "../fixtures/sample.apkg");
    await expect(front).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled();
    await file.setInputFiles(sample);
    await expect(deck.getByRole("option", { name: "Sample · Geography" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled();
    await front.fill("An unsaved draft");
    await file.setInputFiles(sample);
    await expect(page.getByRole("alert")).toHaveText(/collection changed while this form had unsaved edits/);
    await expect(front).toHaveValue("An unsaved draft");
    await expect(front).toBeEnabled();
    await expect(front).not.toBeEditable();
    await front.selectText();
    await expect(front).toBeFocused();
    expect(await front.evaluate((input: HTMLTextAreaElement) =>
        input.value.substring(input.selectionStart, input.selectionEnd))).toBe("An unsaved draft");
    await expect(page.getByRole("button", { name: "Add note", exact: true })).toBeDisabled();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Reload form" }).click();
    await expect(front).toHaveValue("");
    await expect(page.getByRole("button", { name: "Add note", exact: true })).toBeEnabled();
});

test("keeps stale note-type fields and templates readable without allowing a save", async ({ page }) => {
    await page.goto("./#note-types");
    const importButton = page.getByRole("button", { name: "Import .apkg" });
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    const manager = page.getByRole("combobox", { name: "Manage note type" });
    await manager.selectOption({ label: "Basic (and reversed card) · 0 notes" });
    const name = page.getByLabel("Note type name", { exact: true });
    await expect(name).toHaveValue("Basic (and reversed card)");
    await name.fill("An unsaved name");
    const sample = join(import.meta.dirname, "../fixtures/sample.apkg");
    await page.locator('input[type="file"]').setInputFiles(sample);
    await expect(page.getByRole("alert")).toHaveText(/collection changed while this form had unsaved edits/);
    await expect(name).toHaveValue("An unsaved name");
    await expect(name).toBeEnabled();
    await expect(name).not.toBeEditable();
    await page.getByRole("combobox", { name: "Template", exact: true }).selectOption({ label: "Card 2" });
    const front = page.getByLabel("Front template");
    await expect(front).toBeEnabled();
    await expect(front).not.toBeEditable();
    await expect(page.getByRole("button", { name: "Save note type" })).toBeDisabled();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Reload form" }).click();
    await expect(name).toHaveValue("Basic (and reversed card)");
    await expect(name).toBeEditable();
});

test("keeps the selected Add-note deck and note type after import", async ({ page }) => {
    await page.goto("./#add-note");
    const importButton = page.getByRole("button", { name: "Import .apkg" });
    const file = page.locator('input[type="file"]');
    const sample = join(import.meta.dirname, "../fixtures/sample.apkg");
    const deck = page.getByRole("combobox", { name: "Deck", exact: true });
    const type = page.getByRole("combobox", { name: "Note type", exact: true });
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await file.setInputFiles(sample);
    await deck.selectOption({ label: "Sample · Geography" });
    await type.selectOption({ label: "Cloze" });
    await expect(page.getByLabel("Text", { exact: true })).toBeVisible();
    await expect(importButton).toBeEnabled();
    const oldPicker = await type.elementHandle();
    await file.setInputFiles(sample);
    await oldPicker.waitForElementState("hidden");
    await expect(deck.locator("option:checked")).toHaveText("Sample · Geography");
    await expect(type.locator("option:checked")).toHaveText("Cloze");
    await expect(page.getByLabel("Text", { exact: true })).toBeVisible();
});

test("carries Add-note fields by position and restores fields hidden by a shorter type", async ({ page }) => {
    await page.goto("./#add-note");
    const type = page.getByRole("combobox", { name: "Note type", exact: true });
    const front = page.getByLabel("Front", { exact: true });
    const reverse = page.getByLabel("Add Reverse", { exact: true });
    await type.selectOption({ label: "Basic (optional reversed card)" }, { timeout: 30_000 });
    await front.fill("First field");
    await page.getByLabel("Back", { exact: true }).fill("Second field");
    await reverse.fill("Third field");
    await page.getByLabel("Tags", { exact: true }).fill("draft");
    await type.selectOption({ label: "Cloze" });
    await expect(page.getByLabel("Text", { exact: true })).toHaveValue("First field");
    const extra = page.getByLabel("Back Extra", { exact: true });
    await expect(extra).toHaveValue("Second field");
    await extra.fill("Updated second field");
    await type.selectOption({ label: "Basic (optional reversed card)" });
    await expect(front).toHaveValue("First field");
    await expect(page.getByLabel("Back", { exact: true })).toHaveValue("Updated second field");
    await expect(reverse).toHaveValue("Third field");
    await expect(page.getByLabel("Tags", { exact: true })).toHaveValue("draft");
});

test("refreshes the edited study card after an in-flight reveal", async ({ page }) => {
    await page.addInitScript(() => {
        const post = Worker.prototype.postMessage;
        let delayed = false;
        Worker.prototype.postMessage = function (message, transfer) {
            if (!delayed && message.action === "rpc" && message.method === "describeNextStates") {
                delayed = true;
                window.addEventListener("resume-study-reveal", () => {
                    Reflect.apply(post, this, [message, transfer]);
                }, { once: true });
            } else {
                Reflect.apply(post, this, [message, transfer]);
            }
        };
    });
    await page.goto("./#add-note");
    await page.getByLabel("Front", { exact: true }).fill("Refresh test", { timeout: 30_000 });
    await page.getByLabel("Back", { exact: true }).fill("Old answer");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const reveal = page.getByRole("button", { name: "Show answer" });
    await reveal.click();
    await expect(page.locator("#study-section")).toHaveAttribute("aria-busy", "true");
    await page.getByRole("link", { name: "Edit note" }).click();
    await page.getByLabel("Back", { exact: true }).fill("Updated answer");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved.")).toBeVisible();
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await expect(page.locator("#study-section")).toBeVisible();
    await expect(page.locator("#study-section")).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.dispatchEvent(new Event("resume-study-reveal")));

    await reveal.click();
    const card = page.frameLocator('[title="Study card"]');
    await expect(card.getByText("Updated answer")).toBeVisible();
    await expect(card.getByText("Old answer")).toHaveCount(0);
});

test("opens editing routes when the first card cannot render on startup", async ({ page }) => {
    await page.addInitScript(() => {
        if (!sessionStorage.getItem("mock-render-error")) return;
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, transfer) {
            if (message.action === "rpc" && message.method === "renderExistingCard") {
                queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
                    data: { id: message.id, error: "Could not render this card." },
                })));
            } else {
                Reflect.apply(post, this, [message, transfer]);
            }
        };
    });
    await page.goto("./#add-note");
    await page.getByLabel("Front", { exact: true }).fill("Test card", { timeout: 30_000 });
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    await page.goto("./#study");
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(page.getByRole("button", { name: "Show answer" })).toBeEnabled();
    await expect(page).toHaveURL(/#review\/\d+$/);
    await page.evaluate(() => sessionStorage.setItem("mock-render-error", "1"));
    await page.reload();
    await expect(page.getByRole("alert")).toHaveText("Could not render this card.", { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Study card unavailable" })).toBeVisible();
    await page.getByRole("link", { name: "Add note", exact: true }).click();
    await expect(page.getByLabel("Front", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("link", { name: "Note types", exact: true }).click();
    await expect(page.getByLabel("Note type name", { exact: true })).toBeVisible();
});

test("protects unsaved edits when leaving the note editor or note type manager", async ({ page }) => {
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    const manager = page.getByRole("link", { name: "Note types", exact: true });
    await front.fill("Keep this draft", { timeout: 30_000 });
    const cancel = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.message()).toBe("Discard your unsaved changes?");
        await dialog.dismiss();
    });
    await page.keyboard.press("Escape");
    await cancel;
    await expect(page).toHaveURL(/#add-note$/);
    await expect(front).toHaveValue("Keep this draft");

    const beforeUnload = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.type()).toBe("beforeunload");
        await dialog.dismiss();
    });
    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    await beforeUnload;
    await expect(front).toHaveValue("Keep this draft");

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await manager.click();
    const name = page.getByLabel("Note type name", { exact: true });
    await name.fill("Unsaved note type name");
    const study = page.getByRole("link", { name: "Study", exact: true });
    const keepType = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.message()).toBe("Discard your unsaved changes?");
        await dialog.dismiss();
    });
    await study.click();
    await keepType;
    await expect(page).toHaveURL(/#note-types$/);
    await expect(name).toHaveValue("Unsaved note type name");
    const keepTypeInStatistics = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
    await page.getByRole("link", { name: "Statistics", exact: true }).click();
    await keepTypeInStatistics;
    await expect(page).toHaveURL(/#note-types$/);
    await expect(name).toHaveValue("Unsaved note type name");
    page.once("dialog", (dialog) => dialog.accept());
    await study.click();
    await expect(page).toHaveURL(/#study$/);
    await expect(name).toHaveCount(0);
});

test("canceling browser Back keeps the previous route in history", async ({ page }) => {
    await page.goto("./#study");
    await page.getByRole("link", { name: "Note types", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Note types", exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Add note", exact: true }).click();
    const front = page.getByLabel("Front", { exact: true });
    await front.fill("Keep this draft");
    const cancel = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
    await page.evaluate(() => history.back());
    await cancel;
    await expect(page).toHaveURL(/#add-note$/);
    await expect(front).toHaveValue("Keep this draft");
    page.once("dialog", (dialog) => dialog.accept());
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(/#note-types$/);
    await expect(page.getByRole("heading", { name: "Note types", exact: true })).toBeVisible();
});

test("previews the first existing deletion of a saved cloze note without c1", async ({ page }) => {
    await page.goto("./#add-note");
    await page.getByRole("combobox", { name: "Note type", exact: true }).selectOption({ label: "Cloze" }, { timeout: 30_000 });
    await page.getByLabel("Text", { exact: true }).fill("{{c3::Third deletion}} before {{c2::Second deletion}}");
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    const noteId = await page.getByLabel("Note ID").inputValue();
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("link", { name: "Note types", exact: true }).click();
    await page.getByRole("combobox", { name: "Manage note type" }).selectOption({ label: "Cloze · 1 notes" });
    await page.getByLabel("Preview note ID").fill(noteId);
    const preview = page.frameLocator('[title="Card preview"]');
    await expect(preview.locator("body")).toHaveClass("card card2");
    await expect(preview.locator(".cloze")).toHaveText("[...]");
    await expect(preview.locator("#qa")).toContainText("Third deletion");
    await page.getByRole("combobox", { name: "Preview side" }).selectOption("back");
    await expect(preview.locator(".cloze")).toHaveText("Second deletion");
});

test("manages stock, cloned and edited note types and previews unsaved templates safely", async ({ page }) => {
    await page.goto("./#note-types");
    const manager = page.getByRole("combobox", { name: "Manage note type" });
    const name = page.getByLabel("Note type name", { exact: true });
    const save = page.getByRole("button", { name: "Save note type" });
    const front = page.getByLabel("Front template");
    const back = page.getByLabel("Back template");
    const template = page.getByRole("combobox", { name: "Template", exact: true });
    const frame = page.frameLocator('[title="Card preview"]');
    await expect(name).toBeVisible({ timeout: 30_000 });
    await page.getByLabel("New note type name").fill("Vocabulary");
    await page.getByRole("button", { name: "Add from stock" }).click();
    await expect(page.getByText("Note type added.")).toBeVisible();
    await expect(name).toHaveValue("Vocabulary");
    await page.getByLabel("Clone name").fill("Vocabulary practice");
    await page.getByRole("button", { name: "Clone", exact: true }).click();
    await expect(page.getByText("Note type cloned.")).toBeVisible();
    await name.fill("Vocabulary trainer");
    await page.getByRole("button", { name: "Add field" }).click();
    await page.getByLabel("Field 3", { exact: true }).fill("Hint");
    await page.getByRole("button", { name: "Move field 3 up" }).click();
    await expect(page.getByLabel("Field 2", { exact: true })).toHaveValue("Hint");
    await save.click();
    await expect(page.getByText("Note type saved.")).toBeVisible();
    await page.getByLabel("Field 2", { exact: true }).fill("Memory aid");
    await page.getByRole("button", { name: "Add template" }).click();
    await page.getByLabel("Template name").fill("Reverse drill");
    await front.fill('<h2>Reverse drill</h2>{{Back}}<script>document.body.append("unsafe")</script>');
    await back.fill("<h2>Check your answer</h2>{{Front}}");
    await page.getByLabel("Card CSS").fill(".card { color: rgb(26, 79, 137); background: #eaf0ff; }");
    await expect(frame.getByRole("heading", { name: "Reverse drill" })).toBeVisible();
    await expect(frame.locator("body")).toHaveClass("card card2");
    await expect(frame.locator("#qa script")).toHaveCount(0);
    await expect(frame.getByText("unsafe")).toHaveCount(0);
    await expect(page.locator('[title="Card preview"]')).toHaveAttribute("sandbox", "");
    await expect(frame.locator("body")).toHaveCSS("color", "rgb(26, 79, 137)");
    await screenshot(page, "note-types-front.png");
    await page.getByRole("combobox", { name: "Preview side" }).selectOption("back");
    await expect(frame.getByRole("heading", { name: "Check your answer" })).toBeVisible();
    await screenshot(page, "note-types-back.png");
    await save.click();
    await expect(page.getByText("Note type saved.")).toBeVisible();
    const selected = await manager.inputValue();

    await page.reload();
    await manager.selectOption(selected, { timeout: 30_000 });
    await expect(name).toHaveValue("Vocabulary trainer");
    await expect(page.getByLabel("Field 2", { exact: true })).toHaveValue("Memory aid");
    await template.selectOption({ label: "Reverse drill" });
    await expect(back).toHaveValue("<h2>Check your answer</h2>{{Front}}");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete template" }).click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete field 2" }).click();
    await save.click();
    await expect(page.getByText("Note type saved.")).toBeVisible();
    await expect(template.locator("option")).toHaveCount(1);
    await expect(page.getByLabel("Field 3", { exact: true })).toHaveCount(0);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete note type" }).click();
    await expect(page.getByText("Note type deleted.")).toBeVisible();
    await expect(manager.getByRole("option", { name: /^Vocabulary trainer/ })).toHaveCount(0);
    await expect(manager.getByRole("option", { name: /^Vocabulary ·/ })).toHaveCount(1);
});

test("creates a destination deck while adding a note and renames it from the deck list", async ({ page }) => {
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    await expect(front).toBeFocused({ timeout: 30_000 });
    await front.fill("A draft preserved while creating a deck.");
    await page.getByRole("button", { name: "New deck…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Deck name").fill("Editor destination");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Deck", exact: true }).locator("option:checked"))
        .toHaveText("Editor destination");
    await expect(front).toHaveValue("A draft preserved while creating a deck.");
    await expect(front).toBeFocused();
    await page.keyboard.press("Control+Enter");
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();

    await page.keyboard.press("Escape");
    const deckRow = page.locator(".deck-row").filter({
        has: page.getByRole("button", { name: "Editor destination", exact: true }),
    });
    await deckRow.getByRole("button", { name: "Deck actions", exact: true }).click();
    await dialog.getByRole("button", { name: "Rename deck", exact: true }).click();
    await dialog.getByLabel("Deck name").fill("Renamed destination");
    await dialog.getByRole("button", { name: "Rename", exact: true }).click();
    const renamed = page.getByRole("button", { name: "Renamed destination", exact: true });
    await expect(renamed).toBeVisible();
    await page.reload();
    await renamed.click();
    await expect(page.locator("#new-count")).toHaveText("1");
});

test("omits deleted notes from Add history and keeps existing notes", async ({ page }) => {
    await page.goto("./#add-note");
    const front = page.getByLabel("Front", { exact: true });
    const added = page.getByText(/^Note added · ID /);
    const add = page.getByRole("button", { name: "Add note", exact: true });
    await front.fill("A note to keep", { timeout: 30_000 });
    await add.click();
    await expect(added).toBeVisible();
    const kept = await page.getByLabel("Note ID").inputValue();

    await page.getByRole("button", { name: "New deck…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Deck name").fill("Temporary history deck");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Deck", exact: true }).locator("option:checked"))
        .toHaveText("Temporary history deck");
    await front.fill("A note to remove");
    await add.click();
    await expect(added).toBeVisible();
    const removed = await page.getByLabel("Note ID").inputValue();
    const history = page.getByRole("button", { name: "History", exact: true });
    const removedLink = page.getByRole("link", { name: `Note ${removed}`, exact: true });
    await history.click();
    await expect(removedLink).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Temporary history deck", exact: true }).click();
    await page.getByRole("button", { name: "Delete deck", exact: true }).click();
    await dialog.getByRole("button", { name: "Delete deck", exact: true }).click();
    await expect(page.getByText("Deck deleted", { exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Add note", exact: true }).click();
    await history.click();
    const keptLink = page.getByRole("link", { name: `Note ${kept}`, exact: true });
    await expect(keptLink).toBeVisible();
    await expect(removedLink).toHaveCount(0);
    await keptLink.click();
    await expect(front).toHaveValue("A note to keep");
});
