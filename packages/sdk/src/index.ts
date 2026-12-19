/**
 * Liminalia プラグイン開発用 SDK（MIT ライセンス）。
 * シナリオコマンド（"./commands"）はこのルートエントリ、Web 描画（"./web"）は @liminalia/sdk/web、
 * Studio 拡張（"./studio" / "./studio-server"）は @liminalia/sdk/studio と @liminalia/sdk/studio-server、
 * TyranoScript インポート（"./import"）は @liminalia/sdk/import、標準コマンド共通ヘルパーは @liminalia/sdk/std からインポートする。
 * 実体処理は CLI（lim）および Liminalia Studio 側で提供され、プラグインテストでは @liminalia/cli/testing でシナリオを実行できる。
 */
export { t, type CommandDefinition, type CommandDiagnostic, type CommandValidateContext, type ParamDefinition } from "./command.ts";
export { d } from "./data.ts";
export { PLUGIN_API_VERSION, RULE_PARAMS, RULE_PATTERNS, SKIP_PARAM, withCommandEnglish, withEnglish, type CommandEnglish, type EnglishTarget } from "./lang.ts";
export { defineCommandPlugin, type CommandPlugin, type PluginCheckProject, type PluginDiagnostic, type PluginFunction } from "./plugin.ts";
export { defineState, type PluginState } from "./state.ts";

import { forwardFunction } from "./host.ts";
import type * as Runtime from "@liminalia/runtime";
/** 翻訳適用後の引数を受け取ったコマンドから元の翻訳キー（原文情報）を取得する（言語切り替え時の再翻訳用。ランタイム実装へ転送）。 */
export const argOrigin = forwardFunction<typeof Runtime.argOrigin>("runtime", "argOrigin");
/** 複数の原文情報を stage.extra 保存用オブジェクトの i18n フィールド形式にまとめる（ランタイム実装へ転送）。 */
export const textOrigins = forwardFunction<typeof Runtime.textOrigins>("runtime", "textOrigins");

// コマンド定義およびランタイム実行で使用する @liminalia/lang・@liminalia/runtime の再エクスポート型
export type {
  Argument,
  Cast,
  CastAppearance,
  CastEntry,
  CastFrame,
  CastModel,
  CastVariant,
  CommandSpec,
  DataDeclaration,
  DataField,
  Diagnostic,
  DiagnosticFix,
  ParamSpec,
  ParamType,
  Registry,
  Script,
  Statement,
} from "@liminalia/lang";
export type { Args, CommandContext, InteractionDefinition, PluginContract, StateSchema, StageState, TextOrigin, Value } from "@liminalia/runtime";
