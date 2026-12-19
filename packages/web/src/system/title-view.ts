import type { ScreenTemplates } from "./template.ts";

/** タイトル画面の各アクションハンドラ（null 指定のアクションはテンプレート上に記述されていても非表示・除外する。resume は最新セーブからの直接再開）。 */
export type TitleRoles = Record<"start" | "load" | "resume" | "extra" | "flowchart" | "config" | "help" | "exit", (() => void) | null>;

export interface TitleOptions {
  /** プロジェクトのタイトル文字列（現在のプレイ言語に翻訳済み）。 */
  name: string;
  /** タイトルロゴ画像の URL（ui.title.logo。未指定時は空文字）。 */
  logo: string;
  /** タイトル文字列を表示するか（ui.title.showName === false またはロゴ画像指定時は非表示）。 */
  showName: boolean;
  roles: TitleRoles;
  /** 「つづきから」を選択可能にするか（セーブデータが1件以上存在するか）。 */
  canLoad: boolean;
  /**
   * `data-role="jump:<ファイル>#<ラベル>"`（エントリファイルの場合はファイル名省略可）ボタンの押下時に指定位置から新規プレイを開始するコールバック。
   * チャプター選択付きカスタムタイトルテンプレート等で使用される。
   */
  jump?: (target: string) => void;
  /** data-if および data-field に追加公開するフィールド値（system.<変数名> を渡すことでクリア後の章ボタン解放条件などに利用できる）。 */
  fields?: Readonly<Record<string, string | number | undefined>>;
}

/**
 * 標準タイトル画面（タイトル名またはロゴとメニューボタン群）を画面テンプレート（標準または ui.templates.title）から生成する。
 * ボタンの順序と項目はテンプレートに従い、利用不可の項目（roles が null）は除去する（初期表示時は特定ボタンを自動フォーカスしない）。
 * カスタムスクリプト（ui/screens/title/title.js）があれば実行し、タイトル破棄・再描画時は dispose() でクリーンアップする。
 */
export function createTitle(templates: ScreenTemplates, o: TitleOptions): { el: HTMLElement; dispose(): void } {
  const view = templates.screen("title", {
    fields: { name: o.name, logo: o.logo, ...o.fields },
    show: { heading: !o.logo && o.showName },
    roles: o.roles,
    disabled: { load: !o.canLoad, resume: !o.canLoad },
  });
  // チャプター直接開始ボタン等（data-role="jump:<ファイル>#<ラベル>"）にクリック・キー決定ハンドラを付与する
  // （テンプレートエンジン側で未知 role としてボタン属性・フォーカス設定は付与済みのため、押下アクションのみバインドする）
  if (o.jump) {
    const jump = o.jump;
    for (const b of view.el.querySelectorAll<HTMLElement>('[data-role^="jump:"]')) {
      const target = b.dataset.role!.slice("jump:".length);
      if (!target) continue;
      b.addEventListener("click", () => jump(target));
    }
  }
  return { el: view.el, dispose: view.dispose };
}
