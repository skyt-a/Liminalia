import { lstatSync, watch, type FSWatcher } from "node:fs";
import type { Workcopy } from "@liminalia/agents";
import type { AgentPlayResult } from "../protocol.ts";
import type { DraftAssetReads } from "./agent-assets.ts";

export interface DraftReads extends DraftAssetReads {
  play?: { key: string; result: AgentPlayResult };
}

// 新たに作成されたディレクトリ内の変更を監視側が取りこぼしても、前の差分を無期限に残さない。
const RECHECK_MS = 3000;

/** レビュー中の作業コピーのみをファイル監視し、外部プロセスで作業コピーが書き換えられた場合も次回参照時にキャッシュを無効化する。 */
export class DraftCache {
  private readonly entries = new Map<string, { watch: FSWatcher; ino: number; dev: number; updated: string; expires: number; reads: DraftReads }>();

  read(workcopy: Workcopy, updated: string): DraftReads | undefined {
    if (workcopy.assetsLinked) return;
    const path = workcopy.path;
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return;
    const now = performance.now();
    const prev = this.entries.get(path);
    if (prev && prev.ino === stat.ino && prev.dev === stat.dev) {
      if (prev.updated !== updated || now >= prev.expires) {
        prev.updated = updated;
        prev.expires = now + RECHECK_MS;
        prev.reads = {};
      }
      this.entries.delete(path);
      this.entries.set(path, prev);
      return prev.reads;
    }
    this.drop(path);
    try {
      // 変更のたびに監視を張り直すと、再登録までの間に続いた変更を失う。
      const watcher = watch(path, { recursive: true, persistent: false }, () => {
        const entry = this.entries.get(path);
        if (entry?.watch === watcher) {
          entry.reads = {};
          entry.expires = 0;
        }
      });
      watcher.on("error", () => {
        if (this.entries.get(path)?.watch === watcher) this.drop(path);
      });
      const reads: DraftReads = {};
      this.entries.set(path, { watch: watcher, ino: stat.ino, dev: stat.dev, updated, expires: now + RECHECK_MS, reads });
      if (this.entries.size > 12) this.drop(this.entries.keys().next().value!);
      return reads;
    } catch {
      // ファイル監視が利用できない環境ではキャッシュせず毎回実ファイルから読み取る
      return;
    }
  }

  private drop(path: string): void {
    this.entries.get(path)?.watch.close();
    this.entries.delete(path);
  }

  close(): void {
    for (const path of this.entries.keys()) this.drop(path);
  }
}
