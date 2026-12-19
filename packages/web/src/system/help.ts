import type { UiHelpPage } from "@liminalia/lang";
import type { AssetKind } from "../dom-host.ts";
import { TEXT } from "./strings.ts";
import type { ScreenTemplates, TemplateItem } from "./template.ts";

/** 操作説明テーブルの1行分の表示文字列（該当操作がない列は空文字）。 */
export interface HelpRow {
  label: string;
  keyboard: string;
  touch: string;
  pad: string;
}

export interface HelpOptions {
  rows: HelpRow[];
  /** プロジェクト側で追加するカスタムヘルプページ一覧（ui.help.pages）。 */
  pages: readonly UiHelpPage[];
  asset(kind: AssetKind, path: string): string;
  close(): void;
}

/**
 * 操作説明（ヘルプ）画面を画面テンプレート（標準または ui.templates.help）から生成する。
 * 「操作」タブには現在の有効キー割り当て（プレイヤー設定、プロジェクトの ui.keys、既定値、ゲームパッド割り当て）の一覧表を表示し、
 * 追加ページがあれば後続タブとして画像と説明文を表示する。
 * カスタムスクリプト（ui/screens/help/help.js）があれば実行し、クローズ時は dispose() で破棄する。
 */
export function createHelp(templates: ScreenTemplates, o: HelpOptions): { el: HTMLElement; dispose(): void } {
  const bodies: TemplateItem[] = [
    { part: "controls", lists: { rows: o.rows.map((r) => ({ fields: { label: r.label, keyboard: r.keyboard || "—", touch: r.touch || "—", pad: r.pad || "—" } })) } },
    ...o.pages.map((page) => ({ part: "page", fields: { title: page.title, image: page.image ? o.asset("images", page.image) : "", text: page.text ?? "" } })),
  ];
  const labels = [TEXT.help.controls, ...o.pages.map((p) => p.title)];
  const tabs = (current: number): TemplateItem[] => labels.map((label, i) => ({ fields: { label, current: String(i === current) }, roles: { page: () => show(i) }, state: { current: i === current } }));
  const view = templates.screen("help", {
    show: { tabs: labels.length > 1 },
    roles: { close: o.close },
    lists: { tabs: tabs(0), body: [bodies[0]!] },
  });
  function show(i: number): void {
    view.list("tabs", tabs(i));
    view.list("body", [bodies[i]!]);
  }
  return { el: view.el, dispose: view.dispose };
}
