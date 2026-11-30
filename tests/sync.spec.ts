import { expect, test } from "@playwright/test";

test("opens cloud sync setup guidance without affecting local study", async ({ page }) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled({ timeout: 30_000 });

    await page.getByRole("button", { name: "Cloud sync" }).click();
    const dialog = page.getByRole("dialog", { name: "Cloud sync" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Firebase sync is not configured|Sign in with Google/);
    await page.getByRole("button", { name: "Close cloud sync" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Import .apkg" })).toBeEnabled();
    expect(errors).toEqual([]);
});
