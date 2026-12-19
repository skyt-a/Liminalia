import { hasAcceptedTerms, TERMS_VERSION, withAcceptedTerms } from "../shared/terms.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/**
 * 初回起動時等のライセンス・利用規約同意状態の管理モジュール（shared/terms.ts）。
 * 現行バージョンに同意するまではプロジェクトの起動を保留してスタート画面で規約を表示し、
 * 同意完了後に保留していたプロジェクト（CLI 引数、前回セッション復元、OS ファイル関連付け）を順次開く。
 */

let accepted: boolean | null = null;
const held: string[] = [];
let prompt: () => void = () => undefined;

export function termsAccepted(): boolean {
  accepted ??= hasAcceptedTerms(readJsonFile(paths.termsFile));
  return accepted;
}

/** 未同意時に規約画面を表示するためのコールバックを設定する（main.ts がスタート画面の規約パネルを開く関数を登録）。 */
export function setTermsPrompt(fn: () => void): void {
  prompt = fn;
}

/** 同意完了まで指定プロジェクトパスを保留リストに追加し、規約画面を表示する。 */
export function holdForTerms(path?: string): void {
  if (path && !held.includes(path)) held.push(path);
  prompt();
}

/** 現行規約バージョンへの同意日時を保存し、保留していたプロジェクトパス一覧を取り出して返す。 */
export function acceptTerms(): string[] {
  writeTextFile(paths.termsFile, `${JSON.stringify(withAcceptedTerms(readJsonFile(paths.termsFile), new Date()), null, 2)}\n`);
  accepted = true;
  log("アプリ", `ライセンス案内（${TERMS_VERSION}）を確認しました`);
  return held.splice(0);
}
