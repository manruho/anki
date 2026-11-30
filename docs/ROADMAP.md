# Anki web parity roadmap

**Goal:** cover Anki’s default desktop workflows in the browser with upstream Rust and Svelte wherever possible, plus Google sign-in and Firestore sync. AnkiWeb sync, AnkiHub and add-ons are out. Desktop-only integrations need browser equivalents, not claims of untested parity.

**Current boundary:** pinned Anki 25.09.4, a protobuf worker transport and local SQLite, APKG import and basic deck review. Keep the current shell and smoke test working as Svelte screens land.

## Parallel work packages

Each package can develop against the generated backend clients and test fixtures. Land independent PRs and agree on shell, media and change-event contracts before integrating.

| Package | Scope and interfaces | Dependencies |
|---|---|---|
| Shell and Svelte adapter | Build and route upstream `ts/` screens; wire backend, Fluent and styles; swap desktop bridge/dialog callbacks for browser adapters. Own navigation, locale/RTL, theme, shortcuts, focus and errors. | Existing protobuf transport; publish shell contracts first. |
| Deck home and reviewer | Hierarchy/counts, create/rename/move/delete, filtered decks, custom study, undo, bury/suspend, flags, typed answers, hints, replay and shortcuts. Use Decks, Scheduler and CardRendering services. | Shell for integration; media adapter for AV. |
| Browser and maintenance tools | Search, tree/sidebar filters, columns, selection, cards/notes view, bulk moves/suspend/flag/tag, find/replace, reschedule/reposition, duplicates, empty cards and database/media checks. Use Search, Cards, Tags and Media. | Shell; editor route for selected notes. |
| Editor and note types | Reuse upstream editor for add/edit/format/paste, tags and fields, cloze, note-type changes, templates/CSS, preview and stock/custom note types. Use Notes, Notetypes and CardRendering. | Shell; media adapter for paste and recording. |
| Image occlusion | Adapt upstream image-occlusion Svelte and canvas UI for rectangle/ellipse/polygon masks, labels, previews and reveal modes. Use ImageOcclusion and Media. | Editor note type and media contracts; standalone harness first. |
| Deck options, FSRS and preferences | Reuse deck options for presets, daily limits, learning steps/order, leech and bury rules, rollover, FSRS retention and optimization. Add app preferences, profiles and locale selection. Validate optimizer and scheduling against desktop. Use DeckConfig, Scheduler and Config. | Shell; browser-safe replacement for native optimizer threads. |
| Stats and card info | Reuse stats screens for deck/collection filters, forecast, heatmap, review history, card info and FSRS charts. | Shell; historic revlog fixtures and study change events. |
| Media and template runtime | Local media, playback and TTS, media check and trash, quota-aware paste and recording in the note editor, KaTeX with a MathJax fallback, imported LaTeX images, and isolated render-time scripts with a limited DOM API. Remaining: shared streaming, full MathJax/LaTeX compatibility, and broader script API and lifecycle compatibility. | Worker file API; publish contract before editor/reviewer integration. |
| Import/export and backups | APKG/COLPKG and CSV/text workflows, presets, duplicate handling, schema upgrades, scheduling/config/media options, editable import mappings, export and backup/restore. | Worker file contract; can start with independent fixtures. |
| Google Auth and Firestore sync | Google sign-in optional for local study and per-user authorization are started with manual full-snapshot upload/restore using Firestore metadata plus Cloud Storage bytes. Remaining: versioned manifests, staged chunked uploads/downloads, revision conflict handling, tombstones and recovery. Test matching Anki IDs and preserving media/revlogs with Emulator Suite. | Consistent snapshot/change contract and export/restore; auth/rules foundation landed. |
| PWA and offline | Installable app, service worker versioning and rollback, offline launch, disk-eviction UX, mobile/touch, keyboard and accessibility. | Build artifact versioning; coordinate with persistence and sync. |

## Integration and release gates

1. **RPC:** use the upstream generated types and the worker transport. Keep one SQLite writer and publish change events only after durability.
2. **Media:** share a filename-to-content API between editor, renderer, exporter and sync. Imported templates must never access collection storage or auth.
3. **Sync:** use consistent snapshots or revisioned changes after measuring real collections. Firestore cannot store a collection as one document (1 MiB cap); use authenticated per-user manifests/chunks and a reviewed blob design for larger media. Never silently discard concurrent unsynced edits.
4. **Parity:** compare with desktop on old and new package schemas, child/filtered decks, note types, image/audio, rollover and FSRS, undo, export and restore, offline review, and sync conflicts. Run on a browser matrix and verify backup/restore before recommending use for primary collections.
