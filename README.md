# Anki Study Room

A browser port using [Anki’s Rust core and Svelte UI](https://github.com/ankitects/anki/tree/25.09.4), not a reimplementation of its scheduler. Import APKG files, manage a hierarchy of decks, use filtered decks and custom study, review with Anki’s scheduling and answer intervals, and open Anki’s Statistics and Card Info screens. Local study does not require a login or server; optional cloud snapshot sync uses a Firebase project configured by the person deploying each copy. See the [roadmap](docs/ROADMAP.md) for remaining features.

## Use it

Download the sample deck from the site, select **Import .apkg**, and choose that file (or an Anki deck of your own). Select the deck to see its overview and due counts, then select **Study now**. Press **Space** or **Enter** to reveal the answer, and **1–4** to rate from Again to Easy. The reviewer also shows shortcuts for undo, replay, burying, suspending, and flagging. The app saves changes to IndexedDB before reporting success.

Use **Statistics** to view the active deck or collection and **Card Info** beneath a study card to see its review history. Selecting a linked category in a chart opens matching cards in a browser dialog. The **Theme** control can follow the system or override it; upstream screens use Anki’s Fluent translations for the browser’s preferred languages and right-to-left layout where applicable. The legacy study text remains English.

Use **Browse** to search with Anki’s search syntax, filter by deck, tag, note type, flag, or card state, and inspect cards or notes. Use the row checkboxes or Shift with the arrow keys to select multiple results. **Actions** changes the selection’s decks, flags, tags or scheduling, replaces field text, or deletes notes. **Tools** finds duplicates and empty cards and runs the core’s database and media checks. The media check reports unused and missing files without offering to delete them; the Anki core may normalize media filenames and references as part of the check. Note editing is not available from **Browse**. Card previews do not run template scripts.

Use a current browser with WebAssembly, module workers, Web Locks, Service Workers and IndexedDB over HTTPS or localhost. One tab at a time can open a collection. Collections are specific to the site’s origin and path. The app ships a web app manifest and versioned service worker so you can install it and study offline once cached. Open **Offline & storage** to request persistent storage (to help guard against browser disk eviction), inspect quota usage, check for updates, or roll back to the previous cached app version without touching your decks. Use `Space`/`Enter` to reveal or rate **Good**, `1`–`4` to rate, and `?` for the keyboard shortcuts dialog. Keep a separate copy of important decks: clearing site data or using private browsing can still delete them. If the deployment owner configured Firebase, **Cloud sync** can upload and restore full collection snapshots; it does not yet merge simultaneous edits.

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

## Optional Firebase snapshot sync

The app works fully offline without Firebase. Firebase configuration is per deployment: each person who forks or deploys this repository uses their own Firebase project and Google account data stays in that project. Do not commit service-account JSON or other admin credentials; the web configuration below is a public client identifier, but access is still limited by the Firestore and Storage rules in [`firebase/`](firebase/).

The current **Cloud sync** feature is an experimental full-snapshot sync, not live AnkiWeb-style merging. Upload a snapshot after finishing work on one device, then restore it on another device before editing there. Restoring replaces the whole local collection and first creates a local safety backup.

1. In the [Firebase console](https://console.firebase.google.com/), create a project and add a **Web app**. Copy its web configuration.
2. Enable **Authentication → Sign-in method → Google**. In **Authentication → Settings → Authorized domains**, add the deployment hostname (for example `<user>.github.io` or a custom domain). `localhost` is normally available for local development.
3. Create a **Firestore Database** and a **Cloud Storage** bucket in the same project.
4. For local builds, copy [`.env.example`](.env.example) to `.env` and fill in:
   `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, and `VITE_FIREBASE_STORAGE_BUCKET`. `VITE_FIREBASE_MESSAGING_SENDER_ID` is optional.
5. For a fork deployed by GitHub Pages, set the same names as repository variables under **Settings → Secrets and variables → Actions → Variables**. The workflow passes them to Vite at build time; forks that do not set them simply build with cloud sync disabled.
6. Deploy the per-user rules with the Firebase CLI:

   ```sh
   npm install -g firebase-tools
   firebase login
   firebase deploy --only firestore:rules,storage --project YOUR_PROJECT_ID
   ```

7. Rebuild/redeploy the site, open **Cloud sync**, sign in with Google, and choose the same sync slot on every device. Use different slot names for independent collections or profiles.

Restoring uses the snapshot shown in the dialog. Uploads also try to remove up to 20 snapshots retired in that slot at least seven days ago. Snapshots uploaded by older releases and orphaned files from failed uploads can be inspected and removed manually in Cloud Storage after checking that the slot no longer references them. Deploy the updated Firestore rules to enable automatic cleanup. With older rules, snapshot uploads and restores still work, but uploads that replace a snapshot do not record its retirement.

Firestore stores snapshot metadata and records when snapshots are retired. The `.colpkg` snapshot is stored in Cloud Storage under the signed-in user’s UID. Do not place service-account credentials in the browser bundle or in repository variables.

The default rules allow any signed-in Google account to use its own UID-scoped area in that Firebase project. For a private single-user deployment, first sign in once, copy the account’s UID from **Authentication → Users**, and tighten both rules files with a condition such as `&& request.auth.uid == "YOUR_UID"` before deploying them.

### Local Firebase Emulator Suite

For development you can exercise the same sign-in, metadata, upload, and restore path without a real Firebase project. Start the emulators in one terminal:

```sh
firebase emulators:start --only auth,firestore,storage --project demo-anki-sync
```

Use demo web configuration in `.env` and set the emulator host before rebuilding:

```sh
VITE_FIREBASE_API_KEY=demo-api-key
VITE_FIREBASE_AUTH_DOMAIN=demo-anki-sync.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=demo-anki-sync
VITE_FIREBASE_APP_ID=demo-app-id
VITE_FIREBASE_STORAGE_BUCKET=demo-anki-sync.appspot.com
VITE_FIREBASE_EMULATOR_HOST=127.0.0.1
```

Do not set `VITE_FIREBASE_EMULATOR_HOST` for production or GitHub Pages builds. With the emulators running and an emulator-configured build in `dist/`, run the end-to-end sync test with:

```sh
ANKI_FIREBASE_EMULATOR_TEST=1 npx playwright test tests/sync-emulator.spec.ts
```

## License

This project is **AGPL-3.0-or-later**; see [LICENSE](LICENSE). Anki is copyright Ankitects Pty Ltd and contributors; see the upstream [license notice](https://github.com/ankitects/anki/blob/25.09.4/LICENSE) and [contributors](https://github.com/ankitects/anki/blob/25.09.4/CONTRIBUTORS). The pinned [Anki source](https://github.com/ankitects/anki/tree/25.09.4), [FSRS 5.1.0 source](https://crates.io/crates/fsrs/5.1.0) (BSD-3-Clause), patches, dependency lockfiles and build scripts provide the corresponding source. This is a community port, not the official Anki or AnkiWeb service.

Each build generates `dist/THIRD_PARTY_NOTICES.txt` from the locked WASM dependency graph and the licenses of bundled components and npm packages. The static site links to these notices in its footer.
