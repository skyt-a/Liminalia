import type { VariableInitial } from "@liminalia/project";
import { DEFAULT_COMMANDS, mapCommand, splitCommand, type CommandMap } from "./commands.ts";
import { quote, type EndMode, type Issue, type Node, type Outcome } from "./ir.ts";

export interface StoryImportOptions {
  /** 出力する `.lim` ファイル名（拡張子なし）。省略時は入力ファイル名から生成する。 */
  name?: string;
  /** タグ／コマンドのカスタム変換マッピング（組み込みの `DEFAULT_COMMANDS` にマージされる）。 */
  commands?: CommandMap;
  /** シナリオ終端（Ink の `END` / `DONE`、Yarn のノード終端や `<<stop>>` 等）の出力モード。デフォルトは `"title"`（`@title-screen`）。 */
  end?: EndMode;
  /**
   * 変数初期値の出力先。`"config"` は戻り値の `variables` に格納し（CLI が `liminalia.json` に書き込む）、
   * `"set"` はシナリオファイル先頭に `@set` コマンド行として出力する（Studio 上の単体テキストインポート用）。デフォルトは `"config"`。
   */
  variables?: "config" | "set";
  /** プロジェクトに登録済みの話者一覧。ここに含まれない話者が `newSpeakers` として返される。 */
  speakers?: readonly string[];
  /** 生成する `.lim` 先頭行の変換元コメントの言語。デフォルトは `"ja"`（英語 UI の Studio から実行時は `"en"`）。 */
  language?: "ja" | "en";
}

/** 生成する `.lim` 先頭に付与する変換元ヘッダコメント。`lim import-*` はこのヘッダを持つファイルのみ安全に上書きする（`node.ts` の `MARK`）。 */
export function convertedHeader(source: string, kind: "ink" | "yarn" | "renpy" | "twine", language: "ja" | "en" = "ja"): string {
  const file = source.replace(/^.*[\\/]/, "");
  return language === "en" ? `// Converted from ${file} with lim import-${kind}` : `// ${file} から lim import-${kind} で変換`;
}

export interface StoryFile {
  /** .lim のファイル名（拡張子なし）。 */
  name: string;
  /** レポートに表示する変換元ファイル名。 */
  source: string;
  text: string;
}

export interface StoryImportResult {
  files: StoryFile[];
  /** シナリオ内で検出された話者一覧（出現順）。 */
  speakers: string[];
  newSpeakers: string[];
  /** 変数の初期値マップ（`"game.名前"` → 初期値）。`options.variables === "set"` の場合は空オブジェクト。 */
  variables: Record<string, VariableInitial>;
  issues: Issue[];
  totals: Record<Outcome, number>;
  /** マッピング未定義のためコメントとして出力したタグ／コマンド名と出現件数。 */
  unmapped: Map<string, number>;
  /** 未対応構文の診断コード別件数。 */
  unsupported: Map<string, number>;
  stats: { says: number; prose: number; choices: number; labels: number };
}

const FILE_NAME = /^[A-Za-z0-9_-]+$/;

/** 変換元ファイルパスから拡張子なしの `.lim` ファイル名を生成する（使用不可文字は `_` に置換）。 */
export function limFileName(source: string): string {
  const base = source.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
  const name = base.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return FILE_NAME.test(name) ? name : "story";
}

/** 文字列を `.lim` のラベル名として使用可能な形式（文字、数字、`_`、`-`）にサニタイズする。 */
export function labelName(text: string): string {
  const n = text.replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "");
  return n === "" ? "node" : n;
}

/** 文字列を `.lim` の変数識別子として使用可能な形式にサニタイズする。 */
export function variableName(text: string): string {
  const n = text.replace(/[^\p{L}\p{N}_]+/gu, "_");
  return /^[\p{L}_]/u.test(n) ? n : `_${n}`;
}

/** `名前: 台詞` 形式で話者名として許容する最大文字数と除外記号パターン。 */
const NAME_MAX = 20;
const NOT_NAME = /[「」『』（）()【】[\]{}<>：:、。,.!?！？…"“”#]/;

/** `名前: 台詞` 形式の行を話者名と本文に分割する（話者名の条件を満たさなければ `null`）。 */
export function splitSpeaker(text: string): { name: string; body: string } | null {
  const m = /^([^:：]+?)\s*[:：]\s*(.*)$/s.exec(text);
  if (!m) return null;
  const name = m[1]!.trim();
  if (name.length === 0 || name.length > NAME_MAX || NOT_NAME.test(name) || name.split(/\s+/).length > 3) return null;
  return { name, body: m[2]!.trim() };
}

/** インポート処理中の状態（話者、変数、診断、統計カウンタ）を集約するセッション。 */
export class Session {
  readonly issues: Issue[] = [];
  readonly totals: Record<Outcome, number> = { mapped: 0, dropped: 0, generic: 0, manual: 0 };
  readonly unmapped = new Map<string, number>();
  readonly unsupported = new Map<string, number>();
  readonly speakers: string[] = [];
  readonly variables = new Map<string, VariableInitial>();
  readonly stats = { says: 0, prose: 0, choices: 0, labels: 0 };
  readonly commands: CommandMap;
  file = "";
  private readonly varNames = new Set<string>();

  constructor(readonly options: StoryImportOptions) {
    const extra = Object.fromEntries(Object.entries(options.commands ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    this.commands = { ...DEFAULT_COMMANDS, ...extra };
  }

  count(outcome: Outcome, n = 1): void {
    this.totals[outcome] += n;
  }

  issue(severity: Issue["severity"], code: string, message: string, line: number): void {
    this.issues.push({ severity, code, message, file: this.file, line });
  }

  /** 未対応の構文を `manual`（手作業対応）としてカウントし、警告診断を記録する。 */
  unsupportedSyntax(code: string, message: string, line: number): void {
    this.count("manual");
    this.unsupported.set(code, (this.unsupported.get(code) ?? 0) + 1);
    this.issue("warning", code, message, line);
  }

  speaker(name: string): void {
    if (!this.speakers.includes(name)) this.speakers.push(name);
  }

  /** 既存の変数名と衝突しない一意な `game.*` 変数名を生成・登録する。 */
  gameVariable(base: string, initial: VariableInitial): string {
    let name = `game.${variableName(base)}`;
    for (let n = 2; this.varNames.has(name); n++) name = `game.${variableName(base)}_${n}`;
    this.varNames.add(name);
    this.variables.set(name, initial);
    return name;
  }

  /** 指定名の `game.*` 変数を宣言する（既に同名で宣言済みの場合は既存の変数名を返す）。 */
  declare(name: string, initial: VariableInitial): string {
    const full = `game.${variableName(name)}`;
    if (!this.varNames.has(full)) {
      this.varNames.add(full);
      this.variables.set(full, initial);
    }
    return full;
  }

  /** タグ／コマンド文字列をマッピング定義に従って `Node` 配列へ変換する。未定義の場合はコメントノードとして残す。 */
  command(text: string, line: number, kind: "タグ" | "コマンド"): Node[] {
    const { name, args } = splitCommand(text);
    const mapped = mapCommand(this.commands, name, args);
    if (Array.isArray(mapped)) {
      this.count(mapped.length > 0 ? "mapped" : "dropped");
      return mapped.map((t) => ({ k: "raw", text: t }));
    }
    this.count("generic");
    this.unmapped.set(name, (this.unmapped.get(name) ?? 0) + 1);
    if (mapped === "missing") this.issue("warning", "command-args", `${kind} ${name} の値が足りないので変換しません: ${text}`, line);
    else this.issue("info", "unmapped-command", `${kind} ${name} は対応表に無いのでコメントにしました`, line);
    return [{ k: "comment", text: kind === "タグ" ? `#${text}` : `<<${text}>>` }];
  }

  /** 登録された変数の初期値を `@set` コマンド行の配列として出力する（`options.variables === "set"` 用）。 */
  variableLines(): string[] {
    return [...this.variables].map(([k, v]) => `@set ${k} = ${limInitial(v)}`);
  }

  result(files: StoryFile[]): StoryImportResult {
    const known = new Set(this.options.speakers ?? []);
    return {
      files,
      speakers: [...this.speakers],
      newSpeakers: this.speakers.filter((s) => !known.has(s)),
      variables: this.options.variables === "set" ? {} : Object.fromEntries(this.variables),
      issues: this.issues,
      totals: this.totals,
      unmapped: this.unmapped,
      unsupported: this.unsupported,
      stats: this.stats,
    };
  }
}

/** 初期値を `.lim` のリテラル表記にシリアライズする（`JSON.stringify` の `\t` 等は `.lim` 文字列パーサで `"t"` に誤解釈されるため `quote` を使う）。 */
function limInitial(v: VariableInitial): string {
  if (typeof v === "string") return quote(v);
  if (Array.isArray(v)) return `[${v.map(limInitial).join(", ")}]`;
  if (v !== null && typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${limInitial(x)}`).join(", ")}}`;
  return JSON.stringify(v);
}
