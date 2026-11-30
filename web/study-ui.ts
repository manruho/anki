export const readOnly = { persist: false };

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
}

export function action(text: string, click: () => void, className = "outlined"): HTMLButtonElement {
    const button = element("button", text);
    button.type = "button";
    button.className = className;
    button.onclick = click;
    return button;
}

export type Run = (operation: () => Promise<void>) => Promise<void>;
export type Commit = <T>(
    operation: () => Promise<T>,
    saved: (result: T) => Promise<void>,
    retryButton?: HTMLButtonElement,
) => Promise<void>;

export interface StudyActions {
    run: Run;
    commit: Commit;
    blocked: () => boolean;
}
