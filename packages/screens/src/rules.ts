import type { ScreenTemplateRules, StandardScreen } from "@liminalia/lang";
import { TEXT } from "./strings.ts";
import { CHOICE_SCREEN } from "./choice.ts";
import { CONFIG_SCREEN } from "./config.ts";
import { CONFIRM_SCREEN } from "./confirm.ts";
import { ENDING_SCREEN } from "./ending.ts";
import { HELP_SCREEN } from "./help.ts";
import { BACKLOG_SCREEN } from "./backlog.ts";
import { MENU_SCREEN } from "./menu.ts";
import { SAVELOAD_SCREEN } from "./saveload.ts";
import { TITLE_SCREEN } from "./title.ts";

/**
 * 標準システム画面テンプレートの検証ルール一覧（@liminalia/screens/rules）。
 * lim check、Studio のチェック機能、VS Code 拡張、MCP サーバーがプロジェクトのカスタムテンプレート（ui.templates）を検証する際に参照する
 * （@liminalia/lang の checkScreenTemplates、docs/design/screen-templates.md）。プレイヤー本体のランタイムからは読み込まれない。
 * 新しい標準画面テンプレートを追加した際は screens/<画面>.ts にルールを定義してここへ登録する（DOM 非依存のため Node や Service Worker でも動作可）。
 */
export const STANDARD_SCREENS: Readonly<Record<string, StandardScreen>> = { confirm: CONFIRM_SCREEN, menu: MENU_SCREEN, help: HELP_SCREEN, ending: ENDING_SCREEN, choice: CHOICE_SCREEN, saveload: SAVELOAD_SCREEN, backlog: BACKLOG_SCREEN, title: TITLE_SCREEN, config: CONFIG_SCREEN };

/** 標準 UI 文言のうち data-text 属性で参照可能な静的文字列キーの一覧を返す（"confirm.yes" など。関数型の文言は除外）。 */
export function textKeys(): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") out.push(path);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(TEXT, "");
  return out;
}

/** checkScreenTemplates に渡す標準画面テンプレート検証ルール一式を返す。 */
export function screenTemplateRules(): ScreenTemplateRules {
  return { screens: STANDARD_SCREENS, textKeys: textKeys() };
}
