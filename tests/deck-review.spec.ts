import { clickCollectionCommand, openCollectionRoute, openReviewMenu, selectCollectionTheme } from "./collection-navigation";
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./deck-review.apkg", import.meta.url));
const sample = fileURLToPath(new URL("../fixtures/sample.apkg", import.meta.url));

async function importDecks(page: Page, file = fixture): Promise<void> {
    await page.goto("./");
    await expect(page.locator("#import")).toBeEnabled({ timeout: 30_000 });
    await page.locator("#package").setInputFiles(file);
    await expect(page.getByText(/Imported (deck-review|sample)\.apkg/)).toBeVisible();
    if (file === fixture) await page.getByRole("button", { name: "Expand Languages" }).click();
}

test("shows a capped hierarchy and persists deck management", async ({ page }, testInfo) => {
    await importDecks(page);
    const sidebar = page.getByRole("list", { name: "Deck tree" });
    const collapse = sidebar.getByRole("button", { name: "Collapse Languages" });
    const row = (name: string) => sidebar.locator(".deck-row").filter({ has: page.getByRole("button", { name, exact: true }) });
    await expect(row("Languages").locator(".new")).toHaveText("20");
    await expect(row("Spanish").locator(".new")).toHaveText("20");
    await expect(row("Japanese").locator(".new")).toHaveText("2");
    await page.screenshot({ path: testInfo.outputPath("deck-home.png") });
    const languages = sidebar.getByRole("button", { name: "Languages", exact: true });
    const japanese = sidebar.getByRole("button", { name: "Japanese", exact: true });
    await languages.focus();
    await languages.press("ArrowDown");
    await expect(japanese).toBeFocused();
    await japanese.press("ArrowUp");
    await expect(languages).toBeFocused();

    await collapse.click();
    await expect(sidebar.getByRole("button", { name: "Japanese" })).toHaveCount(0);
    await page.reload();
    await sidebar.getByRole("button", { name: "Expand Languages" }).click();
    await expect(sidebar.getByRole("button", { name: "Japanese" })).toBeVisible();

    await selectCollectionTheme(page, "dark");
    await clickCollectionCommand(page, "new-deck");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Deck name")).toHaveCSS("color", "rgb(227, 234, 251)");
    await expect(dialog.getByLabel("Deck name")).toHaveCSS("background-color", "rgb(28, 38, 57)");
    await dialog.getByLabel("Deck name").fill("Languages::Study project");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await selectCollectionTheme(page, "system");
    await sidebar.getByRole("button", { name: "Study project" }).click();
    await page.getByRole("button", { name: "Rename deck" }).click();
    await dialog.getByLabel("Deck name").fill("Languages::Travel");
    await dialog.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Languages::Travel" })).toBeVisible();
    await page.getByRole("button", { name: "Move deck" }).click();
    await dialog.getByLabel("Parent deck").selectOption({ label: "Top level" });
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Travel", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Delete deck" }).click();
    await dialog.getByRole("button", { name: "Delete deck" }).click();
    await expect(sidebar.getByRole("button", { name: "Travel" })).toHaveCount(0);
    await clickCollectionCommand(page, "undo");
    await expect(sidebar.getByRole("button", { name: "Travel" })).toBeVisible();
});

test("builds, empties and rebuilds a filtered deck and extends a daily limit with custom study", async ({ page }) => {
    await importDecks(page);
    const spanish = page.getByRole("button", { name: "Spanish", exact: true });
    await spanish.click();
    const dialog = page.getByRole("dialog");
    await page.getByRole("button", { name: "Custom study" }).click();
    await expect(dialog.getByText(/available in this deck/)).toBeVisible();
    await dialog.getByLabel("Additional cards").fill("5");
    await dialog.getByRole("button", { name: "Start custom study" }).click();
    await expect(page.locator("#new-count")).toHaveText("25");

    await clickCollectionCommand(page, "new-filtered");
    await dialog.getByLabel("Deck name").fill("Capital drills");
    await dialog.getByRole("group", { name: "Search", exact: true }).getByLabel("Search query").fill("tag:capitals");
    await dialog.getByRole("button", { name: "Build deck" }).click();
    await expect(page.getByRole("heading", { name: "Capital drills" })).toBeVisible();
    await expect(page.locator("#new-count")).toHaveText("2");
    await page.getByRole("button", { name: "Empty", exact: true }).click();
    await expect(page.locator("#new-count")).toHaveText("0");
    await page.getByRole("button", { name: "Rebuild", exact: true }).click();
    await expect(page.locator("#new-count")).toHaveText("2");
    await page.getByRole("button", { name: "Delete deck" }).click();
    await dialog.getByRole("button", { name: "Delete deck" }).click();
    await page.getByRole("button", { name: "Japanese", exact: true }).click();
    await expect(page.locator("#new-count")).toHaveText("2");
});

test("opens an overview before reviewing, shows intervals, and undoes a keyboard rating", async ({ page }, testInfo) => {
    await importDecks(page, sample);
    const frame = page.frameLocator('iframe[title="Study card"]');
    await page.getByRole("button", { name: "Sample · Geography", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Ready to study" })).toBeVisible();
    await expect(frame.getByText("What is the capital of Japan?")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("deck-overview.png") });
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(frame.getByText("What is the capital of Japan?")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("reviewer-question.png") });
    await page.keyboard.press("Space");
    await expect(frame.getByText("Tokyo")).toBeVisible();
    await expect(page.locator("#ratings small")).toHaveCount(4);
    for (const interval of await page.locator("#ratings small").all()) await expect(interval).not.toHaveText("");
    await page.screenshot({ path: testInfo.outputPath("reviewer-answer.png") });
    await page.keyboard.press("4");
    await expect(page.getByText("Congratulations! You’ve finished for now.")).toBeVisible();
    for (const count of ["new", "learn", "review"]) {
        await expect(page.locator(`#${count}-count`)).toHaveText("0");
    }
    await page.screenshot({ path: testInfo.outputPath("congrats.png") });
    await page.keyboard.press("Control+z");
    await expect(frame.getByText("What is the capital of Japan?")).toBeVisible();
    await expect(frame.getByText("Tokyo")).toHaveCount(0);
});

test("keeps light card templates readable in dark mode on both sides", async ({ page }) => {
    await importDecks(page, sample);
    await selectCollectionTheme(page, "dark");
    await page.getByRole("button", { name: "Sample · Geography", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const frame = page.frameLocator('iframe[title="Study card"]');
    const surface = page.locator("#card-content");
    await expect(frame.getByText("What is the capital of Japan?")).toBeVisible();
    await expect(surface).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await page.keyboard.press("Space");
    await expect(frame.getByText("Tokyo")).toBeVisible();
    await expect(surface).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("renders markup-like characters as text in an exact typed answer", async ({ page }) => {
    await importDecks(page);
    await selectCollectionTheme(page, "dark");
    await page.getByRole("button", { name: "Typed punctuation", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const frame = page.frameLocator('iframe[title="Study card"]');
    await expect(frame.getByText("Type the example markup.")).toBeVisible();
    const answer = "<b>Markup</b> & text";
    const input = page.getByRole("textbox", { name: "Type your answer" });
    await expect(input).toHaveCSS("color", "rgb(227, 234, 251)");
    await expect(input).toHaveCSS("background-color", "rgb(28, 38, 57)");
    await input.fill(answer);
    await input.press("Enter");
    await expect(frame.locator("#typeans .typeGood")).toHaveText(answer);
    await expect(frame.locator("#typeans b, #typearrow")).toHaveCount(0);
});

test("restores a typed draft when going Back from Edit note after starting from the logo", async ({ page }) => {
    await importDecks(page);
    await page.getByRole("button", { name: "Typed punctuation", exact: true }).click();
    await openCollectionRoute(page, "#deck-home");
    await expect(page).toHaveURL(/#deck-home$/);
    await expect(page.getByRole("heading", { name: "Your collection" })).toBeVisible();
    await page.getByRole("button", { name: "Typed punctuation", exact: true }).click();
    await expect(page).toHaveURL(/#overview\/\d+$/);
    await page.getByRole("button", { name: "Study now" }).click();
    await expect(page).toHaveURL(/#review\/\d+$/);
    const reviewUrl = page.url();
    const input = page.getByRole("textbox", { name: "Type your answer" });
    await input.fill("My unfinished answer");
    await page.getByRole("link", { name: "Edit note" }).click();
    await expect(page.getByRole("heading", { name: "Edit note" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(reviewUrl);
    await expect(input).toHaveValue("My unfinished answer");
    await expect(page.getByRole("button", { name: "Show answer" })).toBeVisible();
});

test("restores the previous review deck on Back and falls back home for a missing deck", async ({ page }) => {
    await importDecks(page);
    await page.getByRole("button", { name: "Typed punctuation", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const frame = page.frameLocator('iframe[title="Study card"]');
    await expect(frame.getByText("Type the example markup.")).toBeVisible();
    const reviewUrl = page.url();
    await openCollectionRoute(page, "#deck-home");
    await expect(page).toHaveURL(/#deck-home$/);
    await page.getByRole("button", { name: "Typed LaTeX", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Typed LaTeX" })).toBeVisible();
    await expect(page).toHaveURL(/#overview\/\d+$/);

    await page.goBack();
    await expect(page).toHaveURL(reviewUrl);
    await expect(frame.getByText("Type the example markup.")).toBeVisible();
    await expect(frame.getByText("Type the example LaTeX.")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Typed punctuation" })).toBeVisible();
    await expect(page.locator("#new-count")).toHaveText("2");

    await page.reload();
    await expect(page).toHaveURL(reviewUrl);
    await expect(frame.getByText("Type the example markup.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Typed punctuation" })).toBeVisible();
    await expect(page.locator("#new-count")).toHaveText("2");

    await page.goto("./#review/999999999999");
    await expect(page).toHaveURL(/#deck-home$/);
    await expect(page.getByRole("heading", { name: "Your collection" })).toBeVisible();
});

test("renders the typed LaTeX source literally while rendering card math", async ({ page }) => {
    await importDecks(page);
    await page.getByRole("button", { name: "Typed LaTeX", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const frame = page.frameLocator('iframe[title="Study card"]');
    await expect(frame.getByText("Type the example LaTeX.")).toBeVisible();
    const input = page.getByRole("textbox", { name: "Type your answer" });
    const answer = "[latex]\\frac{1}{2}[/latex]";
    await input.fill(answer);
    await input.press("Enter");
    await expect(frame.locator("#typeans .typeGood")).toHaveText(answer);
    await expect(frame.locator("#typeans img, #typeans math")).toHaveCount(0);
    await expect(frame.locator("#qa math")).toBeVisible();
});

test("compares typed answers, reveals native hints, replays media and supports reviewer card actions", async ({ page }, testInfo) => {
    await importDecks(page);
    await page.getByRole("button", { name: "Japanese", exact: true }).click();
    await page.getByRole("button", { name: "Study now" }).click();
    const frame = page.frameLocator('iframe[title="Study card"]');
    await expect(frame.getByText("What is the capital of Japan?")).toBeVisible();
    await expect(page.locator("#card-content")).toHaveAttribute("sandbox", "allow-same-origin");
    await expect(frame.locator("script, [onclick]")).toHaveCount(0);
    const hint = frame.locator("details.hint");
    await expect(hint).toHaveJSProperty("open", false);
    const audioDetails = frame.locator("details").filter({ hasText: "Question audio" });
    await expect(audioDetails).toHaveJSProperty("open", false);
    const audio = audioDetails.locator("summary audio");
    const hintAudio = hint.locator("audio");
    await page.evaluate(() => {
        const { contentDocument } = document.querySelector<HTMLIFrameElement>("#card-content")!;
        const questionAudio = contentDocument!.querySelector<HTMLAudioElement>("details > summary audio")!;
        const hiddenAudio = contentDocument!.querySelector<HTMLAudioElement>("details.hint audio")!;
        const play = hiddenAudio.play.bind(hiddenAudio);
        hiddenAudio.play = () => {
            hiddenAudio.dataset.replayed = "true";
            return play();
        };
        questionAudio.addEventListener("ended", () => {
            setTimeout(() => { questionAudio.dataset.playlistAdvanced = "true"; }, 0);
        }, { once: true });
    });
    await openReviewMenu(page);
    const replay = page.getByRole("button", { name: "Replay audio" });
    await expect(replay).toBeVisible();
    await replay.click();
    await expect.poll(() => audio.evaluate((node) => (node as HTMLAudioElement).currentTime)).toBeGreaterThan(0);
    await expect(audio).toHaveAttribute("data-playlist-advanced", "true");
    await expect(hintAudio).not.toHaveAttribute("data-replayed");

    await frame.getByText("Hint", { exact: true }).click();
    await expect(hint).toHaveJSProperty("open", true);
    await expect(hint).toContainText("It begins with T.");
    await page.keyboard.press("r");
    await expect.poll(() => hintAudio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(0);

    const input = page.getByRole("textbox", { name: "Type your answer" });
    await input.fill("Tokio");
    await input.press("Enter");
    await expect(frame.locator("#typeans .typeBad")).toHaveText("i");
    await expect(frame.locator("#typeans .typeMissed")).toHaveText("y");
    await page.screenshot({ path: testInfo.outputPath("typed-answer.png") });
    await openReviewMenu(page);
    await page.keyboard.press("Control+2");
    await expect(page.getByRole("combobox", { name: "Flag" })).toHaveValue("2");
    await page.keyboard.press("Control+2");
    await expect(page.getByRole("combobox", { name: "Flag" })).toHaveValue("0");

    await page.keyboard.press("-");
    await expect(page.getByText("Card buried", { exact: true })).toBeVisible();
    await expect(page.locator("#review-more")).toHaveJSProperty("open", false);
    await expect(frame.getByText("Reverse: Tokyo")).toBeVisible();
    await page.keyboard.press("z");
    await expect(input).toBeVisible();
    await page.locator("#deck-title").focus();
    await page.keyboard.press("=");
    await expect(page.getByText("Note buried", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
    await page.getByRole("button", { name: "Unbury cards" }).click();
    await expect(input).toBeVisible();
    await page.locator("#deck-title").focus();
    await page.keyboard.press("@");
    await expect(page.getByText("Card suspended", { exact: true })).toBeVisible();
    await expect(frame.getByText("Reverse: Tokyo")).toBeVisible();
    await page.keyboard.press("!");
    await expect(page.getByText("Note suspended", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No cards due" })).toBeVisible();
});
