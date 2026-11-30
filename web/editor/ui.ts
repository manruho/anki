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
}

export function watchCollection(
    error: HTMLElement, controls: HTMLFieldSetElement, isDirty: () => boolean, refresh: () => Promise<void>,
) {
    let stale = false;
    const reload = button("Reload form", () => {
        if (!confirm("Discard your unsaved changes and reload the form?")) return;
        reload.disabled = true;
        void refreshForm().catch((err) => showError(error, err)).finally(() => { reload.disabled = false; });
    });
    reload.hidden = true;
    error.after(reload);
    async function refreshForm() {
        controls.disabled = true;
        await refresh();
        stale = false;
        controls.disabled = false;
        error.hidden = true;
        reload.hidden = true;
    }
    const session: EditorSession = {
        isDirty,
        async collectionChanged() {
            if (isDirty()) {
                stale = true;
                controls.disabled = true;
                showError(error, "The collection changed while this form had unsaved edits. Reload the form before saving.");
                reload.hidden = false;
            } else {
                try {
                    await refreshForm();
                } catch (err) {
                    stale = true;
                    showError(error, err);
                    reload.hidden = false;
                }
            }
        },
    };
    return { session, isStale: () => stale };
}
