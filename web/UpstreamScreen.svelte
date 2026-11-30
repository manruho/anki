<script lang="ts">
    import { setContext, type Component } from "svelte";
    import { modalsKey, touchDeviceKey } from "$lib/components/context-keys";

    const { screen: Screen, props }: { screen: Component<any>; props: Record<string, unknown> } = $props();

    setContext(modalsKey, new Map());
    setContext(touchDeviceKey, navigator.maxTouchPoints > 0);
</script>

<Screen {...props} />
