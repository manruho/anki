import { openCollectionRoute, selectCollectionTheme } from "./collection-navigation";
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SetConfigJsonRequest } from "../.build/generated/anki/config_pb";

const fixture = fileURLToPath(new URL("../fixtures/statistics.py", import.meta.url));

test.use({ locale: "en-US", timezoneId: "UTC", viewport: { width: 1440, height: 1000 } });

async function enableFsrs(page: Page): Promise<void> {
    await page.route("**/anki/stats-fixture", (route) => route.fulfill({ contentType: "text/html", body: "" }));
    await page.goto("./stats-fixture");
    const config = new SetConfigJsonRequest({ key: "fsrs", valueJson: new TextEncoder().encode("true") });
    await page.evaluate(async (bytes) => {
        const worker = new Worker("./core-worker.js", { type: "module" });
        let id = 0;
        const call = (message: object) => new Promise<void>((resolve, reject) => {
            worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve();
            worker.onerror = (error) => reject(new Error(error.message));
            worker.postMessage({ ...message, id: ++id });
        });
        try {
            await call({ action: "init", languages: ["en-US"] });
            await call({ action: "rpc", method: "setConfigJson", bytes: Uint8Array.from(bytes), persist: true });
        } finally {
            worker.terminate();
        }
    }, Array.from(config.toBinary()));
}

function graph(page: Page, title: string) {
    return page.locator(".graphs-container .container").filter({
        has: page.getByRole("heading", { name: title, exact: true }),
    });
}

test("shows real review history, scope changes, and newly saved reviews in Statistics", async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await enableFsrs(page);
    await page.goto("./");
    await selectCollectionTheme(page, "light");
    await expect(page.locator("#import")).toBeEnabled();
    await page.getByRole("checkbox", { name: "Keep scheduling and review history" }).check();
    await page.locator('input[type="file"]').setInputFiles({
        name: "statistics.apkg",
        mimeType: "application/octet-stream",
        buffer: execFileSync("python3", [fixture]),
    });
    await expect(page.getByText("Imported statistics.apkg")).toBeVisible();
    await page.getByRole("button", { name: "Statistics Alpha" }).click();

    const nav = page.getByRole("navigation", { name: "Main actions" });
    const stats = nav.getByRole("link", { name: "Stats", exact: true });
    await stats.click();
    await expect(stats).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("radio", { name: "deck", exact: true })).toBeChecked();
    await expect(page.getByRole("radio", { name: "last 12 months", exact: true })).toBeChecked();
    const total = graph(page, "Card Counts").getByRole("row", { name: /Total/ }).getByRole("cell").nth(1);
    await expect(total).toHaveText("3");

    for (const title of ["Today", "Calendar", "Reviews", "Review Intervals", "Retention", "Hourly Breakdown", "Answer Buttons", "Added"]) {
        await expect(graph(page, title)).toBeVisible();
    }
    for (const title of ["Future Due", "Card Stability", "Card Difficulty", "Card Retrievability"]) {
        const bars = graph(page, title).locator("svg g.bars rect");
        await expect.poll(() => bars.evaluateAll((nodes) =>
            nodes.some((node) => Number(node.getAttribute("height")) > 0)
        ), { message: `${title} has plotted data` }).toBe(true);
    }
    const today = graph(page, "Today");
    await expect(today.getByText("No cards have been studied today.")).toBeVisible();
    const calendar = graph(page, "Calendar");
    const activeDays = calendar.locator("svg .days rect.graph-element-clickable");
    const emptyDay = calendar.locator("svg .days rect:not(.graph-element-clickable)").first();
    const expectCalendar = async (count: number) => {
        await expect(activeDays).toHaveCount(count);
        const emptyColor = await emptyDay.getAttribute("fill");
        await expect(activeDays.first()).not.toHaveAttribute("fill", emptyColor!);
    };
    const previousYear = calendar.getByRole("button", { name: "◄" });
    await previousYear.click();
    await expect(previousYear).toBeDisabled();
    await page.getByRole("radio", { name: "all history", exact: true }).check();
    await previousYear.click();
    await expectCalendar(2);
    await page.screenshot({ path: testInfo.outputPath("statistics-deck.png"), fullPage: true });

    await page.getByRole("radio", { name: "collection", exact: true }).check();
    await expect(total).toHaveText("6");
    await expectCalendar(5);
    await page.screenshot({ path: testInfo.outputPath("statistics-collection.png"), fullPage: true });

    const search = page.getByPlaceholder("Search", { exact: true });
    await search.fill("tag:beta");
    await search.press("Tab");
    await expect(total).toHaveText("3");
    await expect(graph(page, "Card Counts").getByRole("row", { name: /Mature/ }).getByRole("cell").nth(1)).toHaveText("3");
    await page.getByRole("radio", { name: "deck", exact: true }).check();
    const matureRow = graph(page, "Card Counts").getByRole("row", { name: /Mature/ });
    await expect(matureRow.getByRole("cell").nth(1)).toHaveText("1");
    await matureRow.getByRole("button", { name: "Mature" }).click();
    const match = page.getByRole("dialog", { name: "Matching cards" }).getByRole("link", { name: /^Card \d+$/ });
    await expect(match).toHaveCount(1);
    await match.click();
    await expect(page.getByRole("heading", { name: "Card Info", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Statistics Alpha", exact: true })).toBeVisible();
    const reviewHistory = page.locator(".revlog-table");
    await expect(reviewHistory.locator(".column-content").first().locator("> div")).toHaveCount(4);
    await expect(reviewHistory.getByText("Relearn", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("card-info-history.png"), fullPage: true });

    await openCollectionRoute(page, "#study");
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(page.frameLocator('iframe[title="Study card"]').getByText("Alpha new card")).toBeVisible();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("Answer saved · Easy")).toBeVisible();
    await stats.click();
    await expect.poll(() => today.locator(".legend").evaluate((element) =>
        element.textContent?.replace(/[\u2066-\u2069]/g, "").replace(/\s+/g, " ")
    )).toMatch(/Studied 1 card\b.* today.*Learn: 1, Review: 0/);
    expect(errors).toEqual([]);
});

test("explains why re-importing an existing deck does not add its review history", async ({ page }) => {
    await page.goto("./");
    const upload = page.locator('input[type="file"]');
    const contents = {
        name: "statistics.apkg",
        mimeType: "application/octet-stream",
        buffer: execFileSync("python3", [fixture]),
    };
    await expect(page.locator("#import")).toBeEnabled();
    await page.getByRole("checkbox", { name: "Keep scheduling and review history" }).uncheck();
    await upload.setInputFiles(contents);
    await expect(page.getByText("Imported statistics.apkg")).toBeVisible();

    await page.getByRole("checkbox", { name: "Keep scheduling and review history" }).check();
    await upload.setInputFiles(contents);
    await expect(page.getByText("Imported statistics.apkg")).toBeVisible();
    const importNotice = await page.locator("#notice").textContent();
    await page.getByRole("button", { name: "Statistics Alpha" }).click();
    await page.getByRole("link", { name: "Stats", exact: true }).click();
    const newCards = graph(page, "Card Counts").getByRole("row", { name: /New/ });
    await expect(newCards.getByRole("cell").nth(1)).toHaveText("3");
    await expect(graph(page, "Calendar").locator(".days rect.graph-element-clickable")).toHaveCount(0);
    expect(importNotice).toContain("6 notes already existed. Existing cards kept their scheduling and review history.");
});
