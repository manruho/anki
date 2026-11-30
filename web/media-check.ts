import { checkMedia, emptyTrash, restoreTrash, trashMediaFiles } from "../.build/generated/backend";

export function initMediaCheck(run: (action: () => Promise<void>) => Promise<void>) {
    const dialog = document.querySelector<HTMLDialogElement>("#media-dialog")!;
    const report = dialog.querySelector<HTMLElement>("pre")!;
    const trash = dialog.querySelector<HTMLButtonElement>("#trash-unused")!;
    const restore = dialog.querySelector<HTMLButtonElement>("#restore-media")!;
    const remove = dialog.querySelector<HTMLButtonElement>("#empty-media-trash")!;
    let unused: string[] = [];

    async function refresh() {
        trash.hidden = restore.hidden = remove.hidden = true;
        const result = await checkMedia({});
        unused = result.unused;
        trash.hidden = !result.unused.length;
        restore.hidden = remove.hidden = !result.haveTrash;
        report.textContent = result.report;
    }

    document.querySelector<HTMLButtonElement>("#check-media")!.onclick = () => void run(async () => {
        await refresh();
        dialog.showModal();
    });
    trash.onclick = () => void run(async () => {
        await trashMediaFiles({ fnames: unused });
        await refresh();
    });
    restore.onclick = () => void run(async () => {
        await restoreTrash({});
        await refresh();
    });
    remove.onclick = () => {
        if (!window.confirm("Permanently delete all files in the media trash? This cannot be undone.")) return;
        void run(async () => {
            await emptyTrash({});
            await refresh();
        });
    };
    dialog.querySelector<HTMLButtonElement>("[data-close-dialog]")!.onclick = () => dialog.close();
}
