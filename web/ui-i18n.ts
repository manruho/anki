import { selectedLocale } from "./browser-settings";

export function japaneseUi(): boolean {
    const explicit = selectedLocale();
    const languages = explicit ? [explicit] : navigator.languages?.length ? [...navigator.languages] : [navigator.language];
    for (const language of languages) {
        const lower = language.toLowerCase();
        if (lower.startsWith("ja")) return true;
        if (lower.startsWith("en")) return false;
    }
    return false;
}

export function uiText(english: string, japanese: string): string {
    return japaneseUi() ? japanese : english;
}

const staticTranslations = new Map([
    ["Skip to study card", "学習カードへスキップ"],
    ["Anki Study Room", "Anki Study Room"],
    ["Collection", "コレクション"],
    ["Study", "学習"],
    ["Image Occlusion", "画像おおい隠し"],
    ["Browse", "ブラウズ"],
    ["Statistics", "統計"],
    ["Add note", "ノートを追加"],
    ["Note types", "ノートタイプ"],
    ["Preferences", "設定"],
    ["Profiles", "プロファイル"],
    ["Theme", "テーマ"],
    ["Menu", "メニュー"],
    ["Get shared decks", "共有デッキを入手"],
    ["System", "システム"],
    ["Light", "ライト"],
    ["Dark", "ダーク"],
    ["Collection tools", "コレクションツール"],
    ["Import…", "インポート…"],
    ["Export…", "エクスポート…"],
    ["Backups", "バックアップ"],
    ["Cloud sync", "クラウド同期"],
    ["Close cloud sync", "クラウド同期を閉じる"],
    ["Local collection", "ローカルコレクション"],
    ["Install app", "アプリをインストール"],
    ["Offline & storage", "オフラインとストレージ"],
    ["Keyboard shortcuts", "キーボードショートカット"],
    ["Keyboard shortcuts (?)", "キーボードショートカット (?)"],
    ["A new version of Anki Study Room is ready.", "Anki Study Room の新しいバージョンがあります。"],
    ["Update now", "今すぐ更新"],
    ["Later", "あとで"],
    ["Your browser appears to have cleared local collection storage. Re-import your .apkg backup and enable persistent storage to help prevent eviction.", "ブラウザーがローカルコレクションのストレージを削除したようです。.apkg バックアップを再インポートし、永続ストレージを有効にすると削除を防ぎやすくなります。"],
    ["Protect storage", "ストレージを保護"],
    ["Dismiss", "閉じる"],
    ["Manage storage", "ストレージを管理"],
    ["Empty media trash", "メディアのゴミ箱を空にする"],
    ["Decks", "デッキ"],
    ["New", "新規"],
    ["Learn", "学習中"],
    ["Due", "復習"],
    ["Create deck", "デッキを作成"],
    ["Create filtered deck", "フィルターデッキを作成"],
    ["Import .apkg", ".apkg をインポート"],
    ["Keep scheduling and review history", "スケジュールと復習履歴を保持"],
    ["Check media", "メディアを確認"],
    ["Download a sample deck", "サンプルデッキをダウンロード"],
    ["DECK HOME", "デッキホーム"],
    ["Your collection", "コレクション"],
    ["Learning", "学習中"],
    ["Review", "復習"],
    ["Deck options", "デッキオプション"],
    ["Retry saving", "保存を再試行"],
    ["Opening your collection…", "コレクションを開いています…"],
    ["Starting the Anki engine in your browser.", "ブラウザーで Anki エンジンを起動しています。"],
    ["Study card", "学習カード"],
    ["Type your answer", "答えを入力"],
    ["Show answer", "答えを表示"],
    ["Card info", "カード情報"],
    ["Edit note", "ノートを編集"],
    ["Edit occlusions", "おおい隠しを編集"],
    ["Card actions", "カード操作"],
    ["Undo", "取り消し"],
    ["Cancel", "キャンセル"],
    ["Save", "保存"],
    ["Close", "閉じる"],
    ["Media check", "メディアチェック"],
    ["Close media check", "メディアチェックを閉じる"],
    ["Move unused files to trash", "未使用ファイルをゴミ箱へ移動"],
    ["Restore trash", "ゴミ箱から復元"],
    ["Empty trash", "ゴミ箱を空にする"],
    ["Close offline and storage dialog", "オフラインとストレージのダイアログを閉じる"],
    ["Disk-eviction protection", "ディスク削除からの保護"],
    ["Checking browser storage persistence…", "ブラウザーストレージの永続性を確認しています…"],
    ["Keep data persistent", "データを永続化する"],
    ["Storage usage", "ストレージ使用量"],
    ["Estimating storage usage…", "ストレージ使用量を計算しています…"],
    ["Browser storage usage", "ブラウザーストレージ使用量"],
    ["Offline app cache", "オフラインアプリキャッシュ"],
    ["Checking…", "確認しています…"],
    ["Checking offline cache…", "オフラインキャッシュを確認しています…"],
    ["Check for updates", "更新を確認"],
    ["Update to newer version", "新しいバージョンへ更新"],
    ["Roll back to previous version", "前のバージョンへ戻す"],
    ["Reset app cache (keeps decks)", "アプリキャッシュをリセット（デッキは保持）"],
    ["Close keyboard shortcuts dialog", "キーボードショートカットのダイアログを閉じる"],
    ["Show answer, or rate Good", "答えを表示、または「良い」と評価"],
    ["Rate Again", "「もう一度」と評価"],
    ["Rate Hard", "「難しい」と評価"],
    ["Rate Good", "「良い」と評価"],
    ["Rate Easy", "「簡単」と評価"],
    ["Bury card / note", "カード／ノートを延期"],
    ["Suspend card / note", "カード／ノートを休止"],
    ["Set or clear card flag", "カードのフラグを設定または解除"],
    ["Replay audio", "音声を再生"],
    ["Toggle this shortcuts help", "このショートカットヘルプを切り替え"],
    ["Close open dialog", "開いているダイアログを閉じる"],
    ["Powered by the", "Powered by the"],
    ["Source code", "ソースコード"],
    ["Third-party notices", "サードパーティー通知"],
]);

function translateTextNode(node: Text): void {
    const translated = staticTranslations.get(node.data.trim());
    if (!translated) return;
    const leading = node.data.match(/^\s*/)?.[0] ?? "";
    const trailing = node.data.match(/\s*$/)?.[0] ?? "";
    node.data = leading + translated + trailing;
}

export function translateStaticUi(root: ParentNode = document): void {
    if (!japaneseUi()) return;
    if (root === document) {
        document.documentElement.lang = "ja";
        document.title = uiText("Anki Study Room", "Anki Study Room");
        document.querySelector('meta[name="description"]')?.setAttribute(
            "content", "Anki の Rust コアを WebAssembly で実行する、オフライン対応の間隔反復学習。",
        );
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            return node.parentElement?.closest("script,style") || !node.textContent?.trim()
                ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        },
    });
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) translateTextNode(node);
    for (const element of root instanceof Element ? [root, ...root.querySelectorAll("*")] : [...document.querySelectorAll("*")]) {
        for (const attribute of ["aria-label", "title", "placeholder"] as const) {
            const value = element.getAttribute(attribute);
            const translated = value && staticTranslations.get(value.trim());
            if (translated) element.setAttribute(attribute, translated);
        }
    }
}
