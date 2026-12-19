import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CONFIG_FILE, type ProjectConfig } from "@liminalia/project";
import { engineVersion } from "../version.ts";

/**
 * ターミナルから Claude Code / Codex などを直接使う作者向けに、薄い AI ガイド（AGENTS.md / CLAUDE.md）を
 * プロジェクトへ生成・同期する。実体の仕様・診断・ツールは lim mcp / lim CLI に一本化し、
 * プロジェクト側には管理マーカーで区切った最小限の入口だけを置く（作者の追記部分は保持する）。
 */

const START_RE = /<!--\s*liminalia:ai-guide\b[^>]*-->/;
const END_MARK = "<!-- /liminalia:ai-guide -->";
const BLOCK_RE = /<!--\s*liminalia:ai-guide\b[^>]*-->[\s\S]*?<!--\s*\/liminalia:ai-guide\s*-->/;

export interface AiGuideOptions {
  /** CLAUDE.md も対象に含める。 */
  claude?: boolean;
  /** ファイルを書き換えず、最新の内容と一致しているかのみ検証する。 */
  check?: boolean;
  /** 出力言語（"ja" | "en"）。未指定なら liminalia.json の languages から判定する。 */
  language?: "ja" | "en";
}

export interface AiGuideFileResult {
  file: string;
  status: "created" | "updated" | "unchanged" | "outdated" | "missing";
}

export interface AiGuideResult {
  ok: boolean;
  version: string;
  language: "ja" | "en";
  files: AiGuideFileResult[];
}

interface GuidePaths {
  scenario: string;
  assets: string;
  cast: string;
  entry: string;
  language: "ja" | "en";
}

function readGuidePaths(projectDir: string, overrideLang?: "ja" | "en"): GuidePaths {
  const file = join(projectDir, CONFIG_FILE);
  let config: Partial<ProjectConfig> = {};
  if (existsSync(file)) {
    try {
      config = JSON.parse(readFileSync(file, "utf8")) as Partial<ProjectConfig>;
    } catch {
      // 設定 JSON が壊れている場合は既定パスでガイドを生成する
      config = {};
    }
  }
  const firstLang = Array.isArray(config.languages) && typeof config.languages[0] === "string" ? config.languages[0] : "ja";
  const language: "ja" | "en" = overrideLang ?? (firstLang === "ja" || firstLang.startsWith("ja-") ? "ja" : "en");
  return {
    scenario: config.paths?.scenario ?? "scenario",
    assets: config.paths?.assets ?? "assets",
    cast: config.paths?.cast ?? "cast.json",
    entry: config.entry ?? "start",
    language,
  };
}

/** 管理マーカーで囲まれた AI ガイドのブロックを生成する。 */
export function renderAiGuideBlock(paths: GuidePaths, version = engineVersion()): string {
  const start = `<!-- liminalia:ai-guide version=${version} lang=${paths.language} -->`;
  if (paths.language === "en") {
    return [
      start,
      "# Liminalia Project Guide for AI Agents",
      "",
      `Generated for Liminalia ${version}. Keep project-specific notes outside these comment markers so \`lim ai-guide\` can refresh this block without overwriting your additions.`,
      "",
      "## Project Layout",
      `- \`${CONFIG_FILE}\`: project configuration (entry script: \`${paths.scenario}/${paths.entry}.lim\`)`,
      `- \`${paths.scenario}/*.lim\`: visual novel scripts`,
      `- \`${paths.cast}\`: character and sprite definitions`,
      `- \`${paths.assets}/\`: backgrounds, sprites, audio, and video assets`,
      `- \`.liminalia/\`: Studio-only metadata (do not mix into \`.lim\`, \`${paths.cast}\`, or \`${CONFIG_FILE}\`)`,
      "",
      "## Working with Liminalia",
      "- Prefer the `lim mcp` MCP server tools when connected (command reference, context lookup, checks).",
      "- When working from the CLI directly:",
      "  - Inspect commands and syntax: `lim reference`",
      "  - Gather scene context before editing: `lim context <file:line>`",
      "  - Validate after every edit: `lim check`",
      "  - Format commands and expressions: `lim fmt`",
      "  - Run script tests / route coverage when available: `lim test`, `lim coverage`",
      "- After upgrading Liminalia, run `lim ai-guide` to sync this block (use `lim ai-guide --check` in CI).",
      "",
      "## Custom Screen and Minigame Plugins",
      "- Scaffold interactive screens or minigames with `lim plugin new <name> --template minigame` (or MCP `create_plugin` with `template: \"minigame\"`).",
      "- Keep `./commands` free of DOM imports (`@liminalia/sdk/web`, `document`, `window`); share pure outcome logic via `src/shared.ts` between `targets(args, data)` and `ctx.pick(...)`.",
      "- Never mutate `game.*` inside `./web` UI handlers: store tentative state via `openScreen(..., { key, state, allowMenu: true })` and `handle.setState(...)`, call `ctx.resumeHere()` before `ctx.present(...)`, and commit `ctx.runtime.setVariable(...)` / `jump(...)` only after `ctx.pick(...)` resolves.",
      "- Set `autoplay: () => undefined` for headless route exploration and register `ctx.offer?.(...)` (cleaning up in `finally`) so `lim shot --video` can record the screen.",
      END_MARK,
    ].join("\n");
  }
  return [
    start,
    "# Liminalia プロジェクト AI エージェントガイド",
    "",
    `Liminalia ${version} 向けに生成されたガイドです。作品固有のルールはこのマーカーの外側に書くと、\`lim ai-guide\` で更新しても上書きされません。`,
    "",
    "## プロジェクト構成",
    `- \`${CONFIG_FILE}\`: プロジェクト設定（開始シナリオ: \`${paths.scenario}/${paths.entry}.lim\`）`,
    `- \`${paths.scenario}/*.lim\`: シナリオファイル`,
    `- \`${paths.cast}\`: キャラクターと立ち絵の定義`,
    `- \`${paths.assets}/\`: 背景、立ち絵、BGM、効果音、ボイス、動画などの素材`,
    `- \`.liminalia/\`: Studio 専用データ（\`.lim\`、\`${paths.cast}\`、\`${CONFIG_FILE}\` に持ち込まない）`,
    "",
    "## 基本フロー",
    "- `lim mcp` が接続されている環境では、MCP ツール（リファレンス参照、コンテキスト取得、チェック）を優先して使用します。",
    "- CLI から直接操作する場合は以下を使用します。",
    "  - コマンド仕様の確認: `lim reference`",
    "  - 編集前の前後文脈・状態の取得: `lim context <ファイル:行>`",
    "  - 編集後の構文・素材・参照チェック: `lim check`",
    "  - コマンドと式のフォーマット: `lim fmt`",
    "  - シナリオテスト・全ルート確認: `lim test` / `lim coverage`",
    "- Liminalia のバージョンアップ後は `lim ai-guide` でこのセクションを更新できます（確認のみは `lim ai-guide --check`）。",
    "",
    "## カスタム画面とミニゲームプラグイン",
    "- 育成画面やミニゲームを新規作成するときは `lim plugin new <名前> --template minigame`（または MCP の `create_plugin` で `template: \"minigame\"`）で標準ひな形を生成します。",
    "- `./commands` からは DOM API や `@liminalia/sdk/web` を読み込まず、分岐候補の生成関数は `src/shared.ts` に置いて `targets(args, data)` と `ctx.pick(...)` で共有します。",
    "- `./web` の画面操作中に `game.*` 変数を直接書き換えず、`ctx.resumeHere()` と `openScreen(..., { key, state, allowMenu: true })` の `handle.setState(...)` で途中状態を保持し、`ctx.pick(...)` 確定後に `ctx.runtime.setVariable(...)` と `jump(...)` を実行します。",
    "- 全ルートテスト用に `autoplay: () => undefined` を設定し、自動録画（`lim shot --video`）用に `ctx.offer?.(...)` を登録して `finally` で解除します。",
    END_MARK,
  ].join("\n");
}

/** 既存テキストに管理ブロックを差し替えるか、末尾へ追記する。 */
export function mergeAiGuide(existing: string | null, block: string): string {
  if (existing === null) return `${block}\n`;
  if (BLOCK_RE.test(existing)) {
    const replaced = existing.replace(BLOCK_RE, block);
    return replaced.endsWith("\n") ? replaced : `${replaced}\n`;
  }
  const trimmed = existing.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

/** 指定プロジェクトの AGENTS.md（および任意で CLAUDE.md）を同期または検証する。 */
export function syncAiGuide(projectDir: string, options: AiGuideOptions = {}): AiGuideResult {
  const version = engineVersion();
  const paths = readGuidePaths(projectDir, options.language);
  const block = renderAiGuideBlock(paths, version);
  const targets = ["AGENTS.md"];
  const claudePath = join(projectDir, "CLAUDE.md");
  // --claude 指定時、または既存の CLAUDE.md に管理マーカーがすでにある場合は同期対象にする
  if (options.claude || (existsSync(claudePath) && START_RE.test(readFileSync(claudePath, "utf8")))) {
    targets.push("CLAUDE.md");
  }
  const files: AiGuideFileResult[] = [];
  let ok = true;
  for (const name of targets) {
    const full = join(projectDir, name);
    const exists = existsSync(full);
    const current = exists ? readFileSync(full, "utf8") : null;
    const next = mergeAiGuide(current, block);
    if (options.check) {
      if (!exists) {
        files.push({ file: name, status: "missing" });
        ok = false;
      } else if (current === next) {
        files.push({ file: name, status: "unchanged" });
      } else {
        files.push({ file: name, status: "outdated" });
        ok = false;
      }
      continue;
    }
    if (!exists) {
      writeFileSync(full, next);
      files.push({ file: name, status: "created" });
    } else if (current === next) {
      files.push({ file: name, status: "unchanged" });
    } else {
      writeFileSync(full, next);
      files.push({ file: name, status: "updated" });
    }
  }
  return { ok, version, language: paths.language, files };
}

/** CLI エントリ: lim ai-guide [プロジェクト] [--claude] [--check] [--lang en] */
export function runAiGuide(projectDir: string, options: AiGuideOptions = {}): boolean {
  const result = syncAiGuide(projectDir, options);
  const where = relative(process.cwd(), projectDir) || ".";
  for (const f of result.files) {
    if (f.status === "created") console.log(`${f.file} を作成しました（Liminalia ${result.version}）`);
    else if (f.status === "updated") console.log(`${f.file} を更新しました（Liminalia ${result.version}）`);
    else if (f.status === "unchanged") console.log(`${f.file} は最新です（Liminalia ${result.version}）`);
    else if (f.status === "missing") console.error(`${f.file} がありません（lim ai-guide ${where} で作成できます）`);
    else if (f.status === "outdated") console.error(`${f.file} が古い状態です（lim ai-guide ${where} で更新できます）`);
  }
  return result.ok;
}
