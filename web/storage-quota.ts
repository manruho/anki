export async function checkStorageSpace(bytes: number): Promise<void> {
    const storage = await navigator.storage?.estimate?.().catch(() => undefined);
    if (!storage || !storage.quota || storage.usage === undefined) return;
    if (storage.quota - storage.usage < bytes) {
        throw new Error("Browser storage quota is too low for this media. Free up space in Offline & storage and retry.");
    }
}
