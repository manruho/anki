<script lang="ts">
    import { onMount } from "svelte";
    import NoteEditor, { type BrowserEditor } from "@anki/editor/NoteEditor.svelte";

    export let draft: BrowserEditor;
    export let fields: HTMLElement[];
    export let tags: HTMLElement;
    export let ready: (editor: NoteEditor) => void;

    let editor: NoteEditor;
    onMount(() => ready(editor));

    function place(target: HTMLElement, content: HTMLElement) {
        target.append(content);
    }
</script>

<NoteEditor browser={draft} bind:this={editor}>
    <div slot="browser-field" let:index use:place={fields[index]}></div>
    <div slot="browser-tags" use:place={tags}></div>
</NoteEditor>
