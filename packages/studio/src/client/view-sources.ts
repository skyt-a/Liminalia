import type { StudioContext } from "../plugin.ts";

/**
 * 各標準タブ画面（`ViewHost` 登録画面）が表示するプロジェクトファイルと、外部変更（別アプリ・AI・別ウィンドウ保存）時の同期・競合保護ポリシー宣言。
 * 新しい画面を追加した際は必ずここにも登録すること（`test/view-sources.test.ts` が未登録画面および外部変更追従・上書き防止の実装漏れを検証する）。
 *
 * - `shows`: 画面が表示するプロジェクト相対パス一覧（フォルダは末尾 `/`、プロジェクトファイルを表示しない画面は空配列）。
 * - `follows`: 画面表示中に外部変更イベントが届いた際の挙動（`"changes"`: `followChanges` で再取得、`"editor"`: `sync.ts` のエディタ同期、`"none"`: オープン時のみ取得）。
 * - `saves`: 古いベース状態から保存した際の競合対策（`"conflict"`: ハッシュ照合による拒否または `part-sync.ts` の3方向マージ、`"delta"`: 変更項目のみ部分更新、`"none"`: 書き込みなし）。
 */
export interface ViewSource {
  shows: readonly string[];
  follows: "changes" | "editor" | "none";
  saves: "conflict" | "delta" | "none";
  why?: string;
  /** LAN 接続スマホ専用の画面か（PC 版 Studio にはマウントされないため、PC 上部バーとの突合テスト対象から除外する）。 */
  phoneOnly?: true;
}

export const VIEW_SOURCES: Readonly<Record<string, ViewSource>> = {
  cast: { shows: ["cast.json"], follows: "changes", saves: "conflict" },
  assets: { shows: ["assets/"], follows: "changes", saves: "delta" },
  map: { shows: ["scenario/", "liminalia.json"], follows: "changes", saves: "conflict" },
  variables: { shows: ["liminalia.json", "scenario/"], follows: "changes", saves: "delta" },
  game: { shows: ["liminalia.json"], follows: "changes", saves: "conflict" },
  // ui/ はカスタム CSS・画面 HTML テンプレート・画面スクリプトの標準格納先（別パスの参照ファイルもサーバー側の screens-changed で監視される）
  screens: { shows: ["liminalia.json", "themes/", "ui/"], follows: "changes", saves: "conflict" },
  project: { shows: ["liminalia.json", "lang/"], follows: "changes", saves: "conflict" },
  plugins: { shows: ["liminalia.json"], follows: "changes", saves: "conflict" },
  timeline: { shows: ["scenario/"], follows: "editor", saves: "conflict" },
  reviews: { shows: ["reviews/"], follows: "changes", saves: "delta" },
  voices: { shows: ["scenario/", "assets/voice/"], follows: "changes", saves: "conflict" },
  trash: { shows: [], follows: "none", saves: "delta", why: "ごみ箱は制作画面のデータ（.liminalia/trash）で、開くたびに読む" },
  // AI 画面はタスク履歴（作業コピー＋agent-task イベント）と右側の読み取り専用シナリオ表示で構成される。
  // プロジェクト本体のシナリオ書き込みは、相談案の適用時（対象行の未変更を事前検証）および作業コピー反映時（3方向マージで競合ファイルは保護）に限定される。
  // LAN スマホ用エージェント画面（docs/design/ai-mode.md 第21章）は承認・確認・サーバー側反映のみを行い、クライアントから直接ファイル書き込みは行わない
  "phone-agents": { shows: [], follows: "none", saves: "none", why: "記録は開発サーバーの知らせ（agent-task）で差し替え、開くたびに読み直す。作品のファイルは出さず、書かない（反映はサーバーが、シナリオの追加と変更だけを書く）", phoneOnly: true },
};

/**
 * 再描画するとユーザーの入力・選択操作が中断されてしまうフォーカス要素（テキスト入力欄や `<select>` / カラーピッカーなど）か判定する。
 * 該当要素にフォーカスがある間は外部変更による即時リロードを保留する。
 */
export function typingIn(a: Element | null): boolean {
  if (a instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "reset", "range", "file"].includes(a.type);
  return a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement || (a instanceof HTMLElement && a.isContentEditable);
}

/**
 * プロジェクトの外部変更イベント（`ctx.onProjectChanged`）に追従して画面を再読み込みする。
 * 画面が前面（`visible()`）のときのみ `reload` を実行し、入力欄を操作中の場合はフォーカスが外れるまで待機して入力途中の文字消失を防ぐ。
 */
export function followChanges(ctx: Pick<StudioContext, "onProjectChanged">, el: HTMLElement, visible: () => boolean, reload: () => void): void {
  let waiting = false;
  /** フォーカス中の入力欄からフォーカスが外れたら再読み込みを実行する（同一画面内の別入力欄へ移動した場合はさらにその欄を抜けるまで待つ）。 */
  const wait = (a: HTMLElement) =>
    a.addEventListener(
      "focusout",
      (e) => {
        const next = e.relatedTarget;
        if (next instanceof HTMLElement && el.contains(next) && typingIn(next)) return wait(next);
        waiting = false;
        if (visible()) reload();
      },
      { once: true },
    );
  ctx.onProjectChanged(() => {
    if (!visible()) return;
    const a = document.activeElement;
    if (a instanceof HTMLElement && el.contains(a) && typingIn(a)) {
      if (waiting) return;
      waiting = true;
      wait(a);
      return;
    }
    reload();
  });
}
