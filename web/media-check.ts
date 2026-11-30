import { uiText } from "./ui-i18n";
import { checkMedia, emptyTrash, restoreTrash, trashMediaFiles } from "../.build/generated/backend";

const options = { alertOnError: false };

export function initMediaCheck(
    run: (action: () => Promise<void>) => Promise<void>, checked: () => Promise<void>,
) {
    const dialog = document.querySelector<HTMLDialogElement>("#media-dialog")!;
    const report = dialog.querySelector<HTMLElement>("pre")!;
    const error = dialog.querySelector<HTMLElement>("[role='alert']")!;
    const trash = dialog.querySelector<HTMLButtonElement>("#trash-unused")!;
    const restore = dialog.querySelector<HTMLButtonElement>("#restore-media")!;
    const remove = dialog.querySelector<HTMLButtonElement>("#empty-media-trash")!;
    let unused: string[] = [];

    function runMaintenance(action: () => Promise<void>) {
        void run(async () => {
            error.hidden = true;
            try {
                await action();
            } catch (cause) {
                error.textContent = cause instanceof Error ? cause.message : String(cause);
                error.hidden = false;
                throw cause;
            }
        });
    }

    async function refresh() {
        trash.hidden = restore.hidden = remove.hidden = true;
        const result = await checkMedia({}, options);
        await checked();
        unused = result.unused;
        trash.hidden = !result.unused.length;
        restore.hidden = remove.hidden = !result.haveTrash;
        report.textContent = result.report;
    }

    document.querySelector<HTMLButtonElement>("#check-media")!.onclick = () => runMaintenance(async () => {
        await refresh();
        dialog.showModal();
    });
    trash.onclick = () => runMaintenance(async () => {
        await trashMediaFiles({ fnames: unused }, options);
        await refresh();
    });
    restore.onclick = () => runMaintenance(async () => {
        await restoreTrash({}, options);
        await refresh();
    });
    remove.onclick = () => {
        if (!window.confirm(uiText("Permanently delete all files in the media trash? This cannot be undone.", "メディアのゴミ箱内のすべてのファイルを完全に削除しますか？この操作は元に戻せません。"))) return;
        runMaintenance(async () => {
            await emptyTrash({}, options);
            await refresh();
        });
    };
    dialog.querySelector<HTMLButtonElement>("[data-close-dialog]")!.onclick = () => dialog.close();
}
