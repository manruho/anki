// Reuse the shell routes and command handlers so both home layouts edit the same collection.
const menus = document.getElementById("home-menus");
const nav = document.getElementById("home-nav");
const commands = document.getElementById("home-commands");
const shortcuts = [
    ["Decks", "デッキ", "#deck-home"], ["Add", "追加", "#add-note"],
    ["Browse", "カード管理", "#browse"], ["Stats", "統計", "#stats"], ["Sync", "同期", "open-sync"],
];
const groups = [
    ["File (F)", "ファイル (F)", [
        ["Import…", "読み込み…", "open-import"], ["Export…", "書き出し…", "open-export"],
        ["Backups", "バックアップ", "open-backups"], ["Profiles", "プロファイル", "#profiles"],
        ["Download sample deck", "サンプルデッキを入手", "./sample.apkg"]]],
    ["Edit (E)", "編集 (E)", [
        ["Undo", "取り消す", "undo"], ["Add note", "ノートを追加", "#add-note"], ["Note types", "ノートタイプ", "#note-types"]]],
    ["View (V)", "表示 (V)", [
        ["Decks", "デッキ", "#deck-home"], ["Browse", "カード管理", "#browse"], ["Stats", "統計", "#stats"],
        ["Preferences", "設定", "#preferences"]]],
    ["Tools (T)", "ツール (T)", [
        ["Create filtered deck", "フィルターデッキを作成", "new-filtered"], ["Check media", "メディアを確認", "check-media"],
        ["Image occlusion", "画像おおい隠し", "#image-occlusion"], ["Offline & storage", "オフラインとストレージ", "storage-trigger"]]],
    ["Help (H)", "ヘルプ (H)", [
        ["Keyboard shortcuts", "キーボードショートカット", "shortcuts-trigger"], ["Anki manual", "Ankiマニュアル", "https://docs.ankiweb.net/"]]],
];
function closeMenus() {
    for (const group of menus.querySelectorAll("details[open]")) group.open = false;
}
function render() {
    const ja = document.documentElement.lang.startsWith("ja");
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
    menus.replaceChildren(...groups.map(([en, jp, items]) => {
        const group = document.createElement("details");
        group.name = "anki-home-menu";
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
        group.append(summary, list);
        return group;
    }));
    commands.replaceChildren(...[
        ["Get Shared", "共有デッキを入手", "https://ankiweb.net/shared/decks"],
        ["Create Deck", "デッキを作成", "new-deck"], ["Import File", "ファイルを読み込む", "open-import"],
    ].map(action));
    syncDisabled();
}
function syncDisabled() {
    for (const item of document.querySelectorAll("[data-command]")) {
        const target = document.getElementById(item.dataset.command);
        item.disabled = target.disabled || target.hidden;
    }
}
render();
new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
const observer = new MutationObserver(syncDisabled);
for (const item of document.querySelectorAll("[data-command]")) {
    observer.observe(document.getElementById(item.dataset.command), { attributes: true, attributeFilter: ["disabled", "hidden"] });
}
document.addEventListener("click", event => { if (!menus.contains(event.target)) closeMenus(); });
menus.addEventListener("keydown", event => {
    const group = event.target.closest("details[open]");
    if (event.key === "Escape" && group) { group.open = false; group.querySelector("summary").focus(); }
});

// Move the original controls so their handlers and install availability stay in sync.
const studyView = document.getElementById("study-view");
const studySection = document.getElementById("study-section");
const deckControls = document.getElementById("deck-controls");
const windowControls = document.getElementById("deck-window-controls");
const controls = [
    document.querySelector(".theme-control"),
    document.getElementById("install-app"),
].map(control => ({ control, parent: control.parentElement, next: control.nextElementSibling }));

function placeWindowControls() {
    const page = studySection.dataset.page;
    const showWindow = !studyView.hidden && !studySection.hidden &&
        (page === "overview" || page === "review" || (page === "deck-home" && !deckControls.hidden));
    for (const { control, parent, next } of controls) {
        if (showWindow && control.parentElement !== windowControls) windowControls.append(control);
        if (!showWindow && control.parentElement !== parent) parent.insertBefore(control, next);
    }
}

const layoutObserver = new MutationObserver(placeWindowControls);
for (const element of [studyView, studySection, deckControls]) {
    layoutObserver.observe(element, { attributes: true, attributeFilter: ["hidden", "data-page"] });
}
placeWindowControls();
