import type { Step } from "./file-undo.ts";
import { StudioError } from "./workspace.ts";

/**
 * 複数ファイルを一括変更する操作（リネーム・シーン移動など）で途中エラー発生時に既変更分をロールバックするためのトランザクション補助。
 * 各ファイル書き込み直後に `remember` で復元手順を登録し、途中で例外が投げられた場合は逆順（LIFO）で復元を実行する。
 */

/**
 * 書き込み完了箇所のロールバック手順を登録するコールバック。`name` はロールバック失敗時にエラー文言へ列挙する対象名。
 * `redo`（再適用手順および前後状態判定）も渡すと、操作完了後の ⌘Z / ⇧⌘Z ジャーナル（`./file-undo.ts`）にもそのまま変換できる（1 つでも `redo` 欠落があれば ⌘Z 非対応）。
 */
export type Remember = (name: string, undo: () => void, redo?: Redo) => void;

/** ⌘Z / ⇧⌘Z ジャーナル登録用にロールバック手順へ付加する Redo・状態判定インターフェース。 */
export type Redo = Omit<Step, "name" | "undo">;

/** 登録されたロールバック手順を逆順に実行し、ユーザー向けエラーメッセージ（ロールバック自体に失敗した対象名があれば付記）を返す。 */
export function rollback(undo: readonly { name: string; run: () => void }[], head = "シーンの名前を変更できませんでした。.liminalia やシナリオのフォルダに書き込めるか確認してください。"): string {
  const stuck: string[] = [];
  for (const u of [...undo].reverse()) {
    try {
      u.run();
    } catch (e) {
      console.error(e);
      stuck.push(u.name);
    }
  }
  if (stuck.length === 0) return `${head}書き換えた分は元に戻しました`;
  return `${head}次のものは元に戻せなかったので、変更履歴などから確認してください: ${stuck.join("、")}`;
}

/**
 * `work` を実行し、途中で例外が発生した場合は登録済み手順をすべてロールバックしてから 409 StudioError を投げる。
 * 1 件も書き込む前に投げられた `StudioError` はそのまま再スローし、書き込み後の `StudioError` はロールバック通知の次行に元の理由を添える。
 */
export function withRollback<T>(head: string, work: (remember: Remember) => T, keep?: (steps: Step[] | null) => void): T {
  const undo: { name: string; run: () => void; redo?: Redo }[] = [];
  try {
    const out = work((name, run, redo) => void undo.push({ name, run, ...(redo ? { redo } : {}) }));
    // 正常完了時、全ステップが Redo 対応であれば ⌘Z ジャーナル用の Step 配列に変換して `keep` へ渡す
    keep?.(undo.every((u) => u.redo) ? undo.map((u) => ({ name: u.name, undo: u.run, ...u.redo! })) : null);
    return out;
  } catch (e) {
    if (undo.length === 0 && e instanceof StudioError) throw e;
    console.error(e);
    // 競合や名前重複など具体的な StudioError 理由がある場合はロールバック報告の次行に添える
    throw new StudioError(409, rollback(undo, head) + (e instanceof StudioError ? `\n${e.message}` : ""));
  }
}
