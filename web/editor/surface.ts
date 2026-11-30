import type NoteEditor from "@anki/editor/NoteEditor.svelte";
import type { BrowserEditor } from "@anki/editor/NoteEditor.svelte";
import { flushSync, mount, unmount } from "svelte";
import UpstreamScreen from "../UpstreamScreen.svelte";
import EditorSurface from "./EditorSurface.svelte";

export function mountSurface(
    target: HTMLElement, fields: HTMLElement[], inputs: HTMLTextAreaElement[],
    tags: HTMLInputElement, tagControl: HTMLElement, draft: BrowserEditor, signal: AbortSignal,
) {
    let editor: NoteEditor;
    let timer: number | undefined;
    const screen = flushSync(() => mount(UpstreamScreen, {
        target,
        props: {
            screen: EditorSurface,
            props: { draft, fields, tags: tagControl, ready: (instance: NoteEditor) => { editor = instance; } },
        },
    }));
    const pending = new Map<number, string>();
    let pendingTags: string[] | undefined;

    function flush() {
        window.clearTimeout(timer);
        for (const [index, value] of pending) editor.setField(index, value);
        if (pendingTags) editor.setTags(pendingTags);
        pending.clear();
        pendingTags = undefined;
    }
    function debounce() {
        window.clearTimeout(timer);
        timer = window.setTimeout(flush, 600);
    }
    inputs.forEach((input, index) => input.addEventListener("input", () => {
        pending.set(index, input.value);
        debounce();
    }, { signal }));
    tags.addEventListener("input", () => {
        pendingTags = tags.value.trim().split(/\s+/).filter(Boolean);
        debounce();
    }, { signal });
    signal.addEventListener("abort", () => {
        window.clearTimeout(timer);
        void unmount(screen);
    }, { once: true });

    return () => {
        flush();
        return editor.readDraft();
    };
}
