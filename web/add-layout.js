// Keep field-specific commands bound to the active input, including media recording.
const panel = document.getElementById("editor-panel");
const recentNoteIds = [];
const japanese = () => document.documentElement.lang.startsWith("ja");
function layoutEditor() {
    const editor = panel.querySelector(".note-editor");
    if (!editor || !panel.querySelector("fieldset select:nth-of-type(1)")) return;
    const fields = [...editor.querySelectorAll(".field-container")];
    if (!fields.length || editor.querySelector(".add-toolbar")) return;
    const toolbar = document.createElement("div");
    toolbar.className = "add-toolbar";
    editor.prepend(toolbar);
    const rows = fields.map(field => field.querySelector("textarea + .editing-row"));
    function activate(index) {
        rows.forEach((row, i) => { if (row) row.hidden = i !== index; });
    }
    fields.forEach((field, index) => {
        const row = rows[index];
        if (!row) return;
        const input = field.querySelector("textarea");
        const icons = { Bold: "B", "太字": "B", Italic: "I", "斜体": "I", Underline: "U", "下線": "U", Cloze: "[…]", "穴埋め": "[…]", "Attach media": "📎", "メディアを添付": "📎" };
        for (const button of row.querySelectorAll("button")) {
            const icon = icons[button.textContent];
            if (!icon) continue;
            const label = button.getAttribute("aria-label") || button.textContent;
            button.setAttribute("aria-label", label);
            button.title = label;
            button.textContent = icon;
            button.dataset.symbol = icon;
        }
        function markup(symbol, label, before, after) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = symbol;
            button.title = label;
            button.setAttribute("aria-label", label);
            button.onclick = () => {
                if (input.readOnly || input.disabled) return;
                const start = input.selectionStart;
                const end = input.selectionEnd;
                input.setRangeText(before + input.value.slice(start, end) + after, start, end, "end");
                input.focus();
                input.setSelectionRange(start + before.length, end + before.length);
                input.dispatchEvent(new Event("input", { bubbles: true }));
            };
            return button;
        }
        const underline = row.querySelector('[data-symbol="U"]');
        underline?.after(
            markup("x²", japanese() ? "上付き文字" : "Superscript", "<sup>", "</sup>"),
            markup("x₂", japanese() ? "下付き文字" : "Subscript", "<sub>", "</sub>"),
        );
        row.append(markup("ƒx", japanese() ? "数式を挿入" : "Insert inline math", "\\(", "\\)"));
        toolbar.append(row);
        field.addEventListener("focusin", () => activate(index));
    });
    activate(0);
    const controls = editor.closest("fieldset");
    if (!controls.querySelector(".add-actions")) {
        const actions = document.createElement("div");
        actions.className = "add-actions";
        const close = document.createElement("a");
        close.href = "#study";
        close.textContent = japanese() ? "閉じる" : "Close";
        const help = document.createElement("a");
        help.href = "https://docs.ankiweb.net/manual/editing";
        help.target = "_blank";
        help.rel = "noopener";
        help.textContent = japanese() ? "ヘルプ" : "Help";
        help.className = "add-help";
        const history = document.createElement("button");
        history.type = "button";
        history.textContent = japanese() ? "履歴 ▾" : "History ▾";
        const popup = document.createElement("div");
        popup.id = "note-history";
        popup.popover = "auto";
        history.popoverTargetElement = popup;
        const lookup = panel.querySelector("form:first-of-type");
        const recent = document.createElement("div");
        recent.className = "recent-notes";
        popup.append(recent, lookup);
        editor.closest("form").after(popup);
        actions.append(help, controls.querySelector(":scope > button.primary"), history, close);
        controls.append(actions);
    }
    const popup = panel.querySelector("#note-history");
    const id = popup.querySelector("input").value;
    const recent = popup.querySelector(".recent-notes");
    if (id && recentNoteIds[0] !== id) {
        const previous = recentNoteIds.indexOf(id);
        if (previous !== -1) recentNoteIds.splice(previous, 1);
        recentNoteIds.unshift(id);
        recentNoteIds.splice(10);
    }
    recent.replaceChildren(...recentNoteIds.map(noteId => {
        const link = document.createElement("a");
        link.href = "#edit-note/" + noteId;
        link.textContent = (japanese() ? "ノート " : "Note ") + noteId;
        return link;
    }));
}
new MutationObserver(layoutEditor).observe(panel, { childList: true, subtree: true });
layoutEditor();
