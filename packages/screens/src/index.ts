import { CHOICE_TEMPLATE } from "./choice.ts";
import { CONFIG_TEMPLATE } from "./config.ts";
import { CONFIRM_TEMPLATE } from "./confirm.ts";
import { ENDING_TEMPLATE } from "./ending.ts";
import { HELP_TEMPLATE } from "./help.ts";
import { BACKLOG_TEMPLATE } from "./backlog.ts";
import { MENU_TEMPLATE } from "./menu.ts";
import { SAVELOAD_TEMPLATE } from "./saveload.ts";
import { TITLE_TEMPLATE } from "./title.ts";

/**
 * 標準システム画面の HTML テンプレート一覧（画面名 → テンプレート文字列）。
 * プレイヤー実行時は確認ダイアログ以外のテンプレートを初回オープン時に遅延ロードする（system/standard-templates.ts、ビルド時は別チャンクに分割）。
 */
export const STANDARD_TEMPLATES: Readonly<Record<string, string>> = { confirm: CONFIRM_TEMPLATE, menu: MENU_TEMPLATE, help: HELP_TEMPLATE, ending: ENDING_TEMPLATE, choice: CHOICE_TEMPLATE, saveload: SAVELOAD_TEMPLATE, backlog: BACKLOG_TEMPLATE, title: TITLE_TEMPLATE, config: CONFIG_TEMPLATE };
