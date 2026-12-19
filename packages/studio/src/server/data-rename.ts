import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renameInData, type DataRename } from "@liminalia/lang";
import { jsonIndent } from "@liminalia/editor/label-follow";
import type { StudioWorkspace } from "./workspace.ts";
import { HISTORY_DIR, hashText } from "./workspace.ts";
import { keepVersion, writeAtomic } from "./versions.ts";
import { textStep } from "./file-undo.ts";
import type { Remember } from "./undo.ts";

/**
 * シーン・ファイル・素材・変数・キャストのリネーム時に、プラグインがスキーマ宣言したプロジェクトデータ（`data/*.json`）内の参照も一括更新する。
 * 更新したファイル名一覧を返す。変更前の内容は `.liminalia/history/@data/` に保存し、リネーム全体の途中失敗に備えて remember にロールバック処理を登録する。
 * インデントは元ファイルの形式（タブまたはスペース数、判別不能時はスペース 2 個）を維持する。
 */
export function renameInDeclaredData(ws: StudioWorkspace, change: DataRename, remember?: Remember): string[] {
  const out: string[] = [];
  for (const decl of ws.dataDeclarations()) {
    const path = join(ws.project.paths.data, ...decl.file.split("/"));
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    const r = renameInData(decl, value, change);
    if (r.count === 0) continue;
    const next = `${JSON.stringify(r.value, null, jsonIndent(text))}${text.endsWith("\n") ? "\n" : ""}`;
    keepVersion(join(ws.project.root, HISTORY_DIR, "@data", ...decl.file.split("/")), ".json", text);
    writeAtomic(path, next);
    const step = textStep(`data/${decl.file}`, path, text, next);
    remember?.(
      `data/${decl.file}`,
      () => {
        // ロールバック実行前に外部変更が起きていた場合は上書きせず中断する
        if (hashText(readFileSync(path, "utf8")) !== hashText(next)) throw new Error(`data/${decl.file} がほかで変更されました`);
        writeAtomic(path, text);
      },
      step,
    );
    out.push(decl.file);
  }
  if (out.length > 0) ws.targetsChanged();
  return out;
}
