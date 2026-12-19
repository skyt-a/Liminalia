import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ReferenceInfo } from "../protocol.ts";

/**
 * 参照資料パスの種別・サイズ情報を取得する（読み取り専用、型は `protocol.ts` の `ReferenceInfo`）。
 * ディレクトリの場合は配下のファイル数と合計バイト数を集計する（隠しファイルと `node_modules` は除外、走査上限は `MAX_ENTRIES` 件）。
 * シンボリックリンク経由でプロジェクト外を指すパスおよび存在しないパスは `missing` として返す。
 */
const MAX_ENTRIES = 1000;

/** 実体解決後のパス `real` がプロジェクトルート `root` 内に収まっているか判定する。 */
export function visibleReference(root: string, real: string): boolean {
  const rel = relative(root, real);
  return rel !== "" && !isAbsolute(rel) && rel.split(sep).every((part) => !part.startsWith(".") && part !== "node_modules");
}

export function referenceInfo(root: string, paths: readonly string[]): ReferenceInfo[] {
  let base: string;
  try {
    base = realpathSync(root);
  } catch {
    // プロジェクトルート自体を解決できない場合は全項目を missing として返す
    return paths.map((path) => ({ path, kind: "missing", size: 0 }));
  }
  return paths.map((path) => {
    try {
      const full = join(root, path);
      const real = realpathSync(full);
      if (!visibleReference(base, real)) return { path, kind: "missing" as const, size: 0 };
      const st = lstatSync(real);
      if (st.isFile()) return { path, kind: "file" as const, size: st.size };
      if (!st.isDirectory()) return { path, kind: "missing" as const, size: 0 };
      let size = 0;
      let count = 0;
      let more = false;
      const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (more) return;
          if (e.name.startsWith(".") || e.name === "node_modules") continue;
          const p = join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else if (e.isFile()) {
            if (count >= MAX_ENTRIES) {
              more = true;
              return;
            }
            count++;
            size += lstatSync(p).size;
          }
        }
      };
      walk(real);
      return { path, kind: "dir" as const, size, count, ...(more ? { more: true as const } : {}) };
    } catch {
      // 読み取り不能または走査中に削除されたエントリは missing として扱う
      return { path, kind: "missing" as const, size: 0 };
    }
  });
}
