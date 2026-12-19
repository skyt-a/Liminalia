import { parseAst, type Plugin } from "vite";

/** Rolldown の ModuleInfo のうちチャンク分割判定で使用するプロパティ。 */
interface ModuleInfo {
  isEntry: boolean;
  /** 変換後の JS コード（外部モジュールまたは未読み込みモジュールでは null）。 */
  code: string | null;
}

interface ChunkingContext {
  getModuleInfo(id: string): ModuleInfo | null;
}

/**
 * エンジンビルド用のチャンク分割 Vite プラグイン。
 * エントリポイント（index.html およびトップレベル await を含むプレイヤーの main.ts）を除き、エントリから静的 import で到達可能な共有モジュール群を単一の core チャンク（engine/core-<hash>.js, core-<hash>.css）に集約する。
 * 一方、標準コマンドの遅延描画モジュール（@liminalia/std の web/index.ts から動的 import() されるもの）は個別の非同期チャンクとして分離したまま維持する。
 *
 * 背景:
 * - この集約を行わない場合、Rolldown はエントリと各動的チャンク間の共通依存を多数の細粒度のチャンクに分割し、CSS も複数ファイルに分散して評価順序が不安定になる。
 * - エントリ以外にトップレベル await を持つモジュールを core から除外することでデッドロックを防ぎつつ、CSS を単一ファイルに安定順序で出力させる。
 * - Rolldown の codeSplitting.groups で初期到達モジュール（$initial）のうち非エントリかつトップレベル await を持たないものを "core" に割り当てる（core 側モジュールからさらに import される依存は Rolldown により同一チャンクへまとめられる）。
 */
export function engineChunks(): Plugin {
  return {
    name: "liminalia-engine-chunks",
    apply: "build",
    config: () => ({ build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: coreChunk, tags: ["$initial"] }] } } } } }),
  };
}

/** モジュールを core チャンクに含める場合は "core"、除外する場合は null を返す。 */
function coreChunk(id: string, ctx: ChunkingContext): string | null {
  const info = ctx.getModuleInfo(id);
  if (!info || info.isEntry || info.code === null) return null;
  let ast: unknown;
  try {
    ast = parseAst(info.code);
  } catch {
    // AST のパースに失敗した場合は安全側に倒し、トップレベル await を含む可能性があるものとして core から除外する
    return null;
  }
  return hasTopLevelAwait(ast) ? null : "core";
}

/** AST のトップレベル（関数やクラスメソッドの外部）に await 式または for-await-of 文が含まれるか判定する。AST が無い場合は true を返す。 */
export function hasTopLevelAwait(node: unknown): boolean {
  if (node === null || node === undefined) return true;
  const visit = (n: unknown): boolean => {
    if (!n || typeof n !== "object") return false;
    if (Array.isArray(n)) return n.some(visit);
    const type = (n as { type?: unknown }).type;
    if (type === "FunctionDeclaration" || type === "FunctionExpression" || type === "ArrowFunctionExpression") return false;
    if (type === "AwaitExpression") return true;
    if (type === "ForOfStatement" && (n as { await?: unknown }).await === true) return true;
    for (const [key, value] of Object.entries(n)) if (key !== "parent" && value && typeof value === "object" && visit(value)) return true;
    return false;
  };
  return visit(node);
}
