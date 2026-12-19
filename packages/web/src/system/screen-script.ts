/**
 * 画面テンプレート用カスタムスクリプト（プロジェクト内の ui/screens/<画面>/<画面>.js。docs/design/screen-templates.md「画面の JS」参照）。
 * テンプレートから生成された画面ルート要素と操作用 API（ScreenScriptApi）を受け取る軽量フックであり、
 * 標準の data-* 属性によるイベント・フォーカス・アクセシビリティ制御はテンプレート側でそのまま維持される。
 *
 * スクリプトのバンドル解決は開発サーバーおよびビルド時の仮想モジュール（virtual:liminalia/screen-scripts、packages/web/screen-scripts-module.ts）で行い、
 * セーフモード（--restricted / LIMINALIA_RESTRICTED=1）では読み込まれない。このファイルは登録済みスクリプトの保持と実行のみを担当する。
 */

/** 画面スクリプトに渡される操作 API（バージョン 1）。メンバーを追加・変更した際は @liminalia/lang の SCREEN_SCRIPT_API とドキュメントも同期すること。 */
export interface ScreenScriptApi {
  /** API バージョン番号。 */
  readonly version: 1;
  /** 画面テンプレート名（ui.templates のキー。"confirm" 等）。 */
  readonly screen: string;
  /** 画面に渡されたフィールド値マップ（data-field に展開される値。確認ダイアログなら message / yes / no / kind）。 */
  readonly values: Readonly<Record<string, string | number | undefined>>;
  /** 指定した data-role アクションを実行する（確認ダイアログなら "ok" / "cancel" / "close" 等）。未登録の role の場合は false を返す。 */
  press(role: string): boolean;
  /** 画面を閉じる（data-role の close → cancel → back の優先順と同等）。 */
  close(): void;
  /** 画面の戻り値を確定して閉じる（確認ダイアログでは true が「はい」、それ以外は「いいえ」）。 */
  result(value: unknown): void;
  /** 同一画面テンプレート内の data-part サブテンプレートからバインド済み DOM 要素を生成して返す（DOM への挿入はスクリプト側で行う）。 */
  render(part: string, item?: { fields?: Readonly<Record<string, string | number | undefined>>; roles?: Readonly<Record<string, () => void>>; state?: Readonly<Record<string, boolean | string | undefined>> }): HTMLElement;
  /** 標準 UI 文言をキー指定で取得する（strings.ts の TEXT キー。WebPlugin.texts の上書きおよび現在のプレイ言語を反映、未定義なら undefined）。 */
  text(key: string): string | undefined;
  /**
   * システムアクションを実行する（"save" / "load" / "backlog" / "config" / "title" / "menu" 等の SYSTEM_ACTIONS、または "screen:<名前>"）。
   * タイトル復帰や終了など画面クローズを伴う操作はエンジン側で画面を閉じてから実行される。現在実行不可のアクションの場合は false を返す。
   */
  perform(action: string): boolean;
}

/** 画面スクリプトのエントリ関数型（export default）。クリーンアップ処理が必要な場合は破棄用関数を返す。 */
export type ScreenScript = (screen: HTMLElement, api: ScreenScriptApi) => void | (() => void);

let scripts: Readonly<Record<string, unknown>> = {};

/** 読み込み済みの画面スクリプトマップを更新する（画面名 → default エクスポート。開発サーバーのホットリロード時にも呼ばれ、次回オープン時から反映）。 */
export function setScreenScripts(next: Readonly<Record<string, unknown>>): void {
  scripts = next;
}

/** 指定画面のカスタムスクリプト関数を取得する（未登録または関数でない場合は undefined を返し、非関数エクスポート時は警告を出力する）。 */
export function screenScriptOf(name: string): ScreenScript | undefined {
  const s = scripts[name];
  if (s === undefined) return undefined;
  if (typeof s !== "function") {
    // バンドルサイズ削減のため、詳細な警告メッセージは開発サーバー実行時（import.meta.hot）のみ出力する
    console.warn(import.meta.hot ? `画面 ${name} の JS は export default に関数を書きます` : name);
    return undefined;
  }
  return s as ScreenScript;
}

/**
 * 画面のカスタムスクリプトを実行する。要素が DOM に挿入された直後の microtask で呼び出し、戻り値のクリーンアップ関数は返却される dispose() 実行時に1回だけ呼ぶ。
 * スクリプト内で例外が発生しても画面自体は停止させず、コンソールにエラー出力して標準テンプレート動作を継続する。
 */
export function runScreenScript(name: string, el: HTMLElement, api: ScreenScriptApi): () => void {
  const script = screenScriptOf(name);
  if (!script) return () => undefined;
  let cleanup: (() => void) | undefined;
  let disposed = false;
  queueMicrotask(() => {
    if (disposed) return;
    try {
      const r = script(el, api);
      if (typeof r === "function") cleanup = r;
    } catch (e) {
      console.error(import.meta.hot ? `画面 ${name} の JS で誤りが起きました` : name, e);
    }
  });
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      cleanup?.();
    } catch (e) {
      console.error(import.meta.hot ? `画面 ${name} の JS の片付けで誤りが起きました` : name, e);
    }
  };
}
