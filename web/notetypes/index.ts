import {
    addNotetype, addNotetypeLegacy, clozeNumbersInNote, getNote, getNotetype, getNotetypeNamesAndCounts, getStockNotetypeLegacy,
    newNote, removeNotetype, renderUncommittedCard, updateNotetype,
} from "../../.build/generated/backend";
import { Notetype_Config_Kind, Notetype_Field, Notetype_Template, StockNotetype_Kind, type Notetype } from "../../.build/generated/anki/notetypes_pb";
import type { RenderCardResponse } from "../../.build/generated/anki/card_rendering_pb";
import { UInt32 } from "../../.build/generated/anki/generic_pb";
import type { Note } from "../../.build/generated/anki/notes_pb";
import { saveCollection } from "../../.build/generated/post";
import { button, collectionWrite, element, errors, label, readOnly, row, select, showError, status, watchCollection, type EditorDeps, type EditorSession } from "../editor/ui";
import { uiText } from "../ui-i18n";

const stock = [
    [StockNotetype_Kind.BASIC, uiText("Basic", "基本")],
    [StockNotetype_Kind.BASIC_AND_REVERSED, uiText("Basic (and reversed card)", "基本（裏面カード付き）")],
    [StockNotetype_Kind.BASIC_OPTIONAL_REVERSED, uiText("Basic (optional reversed card)", "基本（裏面カード任意）")],
    [StockNotetype_Kind.BASIC_TYPING, uiText("Basic (type in the answer)", "基本（答えを入力）")],
    [StockNotetype_Kind.CLOZE, uiText("Cloze", "穴埋め")],
    [StockNotetype_Kind.IMAGE_OCCLUSION, uiText("Image Occlusion", "画像おおい隠し")],
] as const;

export async function mount(container: HTMLElement, deps: EditorDeps & {
    renderPreview(card: RenderCardResponse, ordinal: number, questionSide: boolean): Promise<string>;
}): Promise<EditorSession> {
    const controls = element("fieldset");
    const existing = element("select");
    const details = element("div");
    const error = errors();
    const message = status();
    const stockChoice = select(stock.map(([value, name]) => ({ value: String(value), name })));
    const stockName = element("input");
    stockName.placeholder = uiText("e.g. Vocabulary", "例: 単語");
    const create = element("form");
    const createButton = collectionWrite(element("button", uiText("Add from stock", "標準から追加")));
    stockName.required = true;
    create.append(row(label(uiText("Stock note type", "標準ノートタイプ"), stockChoice), label(uiText("New note type name", "新しいノートタイプ名"), stockName), createButton));
    const retry = button(uiText("Retry saving", "保存を再試行"), () => void run(persist));
    retry.hidden = true;
    controls.append(create, row(label(uiText("Manage note type", "ノートタイプを管理"), existing)), details);
    container.append(element("h1", uiText("Note types", "ノートタイプ")), error, message, retry, controls);

    let draft: Notetype | undefined;
    let original: Notetype | undefined;
    let sample: Note;
    let previewNoteId = "";
    let pending: (() => Promise<void>) | undefined;
    let previewRevision = 0;
    let previewTimer: number | undefined;
    const watcher = watchCollection(error, controls,
        () => !!pending || !!draft && !draft.equals(original) || !!stockName.value || !!details.querySelector<HTMLInputElement>("[data-clone-name]")?.value,
        async () => {
            pending = undefined;
            stockName.value = "";
            retry.hidden = true;
            message.textContent = "";
            await reload(draft?.id);
        }, [retry]);

    async function run(action: () => Promise<void>) {
        if (watcher.isStale()) return;
        controls.disabled = true;
        retry.disabled = true;
        try {
            await deps.withCollection(async () => {
                if (watcher.isStale() || !container.isConnected) return;
                error.hidden = true;
                message.textContent = "";
                await action();
            });
        } catch (err) {
            showError(error, err);
        } finally {
            controls.disabled = !watcher.isStale() && !!pending;
            retry.disabled = watcher.isStale();
            retry.hidden = watcher.isStale() || !pending;
        }
    }
    async function persist() {
        await saveCollection();
        const complete = pending!;
        pending = undefined;
        deps.changed();
        await complete();
    }
    async function reload(id?: bigint) {
        const { entries } = await getNotetypeNamesAndCounts({}, readOnly);
        existing.replaceChildren(...entries.map(({ name, id, useCount }) => new Option(uiText(`${name} · ${useCount} notes`, `${name} · ${useCount} 件のノート`), String(id))));
        if (id !== undefined && entries.some((entry) => entry.id === id)) existing.value = String(id);
        if (!existing.value) {
            draft = original = undefined;
            details.replaceChildren();
            return;
        }
        await load(BigInt(existing.value));
    }
    async function load(id: bigint) {
        const [type, note] = await Promise.all([getNotetype({ ntid: id }, readOnly), newNote({ ntid: id }, readOnly)]);
        if (draft?.id !== id) previewNoteId = "";
        original = type;
        draft = type.clone();
        sample = note;
        render(0);
    }
    const canLeave = () => !draft || draft.equals(original) || confirm(uiText("Discard your unsaved note type changes?", "保存されていないノートタイプの変更を破棄しますか？"));
    existing.onchange = () => {
        const value = existing.value;
        if (watcher.isStale()) {
            if (draft) existing.value = String(draft.id);
            return;
        }
        if (canLeave()) void run(async () => {
            try {
                await load(BigInt(value));
            } finally {
                if (draft) existing.value = String(draft.id);
            }
        });
        else if (draft) existing.value = String(draft.id);
    };
    create.onsubmit = (event) => {
        event.preventDefault();
        if (!canLeave()) return;
        void run(async () => {
            const name = stockName.value.trim();
            if (!name) throw new Error(uiText("Enter a name for the new note type.", "新しいノートタイプ名を入力してください。"));
            const { json } = await getStockNotetypeLegacy({ kind: Number(stockChoice.value) }, readOnly);
            const model = JSON.parse(new TextDecoder().decode(json));
            model.id = 0;
            model.name = name;
            const { id } = await addNotetypeLegacy({ json: new TextEncoder().encode(JSON.stringify(model)) }, readOnly);
            pending = async () => {
                stockName.value = "";
                await reload(id);
                message.textContent = uiText("Note type added.", "ノートタイプを追加しました。");
            };
            await persist();
        });
    };

    function render(templateIndex: number) {
        const type = draft!;
        const form = element("form");
        const name = element("input");
        name.value = type.name;
        name.required = true;
        name.oninput = () => type.name = name.value;
        const cloneName = element("input");
        cloneName.dataset.cloneName = "";
        cloneName.placeholder = uiText(`${type.name} copy`, `${type.name} のコピー`);
        const clone = collectionWrite(button(uiText("Clone", "複製"), () => void run(async () => {
            const copy = type.clone();
            copy.id = 0n;
            copy.name = cloneName.value.trim() || uiText(`${type.name} copy`, `${type.name} のコピー`);
            if (copy.config) copy.config.originalId = undefined;
            const { id } = await addNotetype(copy, readOnly);
            pending = async () => {
                await reload(id);
                message.textContent = uiText("Note type cloned.", "ノートタイプを複製しました。");
            };
            await persist();
        })));
        const remove = collectionWrite(button(uiText("Delete note type", "ノートタイプを削除"), () => {
            if (!confirm(uiText(`Delete “${original!.name}” and all notes and cards that use it?`, `「${original!.name}」とそれを使用するすべてのノート・カードを削除しますか？`))) return;
            void run(async () => {
                await removeNotetype({ ntid: type.id }, readOnly);
                pending = async () => {
                    await reload();
                    message.textContent = uiText("Note type deleted.", "ノートタイプを削除しました。");
                };
                await persist();
            });
        }));
        form.append(label(uiText("Note type name", "ノートタイプ名"), name));

        const fields = element("section");
        fields.append(element("h2", uiText("Fields", "フィールド")));
        type.fields.forEach((field, index) => {
            const fieldName = element("input");
            fieldName.value = field.name;
            fieldName.required = true;
            fieldName.oninput = () => field.name = fieldName.value;
            function move(offset: number) {
                if (watcher.isStale()) return;
                const to = index + offset;
                [type.fields[index], type.fields[to]] = [type.fields[to], type.fields[index]];
                render(templateIndex);
                details.querySelector<HTMLInputElement>(`[data-field-index="${to}"]`)?.focus();
            }
            fieldName.dataset.fieldIndex = String(index);
            const up = button("↑", () => move(-1));
            up.disabled = index === 0;
            up.setAttribute("aria-label", uiText(`Move field ${index + 1} up`, `フィールド ${index + 1} を上へ移動`));
            const down = button("↓", () => move(1));
            down.disabled = index === type.fields.length - 1;
            down.setAttribute("aria-label", uiText(`Move field ${index + 1} down`, `フィールド ${index + 1} を下へ移動`));
            const drop = button(uiText("Delete", "削除"), () => {
                if (watcher.isStale()) return;
                if (field.ord && !confirm(uiText(`Delete field “${field.name}” and its contents when you save?`, `保存時にフィールド「${field.name}」とその内容を削除しますか？`))) return;
                type.fields.splice(index, 1);
                render(templateIndex);
            });
            drop.disabled = type.fields.length === 1 || !!field.config?.preventDeletion;
            drop.setAttribute("aria-label", uiText(`Delete field ${index + 1}`, `フィールド ${index + 1} を削除`));
            fields.append(row(label(uiText(`Field ${index + 1}`, `フィールド ${index + 1}`), fieldName), up, down, drop));
        });
        fields.append(button(uiText("Add field", "フィールドを追加"), () => {
            if (watcher.isStale()) return;
            type.fields.push(new Notetype_Field({ config: {} }));
            render(templateIndex);
            details.querySelector<HTMLInputElement>(`[data-field-index="${type.fields.length - 1}"]`)?.focus();
        }));

        const templates = element("section");
        const picker = select(type.templates.map(({ name }, index) => ({ name: name || uiText(`Card ${index + 1}`, `カード ${index + 1}`), value: String(index) })), String(templateIndex));
        picker.onchange = () => render(Number(picker.value));
        const add = button(uiText("Add template", "テンプレートを追加"), () => {
            if (watcher.isStale()) return;
            type.templates.push(new Notetype_Template({ name: uiText(`Card ${type.templates.length + 1}`, `カード ${type.templates.length + 1}`), config: {} }));
            render(type.templates.length - 1);
        });
        add.disabled = type.config?.kind === Notetype_Config_Kind.CLOZE;
        const template = type.templates[templateIndex];
        const drop = button(uiText("Delete template", "テンプレートを削除"), () => {
            if (watcher.isStale()) return;
            if (template.ord && !confirm(uiText(`Delete template “${template.name}” and its cards when you save?`, `保存時にテンプレート「${template.name}」とそのカードを削除しますか？`))) return;
            type.templates.splice(templateIndex, 1);
            render(Math.min(templateIndex, type.templates.length - 1));
        });
        drop.disabled = type.templates.length === 1;
        templates.append(element("h2", uiText("Card templates", "カードテンプレート")), row(label(uiText("Template", "テンプレート"), picker), add, drop));
        const templateName = element("input");
        templateName.required = true;
        templateName.value = template.name;
        templateName.oninput = () => {
            template.name = templateName.value;
            picker.options[templateIndex].textContent = templateName.value || uiText(`Card ${templateIndex + 1}`, `カード ${templateIndex + 1}`);
        };
        templates.append(label(uiText("Template name", "テンプレート名"), templateName));

        const css = type.config!;
        const config = template.config!;
        function source(text: string, value: string, update: (value: string) => void) {
            const input = element("textarea");
            input.className = "editing-source";
            input.spellcheck = false;
            input.rows = 4;
            input.value = value;
            input.oninput = () => {
                update(input.value);
                updatePreview();
            };
            return label(text, input);
        }
        templates.append(source(uiText("Front template", "表面テンプレート"), config.qFormat, (value) => config.qFormat = value),
            source(uiText("Back template", "裏面テンプレート"), config.aFormat, (value) => config.aFormat = value),
            source(uiText("Card CSS", "カード CSS"), css.css, (value) => css.css = value));

        const preview = element("section");
        const frame = element("iframe");
        frame.title = uiText("Card preview", "カードプレビュー");
        frame.setAttribute("sandbox", "");
        frame.referrerPolicy = "no-referrer";
        const sides = select([{ value: "front", name: uiText("Front", "表面") }, { value: "back", name: uiText("Back", "裏面") }]);
        sides.onchange = () => updatePreview();
        const noteId = element("input");
        noteId.inputMode = "numeric";
        noteId.placeholder = uiText("Sample content", "サンプル内容");
        noteId.value = previewNoteId;
        noteId.oninput = () => {
            previewNoteId = noteId.value.trim();
            updatePreview();
        };
        const previewStatus = status();
        preview.append(element("h2", uiText("Live preview", "ライブプレビュー")), label(uiText("Preview side", "プレビュー面"), sides),
            label(uiText("Preview note ID", "プレビューするノート ID"), noteId),
            element("p", uiText("Leave the note ID blank for sample content. Save field changes to preview them.", "ノート ID を空にするとサンプル内容を表示します。フィールド変更は保存後にプレビューできます。")), previewStatus, frame);
        function updatePreview() {
            window.clearTimeout(previewTimer);
            const revision = ++previewRevision;
            // Defer while the user is typing and ignore results for an older draft.
            previewTimer = window.setTimeout(async () => {
                try {
                    let note = sample;
                    let cardOrd = templateIndex;
                    let previewTemplate = template;
                    const id = previewNoteId;
                    if (id) {
                        if (!/^[1-9]\d*$/.test(id)) throw new Error(uiText("Enter a valid note ID.", "有効なノート ID を入力してください。"));
                        note = await getNote({ nid: BigInt(id) }, readOnly);
                        if (note.notetypeId !== type.id) throw new Error(uiText("Choose a note that uses this note type.", "このノートタイプを使用するノートを選択してください。"));
                        if (type.config?.kind === Notetype_Config_Kind.CLOZE) {
                            const { numbers } = await clozeNumbersInNote(note, readOnly);
                            const firstCloze = numbers.sort((a, b) => a - b).find((number) => number > 0);
                            if (firstCloze !== undefined) {
                                cardOrd = firstCloze - 1;
                                previewTemplate = template.clone();
                                previewTemplate.ord = new UInt32({ val: cardOrd });
                            }
                        }
                    }
                    const rendered = await renderUncommittedCard({
                        note, cardOrd, template: previewTemplate, fillEmpty: !id, partialRender: true,
                    }, readOnly);
                    rendered.css = css.css;
                    const html = await deps.renderPreview(rendered, cardOrd, sides.value === "front");
                    if (revision !== previewRevision || !frame.isConnected) return;
                    frame.srcdoc = html;
                    frame.hidden = false;
                    previewStatus.textContent = "";
                } catch (err) {
                    if (revision !== previewRevision || !frame.isConnected) return;
                    frame.hidden = true;
                    previewStatus.textContent = err instanceof Error ? err.message : String(err);
                }
            }, 250);
        }
        frame.hidden = true;
        const save = collectionWrite(element("button", uiText("Save note type", "ノートタイプを保存")));
        save.className = "primary";
        const templateLayout = row(templates, preview);
        templateLayout.classList.add("editing-template-layout");
        form.append(fields, templateLayout, save);
        form.onsubmit = (event) => {
            event.preventDefault();
            void run(async () => {
                if (!type.name.trim() || type.fields.some(({ name }) => !name.trim()) || type.templates.some(({ name }) => !name.trim())) {
                    throw new Error(uiText("Enter a name for the note type and every field and template.", "ノートタイプ、すべてのフィールド、テンプレートの名前を入力してください。"));
                }
                await updateNotetype(type, readOnly);
                pending = async () => {
                    await reload(type.id);
                    if (templateIndex > 0) render(templateIndex);
                    message.textContent = uiText("Note type saved.", "ノートタイプを保存しました。");
                };
                await persist();
            });
        };
        details.replaceChildren(form, row(label(uiText("Clone name", "複製名"), cloneName), clone, remove));
        if (watcher.isStale()) watcher.applyReadOnly();
        updatePreview();
    }

    await reload();
    return watcher.session;
}
