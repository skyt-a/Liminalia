import type { UiThemePreset } from "./index.ts";

/** 「既定」テーマ。上書き値を持たず system/default.css の標準ダーク配色を使用する（他テーマから初期状態へ戻す際に選択）。 */
export const defaultTheme: UiThemePreset = {
  id: "default",
  name: "既定",
  nameEn: "Default",
  ui: { system: {} },
};
