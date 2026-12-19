import { isAbsolute, relative, resolve } from "node:path";
import { projectScripts, type Project } from "@liminalia/project";

/**
 * 開始位置指定（`ファイル[#ラベル]`）を拡張子なしの正規化シナリオ指定へ解決する（`lim shot`・`lim profile`・Studio のパフォーマンス計測で共用）。
 * `"start"`・`"start.lim"`・`"scenario/start.lim"` のいずれの表記も受け付け、存在しないファイル・ラベルの場合は候補一覧付きの 400 エラーを投げる。
 */
export function resolveShotTarget(project: Project, target: string): string {
  const hash = target.indexOf("#");
  const file = hash < 0 ? target : target.slice(0, hash);
  const label = hash < 0 ? null : target.slice(hash + 1);
  const rel = relative(project.paths.scenario, resolve(project.root, file));
  const path = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? rel : file;
  const name = path.replaceAll("\\", "/").replace(/\.lim$/, "");
  const scripts = projectScripts(project);
  const hit = scripts.get(name);
  if (!hit) {
    const names = [...scripts.keys()];
    throw new TargetError(`シナリオ ${file} がありません（${names.length > 0 ? `あるのは ${names.join("、")}` : "シナリオのフォルダに .lim がありません"}）`);
  }
  if (label !== null) {
    const labels = hit.script.body.flatMap((s) => (s.kind === "label" ? [s.name] : []));
    if (!labels.includes(label)) throw new TargetError(`${name} にラベル #${label} がありません（${labels.length > 0 ? `あるのは ${labels.map((l) => `#${l}`).join("、")}` : "ラベルがありません"}）`);
    return `${name}#${label}`;
  }
  return name;
}

/** 指定された開始ファイルまたはラベルが存在しない場合の 400 エラー。 */
export class TargetError extends Error {
  readonly status = 400;
}
