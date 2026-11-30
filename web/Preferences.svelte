<script lang="ts">
    import { setPreferences } from "@generated/backend";
    import type { Preferences } from "@generated/anki/config_pb";
    import * as tr from "@generated/ftl";
    import { untrack } from "svelte";
    import { browserLocales, selectedLocale, selectLocale } from "./browser-settings";

    let { preferences, onSaved }: { preferences: Preferences; onSaved: () => void } = $props();
    let scheduling = $state(untrack(() => ({ ...preferences.scheduling! })));
    let reviewing = $state(untrack(() => ({ ...preferences.reviewing! })));
    let editing = $state(untrack(() => ({ ...preferences.editing! })));
    let minutes = $state(scheduling.learnAheadSecs / 60);
    let legacyTimezone = $state(!scheduling.newTimezone);
    let locale = $state(selectedLocale());
    let saving = $state(false);
    let saved = $state(false);
    let error = $state("");
    let localeError = $state("");

    async function save(event: SubmitEvent): Promise<void> {
        event.preventDefault();
        if (saving) return;
        saving = true;
        saved = false;
        error = "";
        try {
            await setPreferences({
                scheduling: { ...scheduling, learnAheadSecs: Math.round(minutes * 60), newTimezone: !legacyTimezone },
                reviewing,
                editing,
            }, { alertOnError: false });
            saved = true;
            onSaved();
        } catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
        } finally {
            saving = false;
        }
    }

    function changeLanguage(event: SubmitEvent): void {
        event.preventDefault();
        try {
            selectLocale(locale);
        } catch (failure) {
            localeError = failure instanceof Error ? failure.message : String(failure);
        }
    }
</script>

<form class="web-settings" aria-label={tr.preferencesLanguage()} onsubmit={changeLanguage}>
    <fieldset>
        <legend>{tr.preferencesLanguage()}</legend>
        <label>
            {tr.preferencesLanguage()}
            <select bind:value={locale}>
                <option value="">{tr.deckConfigDefaultName()}</option>
                {#each browserLocales as language (language.id)}
                    <option value={language.id} lang={language.id}>{language.name}</option>
                {/each}
            </select>
        </label>
        <button type="submit" disabled={locale === selectedLocale()}>{tr.actionsSave()}</button>
        {#if localeError}<p role="alert">{localeError}</p>{/if}
    </fieldset>
</form>

<form class="web-settings" aria-label={tr.preferencesPreferences()} onsubmit={save}>
    <fieldset disabled={saving}>
        <legend>{tr.preferencesScheduling()}</legend>
        <label>
            {tr.preferencesNextDayStartsAt()}
            <input type="number" required min="0" max="23" bind:value={scheduling.rollover} />
            {tr.preferencesHoursPastMidnight()}
        </label>
        <label>
            {tr.preferencesLearnAheadLimit()}
            <input type="number" required min="0" max="999" bind:value={minutes} />
            {tr.preferencesMins()}
        </label>
        <label><input type="checkbox" bind:checked={legacyTimezone} /> {tr.preferencesLegacyTimezoneHandling()}</label>
    </fieldset>
    <fieldset disabled={saving}>
        <legend>{tr.preferencesReview()}</legend>
        <label><input type="checkbox" bind:checked={reviewing.showRemainingDueCounts} /> {tr.preferencesShowRemainingCardCount()}</label>
        <label><input type="checkbox" bind:checked={reviewing.showIntervalsOnButtons} /> {tr.preferencesShowNextReviewTimeAboveAnswer()}</label>
        <label><input type="checkbox" bind:checked={reviewing.loadBalancerEnabled} /> {tr.actionsToggleLoadBalancer()}</label>
    </fieldset>
    <fieldset disabled={saving}>
        <legend>{tr.preferencesGeneral()}</legend>
        <label><input type="checkbox" bind:checked={editing.ignoreAccentsInSearch} /> {tr.preferencesIgnoreAccentsInSearch()}</label>
    </fieldset>
    <button type="submit" disabled={saving}>{tr.actionsSave()}</button>
    <p role="status">{saving ? tr.actionsProcessing() : saved ? tr.cardTemplatesChangesSaved() : ""}</p>
    {#if error}<p role="alert">{error}</p>{/if}
</form>
