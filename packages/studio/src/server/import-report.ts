import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Project } from "@liminalia/project";
import { within } from "@liminalia/project/contained-path";
import { IMPORT_REPORT_FILES, parseImportReport } from "../model/import-report.ts";
import type { ImportReportKind, ImportReportSummary } from "../protocol.ts";

/**
 * プロジェクト内のインポートレポート（`import-report.md` または `<kind>-import-report.md`）を探索して要約情報を返す。
 * 複数存在する場合は更新日時が最も新しいものを採用し、該当ファイルがなければ null を返す。
 */
export function readImportReport(project: Project, maxItems = 10): ImportReportSummary | null {
  const dirs = [...new Set([resolve(project.paths.scenario, ".."), resolve(project.root)])].filter((d) => within(project.root, d));
  let newest: { full: string; rel: string; kind: ImportReportKind; mtimeMs: number } | null = null;

  for (const dir of dirs) {
    for (const entry of IMPORT_REPORT_FILES) {
      const full = join(dir, entry.file);
      if (!within(project.root, full) || !existsSync(full)) continue;
      let mtimeMs = 0;
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        mtimeMs = st.mtimeMs;
      } catch {
        // 走査中に削除されたファイルはスキップする
        continue;
      }
      const rel = relative(project.root, full).replace(/\\/g, "/");
      if (!newest || mtimeMs > newest.mtimeMs) newest = { full, rel, kind: entry.kind, mtimeMs };
    }
  }

  if (!newest) return null;
  try {
    const text = readFileSync(newest.full, "utf8");
    return parseImportReport(newest.rel, newest.kind, text, maxItems);
  } catch {
    // 読み取れないレポートは未存在として扱う
    return null;
  }
}
