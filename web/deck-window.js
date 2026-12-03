// Reuse the shell routes and command handlers so both home layouts edit the same collection.
const menus = document.getElementById("home-menus");
const nav = document.getElementById("home-nav");
const theme = document.querySelector(".theme-control");
const connection = document.getElementById("connection-status");
const translatedLinks = new Map([
    ["#browse", document.getElementById("browse-link")],
    ["#stats", document.getElementById("stats-link")],
    ["#image-occlusion", document.getElementById("io-link")],
    ["#preferences", document.getElementById("preferences-link")],
    ["#profiles", document.getElementById("profiles-link")],
]);
const commands = document.getElementById("home-commands");
const shortcuts = [
    ["Decks", "デッキ", "#deck-home"], ["Add", "追加", "#add-note"],
    ["Browse", "カード管理", "#browse"], ["Stats", "統計", "#stats"], ["Sync", "同期", "open-sync"],
];
const groups = [
    ["File (F)", "ファイル (F)", [
        ["Import…", "読み込み…", "open-import"], ["Export…", "書き出し…", "open-export"],
        ["Install app", "アプリをインストール", "install-app"], ["Backups", "バックアップ", "open-backups"], ["Profiles", "プロファイル", "#profiles"],
        ["Download sample deck", "サンプルデッキを入手", "./sample.apkg"]]],
    ["Edit (E)", "編集 (E)", [
        ["Undo", "取り消す", "undo"], ["Add note", "ノートを追加", "#add-note"], ["Note types", "ノートタイプ", "#note-types"]]],
    ["View (V)", "表示 (V)", [
        ["Decks", "デッキ", "#deck-home"], ["Browse", "カード管理", "#browse"], ["Stats", "統計", "#stats"],
        ["Resume study", "学習に戻る", "#study"], ["Preferences", "設定", "#preferences"]]],
    ["Tools (T)", "ツール (T)", [
        ["Create filtered deck", "フィルターデッキを作成", "new-filtered"], ["Check media", "メディアを確認", "check-media"],
        ["Image occlusion", "画像おおい隠し", "#image-occlusion"], ["Offline & storage", "オフラインとストレージ", "storage-trigger"]]],
    ["Help (H)", "ヘルプ (H)", [
        ["Keyboard shortcuts", "キーボードショートカット", "shortcuts-trigger"], ["Anki manual", "Ankiマニュアル", "https://docs.ankiweb.net/"],
        ["Source code", "ソースコード", "https://github.com/manruho/anki"], ["License", "ライセンス", "./LICENSE"],
        ["Third-party notices", "サードパーティライセンス", "./THIRD_PARTY_NOTICES.txt"]]],
];
function closeMenus() {
    for (const group of menus.querySelectorAll("details[open]")) group.open = false;
}
function render() {
    const ja = document.documentElement.lang.startsWith("ja");
    const openMenu = Array.from(menus.children).findIndex(group => group.open);
    document.querySelector("#review-more > summary").textContent = ja ? "その他 ▾" : "More ▾";
    function action([english, japanese, target]) {
        const link = /^[#./]|^https:/.test(target);
        const item = document.createElement(link ? "a" : "button");
        item.textContent = ja ? japanese : english;
        if (link) {
            item.href = target;
            if (target.startsWith("https:")) { item.target = "_blank"; item.rel = "noopener"; }
            if (target.endsWith(".apkg")) item.download = "";
        } else {
            item.type = "button";
            item.dataset.command = target;
        }
        item.onclick = () => {
            closeMenus();
            if (!link) document.getElementById(target).click();
        };
        return item;
    }
    nav.setAttribute("aria-label", ja ? "主な操作" : "Main actions");
    menus.setAttribute("aria-label", ja ? "アプリメニュー" : "Application menu");
    nav.replaceChildren(...shortcuts.map(action));
    menus.replaceChildren(...groups.map(([en, jp, items], index) => {
        const group = document.createElement("details");
        group.name = "anki-home-menu";
        group.open = index === openMenu;
        const summary = document.createElement("summary");
        const title = ja ? jp : en;
        const split = title.lastIndexOf(" (");
        const mnemonic = document.createElement("span");
        mnemonic.className = "mnemonic";
        mnemonic.textContent = title.slice(split);
        summary.append(title.slice(0, split), mnemonic);
        summary.accessKey = title.at(-2).toLowerCase();
        const list = document.createElement("div");
        list.append(...items.map(action));
        if (en === "View (V)") list.append(theme, connection);
        group.append(summary, list);
        return group;
    }));
    commands.replaceChildren(...[
        ["Get Shared", "共有デッキを入手", "https://ankiweb.net/shared/decks"],
        ["Create Deck", "デッキを作成", "new-deck"], ["Import File", "ファイルを読み込む", "open-import"],
    ].map(action));
    syncDisabled();
    updateCurrentPage();
    syncTranslatedLabels();
}
function syncDisabled() {
    for (const item of document.querySelectorAll("[data-command]")) {
        const target = document.getElementById(item.dataset.command);
        item.disabled = target.disabled || target.hidden;
        if (target.id === "install-app") item.hidden = target.hidden;
        if (target.id === "undo" && !target.hidden) item.textContent = target.textContent;
    }
}
function updateCurrentPage() {
    const hash = location.hash;
    for (const link of nav.querySelectorAll("a")) {
        const destination = link.hash;
        const current = destination === hash || destination === "#deck-home" &&
            (!hash || /^#(?:study|overview|review|congrats)(?:\/|$)/.test(hash)) ||
            destination === "#add-note" && hash.startsWith("#edit-note/");
        if (current) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    }
}
window.addEventListener("hashchange", updateCurrentPage);
render();
function syncTranslatedLabels() {
    const language = document.documentElement.lang;
    if (!language || /^(en|ja)(-|$)/i.test(language)) return;
    for (const [href, source] of translatedLinks) {
        for (const link of document.querySelectorAll(`#deck-window-header a[href="${href}"]`)) {
            link.textContent = source.textContent;
        }
    }
}

let japanese = document.documentElement.lang.startsWith("ja");
new MutationObserver(() => {
    const next = document.documentElement.lang.startsWith("ja");
    if (next !== japanese) {
        japanese = next;
        render();
    } else {
        syncTranslatedLabels();
    }
}).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
const translated = new MutationObserver(syncTranslatedLabels);
for (const link of translatedLinks.values()) translated.observe(link, { childList: true, characterData: true, subtree: true });
const observer = new MutationObserver(syncDisabled);
for (const item of document.querySelectorAll("[data-command]")) {
    const target = document.getElementById(item.dataset.command);
    observer.observe(target, { attributes: true, attributeFilter: ["disabled", "hidden"], childList: target.id === "undo" });
}
document.addEventListener("click", event => { if (!menus.contains(event.target)) closeMenus(); });
menus.addEventListener("keydown", event => {
    const group = event.target.closest("details[open]");
    if (event.key === "Escape" && group) {
        event.preventDefault();
        group.open = false;
        group.querySelector("summary").focus();
    }
});
