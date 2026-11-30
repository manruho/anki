<script lang="ts">
    import * as tr from "@generated/ftl";
    import { untrack } from "svelte";
    import { addProfile, deleteProfile, listProfiles, renameProfile, selectProfile } from "./browser-settings";

    let { activeId, translated }: { activeId: string; translated: boolean } = $props();
    let profiles = $state(listProfiles());
    let selectedId = $state(untrack(() => activeId));
    let selected = $derived(profiles.find((profile) => profile.id === selectedId));
    let name = $state("");
    let error = $state("");
    let busy = $state(false);

    async function run(action: () => void | Promise<void>): Promise<void> {
        if (busy) return;
        busy = true;
        error = "";
        try {
            await action();
        } catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
        } finally {
            busy = false;
        }
    }

    function submit(event: SubmitEvent, action: () => void): void {
        event.preventDefault();
        void run(action);
    }

    function renameSelected(): void {
        if (!selected) return;
        const name = window.prompt(translated ? tr.actionsNewName() : "New name:", selected.name);
        if (name === null) return;
        void run(() => {
            renameProfile(selectedId, name);
            profiles = listProfiles();
        });
    }

    function deleteSelected(): void {
        if (!selected) return;
        const confirmation = translated
            ? tr.qtMiscAllCardsNotesAndMediaFor2({ name: selected.name })
            : `Permanently delete “${selected.name}” and all its cards, media, and local backups?`;
        if (!window.confirm(confirmation)) return;
        void run(async () => {
            await deleteProfile(selectedId);
            profiles = listProfiles();
            selectedId = activeId;
        });
    }
</script>

<form class="web-settings" onsubmit={(event) => submit(event, () => selectProfile(selectedId))}>
    <fieldset disabled={busy}>
        <legend>{translated ? tr.profilesProfiles() : "Profiles"}</legend>
        <label>
            {translated ? tr.profilesProfiles() : "Profiles"}
            <select bind:value={selectedId}>
                {#each profiles as profile (profile.id)}
                    <option value={profile.id}>{profile.name}</option>
                {/each}
            </select>
        </label>
        <button type="submit" disabled={selectedId === activeId}>{translated ? tr.profilesOpen() : "Open"}</button>
        <button type="button" disabled={!selected} onclick={renameSelected}>{translated ? tr.actionsRename() : "Rename"}</button>
        <button type="button" disabled={!selectedId || selectedId === activeId} onclick={deleteSelected}>{translated ? tr.actionsDelete() : "Delete"}</button>
    </fieldset>
</form>
<form class="web-settings" onsubmit={(event) => submit(event, () => addProfile(name))}>
    <fieldset disabled={busy}>
        <legend>{translated ? tr.actionsAdd() : "Add profile"}</legend>
        <label>{translated ? tr.actionsName() : "Name:"} <input type="text" bind:value={name} required /></label>
        <button type="submit" disabled={!name.trim()}>{translated ? tr.actionsAdd() : "Add"}</button>
    </fieldset>
    {#if error}<p role="alert">{error}</p>{/if}
</form>
