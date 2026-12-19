export { t, nativeInteraction, toImplementation, toSpec, type CommandDefinition, type CommandDiagnostic, type CommandValidateContext, type ParamDefinition } from "./command.ts";
export { checkDeclaredData, d, dataDeclarations, declaredData, pluginDataCg, projectDataTexts } from "./data.ts";
export { apiSatisfies, checkPluginManifest, combinePlugins, commandArgs, dataKeys, defineCommandPlugin, engineMismatches, PLUGIN_API_VERSION, pluginWrittenVariables, runPluginChecks, undeclaredOverrides, type CommandPlugin, type PluginCheckProject, type PluginDiagnostic, type PluginFunction } from "./plugin.ts";
export { defineState, type PluginState } from "@liminalia/sdk";
// プロジェクト全体の静的チェック（lim check, Studio, VS Code 拡張, MCP が同一の入力構造から同一の診断一覧を生成する）
export { packTranslationScope, parsePacks, pluginTargetHooks, projectDiagnostics, type PackCheckSource, type ParsedPack, type ProjectCheckConfig, type ProjectCheckInput } from "./project-check.ts";
// ルール画像トランジション（rule, pattern, vague）の共通パラメータ定義（外部プラグインのコマンドでも同じ記法を受け付けられるよう再公開）
export { RULE_PARAMS, RULE_PATTERNS } from "@liminalia/lang";
// コマンド仕様に英語ドキュメント（summaryEn, docEn, keywordsEn, exampleEn）を合成するヘルパー
export { withEnglish, type CommandEnglish } from "@liminalia/lang";
