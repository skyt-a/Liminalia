import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReadPage } from "../reader/reader-host.ts";

/** 過去シナリオ（記憶）検索 MCP サーバーの登録名と公開ツール名一覧（memory-mcp.mjs）。 */
export const MEMORY_MCP = "character_memory";
export const MEMORY_TOOLS = ["search_memory", "read_memory"] as const;

export interface MemoryToolHandle {
  mcp: { name: string; script: string; args: string[]; tools: readonly string[] };
  cleanup(): void;
}

/**
 * 対象行より前のプレイ履歴（ReadPage[]）を一時ファイルへ書き出し、`memory-mcp.mjs` を起動するための MCP 設定とクリーンアップハンドルを返す。
 * 履歴が空の場合、または Node 実行環境以外・スクリプト未検出時は null を返す。
 */
export function createMemoryTool(pages: readonly ReadPage[], tag = "char"): MemoryToolHandle | null {
  if (pages.length === 0 || typeof process === "undefined" || !process.versions?.node) return null;
  try {
    const script = fileURLToPath(new URL("./memory-mcp.mjs", import.meta.url));
    if (!existsSync(script)) return null;
    const dir = join(tmpdir(), `liminalia-memory-${tag.replace(/[^\w-]/g, "_")}-${randomUUID().slice(0, 8)}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "memory.json");
    // ロールプレイの没入感を損なわないようファイル名や行番号は伏せ、ページ番号・話者・本文・ステージ状態の変化のみを渡す
    const payload = {
      pages: pages.map((p) => ({
        n: p.n,
        speaker: p.speaker,
        ...(p.name ? { name: p.name } : {}),
        text: p.text,
        ...(p.stage && p.stage.length > 0 ? { stage: p.stage } : {}),
      })),
    };
    writeFileSync(file, JSON.stringify(payload), "utf8");
    let cleaned = false;
    return {
      mcp: { name: MEMORY_MCP, script, args: [file], tools: MEMORY_TOOLS },
      cleanup() {
        if (cleaned) return;
        cleaned = true;
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // 一時ディレクトリの削除失敗は本体処理に影響しないため無視する
        }
      },
    };
  } catch {
    // MCP ツールを準備できない環境ではプロンプト内の直近履歴のみで続行する
    return null;
  }
}

/** 履歴の総文字数がプロンプト予算を超えているか判定する（超過時のみ過去記憶 MCP をアタッチする）。 */
export function storyOverflowsBudget(pages: readonly ReadPage[] | null | undefined, budget: number): boolean {
  if (!pages || pages.length === 0) return false;
  let used = 0;
  for (let i = pages.length - 1; i >= 0; i--) {
    used += pages[i]!.text.length + 20;
    if (used > budget) return true;
  }
  return false;
}
