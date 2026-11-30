import { cardStats, searchCards } from "@generated/backend";
import { actionsCardInfo, firstLanguage, notetypesImageOcclusionName, statisticsTitle } from "@generated/ftl";
import { setupGlobalI18n } from "@tslib/i18n";
import { mount, unmount } from "svelte";
import { openCollection } from "@generated/post";
import UpstreamScreen from "./UpstreamScreen.svelte";

export type Route =
    | { page: "study" }
    | { page: "stats" }
    | { page: "card-info"; id: bigint }
    | { page: "image-occlusion"; noteId?: bigint };
export type CollectionChange = "current-deck" | "import" | "review";
export const collectionChanges = new EventTarget();

export function collectionDidChange(change: CollectionChange): void {
    collectionChanges.dispatchEvent(new CustomEvent("change", { detail: change }));
}

export function routeHref(route: Route): string {
    switch (route.page) {
        case "study": return "#study";
        case "stats": return "#stats";
        case "card-info": return `#card-info/${route.id}`;
        case "image-occlusion": return route.noteId !== undefined ? `#image-occlusion/${route.noteId}` : "#image-occlusion";
    }
}

function readRoute(): Route | undefined {
    if (location.hash === "" || location.hash === "#study" || location.hash === "#study-section") return { page: "study" };
    if (location.hash === "#stats") return { page: "stats" };
    if (location.hash === "#image-occlusion") return { page: "image-occlusion" };
    const ioId = /^#image-occlusion\/(\d+)$/.exec(location.hash)?.[1];
    if (ioId) {
        const value = BigInt(ioId);
        if (BigInt.asIntN(64, value) === value) return { page: "image-occlusion", noteId: value };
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

async function renderRoute(moveFocus: boolean): Promise<void> {
    const request = ++navigation;
    const route = readRoute();
    if (screen) {
        void unmount(screen);
        screen = undefined;
    }
    screenError.hidden = true;
    screenStatus.textContent = "";
    workspace.removeAttribute("aria-busy");
    setCurrent(studyLink, route?.page === "study");
    setCurrent(ioLink, route?.page === "image-occlusion");
    setCurrent(statsLink, route?.page === "stats");
    study.hidden = route?.page !== "study";
    workspace.hidden = route?.page === "study";
    if (workspace.hidden) {
        if (moveFocus) {
            const target = location.hash === "#study-section" ? "#study-section" : "#deck-title";
            document.querySelector<HTMLElement>(target)!.focus();
        }
        return;
    }
    screenTitle.textContent = route?.page === "stats" ? "Statistics"
        : route?.page === "card-info" ? "Card info"
        : route?.page === "image-occlusion" ? "Image Occlusion"
        : "Page not found";
    if (moveFocus) screenTitle.focus();
    if (!route || route.page === "study") {
        showScreenError("Select Study, Image Occlusion, or Statistics to continue.");
        return;
    }
    workspace.setAttribute("aria-busy", "true");
    screenStatus.textContent = "Loading…";
    try {
        await collection;
        if (request !== navigation) return;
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

export function startShell(): Promise<void> {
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
    window.addEventListener("hashchange", () => void renderRoute(true));
    collectionChanges.addEventListener("change", () => {
        if (readRoute()?.page === "stats") void renderRoute(false);
    });
    dialog.addEventListener("close", () => { dialogRequest++; });

    collection = openCollection();
    const translations = collection.then(async () => {
        await setupGlobalI18n();
        document.documentElement.lang = firstLanguage();
        ioLink.textContent = notetypesImageOcclusionName();
        statsLink.textContent = statisticsTitle();
        document.querySelector("#card-info")!.textContent = actionsCardInfo();
    });
    // A translation failure must not prevent the existing study screen from
    // opening the collection. Upstream screens wait for both services.
    const opened = collection;
    collection = translations;
    void translations.catch(() => {});
    void renderRoute(false);
    return opened;
}
