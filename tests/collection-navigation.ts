import type { Page } from "@playwright/test";

export async function clickCollectionCommand(page: Page, id: string): Promise<void> {
    const direct = page.locator(`#${id}`);
    if (await direct.isVisible()) {
        await direct.click();
        return;
    }

    const bottomCommand = page.locator(`#home-commands [data-command="${id}"]`);
    if (await bottomCommand.isVisible()) {
        await bottomCommand.click();
        return;
    }

    const command = page.locator(`#deck-window-header [data-command="${id}"]`);
    const menu = page.locator("#home-menus details").filter({ has: page.locator(`[data-command="${id}"]`) });
    if (await menu.count() && !await command.isVisible()) await menu.locator(":scope > summary").click();
    await command.click();
}

export async function openCollectionRoute(page: Page, href: string): Promise<void> {
    const header = page.locator("#deck-window-header");
    const shortcut = header.locator(`#home-nav a[href="${href}"]`);
    if (await shortcut.isVisible()) {
        await shortcut.click();
        return;
    }

    const link = header.locator(`#home-menus a[href="${href}"]`);
    const menu = header.locator("#home-menus details").filter({ has: page.locator(`a[href="${href}"]`) });
    if (!await link.isVisible()) await menu.locator(":scope > summary").click();
    await link.click();
}

export async function openReviewMenu(page: Page): Promise<void> {
    const menu = page.locator("#review-more");
    if (await menu.getAttribute("open") === null) await menu.locator(":scope > summary").click();
}

export async function selectCollectionTheme(page: Page, value: string): Promise<void> {
    const theme = page.locator("#theme");
    const view = page.locator("#home-menus details").filter({ has: page.locator("#theme") });
    if (!await theme.isVisible()) await view.locator(":scope > summary").click();
    await theme.selectOption(value);
    await view.locator(":scope > summary").press("Escape");
}

export async function setQuickImportScheduling(page: Page, include: boolean): Promise<void> {
    await page.locator("#import-scheduling").evaluate((input: HTMLInputElement, checked) => {
        input.checked = checked;
        input.dispatchEvent(new Event("change", { bubbles: true }));
    }, include);
}
