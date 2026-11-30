import {
    addDeck, addOrUpdateFilteredDeck, customStudy, customStudyDefaults, deckTree,
    emptyFilteredDeck, filteredDeckOrderLabels, getOrCreateFilteredDeck, newDeck,
    rebuildFilteredDeck, removeDecks, renameDeck, reparentDecks, setDeckCollapsed,
} from "../.build/generated/backend";
import { Deck_Filtered_SearchTerm, type Deck, type DeckTreeNode } from "../.build/generated/anki/decks_pb";
import { CustomStudyRequest_Cram, type CustomStudyRequest } from "../.build/generated/anki/scheduler_pb";
import { action, byId, element, readOnly, type StudyActions } from "./study-ui";

interface DeckHomeOptions extends StudyActions {
    select: (id: bigint) => Promise<void>;
    changed: (notice: string, view?: "home" | "overview", source?: "delete") => Promise<void>;
}

function field(label: string, control: HTMLElement): HTMLLabelElement {
    const node = element("label");
    node.append(element("span", label), control);
    return node;
}

function input(type: string, value = ""): HTMLInputElement {
    const node = element("input");
    node.type = type;
    node.value = value;
    return node;
}

function numberInput(value: number, min = 1, max = 2_147_483_647): HTMLInputElement {
    const node = input("number", String(value));
    node.required = true;
    node.min = String(min);
    node.max = String(max);
    return node;
}

function selectInput(options: readonly (readonly [string, string])[], value?: string): HTMLSelectElement {
    const select = element("select");
    for (const [id, label] of options) {
        const option = element("option", label);
        option.value = id;
        select.append(option);
    }
    if (value !== undefined) select.value = value;
    return select;
}

export function createDeckHome({ run, commit, blocked, select, changed }: DeckHomeOptions) {
    const tree = byId("decks");
    const dialog = byId<HTMLDialogElement>("deck-dialog");
    const form = byId<HTMLFormElement>("deck-form");
    const dialogError = byId("dialog-error");
    const ok = byId<HTMLButtonElement>("dialog-ok");
    const nodes = new Map<bigint, { node: DeckTreeNode; path: string; parent: bigint }>();

    byId("dialog-cancel").onclick = () => { if (!blocked()) dialog.close(); };
    dialog.oncancel = (event) => { if (blocked()) event.preventDefault(); };

    function edit(title: string, submit: string, fields: HTMLElement[], save: () => Promise<void>): void {
        byId("dialog-title").textContent = title;
        byId("dialog-fields").replaceChildren(...fields);
        dialogError.hidden = true;
        ok.textContent = submit;
        form.onsubmit = (event) => {
            event.preventDefault();
            if (!blocked()) void run(save);
        };
        dialog.showModal();
    }

    function finish<T>(write: () => Promise<T>, notice: string, view?: "home" | "overview", source?: "delete"): Promise<void> {
        return commit(write, async () => {
            dialog.close();
            await changed(notice, view, source);
        }, ok);
    }

    function create(): void {
        const name = input("text");
        name.required = true;
        name.placeholder = "Languages::Spanish";
        edit("Create deck", "Create", [
            field("Deck name", name),
            element("p", "Use :: between names to create a subdeck."),
        ], () => finish(async () => {
            const deck = await newDeck({}, readOnly);
            deck.name = name.value.trim();
            if (!deck.name) throw new Error("Enter a deck name.");
            return addDeck(deck, readOnly);
        }, "Deck created"));
    }

    function rename(deck: Deck): void {
        const name = input("text", deck.name);
        name.required = true;
        edit("Rename deck", "Rename", [field("Deck name", name)], () => finish(async () => {
            const newName = name.value.trim();
            if (!newName) throw new Error("Enter a deck name.");
            return renameDeck({ deckId: deck.id, newName }, readOnly);
        }, "Deck renamed"));
    }

    function move(deck: Deck): void {
        const current = nodes.get(deck.id);
        const options = [["0", "Top level"]];
        for (const { node, path } of nodes.values()) {
            if (node.filtered || node.deckId === deck.id || path.startsWith(`${deck.name}::`)) continue;
            options.push([String(node.deckId), path]);
        }
        const parent = selectInput(options, String(current?.parent ?? 0n));
        edit("Move deck", "Move", [field("Parent deck", parent)], () => finish(
            () => reparentDecks({ deckIds: [deck.id], newParent: BigInt(parent.value) }, readOnly),
            "Deck moved",
        ));
    }

    function remove(deck: Deck): void {
        edit("Delete deck", "Delete deck", [
            element("p", deck.kind.case === "filtered"
                ? `Delete “${deck.name}” and return its cards to their original decks?`
                : `Delete “${deck.name}”, its subdecks, and their cards?`),
        ], () => finish(() => removeDecks({ dids: [deck.id] }, readOnly), "Deck deleted", "home", "delete"));
    }

    async function filtered(id = 0n): Promise<void> {
        const [draft, { vals: orders }] = await Promise.all([
            getOrCreateFilteredDeck({ did: id }, readOnly), filteredDeckOrderLabels({}, readOnly),
        ]);
        const config = draft.config!;
        const name = input("text", draft.name);
        name.required = true;
        const reschedule = input("checkbox");
        reschedule.checked = config.reschedule;
        const allowEmpty = input("checkbox");
        allowEmpty.checked = draft.allowEmpty;
        const filters = [0, 1].map((idx) => {
            const existing = config.searchTerms[idx];
            const group = element("fieldset");
            group.append(element("legend", idx === 0 ? "Search" : "Second search"));
            const search = input("text", existing?.search);
            const limit = numberInput(existing?.limit ?? 100);
            const order = selectInput(orders.map((label, index) => [String(index), label]), String(existing?.order ?? 0));
            group.append(field("Search query", search), field("Card limit", limit), field("Order", order));
            return { group, search, limit, order };
        });
        const second = input("checkbox");
        second.checked = id !== 0n && config.searchTerms.length > 1;
        const preview = element("fieldset");
        preview.append(element("legend", "Preview delays (seconds)"));
        const again = numberInput(config.previewAgainSecs, 0);
        const hard = numberInput(config.previewHardSecs, 0);
        const good = numberInput(config.previewGoodSecs, 0);
        preview.append(field("Again", again), field("Hard", hard), field("Good", good));
        const updateFields = () => {
            filters[1].group.hidden = filters[1].group.disabled = !second.checked;
            preview.hidden = preview.disabled = reschedule.checked;
        };
        second.onchange = reschedule.onchange = updateFields;
        updateFields();
        edit(id ? "Edit filtered deck" : "Create filtered deck", "Build deck", [
            field("Deck name", name), filters[0].group, field("Enable second search", second), filters[1].group,
            field("Reschedule cards based on answers", reschedule), preview, field("Allow an empty filtered deck", allowEmpty),
        ], () => finish(() => {
            const deckName = name.value.trim();
            if (!deckName) throw new Error("Enter a deck name.");
            const searchTerms = filters.slice(0, second.checked ? 2 : 1).map(({ search, limit, order }) =>
                new Deck_Filtered_SearchTerm({ search: search.value, limit: limit.valueAsNumber, order: Number(order.value) }));
            return addOrUpdateFilteredDeck({
                id, name: deckName, allowEmpty: allowEmpty.checked,
                config: { ...config, reschedule: reschedule.checked, searchTerms,
                    previewAgainSecs: again.valueAsNumber, previewHardSecs: hard.valueAsNumber, previewGoodSecs: good.valueAsNumber },
            }, readOnly);
        }, "Filtered deck built", "overview"));
    }

    async function custom(deck: Deck): Promise<void> {
        const defaults = await customStudyDefaults({ deckId: deck.id }, readOnly);
        const modes = [
            ["newLimitDelta", "Increase today’s new card limit"],
            ["reviewLimitDelta", "Increase today’s review limit"],
            ["forgotDays", "Review forgotten cards"],
            ["reviewAheadDays", "Review ahead"],
            ["previewDays", "Preview new cards"],
            ["cram", "Study cards by state or tag"],
        ] as const;
        const mode = selectInput(modes);
        const amount = numberInput(1);
        const amountField = field("Additional cards", amount);
        const availability = element("p");
        const cram = element("fieldset");
        const kind = selectInput([["0", "Due cards"], ["1", "New cards"], ["2", "Review cards"], ["3", "All cards (no rescheduling)"]]);
        cram.append(element("legend", "Card selection"), field("Card state", kind));
        const tags = defaults.tags.map((tag) => {
            const choice = selectInput([["", "Ignore"], ["include", "Include"], ["exclude", "Exclude"]],
                tag.include ? "include" : tag.exclude ? "exclude" : "");
            cram.append(field(tag.name, choice));
            return { name: tag.name, choice };
        });
        const updateFields = () => {
            const isNew = mode.value === "newLimitDelta";
            const isReview = mode.value === "reviewLimitDelta";
            const isCram = mode.value === "cram";
            amountField.firstElementChild!.textContent = isNew || isReview ? "Additional cards" : isCram ? "Card limit" : "Days";
            amount.value = String(isNew ? Math.max(defaults.extendNew, 1) : isReview ? Math.max(defaults.extendReview, 1)
                : isCram ? 100 : 1);
            cram.hidden = cram.disabled = !isCram;
            availability.hidden = !(isNew || isReview);
            availability.textContent = isNew
                ? `${defaults.availableNew} available in this deck, ${defaults.availableNewInChildren} in subdecks.`
                : `${defaults.availableReview} available in this deck, ${defaults.availableReviewInChildren} in subdecks.`;
        };
        mode.onchange = updateFields;
        updateFields();
        edit("Custom study", "Start custom study", [field("Study mode", mode), availability, amountField, cram], () => {
            const choice = mode.value as typeof modes[number][0];
            const val = amount.valueAsNumber;
            const req: CustomStudyRequest["value"] = choice === "cram"
                ? { case: "cram", value: new CustomStudyRequest_Cram({
                    cardLimit: val, kind: Number(kind.value),
                    tagsToInclude: tags.filter(({ choice }) => choice.value === "include").map(({ name }) => name),
                    tagsToExclude: tags.filter(({ choice }) => choice.value === "exclude").map(({ name }) => name),
                }) }
                : { case: choice, value: val };
            return finish(() => customStudy({ deckId: deck.id, value: req }, readOnly), "Custom study ready", "overview");
        });
    }

    function overviewActions(deck: Deck): HTMLElement[] {
        const items = [
            action("Rename deck", () => { if (!blocked()) rename(deck); }),
            action("Move deck", () => { if (!blocked()) move(deck); }),
            action("Delete deck", () => { if (!blocked()) remove(deck); }),
        ];
        if (deck.kind.case === "filtered") {
            items.push(
                action("Edit filter", () => void run(() => filtered(deck.id))),
                action("Rebuild", () => void run(() => commit(
                    () => rebuildFilteredDeck({ did: deck.id }, readOnly), async () => changed("Filtered deck rebuilt", "overview"),
                ))),
                action("Empty", () => void run(() => commit(
                    () => emptyFilteredDeck({ did: deck.id }, readOnly), async () => changed("Filtered deck emptied", "overview"),
                ))),
            );
        } else {
            items.push(action("Custom study", () => void run(() => custom(deck))));
        }
        return items;
    }

    function renderNode(node: DeckTreeNode, current: bigint): HTMLLIElement {
        const item = element("li");
        const row = element("div");
        row.className = "deck-row";
        row.style.setProperty("--deck-depth", String(Math.min(Math.max(0, node.level - 1), 7)));
        const name = action(node.name, () => void run(() => select(node.deckId)), "deck-name");
        name.title = nodes.get(node.deckId)!.path;
        if (node.deckId === current) name.setAttribute("aria-current", "true");
        const parent = element("div");
        parent.className = "deck-name-group";
        if (node.children.length) {
            const collapse = action(node.collapsed ? "▸" : "▾", () => void run(() => commit(
                () => setDeckCollapsed({ deckId: node.deckId, collapsed: !node.collapsed }, readOnly),
                async () => {
                    await refresh(current);
                    tree.querySelector<HTMLButtonElement>(`[data-collapse="${node.deckId}"]`)?.focus();
                },
            )), "collapse");
            collapse.dataset.collapse = String(node.deckId);
            collapse.setAttribute("aria-label", `${node.collapsed ? "Expand" : "Collapse"} ${node.name}`);
            collapse.setAttribute("aria-expanded", String(!node.collapsed));
            parent.append(collapse);
        }
        parent.append(name);
        if (node.filtered) {
            const icon = element("span", "◈");
            icon.title = "Filtered deck";
            parent.append(icon);
        }
        row.append(parent);
        for (const [label, count] of [["New", node.newCount], ["Learning", node.learnCount], ["Due", node.reviewCount]] as const) {
            const cell = element("span", String(count));
            cell.className = `deck-number ${label.toLowerCase()}`;
            cell.setAttribute("aria-label", `${count} ${label}`);
            row.append(cell);
        }
        item.append(row);
        if (node.children.length && !node.collapsed) {
            const children = element("ul");
            children.append(...node.children.map((child) => renderNode(child, current)));
            item.append(children);
        }
        return item;
    }

    async function refresh(current: bigint): Promise<number> {
        const root = await deckTree({ now: BigInt(Math.floor(Date.now() / 1000)) }, readOnly);
        nodes.clear();
        function record(node: DeckTreeNode, parent: bigint, prefix = ""): void {
            const path = prefix ? `${prefix}::${node.name}` : node.name;
            nodes.set(node.deckId, { node, path, parent });
            for (const child of node.children) record(child, node.deckId, path);
        }
        for (const node of root.children) record(node, 0n);
        byId("deck-count").textContent = String(nodes.size);
        tree.replaceChildren(...root.children.map((node) => renderNode(node, current)));
        return nodes.size - (nodes.get(1n)?.node.totalInDeck === 0 ? 1 : 0);
    }

    byId("new-deck").onclick = () => { if (!blocked()) create(); };
    byId("new-filtered").onclick = () => void run(() => filtered());
    const hasStudyDecks = () => nodes.size > 0 && (nodes.size !== 1 || !nodes.has(1n) || !!nodes.get(1n)?.node.totalInDeck);
    return { refresh, overviewActions, hasStudyDecks, get: (id: bigint) => nodes.get(id)?.node };
}
