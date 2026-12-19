import { SUGGESTION_CODES } from "./suggestions.ts";

/**
 * 診断コードごとに、ランタイム実行時（テストプレイ、全ルートテスト、lim coverage、lim trace、lim test）にも報告するかを管理する分類表。
 * ランタイムは読み込んだ単一シナリオの構文エラーおよび check 結果のうち、RUNTIME_QUIET に含まれない診断のみを報告する（check.ts の runtimeDiagnostic）。
 *
 * - RUNTIME_QUIET: 実行結果に影響しない診断。そのまま意図どおり動作する記法上の提案（旧パラメータ名 fade=、簡潔な書き方の提案、約物ルール）や、
 *   プロジェクト全体の整理項目（未使用の定義、未到達の行、翻訳の進捗、旧形式の ending=）が該当する。ファイルを読み込むたびに重複出力されて
 *   実行時エラーが埋もれるのを防ぐため、静的チェック（lim check、Studio、VS Code 拡張）でのみ報告する。
 * - RUNTIME_REPORTED: エラーまたは実行結果が変わる問題（コマンド行が本文として扱われる、進行停止、指定が無視される等）。実行時にも報告する。
 *
 * プロジェクト全体チェック（checkProject 等）専用の診断コードは実行時には発生しないが、網羅性検証のためいずれか一方に必ず登録する
 * （未登録コードは test/runtime-codes.test.ts が DIAGNOSTIC_CODES_EN と突き合わせて検出する）。
 */
export const RUNTIME_QUIET: ReadonlySet<string> = new Set([
  ...SUGGESTION_CODES,
  // 旧パラメータ名 fade=（args.ts で time= に読み替えられる）
  "renamed-param",
  // 約物ルール（実行時は punctuation: false のため検査されない）
  "doubled-punctuation",
  "space-after-exclamation",
  "single-ellipsis",
  "prolonged-dash",
  "bracket-mismatch",
  // プロジェクト全体の未使用・整理項目
  "unused-define",
  "unused-label",
  "unused-speaker",
  "unused-ignore",
  "unused-translation",
  "unreachable-line",
  "untranslated",
  "outdated-translation",
  "stale-translation",
  "legacy-ending",
  "redundant-cg-unlock",
]);

/** ランタイム実行時にも報告する診断コード一覧（分類基準は RUNTIME_QUIET のコメントを参照）。 */
export const RUNTIME_REPORTED: ReadonlySet<string> = new Set([
  "all-options-conditional", "ambiguous-bool-shorthand", "aozora-ruby", "asset-case-mismatch", "asset-not-exported", "bad-after-load",
  "bad-arguments", "bad-auto-layout", "bad-cast", "bad-chapters", "bad-color", "bad-command-defaults", "bad-command-name", "bad-config",
  "bad-content", "bad-define", "bad-effect-mask", "bad-encoding", "bad-expression", "bad-extra", "bad-for", "bad-function", "bad-fx", "bad-guard",
  "bad-image", "bad-inline-after", "bad-items", "bad-label", "bad-let", "bad-line-id", "bad-option", "bad-param", "bad-return", "bad-ruby", "bad-rules", "bad-scenes",
  "bad-set", "bad-set-target", "bad-size", "bad-speaker-name", "bad-speed", "bad-target", "bad-test", "bad-translation", "bad-ui", "bad-use",
  "bad-value", "bad-voice-lock", "bad-with", "branch-after-else", "call-without-return", "cast-ambiguous", "chapter-card-empty", "chapter-files",
  "chara-act-hidden", "chara-replace-conflict", "chara-replace-target", "chara-replace-unknown", "choice-loop", "dangling-escape", "data-bad-expr", "data-duplicate",
  "data-flag-unread", "data-flag-unset", "data-missing", "data-missing-asset", "data-type", "data-unknown-cast", "data-unknown-ref",
  "data-unknown-scene", "define-shadows-command", "draft-entry", "draft-target", "draft-use", "duplicate-define", "duplicate-function",
  "duplicate-label", "duplicate-line-id", "duplicate-param", "effect-mask-ignored", "emote-hidden", "empty-map", "empty-option", "empty-ruby",
  "engine-version", "flash-rate", "flipbook-data", "flipbook-frames", "flipbook-loop-wait", "flipbook-missing", "flipbook-off-unknown",
  "font-no-vertical-metrics", "forbidden-property", "fullwidth-symbol", "hide-name-unknown", "html-attribute-not-allowed", "html-bad-nesting",
  "html-dynamic-attribute", "html-empty", "html-empty-src", "html-event-attribute", "html-external-url", "html-inline", "html-jump-without-wait",
  "html-tag-not-allowed", "html-unclosed-tag", "html-wait-without-jump", "inline-after-error", "invisible-space", "label-in-define", "label-in-if", "lfs-pointer", "map-spot-hidden",
  "missing-asset", "missing-expression", "missing-param", "missing-translation", "missing-value", "missing-voice", "model-plugin-missing",
  "nested-define", "nested-function", "nested-use", "newer-format", "no-choice-shown", "noclick-in-option", "noclick-not-last", "not-in-chapter",
  "not-in-extra", "option-outside-choice", "orphan-branch", "orphan-end", "plugin-api-version", "plugin-check-failed", "plugin-check-invalid",
  "plugin-engine-version", "plugin-function-clash", "plugin-load", "plugin-replaces-command", "positional-by-name", "redundant-param",
  "renamed-command", "rule-appearance-change", "rule-appearance-era", "rule-cg-with-sprites", "rule-fade-before-jump", "rule-pov-sprite", "runtime",
  "save-plugin", "save-relocated", "save-version", "scene-change-sprite-overlap", "script-not-allowed", "script-skipped", "shadows-param", "staff-roll-empty",
  "stray-brace", "svg-external-image", "target-never-offered", "template-list-item", "template-missing", "template-missing-role", "template-outdated",
  "template-overridden", "template-script-export", "template-script-unknown", "template-unknown-part", "template-unknown-screen",
  "template-unknown-value", "template-unsafe", "theme-engine-version", "too-many-positional", "trailing-comment", "translation-lost-command",
  "tyrano-tag", "ui-css-asset", "ui-css-missing", "ui-css-outside", "ui-css-syntax", "unclosed-block", "unclosed-inline", "unclosed-paren",
  "unclosed-string", "undeclared-variable", "unexpected-argument", "uninitialized-variable", "unknown-appearance", "unknown-cast",
  "unknown-archive-entry", "unknown-command", "unknown-config-key", "unknown-data-key", "unknown-ending-kind", "unknown-file", "unknown-function",
  "unknown-inline", "unknown-investigation", "unknown-item", "unknown-label", "unknown-map", "unknown-nvl-style", "unknown-option", "unknown-param",
  "unknown-position", "unknown-screen", "unknown-speaker", "unknown-targets", "unknown-tone", "unknown-type", "unknown-variable", "unknown-variant",
  "unset-variable", "unshown-cg", "unsupported-command", "voice-lock-duplicate", "voice-lock-outdated", "voice-unlocked", "with-without-content",
]);
