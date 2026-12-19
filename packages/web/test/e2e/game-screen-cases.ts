export interface ScreenCase {
  /** 画面を開くシナリオコマンド行。 */
  line: string;
  /** 画面が開いている間に表示される要素の CSS セレクタ。 */
  shown: string;
  /** テキスト入力欄を持つ画面か（true の場合、単キーのショートカットは文字入力になるためスキップする）。 */
  typing?: boolean;
  /** Esc キーおよび右クリック時の期待動作（menu: システムメニューを開く、back: 図鑑を閉じる・選択キャンセルなどその画面自体の戻る操作）。 */
  escape: "menu" | "back";
  rightClick: "menu" | "back";
}

/** プレイヤーの入力待ちを伴うゲーム内画面コマンドと E2E 検証ケースの定義一覧。 */
export const SCREENS: Record<string, ScreenCase> = {
  investigate: { line: "@investigate room", shown: ".lm-investigate-spot", escape: "menu", rightClick: "menu" },
  "map-choice": { line: "@map-choice town result=temp.where", shown: ".lm-map-choice-spot", escape: "menu", rightClick: "menu" },
  archive: { line: "@archive", shown: ".lm-archive", escape: "back", rightClick: "back" },
  "open-screen": { line: "@open-screen archive", shown: ".lm-archive", escape: "back", rightClick: "back" },
  "item-select": { line: "@item-select temp.used", shown: "[data-lm-screen='items']", escape: "back", rightClick: "back" },
  "text-input": { line: '@text-input temp.name prompt="名前"', shown: ".lm-panel input", typing: true, escape: "menu", rightClick: "menu" },
  dialog: { line: '@dialog "続けますか" type=confirm', shown: ".lm-panel", escape: "back", rightClick: "menu" },
};
