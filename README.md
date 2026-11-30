# Anki Study Room

A browser port using [Anki’s Rust core and Svelte UI](https://github.com/ankitects/anki/tree/25.09.4), not a reimplementation of its scheduler. Import APKG files, manage a hierarchy of decks, use filtered decks and custom study, review with Anki’s scheduling and answer intervals, and open Anki’s Statistics and Card Info screens. There is no login or server yet. See the [roadmap](docs/ROADMAP.md) for remaining features.

## Use it

Download the sample deck from the site, select **Import .apkg**, and choose that file (or an Anki deck of your own). Select the deck to see its overview and due counts, then select **Study now**. Press **Space** or **Enter** to reveal the answer, and **1–4** to rate from Again to Easy. The reviewer also shows shortcuts for undo, replay, burying, suspending, and flagging. The app saves changes to IndexedDB before reporting success.

Use **Statistics** to view the active deck or collection and **Card Info** beneath a study card to see its review history. Selecting a linked category in a chart opens matching cards in a browser dialog. The **Theme** control can follow the system or override it; upstream screens use Anki’s Fluent translations for the browser’s preferred languages and right-to-left layout where applicable. The legacy study text remains English.

Use **Browse** to search with Anki’s search syntax, filter by deck, tag, note type, flag, or card state, and inspect cards or notes. Use the row checkboxes or Shift with the arrow keys to select multiple results. **Actions** changes the selection’s decks, flags, tags or scheduling, replaces field text, or deletes notes. **Tools** finds duplicates and empty cards and runs the core’s database and media checks. The media check reports unused and missing files without offering to delete them; the Anki core may normalize media filenames and references as part of the check. Note editing is not available from **Browse**. Card previews do not run template scripts.

Use a current browser with WebAssembly, module workers, Web Locks, Service Workers and IndexedDB over HTTPS or localhost. One tab at a time can open a collection. Collections are specific to the site’s origin and path. The app ships a web app manifest and versioned service worker so you can install it and study offline once cached. Open **Offline & storage** to request persistent storage (to help guard against browser disk eviction), inspect quota usage, check for updates, or roll back to the previous cached app version without touching your decks. Use `Space`/`Enter` to reveal or rate **Good**, `1`–`4` to rate, and `?` for the keyboard shortcuts dialog. Keep a separate copy of important decks: clearing site data or using private browsing can still delete them, and there is not yet an export UI or cloud backup.

## Build and serve

Requirements: Bash, Git, curl, patch, tar, SHA-256 tooling, Node 22+, Python 3 for local serving, protoc 3.12+, Rustup, and [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) 4.0.10.

```sh
rustup toolchain install 1.89.0 --profile minimal --target wasm32-unknown-emscripten
cargo install --locked cargo-about --version 0.8.2
# In the emsdk directory: ./emsdk install 4.0.10 && ./emsdk activate 4.0.10
source /path/to/emsdk/emsdk_env.sh
npm ci
npm run build
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open <http://localhost:8000>. The production site in `dist/` is static, with relative asset URLs. Serve WebAssembly as `application/wasm`. For GitHub Pages, set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**. Pushes to `main` build, test, and deploy; pull requests build and test without deploying.

```sh
npx playwright install chromium
npm test
# Or use your installed Chrome:
ANKI_CHROME_PATH=/path/to/chrome npm test
```

The tests serve the production build under `/anki/`, exercise the upstream screens and the card browser, import the real fixture in `fixtures/`, reveal and rate its card, reload and check the saved collection, and guard against a second tab opening a concurrent writer.

## Architecture

- `scripts/build.sh` fetches pinned Anki and Fluent translations into `.build/`, applies the [browser patches](patches/), and compiles Rust with bundled SQLite and zstd. Emscripten supplies the C runtime and filesystem. The browser build does not require cross-origin isolation.
- `core/` is a C-ABI adapter to `Backend::run_service_method`. It uses Emscripten’s JS bindings instead of wasm-bindgen, which does not target Emscripten. Typed protobuf clients and RPC IDs come from upstream descriptors. `web/post.ts` replaces desktop IPC with the worker transport for both the study screen and upstream Svelte screens.
- `web/shell.ts` defines hash routes (so deep links work on static Pages), initializes Fluent, and adapts navigation, theme, focus, and desktop bridge callbacks. Vite compiles the pinned upstream `ts/` components and styles; `web/UpstreamScreen.svelte` supplies their shared Svelte contexts. Additional roadmap packages can mount their screens there and use the generated clients. The study screen dispatches `collectionChanges` events for imports, deck selection, and answers only after their writes are saved. The chart search dialog is a read-only handoff, not the full card browser.
- `web/core-worker.ts` serializes WASM access and saves the collection, media database, and imported media via IDBFS. The browser SQLite databases use rollback journals so the saved database does not depend on an in-memory WAL; Web Locks exclude concurrent writers.
- `scripts/generate-sw-manifest.mjs` hashes all static files in `dist/` into `dist/sw-manifest.json` and embeds the build version in `dist/sw.js` (`web/sw.ts`). The service worker caches the active version and retains the previous version for safe offline rollback; `web/pwa.ts` wires install prompts, update/rollback controls, and storage persistence/eviction detection.
- The reviewer expands templates in Anki’s core and displays the result in a script-free sandboxed frame. Visible sound tags get inline controls. Hidden tags remain in the playback queue but do not add controls; use **Replay audio** or **R** if the browser blocks autoplay. Anki TTS tags use the browser’s speech engine and installed voices.
- Use **Check media** to find missing and unused files and manage the media trash. **Edit note** supports field HTML, clipboard media, and microphone recordings; drafts stay open if the browser runs out of storage.
- KaTeX renders inline and display math as MathML, with a bundled MathJax fallback for additional TeX commands. Desktop-generated LaTeX images work when included in the package; the browser does not run a LaTeX compiler. Inline template scripts run in a separate, time- and memory-limited interpreter with a small DOM API for changing card text, classes, and visibility. Browser APIs, external scripts, and template event handlers are not available.

AnkiWeb and AnkiHub connections, add-ons, native backups, and the FSRS optimizer UI are not shipped. Review intervals come from the Anki core; that does not imply parity with all desktop review options.

## Firebase setup

The current app works without Firebase. The [sync work package](docs/ROADMAP.md) covers enabling Google as an Auth provider, registering hosting domains, configuring Firebase Emulator Suite and deploying per-user Firestore rules. Do not put service-account credentials in the browser bundle.

## License

This project is **AGPL-3.0-or-later**; see [LICENSE](LICENSE). Anki is copyright Ankitects Pty Ltd and contributors; see the upstream [license notice](https://github.com/ankitects/anki/blob/25.09.4/LICENSE) and [contributors](https://github.com/ankitects/anki/blob/25.09.4/CONTRIBUTORS). The pinned [Anki source](https://github.com/ankitects/anki/tree/25.09.4), [FSRS 5.1.0 source](https://crates.io/crates/fsrs/5.1.0) (BSD-3-Clause), patches, dependency lockfiles and build scripts provide the corresponding source. This is a community port, not the official Anki or AnkiWeb service.

Each build generates `dist/THIRD_PARTY_NOTICES.txt` from the locked WASM dependency graph and the licenses of bundled components and npm packages. The static site links to these notices in its footer.
