const decks = document.getElementById("decks");
decks.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    if (!event.target.matches(".deck-name")) return;
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!step) return;
    const names = Array.from(decks.querySelectorAll(".deck-name:enabled"));
    const next = names[names.indexOf(event.target) + step];
    event.preventDefault();
    next?.focus();
});

const title = document.getElementById("deck-title");
title.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.repeat || event.isComposing || event.altKey ||
        event.ctrlKey || event.metaKey || event.shiftKey) return;
    const start = document.querySelector("#deck-actions .primary:enabled");
    if (start?.checkVisibility()) {
        event.preventDefault();
        start.click();
    }
});

const menuButton = document.getElementById("mobile-nav-toggle");
const menu = document.getElementById("collection-menu");
if (navigator.language.startsWith("ja")) menuButton.textContent = "☰ メニュー";

function setMenuOpen(open) {
    menuButton.setAttribute("aria-expanded", String(open));
}

menuButton.addEventListener("click", () => setMenuOpen(menuButton.getAttribute("aria-expanded") !== "true"));
menu.addEventListener("click", (event) => {
    if (event.target.closest("a[href]")) setMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menuButton.checkVisibility() &&
        menuButton.getAttribute("aria-expanded") === "true" && !document.querySelector("dialog[open]")) {
        setMenuOpen(false);
        menuButton.focus();
    }
});
window.addEventListener("hashchange", () => setMenuOpen(false));

// Use the editor's normal submit path, including validation and draft saving.
document.getElementById("editor-panel").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.shiftKey ||
        event.altKey || event.repeat || event.isComposing || event.defaultPrevented) return;
    const form = event.target.closest("form");
    const submit = form?.querySelector("fieldset button.primary");
    if (!submit || submit.matches(":disabled") || !form.querySelector(".note-editor")) return;
    event.preventDefault();
    form.requestSubmit(submit);
});
