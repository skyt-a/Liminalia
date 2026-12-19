import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseSession, projectsToReopen, serializeSession, sessionAfterChange, type Session } from "../shared/session.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { onProjectsChange, openProjects } from "./projects.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/** 次回起動時に前回開いていたプロジェクトを自動復元するためのセッション永続化モジュール（shared/session.ts）。 */

let quitting = false;

function read(): Session {
  return parseSession(readJsonFile(paths.sessionFile));
}

function write(s: Session): void {
  try {
    writeTextFile(paths.sessionFile, serializeSession(s));
  } catch (e) {
    log("アプリ", `開いていた作品を記録できませんでした: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 開いているプロジェクト一覧が変化するたびにセッション情報を保存するリスナーを登録する（起動初期化時に 1 度だけ呼ぶ）。 */
export function trackSession(): void {
  onProjectsChange(() => {
    const next = sessionAfterChange(read(), openProjects().map((p) => p.root), quitting);
    if (next) write(next);
  });
}

/** アプリ終了シーケンスによるウィンドウクローズ中フラグを設定する（終了キャンセル時は false に戻す）。 */
export function setQuittingSession(value: boolean): void {
  quitting = value;
}

export function reopenEnabled(): boolean {
  return read().reopen;
}

export function setReopenEnabled(reopen: boolean): void {
  write({ ...read(), reopen });
}

/** 起動時に自動復元するプロジェクトパス一覧を返す（現存するプロジェクトのみ。launchedWith は起動引数等で既に指定されたプロジェクト数）。 */
export function sessionToReopen(launchedWith: number): string[] {
  const list = projectsToReopen(read(), launchedWith, (root) => existsSync(join(root, "liminalia.json")));
  if (list.length > 0) log("アプリ", `前に開いていた作品を開き直します: ${list.join("、")}`);
  return list;
}
