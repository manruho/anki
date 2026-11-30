import {
    addNote, changeNotetype, clozeNumbersInNote, defaultsForAdding, getChangeNotetypeInfo,
    getClozeFieldOrds, getDeckNames, getNote, getNotetype, getNotetypeNames, newNote,
    noteFieldsCheck, updateNotes,
} from "../../.build/generated/backend";
import { Note, NoteFieldsCheckResponse_State as FieldState } from "../../.build/generated/anki/notes_pb";
import type { Notetype } from "../../.build/generated/anki/notetypes_pb";
import { RetryEditorWrite } from "../../.build/generated/post";
import { bindAttachments, createMediaDraft, fieldImages } from "./media";
import { createFieldRecorder } from "./recording";
import { button, collectionWrite, element, errors, label, readOnly, row, select, showError, status, watchCollection, type EditorDeps, type EditorSession } from "./ui";

export interface AddSelection {
    deck: string;
    noteType: string;
}

const editorWrite = { editorWrite: true, alertOnError: false };

export async function mount(container: HTMLElement, deps: EditorDeps & {
    noteId?: bigint;
    selection?: AddSelection;
    signal: AbortSignal;
    refresh(selection?: AddSelection): Promise<void>;
}): Promise<EditorSession> {
    const error = errors();
    const message = status();
    const media = createMediaDraft(message);
    const heading = element("h1", deps.noteId === undefined ? "Add note" : "Edit note");
    const open = element("form");
    const idInput = element("input");
    idInput.required = true;
    idInput.inputMode = "numeric";
    idInput.pattern = "[1-9][0-9]*";
    idInput.placeholder = "e.g. 1700000000000";
    const openButton = element("button", "Open note");
    open.append(row(label("Note ID", idInput), openButton));
    open.onsubmit = (event) => {
        event.preventDefault();
        location.hash = `#edit-note/${idInput.value}`;
    };
    container.append(heading, open, error, message);

    const [names, defaults, decks, loadedNote] = await Promise.all([
        getNotetypeNames({}, readOnly),
        defaultsForAdding({}, readOnly),
        getDeckNames({ includeFiltered: false }, readOnly),
        deps.noteId === undefined ? undefined : getNote({ nid: deps.noteId }, readOnly),
    ]);
    const selectedType = names.entries.find(({ id }) => String(id) === deps.selection?.noteType);
    let note = loadedNote ?? await newNote({ ntid: selectedType?.id ?? defaults.notetypeId }, readOnly);
    let type: Notetype;
    let clozeFields: number[];
    const loadType = async (ntid: bigint) => {
        [type, { ords: clozeFields }] = await Promise.all([
            getNotetype({ ntid }, readOnly),
            getClozeFieldOrds({ ntid }, readOnly),
        ]);
    };
    await loadType(note.notetypeId);
    const { mountSurface } = await import("./surface");
    if (loadedNote) idInput.value = String(note.id);
    const choices = names.entries.map(({ id, name }) => ({ value: String(id), name }));
    const typeSelect = select(choices, String(note.notetypeId));
    const selectedDeck = decks.entries.find(({ id }) => String(id) === deps.selection?.deck);
    const deckSelect = select(decks.entries.map(({ id, name }) => ({ value: String(id), name })), String(selectedDeck?.id ?? defaults.deckId));
    const form = element("form");
    const controls = element("fieldset");
    const fields = element("div");
    const conversion = element("div");
    const tags = element("input");
    tags.placeholder = "Separate tags with spaces";
    const tagControl = label("Tags", tags);
    const submit = collectionWrite(element("button", loadedNote ? "Save changes" : "Add note"));
    submit.className = "primary";
    controls.append(row(label(loadedNote ? "Change note type" : "Note type", typeSelect),
        ...(!loadedNote ? [label("Deck", deckSelect)] : [])), conversion, fields, submit);
    controls.addEventListener("input", () => {
        if (!watcher.isStale()) error.hidden = true;
    });
    form.append(controls);
    container.append(form);

    let editors: HTMLTextAreaElement[] = [];
    let readDraft: () => Pick<Note, "fields" | "tags">;
    let pending: (() => Promise<void>) | undefined;
    let conversionOpen = false;
    let addFields: string[] = [];
    let fieldLifetime = new AbortController();
    const recorder = createFieldRecorder((err) => showError(error, err), () => {
        message.textContent = "Recording from the microphone…";
    });
    deps.signal.addEventListener("abort", () => {
        recorder.cancel();
        fieldLifetime.abort();
    }, { once: true });
    const submitLabel = submit.textContent;
    const watcher = watchCollection(error, controls,
        () => !!pending || recorder.active || conversionOpen || addFields.slice(editors.length).some(Boolean) || !note.equals(draft()),
        () => deps.refresh(loadedNote ? undefined : { deck: deckSelect.value, noteType: typeSelect.value }));
    const run = async (action: () => Promise<void>, retry = false) => {
        if (watcher.isStale()) return;
        controls.disabled = true;
        try {
            await deps.withCollection(async () => {
                if (watcher.isStale() || !container.isConnected) return;
                error.hidden = true;
                message.textContent = "";
                if (pending && !retry) return;
                await (pending ?? action)();
                pending = undefined;
            });
        } catch (err) {
            if (err instanceof RetryEditorWrite) {
                pending ??= action;
                showError(error, `${err.message} You can use Check media without leaving the editor, or empty media trash from Offline & storage, then retry saving.`);
            } else {
                pending = undefined;
                showError(error, err);
            }
        } finally {
            controls.disabled = false;
            for (const control of controls.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>("input,select,textarea,button")) {
                if (control !== submit) control.disabled = !watcher.isStale() && !!pending;
            }
            submit.disabled = conversionOpen && !pending;
            submit.textContent = pending ? "Retry saving" : submitLabel;
            if (watcher.isStale()) watcher.applyReadOnly();
        }
    };
    function draft(): Note {
        const copy = note.clone();
        Object.assign(copy, readDraft());
        return copy;
    }

    function renderFields(values = note.fields, tagValues = note.tags) {
        recorder.cancel();
        fieldLifetime.abort();
        fieldLifetime = new AbortController();
        if (deps.signal.aborted) return;
        typeSelect.value = String(note.notetypeId);
        tags.value = tagValues.join(" ");
        editors = type.fields.map((field, index) => {
            const input = element("textarea");
            input.setAttribute("aria-label", field.name);
            input.rows = 3;
            input.dir = field.config?.rtl ? "rtl" : "auto";
            input.value = values[index] ?? "";
            return input;
        });
        const views = editors.map((input, index) => {
            const field = type.fields[index];
            const group = element("div");
            const surround = (before: string, after: string) => {
                if (input.readOnly) return;
                const { selectionStart: start, selectionEnd: end } = input;
                const selection = input.value.slice(start, end);
                input.setRangeText(before + selection + after, start, end, "end");
                input.focus();
                if (!selection) input.setSelectionRange(start + before.length, start + before.length);
                input.dispatchEvent(new Event("input", { bubbles: true }));
            };
            const toolbar = row(
                button("Bold", () => surround("<b>", "</b>")),
                button("Italic", () => surround("<i>", "</i>")),
                button("Underline", () => surround("<u>", "</u>")),
            );
            if (clozeFields.includes(index)) toolbar.append(button("Cloze", () => void run(async () => {
                const { numbers } = await clozeNumbersInNote(draft(), readOnly);
                surround(`{{c${Math.max(0, ...numbers) + 1}::`, "}}");
            })));
            const canEdit = () => !controls.disabled && !input.disabled && !input.readOnly && input.isConnected;
            function attach(files: File[], offset?: number) {
                if (!files.length || !canEdit()) return;
                try {
                    media.attach(input, files, offset);
                    input.focus();
                } catch (err) {
                    showError(error, err);
                }
            }
            bindAttachments(input, toolbar, field.name, canEdit, attach);
            toolbar.append(recorder.control(index, field.name, canEdit, (file) => attach([file])));
            group.append(input, toolbar, fieldImages(input, fieldLifetime.signal, media));
            return group;
        });
        readDraft = mountSurface(fields, views, editors, tags, tagControl, {
            fields: type.fields.map(({ name }, index) => [name, values[index] ?? ""]),
            cloze: type.fields.map((_, index) => clozeFields.includes(index)),
            rtl: type.fields.map((field) => !!field.config?.rtl),
            tags: tagValues,
            canCollapseField: (index) => !recorder.isRecordingField(index),
        }, fieldLifetime.signal);
    }
    renderFields();

    function closeConversion() {
        conversionOpen = false;
        conversion.replaceChildren();
        typeSelect.value = String(note.notetypeId);
    }

    typeSelect.onchange = () => {
        if (watcher.isStale() || recorder.active) {
            typeSelect.value = String(note.notetypeId);
            if (recorder.active) showError(error, "Stop recording before changing the note type.");
            return;
        }
        void run(changeType);
    };
    async function changeType() {
        const next = BigInt(typeSelect.value);
        closeConversion();
        typeSelect.value = String(next);
        if (next === note.notetypeId) return;
        try {
            if (!loadedNote) {
                const previous = draft();
                const replacement = await newNote({ ntid: next }, readOnly);
                await loadType(next);
                addFields.splice(0, previous.fields.length, ...previous.fields);
                replacement.tags = note.tags;
                note = replacement;
                renderFields(addFields, previous.tags);
                return;
            }
            const info = await getChangeNotetypeInfo({ oldNotetypeId: note.notetypeId, newNotetypeId: next }, readOnly);
            const request = info.input!;
            function mapping(kind: string, from: string[], to: string[], defaults: number[]) {
                return to.map((name, index) => {
                    const choices = [{ value: "-1", name: "Nothing" }, ...from.map((name, index) => ({ value: String(index), name }))];
                    const picker = select(choices, String(defaults[index] ?? -1));
                    conversion.append(label(`${kind}: ${name}`, picker));
                    return picker;
                });
            }
            conversion.className = "editing-panel";
            conversion.append(element("p", "Map the old fields and cards to the new note type. Unmapped cards may be removed."));
            const fieldMap = mapping("Field", info.oldFieldNames, info.newFieldNames, request.newFields);
            const templateMap = request.isCloze ? [] : mapping("Card", info.oldTemplateNames, info.newTemplateNames, request.newTemplates);
            const apply = collectionWrite(button("Apply note type", () => void run(async () => {
                if (recorder.active) throw new Error("Stop recording before changing the note type.");
                request.noteIds = [note.id];
                request.newFields = fieldMap.map((picker) => Number(picker.value));
                request.newTemplates = templateMap.map((picker) => Number(picker.value));
                const assigned = request.newTemplates.filter((index) => index !== -1);
                if (new Set(assigned).size !== assigned.length) throw new Error("Map each old card to at most one new card.");
                if (!note.equals(draft()) && !confirm("Discard unsaved edits before changing the note type?")) return;
                await changeNotetype(request, editorWrite);
                deps.changed();
                note = await getNote({ nid: note.id }, readOnly);
                await loadType(note.notetypeId);
                closeConversion();
                renderFields();
                message.textContent = "Note type changed.";
            })));
            conversion.append(row(apply, button("Cancel", () => void run(async () => closeConversion()))));
            conversionOpen = true;
        } catch (err) {
            closeConversion();
            throw err;
        }
    }

    form.onsubmit = (event) => {
        event.preventDefault();
        if (recorder.active) {
            showError(error, "Stop recording before saving.");
            return;
        }
        void run(async () => {
            if (conversionOpen) return;
            const updated = draft();
            const attachments = await media.prepare(updated.fields);
            updated.fields = await attachments.preview();
            const { state } = await noteFieldsCheck(updated, readOnly);
            if (state === FieldState.EMPTY) throw new Error("The first field is empty.");
            if (state === FieldState.MISSING_CLOZE) throw new Error("Add at least one cloze deletion.");
            if (state === FieldState.NOTETYPE_NOT_CLOZE) throw new Error("Choose a Cloze note type to use cloze deletions.");
            if (state === FieldState.FIELD_NOT_CLOZE) throw new Error("A cloze deletion is in a field that does not support it.");
            if (state === FieldState.DUPLICATE && !confirm("A note already has this first field. Save anyway?")) return;
            updated.fields = await attachments.materialize();
            const noteId = loadedNote
                ? (await updateNotes({ notes: [updated] }, editorWrite), updated.id)
                : (await addNote({ note: updated, deckId: BigInt(deckSelect.value) }, editorWrite)).noteId;
            deps.changed();
            message.textContent = loadedNote ? "Changes saved." : `Note added · ID ${noteId}`;
            idInput.value = String(noteId);
            note = loadedNote ? updated : await newNote({ ntid: updated.notetypeId }, readOnly);
            if (!loadedNote) note.tags = updated.tags;
            addFields = [];
            media.clear();
            renderFields();
            editors[0]?.focus();
        }, true);
    };
    return {
        ...watcher.session,
        async collectionChanged() {
            try {
                await watcher.session.collectionChanged();
            } finally {
                recorder.cancel();
            }
        },
        async mediaChecked() {
            if (!loadedNote || watcher.isStale()) return;
            const refreshed = await getNote({ nid: note.id }, readOnly);
            if (!container.isConnected) return;
            for (const [index, input] of editors.entries()) {
                if (input.value === note.fields[index] && input.value !== refreshed.fields[index]) {
                    input.value = refreshed.fields[index];
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                }
            }
            note = refreshed;
        },
    };
}
