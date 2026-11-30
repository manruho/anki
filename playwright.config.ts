import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "./tests",
    timeout: 60_000,
    reporter: "list",
    use: {
        baseURL: "http://127.0.0.1:4173/anki/",
        launchOptions: {
            executablePath: process.env.ANKI_CHROME_PATH,
            // Chromium 145's separate GPU process intermittently crashes during
            // sandbox startup on headless Linux runners (SEGV_MAPERR 0x1b0).
            args: ["--in-process-gpu"],
        },
        trace: "retain-on-failure",
    },
    webServer: {
        command: "mkdir -p .build/test-site && ln -sfn ../../dist .build/test-site/anki && python3 -m http.server 4173 --bind 127.0.0.1 --directory .build/test-site",
        url: "http://127.0.0.1:4173/anki/",
    },
});
