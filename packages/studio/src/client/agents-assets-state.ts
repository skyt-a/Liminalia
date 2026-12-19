import { createSignal } from "solid-js";
import type { AssetChange, AssetChangeList } from "@liminalia/editor/asset-change-types";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { adoptRequest, isPicked, prunePicks, type AssetChoice } from "./model/agent-assets.ts";
import { S } from "./strings.ts";

/**
 * AI タスクによるアセット変更レビュー（素材画面内の assets-review.tsx）の状態管理ストア。
 * タスクの作業コピー内で追加・変更されたアセット一覧を開発サーバーから取得し、反映対象の選択・配置先・同名ファイル衝突時の処理方法を保持する。
 * 会話セッション状態（agents-session.tsx）が 1 インスタンス保持し、素材画面側から参照する。
 * Solid の Signal は更新直後の同期読み取りで旧値を返す場合があるため、連続操作で参照する一覧と選択状態は内部変数に実体を持ち Signal へ投影する。
 */

export interface AssetChangesHost {
  api: Pick<Api, "agentAssets" | "adoptAgentAssets" | "restoreAgentAsset">;
  notify(text: string, action?: { label: string; run(): void }): void;
  /** アセット反映を取り消すコールバック（完了トーストの「元に戻す」ボタン用。id はタスク ID、undo は反映レスポンスのバックアップ ID。未指定時はボタン非表示）。 */
  undo?(id: string, undo: string): void;
}

export interface AssetChangesState {
  /** 取得済みのアセット変更一覧（未取得時は null）。 */
  list(): AssetChangeList | null;
  /** 取得失敗時のエラーメッセージ（正常時は null）。 */
  failed(): string | null;
  /** アセットの反映または復元リクエストを実行中かどうか。 */
  busy(): boolean;
  picked(path: string): boolean;
  pickedCount(): number;
  choice(path: string): AssetChoice;
  keep(): boolean;
  /** 指定タスクのアセット変更一覧を読み込む（同一タスク内の選択状態は維持する）。 */
  load(id: string): Promise<void>;
  /** 読み込み済みの変更一覧と選択状態をクリアする（対象タスク切り替え時や作業コピー破棄時）。 */
  clear(): void;
  pick(path: string, on: boolean): void;
  choose(path: string, choice: AssetChoice): void;
  setKeep(on: boolean): void;
  /** 選択中のアセットをプロジェクトへ反映する（only にパスを指定した場合はチェック状態にかかわらずその 1 件のみを反映）。 */
  adopt(id: string, only?: string): Promise<void>;
  /** 反映または復元によってプロジェクトのアセットが書き換えられた累積回数と上書き対象パス一覧（素材画面側の一覧・サムネイル再読み込みトリガー用）。 */
  written(): { n: number; paths: readonly string[] };
  /** 上書き反映したアセットをバックアップから元のファイルへ復元する。 */
  restore(id: string, path: string): Promise<void>;
}

export function createAssetChanges(host: AssetChangesHost): AssetChangesState {
  const [list, setList] = createSignal<AssetChangeList | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [picks, setPicks] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [choices, setChoices] = createSignal<ReadonlyMap<string, AssetChoice>>(new Map());
  const [keep, setKeepSignal] = createSignal(true);
  const [written, setWritten] = createSignal<{ n: number; paths: readonly string[] }>({ n: 0, paths: [] });
  let writes = 0;
  /** 内部状態の最新値（各 Signal は UI 描画用の投影）。 */
  let items: AssetChange[] = [];
  let pickMap = new Map<string, boolean>();
  let choiceMap = new Map<string, AssetChoice>();
  let keepNow = true;
  let working = false;
  /** 現在選択状態を保持している対象タスク ID。 */
  let forId = "";
  /** リクエスト世代カウンタ（後から開始した読み込みのみを有効とし、遅延到着した古いレスポンスを破棄する）。 */
  let generation = 0;

  const publish = (): void => {
    setPicks(new Map(pickMap));
    setChoices(new Map(choiceMap));
  };

  async function load(id: string): Promise<void> {
    const mine = ++generation;
    try {
      const l = await host.api.agentAssets(id);
      if (mine !== generation) return;
      if (id !== forId) {
        pickMap = new Map();
        choiceMap = new Map();
        forId = id;
      }
      items = l.items;
      // 再取得した一覧に存在しなくなったアセットの選択・設定状態を除去する
      pickMap = prunePicks(l.items, pickMap);
      choiceMap = new Map([...choiceMap].filter(([path]) => l.items.some((i) => i.path === path)));
      publish();
      setList(l);
      setFailed(null);
    } catch (e) {
      if (mine !== generation) return;
      setList(null);
      setFailed(errorText(e));
    }
  }

  function clear(): void {
    generation++;
    forId = "";
    items = [];
    pickMap = new Map();
    choiceMap = new Map();
    publish();
    setList(null);
    setFailed(null);
  }

  /** 反映・復元処理の排他ラッパー（実行中は重複操作をブロックし、完了後に変更一覧を再取得する）。 */
  async function work(id: string, run: () => Promise<void>): Promise<void> {
    if (working) return;
    working = true;
    setBusy(true);
    try {
      await run();
    } finally {
      working = false;
      setBusy(false);
      await load(id);
    }
  }

  return {
    list,
    failed,
    busy,
    picked: (path) => {
      const i = list()?.items.find((x) => x.path === path);
      return !!i && isPicked(i, picks());
    },
    pickedCount: () => (list()?.items ?? []).filter((i) => isPicked(i, picks())).length,
    choice: (path) => choices().get(path) ?? {},
    keep,
    load,
    clear,
    pick(path, on) {
      pickMap.set(path, on);
      publish();
    },
    choose(path, choice) {
      choiceMap.set(path, { ...(choiceMap.get(path) ?? {}), ...choice });
      publish();
    },
    setKeep(on) {
      keepNow = on;
      setKeepSignal(on);
    },
    adopt: (id, only) =>
      work(id, async () => {
        try {
          const picks = only === undefined ? pickMap : new Map(items.map((i) => [i.path, i.path === only]));
          const stamp = list()?.stamp;
          if (id !== forId || !stamp) return;
          const r = await host.api.adoptAgentAssets({ ...adoptRequest(id, items, picks, choiceMap, { scenario: false, keep: keepNow }), stamp });
          // 反映完了トーストに「元に戻す」アクションを添える（新規追加アセットはゴミ箱へ移動、上書きアセットはバックアップから復元）
          const undo = r.undo && host.undo ? { label: S.agents.undoAdopt.button, run: () => host.undo?.(id, r.undo!) } : undefined;
          if (r.written.length + r.skipped.length > 0) host.notify(S.agents.assetChanges.done(r.written.length, r.overwritten.length, r.skipped.length), undo);
          if (r.written.length > 0) setWritten({ n: ++writes, paths: r.overwritten.map((o) => o.path) });
        } catch (e) {
          host.notify(S.agents.assetChanges.failedAdopt(errorText(e)));
        }
      }),
    written,
    restore: (id, path) =>
      work(id, async () => {
        try {
          const r = await host.api.restoreAgentAsset(id, path);
          host.notify(S.agents.assetChanges.restored(r.restored.slice(r.restored.lastIndexOf("/") + 1)));
          setWritten({ n: ++writes, paths: [r.restored] });
        } catch (e) {
          host.notify(S.agents.assetChanges.restoreFailed(errorText(e)));
        }
      }),
  };
}
