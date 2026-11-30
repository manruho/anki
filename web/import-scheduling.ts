import { getAllConfig, setConfigJson } from "../.build/generated/backend";

const preferenceKey = "ankiWebApkgSchedulingV1";

export async function readApkgScheduling(): Promise<boolean> {
    const { json } = await getAllConfig({}, { persist: false });
    return JSON.parse(new TextDecoder().decode(json))[preferenceKey] !== false;
}

export async function saveApkgScheduling(includeScheduling: boolean): Promise<void> {
    await setConfigJson({
        key: preferenceKey,
        valueJson: new TextEncoder().encode(JSON.stringify(includeScheduling)),
        undoable: false,
    }, { alertOnError: false });
}
