import { studioLanguage } from "./language.ts";

/**
 * Studio プラグイン用 UI コンポーネント（src/plugin）の文言テーブル。
 * Studio 本体の文言テーブル（src/client/strings.ts）とは分離し、公開コンポーネントが必要とする最小限の文言のみを保持する。言語判定は Studio 本体と共通（studioLanguage）。
 */
const JA = {
  ok: "はい",
  cancel: "キャンセル",
  splitterTitle: "ドラッグで幅を変更（ダブルクリックで元の幅）",
  dataConflict: (name: string) => `data/${name} がほかの場所で同時に変更されたため、保存できませんでした`,
  assetNone: "（なし）",
  assetMissing: (path: string) => `${path} は素材にありません`,
  assetCount: (n: number) => `${n} 件`,
};

const EN: typeof JA = {
  ok: "Yes",
  cancel: "Cancel",
  splitterTitle: "Drag to resize (double-click to reset)",
  dataConflict: (name: string) => `Couldn't save data/${name} because it was modified elsewhere at the same time`,
  assetNone: "(none)",
  assetMissing: (path: string) => `${path} isn't in the assets`,
  assetCount: (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "item" : "items"}`,
};

/** プラグイン UI コンポーネント用の文言（モジュール読み込み時点の表示言語に基づく）。 */
export const PS = studioLanguage() === "en" ? EN : JA;
