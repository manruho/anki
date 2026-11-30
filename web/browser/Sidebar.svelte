<script lang="ts">
    import {
        actionsNew, browsingAddedToday, browsingAgainToday, browsingAnyFlag, browsingBuried,
        browsingEditedToday, browsingSidebar, browsingSidebarCardState, browsingSidebarCardStateReview,
        browsingSidebarDecks, browsingSidebarDueToday, browsingSidebarFlags, browsingSidebarNotetypes,
        browsingSidebarSavedSearches, browsingSidebarTags, browsingSidebarUntagged, browsingStudiedToday,
        browsingSuspended, browsingToday, browsingWholeCollection, schedulingLearning,
    } from "@generated/ftl";
    import { flags } from "./backend";
    import type { Filter, sidebarData } from "./backend";
    import { uiText } from "../ui-i18n";

    let { data, busy, current, choose }: {
        data: Awaited<ReturnType<typeof sidebarData>>;
        busy: boolean;
        current: string;
        choose: (label: string, filter: Filter) => void;
    } = $props();

    type Item = { label: string; filter: Filter; depth?: number };
    const raw = (label: string, text: string): Item => ({ label, filter: { case: "parsableText", value: text } });
    const tree = (caseName: "deck" | "tag", name: string): Item => {
        const path = name.split("::");
        return { label: path.at(-1)!, filter: { case: caseName, value: name }, depth: path.length - 1 };
    };
    const groups = $derived([
        { title: browsingSidebarSavedSearches(), open: true, items: [raw(browsingWholeCollection(), "")] },
        { title: browsingToday(), open: true, items: [
            raw(browsingAddedToday(), "added:1"), raw(browsingStudiedToday(), "rated:1"),
            raw(browsingAgainToday(), "rated:1:1"), raw(browsingEditedToday(), "edited:1"),
            raw(browsingSidebarDueToday(), "prop:due=0"),
        ] },
        { title: browsingSidebarCardState(), open: true, items: [
            raw(actionsNew(), "is:new"), raw(schedulingLearning(), "is:learn"),
            raw(browsingSidebarCardStateReview(), "is:review"), raw(browsingSuspended(), "is:suspended"),
            raw(browsingBuried(), "is:buried"),
        ] },
        { title: browsingSidebarFlags(), open: false, items: [
            raw(browsingAnyFlag(), "-flag:0"), ...flags.map((label, index) => raw(label(), `flag:${index}`)),
        ] },
        { title: browsingSidebarDecks(), open: true, items: data.decks.map(({ name }) => tree("deck", name)) },
        { title: browsingSidebarNotetypes(), open: false, items: data.notetypes.map(({ name }): Item => (
            { label: name, filter: { case: "note", value: name } }
        )) },
        { title: browsingSidebarTags(), open: false, items: [
            raw(browsingSidebarUntagged(), "tag:none"), ...data.tags.map((name) => tree("tag", name)),
        ] },
    ]);
</script>

<aside aria-label={browsingSidebar()}>
    <h2>{browsingSidebar()}</h2>
    {#each groups as group (group.title)}
        <details open={group.open}>
            <summary>{group.title}</summary>
            {#each group.items as item}
                {@const key = `${group.title}:${item.filter.value}`}
                <button type="button" disabled={busy} aria-current={current === key ? "true" : undefined}
                    style:--depth={Math.min(item.depth ?? 0, 5)}
                    onclick={() => choose(key, item.filter)}>{item.label}</button>
            {:else}
                <small>{uiText("None", "なし")}</small>
            {/each}
        </details>
    {/each}
</aside>

<style>
    aside { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 14px 10px;
        max-height: 600px; overflow: auto; }
    h2 { color: var(--muted); margin: 0 6px 10px; font-size: .78rem; text-transform: uppercase; letter-spacing: .08em; }
    details { border-top: 1px solid var(--line); padding-block: 4px; }
    summary { font-weight: 700; cursor: pointer; padding: 4px 6px; font-size: .86rem; }
    button, small { display: block; width: 100%; text-align: start; overflow-wrap: anywhere; padding: 3px 8px; }
    button { padding-inline-start: calc(18px + var(--depth) * 12px); color: var(--ink);
        background: transparent; font-size: .86rem; border: 0; border-radius: 6px; }
    button:hover, button[aria-current] { background: var(--blue-soft); color: var(--accent); }
    button[aria-current] { font-weight: 700; }
    small { color: var(--muted); }
</style>
