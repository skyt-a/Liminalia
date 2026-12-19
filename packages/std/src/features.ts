/**
 * 標準コマンド描画モジュールの機能単位マッピング（web/index.ts でのチャンク分割・遅延読み込み用）。
 * ビルド時にはプロジェクトが実際に使用する機能（シナリオ内のコマンド、プラグインが委譲するコマンド、ui.chat.dialogue、data/archive.json の有無:
 * @liminalia/project の stdWebFeatures で検出）のみを起動時にプリロードし、残りのモジュールは初回描画時に動的インポートする。
 * CSS はテーマやプロジェクト CSS による上書き順序を崩さないよう分割せず一括で読み込む。
 * コマンド名の対応は各 web/<機能>.ts の renderers と一致させる（packages/std/test/features.test.ts で検証）。
 * DOM に依存しないため Node 側のビルドツールからも参照できる。
 */
export const STD_WEB_FEATURES = {
  act: ["chara-act", "chara-act-off"],
  chapter: ["chapter-card", "chapter-end"],
  chat: ["chat-open", "chat", "chat-chosen", "chat-close"],
  archive: ["archive-unlock", "archive"],
  effect: ["effect", "effect-off"],
  emote: ["emote", "emote-off"],
  hud: ["hud-button", "hud-button-off", "hud-text", "hud-text-off"],
  investigate: ["investigate"],
  lighting: ["lighting", "light", "shadow", "reflection", "lighting-off"],
  manga: ["speedlines", "burst"],
  "map-choice": ["map-choice"],
  movie: ["movie", "bg-movie", "stop-bg-movie", "wait-bg-movie"],
  oneshot: ["flipbook", "flipbook-off", "flash", "blink", "cutin", "cutin-hide"],
  particles: ["particles", "particles-off"],
  "staff-roll": ["staff-roll"],
} as const satisfies Record<string, readonly string[]>;

export type StdWebFeature = keyof typeof STD_WEB_FEATURES;

export const STD_WEB_FEATURE_NAMES = Object.keys(STD_WEB_FEATURES) as StdWebFeature[];

/** コマンド名から対応する描画機能モジュール名への逆引きマップ（チャンク分割対象のコマンドのみ）。 */
export const STD_WEB_FEATURE_OF: ReadonlyMap<string, StdWebFeature> = new Map(STD_WEB_FEATURE_NAMES.flatMap((f) => STD_WEB_FEATURES[f].map((name) => [name, f] as const)));
