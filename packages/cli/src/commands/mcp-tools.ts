/**
 * lim mcp ツールの共通型定義とレスポンス・引数構築ヘルパー（mcp.ts および各サブモジュールで共有）。
 */

/** 子コマンドの標準出力を AI クライアントへ返す際の最大文字数（超過時は先頭と末尾のみ残して中略する）。 */
export const MAX_TEXT = 60_000;

export interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

/** ツールの引数不正や利用規約違反を表す例外（修正ヒントとともに AI クライアントへエラー返却される）。 */
export class ToolError extends Error {}

export function clip(t: string): string {
  if (t.length <= MAX_TEXT) return t;
  const half = MAX_TEXT / 2;
  return `${t.slice(0, half)}\n…（${t.length - MAX_TEXT} 文字を省略）…\n${t.slice(-half)}`;
}

export const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: clip(t) }], ...(isError ? { isError } : {}) });

export const str = (args: Record<string, unknown>, key: string): string | undefined => (typeof args[key] === "string" && args[key] !== "" ? (args[key] as string) : undefined);

export function need(args: Record<string, unknown>, key: string): string {
  const v = str(args, key);
  if (v === undefined) throw new ToolError(`${key} を指定してください`);
  return v;
}

/**
 * 子プロセスの lim CLI に渡す値付きオプションを常に `--name=value` の単一引数で組み立てる。
 * `["--title", value]` のように 2 引数に分けると、value が `--` で始まる場合に CLI 側の parseFlags が前のフラグを値なしと解釈し、
 * value を別オプション（`--template=...` や `--from=...` 等）として誤認するインジェクションを防ぐため。
 */
export const flag = (name: string, value: string | number): string => `--${name}=${value}`;

/** 子プロセスの lim CLI に位置引数として渡す値を検証する（`-` で始まる文字列はオプションフラグと誤認されるため拒否する）。 */
export function operand(value: string, key: string): string {
  if (value.startsWith("-")) throw new ToolError(`${key} は - で始められません: ${value}`);
  return value;
}

/** 必須の位置引数パラメータを取得・検証する（need と operand の組み合わせ）。 */
export const needOperand = (args: Record<string, unknown>, key: string): string => operand(need(args, key), key);

/**
 * MCP ツールおよびパラメータの説明文を日英併記（日本語の次行に英語）で組み立てる。
 * MCP スキーマの description は単一文字列であり、initialize ハンドシェイクでもユーザーの表示言語は渡されない（AI クライアントが起動するプロセスでは環境変数 LANG も信頼できない）。
 * スキーマを読むのは LLM のため、日英両方を記載しておくことでどちらの言語のユーザーにも対応できる。
 */
export const both = (ja: string, en: string): string => `${ja}\n${en}`;

/** project パラメータの説明文（command_reference ツールでは末尾に補足を追記するため日英別オブジェクトで保持する）。 */
export const PROJECT_DESCRIPTION = {
  ja: "プロジェクトの名前（保存先フォルダの中のフォルダ名）か、保存先フォルダの中の絶対パス",
  en: "Project name (a folder in the project root) or an absolute path inside the project root",
} as const;

/** 全ツール共通の project パラメータ用 JSON Schema 定義。 */
export const PROJECT_PARAM = { type: "string", description: both(PROJECT_DESCRIPTION.ja, PROJECT_DESCRIPTION.en) } as const;

export function queryTool(project: (args: Record<string, unknown>) => string, lim: (args: string[]) => Promise<ToolResult>): Tool {
  return {
    name: "query",
    description: both("ラベル、変数、素材の定義と参照を JSON で調べる。名前を省くと一覧を返す。", "Looks up label, variable and asset definitions and references as JSON. Omit name for an inventory."),
    inputSchema: { type: "object", properties: { project: PROJECT_PARAM, kind: { type: "string", enum: ["label", "var", "asset"], description: both("調べる種類", "Kind to look up") }, name: { type: "string", description: both("調べる名前（省くと一覧）", "Name to look up (omit for inventory)") } }, required: ["project", "kind"] },
    run: async (args) => {
      const kind = needOperand(args, "kind");
      const name = str(args, "name");
      return lim(["query", project(args), kind, ...(name ? [operand(name, "name")] : []), "--json"]);
    },
  };
}
