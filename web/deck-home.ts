import {
    addDeck, addOrUpdateFilteredDeck, customStudy, customStudyDefaults, deckTree,
    emptyFilteredDeck, filteredDeckOrderLabels, getDeck, getOrCreateFilteredDeck, newDeck,
    rebuildFilteredDeck, removeDecks, renameDeck, reparentDecks, setDeckCollapsed,
} from "../.build/generated/backend";
import { Deck_Filtered_SearchTerm, type Deck, type DeckTreeNode } from "../.build/generated/anki/decks_pb";
import { CustomStudyRequest_Cram, type CustomStudyRequest } from "../.build/generated/anki/scheduler_pb";
import { action, byId, element, readOnly, type StudyActions } from "./study-ui";
import { uiText } from "./ui-i18n";

interface DeckHomeOptions extends StudyActions {
    select: (id: bigint) => Promise<void>;
    changed: (notice: string, view?: "home" | "overview") => Promise<void>;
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
    tree.addEventListener("keydown", (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(".deck-name")) return;
        const names = Array.from(tree.querySelectorAll<HTMLButtonElement>(".deck-name:enabled"));
        const index = names.indexOf(event.target);
        const next = names[index + (event.key === "ArrowUp" ? -1 : 1)];
        if (next) {
            event.preventDefault();
            next.focus();
        }
    });
    const dialog = byId<HTMLDialogElement>("deck-dialog");
    const form = byId<HTMLFormElement>("deck-form");
    const dialogError = byId("dialog-error");
    const ok = byId<HTMLButtonElement>("dialog-ok");
    const nodes = new Map<bigint, { node: DeckTreeNode; path: string; parent: bigint }>();

    byId("dialog-cancel").onclick = () => { if (!blocked()) dialog.close(); };
    dialog.oncancel = (event) => { if (blocked()) event.preventDefault(); };

    function edit(title: string, submit: string, fields: HTMLElement[], save: () => Promise<void>): void {
        byId("deck-dialog-title").textContent = title;
        byId("dialog-fields").replaceChildren(...fields);
        dialogError.hidden = true;
        ok.textContent = submit;
        form.onsubmit = (event) => {
            event.preventDefault();
            if (!blocked()) void run(save);
        };
        byId("dialog-cancel").hidden = false;
        dialog.showModal();
    }

    function finish<T>(write: () => Promise<T>, notice: string, view?: "home" | "overview"): Promise<void> {
        return commit(write, async () => {
            dialog.close();
            await changed(notice, view);
        }, ok);
    }

    function create(onCreated?: (id: bigint) => Promise<void>): void {
        if (blocked() || dialog.open) return;
        const name = input("text");
        name.required = true;
        name.placeholder = uiText("Languages::Spanish", "言語::スペイン語");
        edit(uiText("Create deck", "デッキを作成"), uiText("Create", "作成"), [
            field(uiText("Deck name", "デッキ名"), name),
            element("p", uiText("Use :: between names to create a subdeck.", "名前の間に :: を入れるとサブデッキを作成できます。")),
        ], () => commit(async () => {
            const deck = await newDeck({}, readOnly);
            deck.name = name.value.trim();
            if (!deck.name) throw new Error(uiText("Enter a deck name.", "デッキ名を入力してください。"));
            return addDeck(deck, readOnly);
        }, async ({ id }) => {
            dialog.close();
            await changed(uiText("Deck created", "デッキを作成しました"));
            await onCreated?.(id);
        }, ok));
    }

    function rename(deck: Deck): void {
        const name = input("text", deck.name);
        name.required = true;
        edit(uiText("Rename deck", "デッキ名を変更"), uiText("Rename", "名前を変更"), [field(uiText("Deck name", "デッキ名"), name)], () => finish(async () => {
            const newName = name.value.trim();
            if (!newName) throw new Error(uiText("Enter a deck name.", "デッキ名を入力してください。"));
            return renameDeck({ deckId: deck.id, newName }, readOnly);
        }, uiText("Deck renamed", "デッキ名を変更しました")));
    }

    function move(deck: Deck): void {
        const current = nodes.get(deck.id);
        const options = [["0", uiText("Top level", "最上位")]];
        for (const { node, path } of nodes.values()) {
            if (node.filtered || node.deckId === deck.id || path.startsWith(`${deck.name}::`)) continue;
            options.push([String(node.deckId), path]);
        }
        const parent = selectInput(options, String(current?.parent ?? 0n));
        edit(uiText("Move deck", "デッキを移動"), uiText("Move", "移動"), [field(uiText("Parent deck", "親デッキ"), parent)], () => finish(
            () => reparentDecks({ deckIds: [deck.id], newParent: BigInt(parent.value) }, readOnly),
            uiText("Deck moved", "デッキを移動しました"),
        ));
    }

    function remove(deck: Deck): void {
        edit(uiText("Delete deck", "デッキを削除"), uiText("Delete deck", "デッキを削除"), [
            element("p", deck.kind.case === "filtered"
                ? uiText(`Delete “${deck.name}” and return its cards to their original decks?`, `「${deck.name}」を削除し、カードを元のデッキへ戻しますか？`)
                : uiText(`Delete “${deck.name}”, its subdecks, and their cards?`, `「${deck.name}」とそのサブデッキ、含まれるカードを削除しますか？`)),
        ], () => finish(() => removeDecks({ dids: [deck.id] }, readOnly), uiText("Deck deleted", "デッキを削除しました"), "home"));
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
            group.append(element("legend", uiText(idx === 0 ? "Search" : "Second search", idx === 0 ? "検索" : "2 つ目の検索")));
            const search = input("text", existing?.search);
            const limit = numberInput(existing?.limit ?? 100);
            const order = selectInput(orders.map((label, index) => [String(index), label]), String(existing?.order ?? 0));
            group.append(field(uiText("Search query", "検索クエリ"), search), field(uiText("Card limit", "カード上限"), limit), field(uiText("Order", "順序"), order));
            return { group, search, limit, order };
        });
        const second = input("checkbox");
        second.checked = id !== 0n && config.searchTerms.length > 1;
        const preview = element("fieldset");
        preview.append(element("legend", uiText("Preview delays (seconds)", "プレビュー間隔（秒）")));
        const again = numberInput(config.previewAgainSecs, 0);
        const hard = numberInput(config.previewHardSecs, 0);
        const good = numberInput(config.previewGoodSecs, 0);
        preview.append(field(uiText("Again", "もう一度"), again), field(uiText("Hard", "難しい"), hard), field(uiText("Good", "良い"), good));
        const updateFields = () => {
            filters[1].group.hidden = filters[1].group.disabled = !second.checked;
            preview.hidden = preview.disabled = reschedule.checked;
        };
        second.onchange = reschedule.onchange = updateFields;
        updateFields();
        edit(uiText(id ? "Edit filtered deck" : "Create filtered deck", id ? "フィルターデッキを編集" : "フィルターデッキを作成"), uiText("Build deck", "デッキを構築"), [
            field(uiText("Deck name", "デッキ名"), name), filters[0].group, field(uiText("Enable second search", "2 つ目の検索を有効化"), second), filters[1].group,
            field(uiText("Reschedule cards based on answers", "回答に応じてカードを再スケジュール"), reschedule), preview, field(uiText("Allow an empty filtered deck", "空のフィルターデッキを許可"), allowEmpty),
        ], () => finish(() => {
            const deckName = name.value.trim();
            if (!deckName) throw new Error(uiText("Enter a deck name.", "デッキ名を入力してください。"));
            const searchTerms = filters.slice(0, second.checked ? 2 : 1).map(({ search, limit, order }) =>
                new Deck_Filtered_SearchTerm({ search: search.value, limit: limit.valueAsNumber, order: Number(order.value) }));
            return addOrUpdateFilteredDeck({
                id, name: deckName, allowEmpty: allowEmpty.checked,
                config: { ...config, reschedule: reschedule.checked, searchTerms,
                    previewAgainSecs: again.valueAsNumber, previewHardSecs: hard.valueAsNumber, previewGoodSecs: good.valueAsNumber },
            }, readOnly);
        }, uiText("Filtered deck built", "フィルターデッキを構築しました"), "overview"));
    }

    async function custom(deck: Deck): Promise<void> {
        const defaults = await customStudyDefaults({ deckId: deck.id }, readOnly);
        const modes = [
            ["newLimitDelta", uiText("Increase today’s new card limit", "今日の新規カード上限を増やす")],
            ["reviewLimitDelta", uiText("Increase today’s review limit", "今日の復習上限を増やす")],
            ["forgotDays", uiText("Review forgotten cards", "忘れたカードを復習")],
            ["reviewAheadDays", uiText("Review ahead", "先取り復習")],
            ["previewDays", uiText("Preview new cards", "新規カードをプレビュー")],
            ["cram", uiText("Study cards by state or tag", "状態またはタグでカードを学習")],
        ] as const;
        const mode = selectInput(modes);
        const amount = numberInput(1);
        const amountField = field(uiText("Additional cards", "追加カード"), amount);
        const availability = element("p");
        const cram = element("fieldset");
        const kind = selectInput([["0", uiText("Due cards", "期限のカード")], ["1", uiText("New cards", "新規カード")], ["2", uiText("Review cards", "復習カード")], ["3", uiText("All cards (no rescheduling)", "すべてのカード（再スケジュールなし）")]]);
        cram.append(element("legend", uiText("Card selection", "カード選択")), field(uiText("Card state", "カード状態"), kind));
        const tags = defaults.tags.map((tag) => {
            const choice = selectInput([["", uiText("Ignore", "無視")], ["include", uiText("Include", "含める")], ["exclude", uiText("Exclude", "除外")]],
                tag.include ? "include" : tag.exclude ? "exclude" : "");
            cram.append(field(tag.name, choice));
            return { name: tag.name, choice };
        });
        const updateFields = () => {
            const isNew = mode.value === "newLimitDelta";
            const isReview = mode.value === "reviewLimitDelta";
            const isCram = mode.value === "cram";
            amountField.firstElementChild!.textContent = isNew || isReview ? uiText("Additional cards", "追加カード") : isCram ? uiText("Card limit", "カード上限") : uiText("Days", "日数");
            amount.value = String(isNew ? Math.max(defaults.extendNew, 1) : isReview ? Math.max(defaults.extendReview, 1)
                : isCram ? 100 : 1);
            cram.hidden = cram.disabled = !isCram;
            availability.hidden = !(isNew || isReview);
            availability.textContent = isNew
                ? uiText(`${defaults.availableNew} available in this deck, ${defaults.availableNewInChildren} in subdecks.`, `このデッキに ${defaults.availableNew} 件、サブデッキに ${defaults.availableNewInChildren} 件利用できます。`)
                : uiText(`${defaults.availableReview} available in this deck, ${defaults.availableReviewInChildren} in subdecks.`, `このデッキに ${defaults.availableReview} 件、サブデッキに ${defaults.availableReviewInChildren} 件利用できます。`);
        };
        mode.onchange = updateFields;
        updateFields();
        edit(uiText("Custom study", "カスタム学習"), uiText("Start custom study", "カスタム学習を開始"), [field(uiText("Study mode", "学習モード"), mode), availability, amountField, cram], () => {
            const choice = mode.value as typeof modes[number][0];
            const val = amount.valueAsNumber;
            const req: CustomStudyRequest["value"] = choice === "cram"
                ? { case: "cram", value: new CustomStudyRequest_Cram({
                    cardLimit: val, kind: Number(kind.value),
                    tagsToInclude: tags.filter(({ choice }) => choice.value === "include").map(({ name }) => name),
                    tagsToExclude: tags.filter(({ choice }) => choice.value === "exclude").map(({ name }) => name),
                }) }
                : { case: choice, value: val };
            return finish(() => customStudy({ deckId: deck.id, value: req }, readOnly), uiText("Custom study ready", "カスタム学習の準備ができました"), "overview");
        });
    }

    function managementActions(deck: Deck): HTMLElement[] {
        return [
            action(uiText("Rename deck", "デッキ名を変更"), () => { if (!blocked()) rename(deck); }),
            action(uiText("Move deck", "デッキを移動"), () => { if (!blocked()) move(deck); }),
            action(uiText("Delete deck", "デッキを削除"), () => { if (!blocked()) remove(deck); }),
        ];
    }

    function overviewActions(deck: Deck): HTMLElement[] {
        const items = managementActions(deck);
        if (deck.kind.case === "filtered") {
            items.push(
                action(uiText("Edit filter", "フィルターを編集"), () => void run(() => filtered(deck.id))),
                action(uiText("Rebuild", "再構築"), () => void run(() => commit(
                    () => rebuildFilteredDeck({ did: deck.id }, readOnly), async () => changed(uiText("Filtered deck rebuilt", "フィルターデッキを再構築しました"), "overview"),
                ))),
                action(uiText("Empty", "空にする"), () => void run(() => commit(
                    () => emptyFilteredDeck({ did: deck.id }, readOnly), async () => changed(uiText("Filtered deck emptied", "フィルターデッキを空にしました"), "overview"),
                ))),
            );
        } else {
            items.push(action(uiText("Custom study", "カスタム学習"), () => void run(() => custom(deck))));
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
            const collapse = action(node.collapsed ? "+" : "−", () => void run(() => commit(
                () => setDeckCollapsed({ deckId: node.deckId, collapsed: !node.collapsed }, readOnly),
                async () => {
                    await refresh(current);
                    tree.querySelector<HTMLButtonElement>(`[data-collapse="${node.deckId}"]`)?.focus();
                },
            )), "deck-collapse");
            collapse.dataset.collapse = String(node.deckId);
            collapse.setAttribute("aria-label", uiText(`${node.collapsed ? "Expand" : "Collapse"} ${node.name}`, `${node.name} を${node.collapsed ? "展開" : "折りたたむ"}`));
            collapse.setAttribute("aria-expanded", String(!node.collapsed));
            parent.append(collapse);
        }
        const options = action("⚙", () => void run(async () => {
            const deck = await getDeck({ did: node.deckId }, readOnly);
            const actions = element("div");
            actions.className = "deck-row-actions";
            if (deck.kind.case === "normal") {
                const link = element("a", uiText("Deck options", "デッキオプション"));
                link.href = `#deck-options/${deck.id}`;
                actions.append(link);
            }
            actions.append(...managementActions(deck));
            actions.addEventListener("click", (event) => {
                if (event.target instanceof Element && event.target.closest("a, button")) dialog.close();
            }, { capture: true });
            edit(deck.name, uiText("Close", "閉じる"), [actions], async () => { dialog.close(); });
            byId("dialog-cancel").hidden = true;
        }), "deck-row-menu");
        options.setAttribute("aria-label", uiText("Deck actions", "デッキの操作"));
        options.setAttribute("aria-description", name.title);
        options.setAttribute("aria-haspopup", "dialog");
        parent.append(name);
        if (node.filtered) {
            const icon = element("span", "◈");
            icon.title = uiText("Filtered deck", "フィルターデッキ");
            parent.append(icon);
        }
        row.append(parent);
        for (const [key, label, count] of [
            ["new", uiText("New", "新規"), node.newCount],
            ["learning", uiText("Learning", "学習中"), node.learnCount],
            ["due", uiText("Due", "復習"), node.reviewCount],
        ] as const) {
            const cell = element("span", String(count));
            cell.className = `deck-number ${key}`;
            cell.toggleAttribute("data-zero", count === 0);
            cell.setAttribute("aria-label", `${count} ${label}`);
            row.append(cell);
        }
        row.append(options);
        item.append(row);
        if (node.children.length && !node.collapsed) {
            const children = element("ul");
            children.append(...node.children.map((child) => renderNode(child, current)));
            item.append(children);
        }
        return item;
    }

    async function refresh(current: bigint): Promise<void> {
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
    }

    byId("new-deck").onclick = () => { if (!blocked()) create(); };
    byId("new-filtered").onclick = () => void run(() => filtered());
    const hasStudyDecks = () => nodes.size > 0 && (nodes.size !== 1 || !nodes.has(1n) || !!nodes.get(1n)?.node.totalInDeck);
    return { create, refresh, overviewActions, hasStudyDecks, get: (id: bigint) => nodes.get(id)?.node };
}
