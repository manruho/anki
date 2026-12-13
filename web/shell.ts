import { cardStats, getPreferences, searchCards } from "@generated/backend";
import {
    actionsCardInfo, actionsOptionsFor, actionsProcessing, cardTemplatesDiscardChanges,
    deckConfigTitle, firstLanguage, notetypesImageOcclusionName, preferencesPreferences, profilesProfiles, qtMiscBrowse, statisticsTitle,
} from "@generated/ftl";
import { setupGlobalI18n } from "@tslib/i18n";
import { mount, tick, unmount } from "svelte";
import { openCollection } from "@generated/post";
import type { CollectionStorageIdentity } from "./post";
import UpstreamScreen from "./UpstreamScreen.svelte";
import type { loadDeckOptions } from "./deck-options";
import { activeProfileId, selectedLocale } from "./browser-settings";
import { uiText } from "./ui-i18n";

export type StudyRoute = { page: "study" } | { page: "deck-home" }
    | { page: "overview" | "review" | "congrats"; deckId: bigint };
export type Route = StudyRoute | { page: "stats" } | { page: "browse" } | { page: "card-info" | "deck-options"; id: bigint }
    | { page: "image-occlusion"; noteId?: bigint } | { page: "add-note"; noteId?: bigint } | { page: "note-types" }
    | { page: "preferences" } | { page: "profiles" };
export type CollectionChange = "current-deck" | "decks" | "import" | "review" | "edit" | "browser" | "deck-options" | "preferences";
export const collectionChanges = new EventTarget();

export function collectionDidChange(change: CollectionChange): void {
    collectionChanges.dispatchEvent(new CustomEvent("change", { detail: change }));
}

export function routeHref(route: Route): string {
    switch (route.page) {
        case "study": return "#study";
        case "deck-home": return "#deck-home";
        case "overview":
        case "review":
        case "congrats": return `#${route.page}/${route.deckId}`;
        case "stats": return "#stats";
        case "browse": return "#browse";
        case "preferences": return "#preferences";
        case "profiles": return "#profiles";
        case "card-info": return `#card-info/${route.id}`;
        case "deck-options": return `#deck-options/${route.id}`;
        case "image-occlusion": return route.noteId !== undefined ? `#image-occlusion/${route.noteId}` : "#image-occlusion";
        case "add-note": return route.noteId === undefined ? "#add-note" : `#edit-note/${route.noteId}`;
        case "note-types": return "#note-types";
    }
}

export function isStudyRoute(route: Route | undefined): route is StudyRoute {
    return route?.page === "study" || route?.page === "deck-home" || !!route && "deckId" in route;
}

function readRoute(): Route | undefined {
    if (location.hash === "" || location.hash === "#study" || location.hash === "#study-section") return { page: "study" };
    if (location.hash === "#deck-home") return { page: "deck-home" };
    const study = /^#(overview|review|congrats|completion)\/([1-9]\d*)$/.exec(location.hash);
    if (study) {
        const deckId = BigInt(study[2]);
        if (BigInt.asIntN(64, deckId) !== deckId) return;
        const page = study[1] === "completion" ? "congrats" : study[1] as "overview" | "review" | "congrats";
        return { page, deckId };
    }
    if (location.hash === "#stats") return { page: "stats" };
    if (location.hash === "#image-occlusion") return { page: "image-occlusion" };
    const ioId = /^#image-occlusion\/(\d+)$/.exec(location.hash)?.[1];
    if (ioId) {
        const value = BigInt(ioId);
        if (BigInt.asIntN(64, value) === value) return { page: "image-occlusion", noteId: value };
    }
    if (location.hash === "#browse") return { page: "browse" };
    if (location.hash === "#preferences") return { page: "preferences" };
    if (location.hash === "#profiles") return { page: "profiles" };
    if (location.hash === "#add-note") return { page: "add-note" };
    if (location.hash === "#note-types") return { page: "note-types" };
    const noteId = /^#edit-note\/([1-9]\d*)$/.exec(location.hash)?.[1];
    if (noteId) {
        const value = BigInt(noteId);
        if (BigInt.asIntN(64, value) === value) return { page: "add-note", noteId: value };
    }
    const match = /^#(card-info|deck-options)\/(-?\d+)$/.exec(location.hash);
    if (match) {
        const page = match[1] === "card-info" ? "card-info" : "deck-options";
        const id = BigInt(match[2]);
        if (BigInt.asIntN(64, id) === id) return { page, id };
    }
}

const readOnly = { alertOnError: false, persist: false };
const workspace = document.querySelector<HTMLElement>("#workspace")!;
const screenTitle = document.querySelector<HTMLElement>("#screen-title")!;
const screenContent = document.querySelector<HTMLElement>("#screen-content")!;
const screenStatus = document.querySelector<HTMLElement>("#screen-status")!;
const screenError = document.querySelector<HTMLElement>("#screen-error")!;
const study = document.querySelector<HTMLElement>("#study-view")!;
const studyLink = document.querySelector<HTMLAnchorElement>("#study-link")!;
const ioLink = document.querySelector<HTMLAnchorElement>("#io-link")!;
const statsLink = document.querySelector<HTMLAnchorElement>("#stats-link")!;
const browseLink = document.querySelector<HTMLAnchorElement>("#browse-link")!;
const preferencesLink = document.querySelector<HTMLAnchorElement>("#preferences-link")!;
const profilesLink = document.querySelector<HTMLAnchorElement>("#profiles-link")!;
const addNoteLink = document.querySelector<HTMLAnchorElement>("#add-note-link")!;
const noteTypesLink = document.querySelector<HTMLAnchorElement>("#note-types-link")!;
const theme = document.querySelector<HTMLSelectElement>("#theme")!;
const dialog = document.querySelector<HTMLDialogElement>("#shell-dialog")!;
const dialogTitle = document.querySelector<HTMLElement>("#dialog-title")!;
const dialogBody = document.querySelector<HTMLElement>("#dialog-body")!;

let collection: Promise<void>;
let screen: ReturnType<typeof mount> | undefined;
let navigation = 0;
let dialogRequest = 0;
let deckOptions: Awaited<ReturnType<typeof loadDeckOptions>> | undefined;
let focusedDeckInput: { element: HTMLInputElement | HTMLTextAreaElement; value: string } | undefined;
let closeDeckOptionsModals: (() => Promise<void>) | undefined;

export function upstreamReady(): Promise<void> {
    return collection;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function showScreenError(error: unknown): void {
    screenError.textContent = message(error);
    screenError.hidden = false;
}

function showStaleDeckOptions(route: Route): void {
    screenError.replaceChildren(
        document.createTextNode(uiText("The collection changed while Deck options was open. Reload before saving. ", "デッキオプションを開いている間にコレクションが変更されました。保存前に再読み込みしてください。")),
        Object.assign(document.createElement("button"), {
            type: "button",
            textContent: uiText("Reload", "再読み込み"),
            onclick: () => void renderRoute(route, false),
        }),
    );
    screenError.hidden = false;
}

function showDialog(title: string, body: string): void {
    dialogTitle.textContent = title;
    dialogBody.textContent = body;
    if (!dialog.open) dialog.showModal();
}

async function showCardMatches(search: string): Promise<void> {
    const request = ++dialogRequest;
    showDialog(uiText("Matching cards", "一致するカード"), uiText("Searching…", "検索しています…"));
    try {
        const { ids } = await searchCards({ search }, readOnly);
        if (!dialog.open || request !== dialogRequest) return;
        dialogBody.textContent = ids.length
            ? uiText(`${ids.length} matching cards. Open card info:`, `${ids.length} 件のカードが一致しました。カード情報を開く:`)
            : uiText("No cards match this search.", "この検索に一致するカードはありません。");
        if (ids.length) {
            const list = document.createElement("ul");
            for (const id of ids.slice(0, 20)) {
                const link = document.createElement("a");
                link.href = routeHref({ page: "card-info", id });
                link.textContent = uiText(`Card ${id}`, `カード ${id}`);
                link.onclick = () => dialog.close();
                const item = document.createElement("li");
                item.append(link);
                list.append(item);
            }
            dialogBody.append(list);
            if (ids.length > 20) dialogBody.append(uiText("Showing the first 20 matches.", "最初の 20 件を表示しています。"));
        }
    } catch (error) {
        if (dialog.open && request === dialogRequest) dialogBody.textContent = message(error);
    }
}

function applyTheme(): void {
    const dark = theme.value === "dark" || (theme.value === "system" && systemTheme.matches);
    const root = document.documentElement;
    root.classList.toggle("night-mode", dark);
    root.dataset.bsTheme = dark ? "dark" : "light";
}

const systemTheme = matchMedia("(prefers-color-scheme: dark)");

function setCurrent(link: HTMLAnchorElement, current: boolean): void {
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
}

async function renderRoute(route: Route | undefined, moveFocus: boolean, saved = false, onVisible?: () => void): Promise<void> {
    const request = ++navigation;
    if (closeDeckOptionsModals) {
        await closeDeckOptionsModals();
        if (request !== navigation) return;
        closeDeckOptionsModals = undefined;
    }
    deckOptions = undefined;
    if (screen) {
        void unmount(screen);
        screen = undefined;
    }
    screenError.hidden = true;
    screenStatus.textContent = "";
    screenContent.inert = false;
    workspace.removeAttribute("aria-busy");
    const studying = isStudyRoute(route);
    setCurrent(studyLink, studying);
    setCurrent(ioLink, route?.page === "image-occlusion");
    setCurrent(statsLink, route?.page === "stats");
    setCurrent(browseLink, route?.page === "browse");
    setCurrent(preferencesLink, route?.page === "preferences");
    setCurrent(profilesLink, route?.page === "profiles");
    setCurrent(addNoteLink, route?.page === "add-note");
    setCurrent(noteTypesLink, route?.page === "note-types");
    const collectionPage = studying || route?.page === "add-note" || route?.page === "note-types";
    study.hidden = !collectionPage;
    workspace.hidden = collectionPage;
    workspace.dataset.screen = route?.page ?? "";
    onVisible?.();
    if (collectionPage) return;
    screenTitle.textContent = route?.page === "stats" ? uiText("Statistics", "統計")
        : route?.page === "browse" ? browseLink.textContent
        : route?.page === "card-info" ? uiText("Card info", "カード情報")
        : route?.page === "image-occlusion" ? uiText("Image Occlusion", "画像おおい隠し")
        : route?.page === "deck-options" ? uiText("Deck options", "デッキオプション")
        : route?.page === "preferences" ? uiText("Preferences", "設定")
        : route?.page === "profiles" ? uiText("Profiles", "プロファイル")
        : uiText("Page not found", "ページが見つかりません");
    if (moveFocus) screenTitle.focus();
    if (!route) {
        showScreenError(uiText("Select a page from the navigation to continue.", "ナビゲーションからページを選択してください。"));
        return;
    }
    workspace.setAttribute("aria-busy", "true");
    screenStatus.textContent = uiText("Loading…", "読み込み中…");
    try {
        if (route.page === "profiles") {
            const [{ default: component }, translated] = await Promise.all([
                import("./Profiles.svelte"), collection.then(() => true, () => false),
            ]);
            if (request !== navigation) return;
            screenTitle.textContent = translated ? profilesProfiles() : uiText("Profiles", "プロファイル");
            screen = mount(component, { target: screenContent, props: { activeId: activeProfileId, translated } });
            return;
        }
        await collection;
        if (request !== navigation) return;
        if (route.page === "preferences") {
            const [{ default: component }, preferences] = await Promise.all([
                import("./Preferences.svelte"), getPreferences({}, readOnly),
            ]);
            if (request !== navigation) return;
            screenTitle.textContent = preferencesPreferences();
            screen = mount(component, {
                target: screenContent,
                props: { preferences, onSaved: () => collectionDidChange("preferences") },
            });
            return;
        }
        if (route.page === "deck-options") {
            const { loadDeckOptions, trackDeckOptionsModals } = await import("./deck-options");
            const options = await loadDeckOptions(route.id, {
                onBusy(busy) {
                    if (request !== navigation) return;
                    screenContent.inert = busy;
                    if (busy) {
                        screenError.hidden = true;
                        workspace.setAttribute("aria-busy", "true");
                    } else {
                        workspace.removeAttribute("aria-busy");
                    }
                    screenStatus.textContent = busy ? actionsProcessing() : "";
                },
                onError: showScreenError,
                onStale: () => showStaleDeckOptions(route),
                async onSaved() {
                    collectionDidChange("deck-options");
                    if (request === navigation) await renderRoute(route, false, true);
                },
            });
            if (request !== navigation) return;
            screenTitle.textContent = actionsOptionsFor({ val: options.state.currentDeck.name });
            closeDeckOptionsModals = trackDeckOptionsModals(screenContent);
            screen = mount(UpstreamScreen, {
                target: screenContent, props: { screen: options.component, props: { state: options.state } },
            });
            deckOptions = options;
            await tick();
            options.state.resolveOriginalConfigs();
            return;
        }
        if (route.page === "browse") {
            screenTitle.textContent = qtMiscBrowse();
            const { default: Browser } = await import("./browser/Browser.svelte");
            if (request === navigation) screen = mount(Browser, { target: screenContent });
            return;
        }
        screenTitle.textContent = route.page === "stats" ? statisticsTitle()
            : route.page === "card-info" ? actionsCardInfo()
            : notetypesImageOcclusionName();
        const { default: component } = route.page === "stats"
            ? await import("@anki/routes/graphs/+page.svelte")
            : route.page === "card-info"
            ? await import("@anki/routes/card-info/CardInfo.svelte")
            : await import("./ImageOcclusionScreen.svelte");
        const props = route.page === "card-info"
            ? { stats: await cardStats({ cid: route.id }, readOnly) }
            : route.page === "image-occlusion"
            ? { initialNoteId: route.noteId }
            : {};
        if (request === navigation) screen = mount(UpstreamScreen, { target: screenContent, props: { screen: component, props } });
    } catch (error) {
        if (request === navigation) showScreenError(error);
    } finally {
        if (request === navigation) {
            workspace.removeAttribute("aria-busy");
            screenStatus.textContent = saved && screenError.hidden ? uiText("Deck options saved.", "デッキオプションを保存しました。") : "";
        }
    }
}

export function startShell({ canLeave, onRoute }: {
    canLeave: () => boolean;
    onRoute: (route: Route | undefined, moveFocus: boolean, opened: Promise<CollectionStorageIdentity>) => void;
}) {
    let activeHash: string | undefined;
    let activeHistoryIndex = 0;
    async function navigate(moveFocus: boolean): Promise<void> {
        const { hash } = location;
        if (hash === activeHash) return;
        const options = deckOptions;
        if (options) await options.commitEditing();
        if (hash !== location.hash) return;
        const historyIndex: number | undefined = history.state?.ankiRouteIndex;
        if ((options && (options.state.busy || (options.state.hasPendingChanges() && !confirm(cardTemplatesDiscardChanges()))))
            || !canLeave()) {
            history.go(historyIndex === undefined ? -1 : activeHistoryIndex - historyIndex);
            return;
        }
        activeHistoryIndex = historyIndex ?? activeHistoryIndex + 1;
        if (historyIndex === undefined) {
            history.replaceState({ ...history.state, ankiRouteIndex: activeHistoryIndex }, "");
        }
        activeHash = hash;
        const route = readRoute();
        void renderRoute(route, moveFocus, false, () => {
            onRoute(route, moveFocus, opened);
            if (moveFocus && isStudyRoute(route)) {
                const target = hash === "#study-section" ? "#study-section" : "#deck-title";
                document.querySelector<HTMLElement>(target)!.focus();
            }
        });
    }
    try {
        const saved = localStorage.getItem("anki-web-theme");
        if (saved === "light" || saved === "dark") theme.value = saved;
    } catch {
        // The system theme still works if the browser blocks preference storage.
    }
    applyTheme();
    theme.addEventListener("change", () => {
        applyTheme();
        try { localStorage.setItem("anki-web-theme", theme.value); } catch { /* storage is optional */ }
    });
    systemTheme.addEventListener("change", applyTheme);

    window.bridgeCommand = (command) => {
        const prefix = "browserSearch: ";
        if (command.startsWith(prefix)) void showCardMatches(command.slice(prefix.length));
        else showDialog(uiText("Action unavailable", "操作を利用できません"), uiText("This desktop action is not available in the web app.", "このデスクトップ操作は Web アプリでは利用できません。"));
    };
    window.addEventListener("anki:rpc-error", (event) => {
        if (!workspace.hidden) showScreenError((event as CustomEvent<Error>).detail);
    });
    window.addEventListener("hashchange", () => void navigate(true));
    screenContent.addEventListener("focusin", ({ target }) => {
        focusedDeckInput = deckOptions && (target instanceof HTMLTextAreaElement ||
            (target instanceof HTMLInputElement && (target.type === "text" || target.type === "number")))
            ? { element: target, value: target.value } : undefined;
    });
    window.addEventListener("beforeunload", (event) => {
        const uncommittedInput = focusedDeckInput && focusedDeckInput.element === document.activeElement &&
            focusedDeckInput.value !== focusedDeckInput.element.value;
        if (deckOptions && (deckOptions.state.busy || deckOptions.state.hasPendingChanges() || uncommittedInput)) {
            event.preventDefault();
            event.returnValue = "";
        }
    });
    collectionChanges.addEventListener("change", (event) => {
        const detail = (event as CustomEvent<CollectionChange>).detail;
        const current = readRoute();
        if (current?.page === "stats" || current?.page === "card-info") {
            void renderRoute(current, false);
        } else if (detail === "import" && current?.page === "deck-options") {
            const dirty = deckOptions && (deckOptions.state.busy || deckOptions.state.hasPendingChanges()
                || (focusedDeckInput && focusedDeckInput.element === document.activeElement
                    && focusedDeckInput.value !== focusedDeckInput.element.value));
            if (dirty && deckOptions) {
                deckOptions.state.stale = true;
                showStaleDeckOptions(current);
            } else {
                void renderRoute(current, false);
            }
        }
    });
    dialog.addEventListener("close", () => { dialogRequest++; });

    const locale = selectedLocale();
    const opened = openCollection(locale ? [locale] : navigator.languages, activeProfileId);
    const translations = opened.then(async () => {
        await setupGlobalI18n();
        document.documentElement.lang = firstLanguage();
        ioLink.textContent = notetypesImageOcclusionName();
        browseLink.textContent = qtMiscBrowse();
        statsLink.textContent = statisticsTitle();
        preferencesLink.textContent = preferencesPreferences();
        profilesLink.textContent = profilesProfiles();
        document.querySelector("#card-info")!.textContent = actionsCardInfo();
        document.querySelector("#deck-options")!.textContent = deckConfigTitle();
    });
    // A translation failure must not prevent the existing study screen from
    // opening the collection. Upstream screens wait for both services.
    collection = translations;
    void translations.catch(() => {});
    void navigate(false);
    return {
        opened,
        replaceStudyRoute(route: StudyRoute): void {
            const hash = routeHref(route);
            if (activeHash !== location.hash || activeHash === hash || !isStudyRoute(readRoute())) return;
            history.replaceState(history.state, "", hash);
            activeHash = hash;
        },
    };
}
