import { existsSync } from "node:fs";
import { join } from "node:path";
import { readAdopted, writeAdopted, type AdoptState, type TaskRecord } from "@liminalia/agents";
import { applyAdoptUndo, assetStamp, type AdoptUndoAsset, type AdoptUndoFile } from "./agent-adopt-undo.ts";
import { assetContext, restoreOverwritten } from "./agent-assets.ts";
import type { AgentsApi } from "./agents.ts";
import type { DataStore } from "./data-store.ts";
import { listTrash, trashAssets } from "./manage.ts";
import { phoneScenarioPath } from "../phone-agents.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * AI 提案の反映処理と「元に戻す（Undo）」スナップショット保存の連携（docs/design/ai-mode.md 第 9 章）。
 * 4 つの反映経路（会話の確認カード／シナリオ内差分、素材画面、計画の一括反映、接続中のスマホ）はすべてここを経由し、反映直前の状態をスナップショットに記録する（./agent-adopt-undo.ts）。
 */

/**
 * Undo スナップショットを記録しながら反映を実行する。run は非同期待機を挟まず同期的に反映を行う関数（TaskManager.adopt、素材反映など）。
 * record は run がタスク記録（ステータスや adopted 結果）を変更するか（素材のみの反映時は false）。assets は run の結果から反映済み素材一覧を抽出する関数。
 * 途中で例外が発生した場合でも、そこまでに書き込まれたファイル分のスナップショットは保存する。保存した Undo ID（書き込みがなければ null）を返す。
 */
export function adoptWithUndo<T>(agents: AgentsApi, id: string, o: { record: boolean; assets?(result: T): AdoptUndoAsset[] }, run: () => T): { result: T; undo: string | null } {
  const m = agents.manager();
  let before: AdoptState | null = null;
  if (o.record) {
    try {
      before = m.adoptState(id);
    } catch {
      // タスク記録または作業コピーが存在しない場合（後続の run 自体が同じ理由でエラーにする）
      before = null;
    }
  }
  const stop = agents.recordAdoptWrites();
  let assets: AdoptUndoAsset[] = [];
  let undo: string | null = null;
  let result: T;
  try {
    result = run();
    assets = o.assets?.(result) ?? [];
  } finally {
    const files: AdoptUndoFile[] = stop();
    const t = m.get(id);
    try {
      undo = agents.adoptUndo.save({ task: id, files, assets, before, after: before && t ? { status: t.status, adopted: JSON.stringify(t.adopted ?? null) } : null });
    } catch (e) {
      // スナップショット保存に失敗しても反映自体は完了している（「元に戻す」が表示されないだけ）
      console.warn("Studio: 反映の控えを書けませんでした", e);
    }
  }
  return { result, undo };
}

/** 素材反映の結果から Undo 記録用の素材エントリ一覧を組み立てる。from は作業コピー内のパス、to は反映先パス。 */
export function adoptedAssets(root: string, assetsDir: string, r: { written: readonly string[]; renamed: readonly { from: string; to: string }[]; overwritten: readonly { path: string }[] }): AdoptUndoAsset[] {
  return r.written.flatMap((to) => {
    const now = assetStamp(join(root, assetsDir, ...to.split("/")));
    return now ? [{ from: r.renamed.find((x) => x.to === to)?.from ?? to, to, overwrote: r.overwritten.some((x) => x.path === to), ...now }] : [];
  });
}

/**
 * 直前の反映をロールバックする。リクエストから受け取るのはタスク ID と Undo ID のみ（復元内容と対象パスはサーバー側のスナップショットとタスク記録から取得する）。
 * - 当該タスクの最新スナップショットのみロールバック可能（過去の反映はその後の反映を先に戻す必要がある）
 * - 反映後にタスクが進行していた場合（ステータスや反映結果が変化している場合）は拒否する
 * - 反映後に編集されたファイルや変更された素材がある場合は何も巻き戻さず拒否する（./agent-adopt-undo.ts の applyAdoptUndo）
 * ロールバック完了後、タスク記録を反映直前の状態（確認待ち）へ戻し、使用したスナップショットを削除する。
 */
export function undoAdopt(agents: AgentsApi, ws: StudioWorkspace, data: DataStore, id: unknown, undo: unknown, remote = false): { task: TaskRecord; files: string[]; assets: string[] } {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || typeof undo !== "string" || !/^[\w-]{1,64}$/.test(undo)) throw new StudioError(400, "id と undo を送ってください");
  const m = agents.manager();
  const task = m.get(id);
  if (!task) throw new StudioError(404, "その仕事はありません");
  const list = agents.adoptUndo.list(id);
  const entry = list.find((e) => e.id === undo);
  if (!entry) throw new StudioError(404, "反映の控えがありません（もう元に戻したか、古くなって片付けました）");
  if (remote && (entry.assets.length || entry.files.some((f) => f.after === null || !phoneScenarioPath(f.path, agents.scenario)))) {
    throw new StudioError(403, "この操作はPCで実行してください");
  }
  if (list[0]!.id !== entry.id) throw new StudioError(409, "あとの反映を先に元に戻してください");
  if (!task.workcopy || !existsSync(task.workcopy.path)) throw new StudioError(409, "案を破棄したので、反映を元に戻せません");
  if (task.status === "checking" || task.status === "preparing" || task.status === "running" || task.status === "waiting" ||
    (entry.after && (task.status !== entry.after.status || JSON.stringify(task.adopted ?? null) !== entry.after.adopted))) {
    throw new StudioError(409, "反映のあとで依頼が進んだので、元に戻せません");
  }
  // 素材操作コンテキスト（作業コピーとプロジェクト側の素材ディレクトリ）
  const c = assetContext(agents, ws, data, id);
  const assetFile = (path: string) => join(c.root, c.assets, ...path.split("/"));
  const done = applyAdoptUndo(entry, {
    ...agents.undoWriter(),
    assetFile,
    canRestoreAsset: (from) => {
      const trash = readAdopted(c.workcopy.path)[from]?.overwrote?.trash;
      return typeof trash === "string" && listTrash(ws).some((e) => e.id === trash);
    },
    restoreAsset: (from) => void restoreOverwritten(c, from),
    trashAsset: (from, to) => {
      const at = to.indexOf("/");
      if (existsSync(assetFile(to))) trashAssets(ws, [{ kind: to.slice(0, at), path: to.slice(at + 1) }]);
      const record = readAdopted(c.workcopy.path);
      delete record[from];
      writeAdopted(c.workcopy.path, record);
    },
  });
  if (done.assets.length > 0) ws.forgetAssets();
  const restored = entry.before ? m.restoreAdopt(id, entry.before) : task;
  // タスク状態を変えない反映（素材のみ）を巻き戻した場合もタスク更新イベントを発火させ、素材画面に案の素材一覧を再読み込みさせる
  if (entry.assets.some((asset) => asset.from !== asset.to)) m.assetMovesChanged(id);
  else if (!entry.before) m.touch(task);
  agents.adoptUndo.remove(id, entry.id);
  return { task: restored, ...done };
}
