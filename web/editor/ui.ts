import { uiText } from "../ui-i18n";

export const readOnly = { persist: false };

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
}

export function button(text: string, action: () => void): HTMLButtonElement {
    const node = element("button", text);
    node.type = "button";
    node.onclick = action;
    return node;
}

export function label(text: string, input: HTMLElement): HTMLLabelElement {
    const node = element("label", text);
    node.append(input);
    return node;
}

export function select(choices: { value: string; name: string }[], value?: string): HTMLSelectElement {
    const node = element("select");
    for (const choice of choices) node.add(new Option(choice.name, choice.value));
    if (value !== undefined && choices.some((choice) => choice.value === value)) node.value = value;
    return node;
}

export function row(...children: HTMLElement[]): HTMLDivElement {
    const node = element("div");
    node.className = "editing-row";
    node.append(...children);
    return node;
}

export function status(): HTMLParagraphElement {
    const node = element("p");
    node.className = "editing-status";
    node.setAttribute("role", "status");
    return node;
}

export function errors(): HTMLParagraphElement {
    const node = element("p");
    node.className = "editing-error";
    node.setAttribute("role", "alert");
    node.hidden = true;
    return node;
}

export function showError(node: HTMLElement, error: unknown): void {
    node.textContent = error instanceof Error ? error.message : String(error);
    node.hidden = false;
}

export interface EditorDeps {
    changed(): void;
    withCollection<T>(action: () => Promise<T>): Promise<T>;
}

export interface EditorSession {
    isDirty(): boolean;
    collectionChanged(): Promise<void>;
    mediaChecked?(): Promise<void>;
}

export function collectionWrite(control: HTMLButtonElement): HTMLButtonElement {
    control.dataset.collectionWrite = "";
    return control;
}

export function watchCollection(
    error: HTMLElement, controls: HTMLFieldSetElement, isDirty: () => boolean, refresh: () => Promise<void>,
    additionalWrites: HTMLButtonElement[] = [],
) {
    let stale = false;
    const reload = button(uiText("Reload form", "フォームを再読み込み"), () => {
        if (!confirm(uiText("Discard your unsaved changes and reload the form?", "保存されていない変更を破棄してフォームを再読み込みしますか？"))) return;
        reload.disabled = true;
        void refreshForm().catch((err) => showError(error, err)).finally(() => { reload.disabled = false; });
    });
    reload.hidden = true;
    error.after(reload);
    function applyReadOnly() {
        for (const input of controls.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")) {
            input.readOnly = stale;
        }
        for (const action of controls.querySelectorAll<HTMLButtonElement>("[data-collection-write]")) {
            action.disabled = stale;
        }
        for (const action of additionalWrites) action.disabled = stale;
    }
    async function refreshForm() {
        controls.disabled = true;
        try {
            await refresh();
            stale = false;
            error.hidden = true;
            reload.hidden = true;
        } finally {
            controls.disabled = false;
            applyReadOnly();
        }
    }
    const session: EditorSession = {
        isDirty,
        async collectionChanged() {
            if (isDirty()) {
                stale = true;
                controls.disabled = false;
                applyReadOnly();
                showError(error, uiText("The collection changed while this form had unsaved edits. Reload the form before saving.", "フォームに未保存の変更がある間にコレクションが変更されました。保存前にフォームを再読み込みしてください。"));
                reload.hidden = false;
            } else {
                try {
                    await refreshForm();
                } catch (err) {
                    stale = true;
                    applyReadOnly();
                    showError(error, err);
                    reload.hidden = false;
                }
            }
        },
    };
    return { session, isStale: () => stale, applyReadOnly };
}
