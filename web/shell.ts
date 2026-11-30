import { cardStats, searchCards } from "@generated/backend";
import { actionsCardInfo, firstLanguage, notetypesImageOcclusionName, statisticsTitle } from "@generated/ftl";
import { setupGlobalI18n } from "@tslib/i18n";
import { mount, unmount } from "svelte";
import { openCollection } from "@generated/post";
import type { CollectionStorageIdentity } from "./post";
import UpstreamScreen from "./UpstreamScreen.svelte";

export type StudyRoute = { page: "study" } | { page: "deck-home" }
    | { page: "overview" | "review" | "congrats"; deckId: bigint };
export type Route = StudyRoute | { page: "stats" } | { page: "browse" } | { page: "card-info"; id: bigint }
    | { page: "image-occlusion"; noteId?: bigint } | { page: "add-note"; noteId?: bigint } | { page: "note-types" };
export type CollectionChange = "current-deck" | "import" | "review" | "edit" | "browser";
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
        case "card-info": return `#card-info/${route.id}`;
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
    if (location.hash === "#add-note") return { page: "add-note" };
    if (location.hash === "#note-types") return { page: "note-types" };
    const noteId = /^#edit-note\/([1-9]\d*)$/.exec(location.hash)?.[1];
    if (noteId) {
        const value = BigInt(noteId);
        if (BigInt.asIntN(64, value) === value) return { page: "add-note", noteId: value };
    }
    const id = /^#card-info\/(-?\d+)$/.exec(location.hash)?.[1];
    if (id) {
        const value = BigInt(id);
        if (BigInt.asIntN(64, value) === value) return { page: "card-info", id: value };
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

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function showScreenError(error: unknown): void {
    screenError.textContent = message(error);
    screenError.hidden = false;
}

function showDialog(title: string, body: string): void {
    dialogTitle.textContent = title;
    dialogBody.textContent = body;
    if (!dialog.open) dialog.showModal();
}

async function showCardMatches(search: string): Promise<void> {
    const request = ++dialogRequest;
    showDialog("Matching cards", "Searching…");
    try {
        const { ids } = await searchCards({ search }, readOnly);
        if (!dialog.open || request !== dialogRequest) return;
        dialogBody.textContent = ids.length ? `${ids.length} matching cards. Open card info:` : "No cards match this search.";
        if (ids.length) {
            const list = document.createElement("ul");
            for (const id of ids.slice(0, 20)) {
                const link = document.createElement("a");
                link.href = routeHref({ page: "card-info", id });
                link.textContent = `Card ${id}`;
                link.onclick = () => dialog.close();
                const item = document.createElement("li");
                item.append(link);
                list.append(item);
            }
            dialogBody.append(list);
            if (ids.length > 20) dialogBody.append("Showing the first 20 matches.");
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

async function renderRoute(route: Route | undefined, moveFocus: boolean): Promise<void> {
    const request = ++navigation;
    if (screen) {
        void unmount(screen);
        screen = undefined;
    }
    screenError.hidden = true;
    screenStatus.textContent = "";
    workspace.removeAttribute("aria-busy");
    if (isStudyRoute(route) || route?.page === "add-note" || route?.page === "note-types") return;
    screenTitle.textContent = route?.page === "stats" ? "Statistics"
        : route?.page === "browse" ? "Browse"
        : route?.page === "card-info" ? "Card info"
        : route?.page === "image-occlusion" ? "Image Occlusion"
        : "Page not found";
    if (moveFocus) screenTitle.focus();
    if (!route) {
        showScreenError("Select a page from the navigation to continue.");
        return;
    }
    workspace.setAttribute("aria-busy", "true");
    screenStatus.textContent = "Loading…";
    try {
        await collection;
        if (request !== navigation) return;
        if (route.page === "browse") {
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
            screenStatus.textContent = "";
        }
    }
}

export function startShell({ canLeave, onRoute }: {
    canLeave: () => boolean;
    onRoute: (route: Route | undefined, moveFocus: boolean, opened: Promise<CollectionStorageIdentity>) => void;
}) {
    let activeHash: string | undefined;
    let activeHistoryIndex = 0;
    function navigate(moveFocus: boolean): void {
        const { hash } = location;
        if (hash === activeHash) return;
        const historyIndex: number | undefined = history.state?.ankiRouteIndex;
        if (!canLeave()) {
            history.go(historyIndex === undefined ? -1 : activeHistoryIndex - historyIndex);
            return;
        }
        activeHistoryIndex = historyIndex ?? activeHistoryIndex + 1;
        if (historyIndex === undefined) {
            history.replaceState({ ...history.state, ankiRouteIndex: activeHistoryIndex }, "");
        }
        activeHash = hash;
        const route = readRoute();
        const studying = isStudyRoute(route);
        const collectionPage = studying || route?.page === "add-note" || route?.page === "note-types";
        setCurrent(studyLink, studying);
        setCurrent(ioLink, route?.page === "image-occlusion");
        setCurrent(browseLink, route?.page === "browse");
        setCurrent(statsLink, route?.page === "stats");
        setCurrent(addNoteLink, route?.page === "add-note");
        setCurrent(noteTypesLink, route?.page === "note-types");
        study.hidden = !collectionPage;
        workspace.hidden = collectionPage;
        void renderRoute(route, moveFocus);
        onRoute(route, moveFocus, opened);
        if (moveFocus && studying) {
            const target = hash === "#study-section" ? "#study-section" : "#deck-title";
            document.querySelector<HTMLElement>(target)!.focus();
        }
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
        else showDialog("Action unavailable", "This desktop action is not available in the web app.");
    };
    window.addEventListener("anki:rpc-error", (event) => {
        if (!workspace.hidden) showScreenError((event as CustomEvent<Error>).detail);
    });
    window.addEventListener("hashchange", () => navigate(true));
    collectionChanges.addEventListener("change", () => {
        if (activeHash === "#stats") void renderRoute({ page: "stats" }, false);
    });
    dialog.addEventListener("close", () => { dialogRequest++; });

    const opened = openCollection();
    const translations = opened.then(async () => {
        await setupGlobalI18n();
        document.documentElement.lang = firstLanguage();
        ioLink.textContent = notetypesImageOcclusionName();
        statsLink.textContent = statisticsTitle();
        document.querySelector("#card-info")!.textContent = actionsCardInfo();
    });
    // A translation failure must not prevent the existing study screen from
    // opening the collection. Upstream screens wait for both services.
    collection = translations;
    void translations.catch(() => {});
    navigate(false);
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
