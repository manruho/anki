import { expect, test } from "@playwright/test";
import { join } from "node:path";

test("collapses and expands a field with the keyboard", async ({ page }) => {
    await page.goto("./#add-note");
    const surface = page.locator(".note-editor");
    const toggle = surface.getByRole("button", { name: "Front", exact: true });
    const front = surface.getByRole("textbox", { name: "Front", exact: true });
    await expect(front).toBeVisible();
    await page.getByRole("combobox", { name: "Deck", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(front).toBeHidden();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(front).toBeVisible();
});

test("flushes the upstream editor's field and tag draft on Add and Edit", async ({ page }) => {
    await page.goto("./#add-note");
    const surface = page.locator(".note-editor");
    const front = surface.getByLabel("Front", { exact: true });
    const back = surface.getByLabel("Back", { exact: true });
    const tags = surface.getByLabel("Tags", { exact: true });
    const add = page.getByRole("button", { name: "Add note", exact: true });
    const directory = process.env.ANKI_SVELTE_SCREEN_DIR;
    await expect(surface.locator(".field-container")).toHaveCount(2, { timeout: 30_000 });
    await front.fill("Upstream editor note");
    await back.fill("Original answer");
    await tags.fill("draft svelte");
    if (directory) await page.screenshot({ path: join(directory, "add-note.png"), fullPage: true });
    await add.click();
    await expect(page.getByText(/^Note added · ID /)).toBeVisible();
    const noteId = await page.getByLabel("Note ID").inputValue();
    await page.getByRole("button", { name: "Open note" }).click();
    await expect(front).toHaveValue("Upstream editor note");
    await expect(back).toHaveValue("Original answer");
    await expect(tags).toHaveValue("draft svelte");
    await back.fill("Updated answer");
    await tags.fill("svelte updated");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved.")).toBeVisible();
    await page.reload();
    await expect(back).toHaveValue("Updated answer");
    await expect(tags).toHaveValue("svelte updated");
    if (directory) await page.screenshot({ path: join(directory, "edit-note.png"), fullPage: true });
});
