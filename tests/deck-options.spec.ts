import { openCollectionRoute } from "./collection-navigation";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { BackendInit } from "../.build/generated/anki/backend_pb";
import { OpenCollectionRequest } from "../.build/generated/anki/collection_pb";
import { ImportAnkiPackageRequest } from "../.build/generated/anki/import_export_pb";

async function seedReviewHistory(page: Page) {
    const routes = JSON.parse(await readFile(new URL("../.build/generated/rpc.json", import.meta.url), "utf8"));
    const fixture = await readFile(new URL("./fsrs-history.apkg", import.meta.url));
    await page.route("**/anki/seed-history", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.route("**/anki/seed-history.js", (route) => route.fulfill({
        contentType: "text/javascript",
        body: `
import loadCore from "./core.mjs";

self.onmessage = async ({ data }) => {
    try {
        const core = await loadCore();
        core.FS.mkdir(data.root);
        core.FS.mount(core.IDBFS, {}, data.root);
        core.FS.writeFile("/history.apkg", data.fixture);
        for (const { bytes, route } of data.calls) {
            core.HEAPU8.set(bytes, core._core_input(bytes.length));
            const status = route ? core._core_call(...route) : core._core_init();
            if (status) throw new Error("WASM seed failed for " + route);
        }
        core.FS.syncfs(false, (error) => self.postMessage(error ? String(error) : null));
    } catch (error) {
        self.postMessage(String(error));
    }
};
`,
    }));
    await page.goto("./seed-history");
    const root = "/anki-" + encodeURIComponent(new URL(".", page.url()).pathname);
    const calls = [
        { bytes: new BackendInit({ preferredLangs: ["en-US"] }).toBinary() },
        { bytes: new OpenCollectionRequest({
            collectionPath: root + "/collection.anki2",
            mediaFolderPath: root + "/collection.media",
            mediaDbPath: root + "/collection.media.db",
        }).toBinary(), route: routes.openCollection },
        { bytes: new ImportAnkiPackageRequest({
            packagePath: "/history.apkg",
            options: { withScheduling: true },
        }).toBinary(), route: routes.importAnkiPackage },
    ];
    await page.evaluate((data) => new Promise<void>((resolve, reject) => {
        const worker = new Worker("./seed-history.js", { type: "module" });
        worker.onmessage = ({ data: error }) => {
            worker.terminate();
            if (error) reject(new Error(error));
            else resolve();
        };
        worker.onerror = reject;
        worker.postMessage(data);
    }), { root, fixture: Uint8Array.from(fixture), calls });
}

function setting(root: Page | Locator, title: string, input: string): Locator {
    const page = "page" in root ? root.page() : root;
    return root.locator(".row:visible")
        .filter({ has: page.getByText(title, { exact: true }) })
        .filter({ has: page.locator(input) }).last().locator(input);
}

async function saveOptions(page: Page) {
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("#screen-status")).toHaveText("Deck options saved.", { timeout: 30_000 });
}

async function screenshot(locator: Page | Locator, name: string) {
    if (process.env.ANKI_DECK_OPTIONS_SCREENSHOTS) {
        await locator.screenshot({ path: join(process.env.ANKI_DECK_OPTIONS_SCREENSHOTS, name) });
    }
}

async function openDeckOptions(page: Page): Promise<void> {
    const overview = page.locator('#study-section[data-page="overview"] #deck-options');
    if (await overview.isVisible()) {
        await overview.click();
        return;
    }
    await page.locator(".deck-row").filter({ has: page.getByRole("button", { name: "Default", exact: true }) })
        .getByRole("button", { name: "Deck actions", exact: true }).click();
    await page.getByRole("dialog").getByRole("link", { name: "Deck options", exact: true }).click();
}

test("saves preset limits, steps, leech and bury options and confirms before discarding edits", async ({ page }) => {
    await page.goto("./");
    await openDeckOptions(page);
    await expect(page).toHaveURL(/#deck-options\/1$/);

    const newLimit = setting(page, "New cards/day", 'input[type="number"]');
    const reviewLimit = setting(page, "Maximum reviews/day", 'input[type="number"]');
    const steps = setting(page, "Learning steps", 'input[type="text"]');
    const leech = setting(page, "Leech threshold", 'input[type="number"]');
    const bury = page.getByRole("checkbox", { name: "Bury new siblings" });
    await newLimit.fill("13");
    await reviewLimit.fill("145");
    await steps.fill("2m 12m");
    await leech.fill("5");
    await bury.check();
    await saveOptions(page);
    await page.reload();
    await expect(newLimit).toHaveValue("13");
    await expect(reviewLimit).toHaveValue("145");
    await expect(steps).toHaveValue("2m 12m");
    await expect(leech).toHaveValue("5");
    await expect(bury).toBeChecked();
    await screenshot(page, "deck-options.png");

    await newLimit.fill("22");
    page.once("dialog", (dialog) => dialog.dismiss());
    await openCollectionRoute(page, "#study");
    await expect(page).toHaveURL(/#deck-options\/1$/);
    await expect(newLimit).toHaveValue("22");
    page.once("dialog", (dialog) => dialog.accept());
    await openCollectionRoute(page, "#study");
    await expect(page).toHaveURL(/#study$/);
    await openDeckOptions(page);
    await expect(newLimit).toHaveValue("13");
});

test("prompts before reloading with an uncommitted learning step edit", async ({ page }) => {
    await page.goto("./");
    await openDeckOptions(page);
    const steps = setting(page, "Learning steps", 'input[type="text"]');
    const original = await steps.inputValue();
    await steps.fill("2m 12m");
    await expect(steps).toBeFocused();

    const prompt = page.waitForEvent("dialog").then(async (dialog) => {
        expect(dialog.type()).toBe("beforeunload");
        await dialog.dismiss();
    });
    await page.evaluate(() => setTimeout(() => location.reload(), 0));
    await prompt;
    await expect(steps).toHaveValue("2m 12m");
    expect(original).not.toBe("2m 12m");
});

test("unlocks the study screen when using Back with a deck-options modal open", async ({ page }) => {
    await page.goto("./");
    for (const open of [
        () => page.locator(".setting-title").filter({ hasText: /^Learning steps$/ }).click(),
        async () => {
            await page.locator("button.chevron").click();
            await page.getByText("Add Preset", { exact: true }).click();
        },
    ]) {
        await openDeckOptions(page);
        await open();
        await expect(page.locator(".modal-backdrop")).toBeVisible();
        await page.evaluate(() => history.back());
        await expect(page.locator(".modal-backdrop")).toHaveCount(0);
        await expect(page.locator("body")).not.toHaveClass(/modal-open/);
        await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
        await expect(page.getByRole("button", { name: "Default", exact: true })).toBeVisible();
    }
    await openDeckOptions(page);
    await expect(page).toHaveURL(/#deck-options\/1$/);
});

test("focuses the study and editor screens when leaving deck options", async ({ page }) => {
    await page.goto("./");
    const skip = page.getByRole("link", { name: "Skip to study card" });
    const learningSteps = page.locator(".setting-title").filter({ hasText: /^Learning steps$/ });
    await openDeckOptions(page);
    await expect(learningSteps).toBeVisible();
    await skip.focus();
    await skip.press("Enter");
    await expect(page.locator("#study-section")).toBeFocused();

    await openDeckOptions(page);
    await expect(learningSteps).toBeVisible();
    await page.getByRole("link", { name: "Add", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Front", exact: true })).toBeFocused();
});

test("enables FSRS, optimizes, evaluates, and simulates from deck options", async ({ page }) => {
    await seedReviewHistory(page);
    await page.goto("./");
    await page.getByRole("button", { name: "Sample · Geography" }).click();
    await page.locator('#study-section[data-page="overview"] #deck-options').click();
    await page.getByRole("checkbox", { name: /^FSRS/ }).check();
    const retention = setting(page, "Desired retention", 'input[type="number"]');
    await retention.fill("92");
    const params = page.getByText("FSRS parameters", { exact: true }).locator("..").locator("textarea");
    const defaults = (await params.getAttribute("placeholder"))!.split(", ");
    const initial = defaults.map((value, index) => index < 4 ? "0.0100" : value).join(", ");
    await params.fill(initial);
    await params.blur();
    // The optimizer schedules this alert after updating the parameters. Let it
    // finish before interacting with Save so it cannot interrupt that write.
    await page.getByRole("checkbox", { name: /check health when optimizing/i }).check();
    const healthCheck = page.waitForEvent("dialog", { timeout: 40_000 }).then(async (dialog) => {
        const message = dialog.message();
        await dialog.accept();
        return message;
    });
    await page.getByRole("button", { name: "Optimize Current Preset", exact: true }).click();
    await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    expect(await healthCheck).toMatch(/Health Check/i);
    await expect(params).not.toHaveValue(initial, { timeout: 30_000 });
    await expect(params).not.toHaveValue(defaults.join(", "));
    const optimized = await params.inputValue();
    expect(optimized.split(", ")).toHaveLength(21);
    await saveOptions(page);
    await page.reload();
    await expect(page.getByRole("checkbox", { name: /^FSRS/ })).toBeChecked();
    await expect(retention).toHaveValue("92");
    await expect(params).toHaveValue(optimized);
    await screenshot(page.locator(".container").filter({ has: page.getByRole("button", { name: "Evaluate", exact: true }) }).last(), "fsrs-optimized.png");

    const evaluation = page.waitForEvent("dialog").then(async (dialog) => {
        const message = dialog.message();
        await dialog.accept();
        return message;
    });
    await page.getByRole("button", { name: "Evaluate", exact: true }).click();
    const message = await evaluation;
    expect(message).toMatch(/Log loss: \d+\.\d+, RMSE\(bins\): \d+\.\d+%/);

    await page.getByRole("button", { name: "FSRS Simulator (Experimental)", exact: true }).click();
    const simulator = page.getByRole("dialog", { name: "FSRS Simulator (Experimental)" });
    await expect(simulator).toBeVisible();
    await setting(simulator, "Days to simulate", 'input[type="number"]').fill("30");
    await setting(simulator, "Additional new cards to simulate", 'input[type="number"]').fill("60");
    await simulator.getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(simulator.locator("svg .lines path")).toHaveAttribute("d", /^M.+L/);
    await expect(simulator.locator("svg .no-data")).toHaveAttribute("opacity", "0");
    await screenshot(simulator.locator(".modal-dialog"), "fsrs-simulator.png");
});
