<script lang="ts">
    import * as tr from "@generated/ftl";
    import { addProfile, defaultProfile, readProfiles, selectProfile } from "./browser-settings";

    let { activeId, translated }: { activeId: string; translated: boolean } = $props();
    const { profiles } = readProfiles();
    let selectedId = $state(activeId);
    let name = $state("");
    let error = $state("");

    function submit(event: SubmitEvent, action: () => void): void {
        event.preventDefault();
        try {
            action();
        } catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
        }
    }
</script>

<form class="web-settings" onsubmit={(event) => submit(event, () => selectProfile(selectedId))}>
    <fieldset>
        <legend>{translated ? tr.profilesProfiles() : "Profiles"}</legend>
        <label>
            {translated ? tr.profilesProfiles() : "Profiles"}
            <select bind:value={selectedId}>
                {#each [defaultProfile, ...profiles] as profile (profile.id)}
                    <option value={profile.id}>{profile.name}</option>
                {/each}
            </select>
        </label>
        <button type="submit" disabled={selectedId === activeId}>{translated ? tr.profilesOpen() : "Open"}</button>
    </fieldset>
</form>
<form class="web-settings" onsubmit={(event) => submit(event, () => addProfile(name))}>
    <fieldset>
        <legend>Add profile</legend>
        <label>{translated ? tr.actionsName() : "Name:"} <input type="text" bind:value={name} required /></label>
        <button type="submit" disabled={!name.trim()}>{translated ? tr.actionsAdd() : "Add"}</button>
    </fieldset>
    {#if error}<p role="alert">{error}</p>{/if}
</form>
