import type { Value } from "@liminalia/runtime";
import type { SystemController, SystemRequest } from "./plugin.ts";
import { TEXT } from "./system/strings.ts";
import { toast } from "./system/ui.ts";

/**
 * ストア連携およびアプリ内課金（`liminalia.json` の `build.store.products`）。
 *
 * 商品定義はゲーム内識別名（`"full"` 等）からストア別商品 ID（`ios`: App Store Product ID、`android`: Google Play 商品 ID、
 * `steam`: DLC App ID、その他はカスタムストアプラグイン名）へのマップとして管理し、購入済み商品は全セーブ共通変数 `system.purchases.<名前>` が `true` になる。
 * - シナリオからは `@purchase full` で購入（ストア UI が閉じるまで待機）、`@restore-purchases` で購入復元、`@if (system.purchases.full)` で判定を行う
 * - ストアブリッジは、モバイル版ではネイティブシェルが公開する `window.liminaliaStore`（iOS: StoreKit 2、Android: Google Play Billing）、
 *   デスクトップ版では `window.liminaliaDesktop.store`（Steam DLC またはプラグイン独自ストア）を使用する
 * - 起動時およびウィンドウ復帰時（デスクトップ版で外部ストアページから戻った際など）に所有状態を再同期する
 */

/** 購入処理の結果。`opened` は外部ストアページを開いた状態を表す（Steam DLC 等。実際の購入完了はウィンドウ復帰時の再同期で確認する）。 */
export type BuyResult = "purchased" | "pending" | "cancelled" | "failed" | "opened";

/** 各プラットフォームのストア連携ブリッジ（引数の ID は各ストア固有の商品 ID）。 */
export interface StoreBridge {
  /** ストア識別名（`"ios"`, `"android"`, `"steam"`, またはプラグインのストア名。商品定義のストア別 ID キーに対応）。 */
  name: string;
  /** 指定した商品 ID 配列のうち、所有済みの商品 ID 一覧を返す。 */
  owned(ids: string[]): Promise<string[]>;
  buy(id: string): Promise<BuyResult>;
  /** 購入履歴をストアと再同期し、指定した商品 ID 配列のうち所有済みの商品 ID 一覧を返す。 */
  restore(ids: string[]): Promise<string[]>;
}

/** 商品定義マップ（ゲーム内商品名 → `{ [ストア名]: 商品ID }`）。 */
export type StoreProducts = Record<string, Record<string, string | number | undefined>>;

/** 現在の実行環境で利用可能なストアブリッジを取得する（ブラウザ版など非対応環境では `null`）。 */
export function storeBridge(): StoreBridge | null {
  if (typeof window === "undefined") return null;
  return window.liminaliaStore ?? nativeStore(window as unknown as NativeWindow) ?? window.liminaliaDesktop?.store ?? null;
}

/** モバイル版ネイティブシェルが公開する WebView ブリッジ（iOS は `WKScriptMessageHandler`、Android は `addJavascriptInterface`）。 */
interface NativeWindow {
  webkit?: { messageHandlers?: { liminaliaStore?: { postMessage(message: string): void } } };
  LiminaliaStore?: { call(message: string): void };
  __liminaliaStoreReply?: (id: number, result: unknown) => void;
}

/** Window インスタンスごとに生成したネイティブストアブリッジのキャッシュ。 */
const nativeBridges = new WeakMap<NativeWindow, StoreBridge | null>();

/**
 * モバイル版アプリ内課金ブリッジを生成する（`build.store.products` 設定時に `lim build ios` / `android` がネイティブ側ハンドラを組み込む。`packages/cli` の `mobile/store.ts`）。
 * `{"id", "method", "product"}` の JSON メッセージを送信し、ネイティブ側からの `window.__liminaliaStoreReply(id, result)` で応答を受け取る。
 */
export function nativeStore(w: NativeWindow): StoreBridge | null {
  if (nativeBridges.has(w)) return nativeBridges.get(w)!;
  const ios = w.webkit?.messageHandlers?.liminaliaStore;
  const android = w.LiminaliaStore;
  if (!ios && !android) {
    nativeBridges.set(w, null);
    return null;
  }
  let next = 0;
  const waiting = new Map<number, (result: unknown) => void>();
  w.__liminaliaStoreReply = (id, result) => {
    const done = waiting.get(id);
    waiting.delete(id);
    done?.(result);
  };
  const call = (method: "owned" | "buy" | "restore", product = "") =>
    new Promise<unknown>((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      const message = JSON.stringify({ id, method, product });
      if (ios) ios.postMessage(message);
      else android!.call(message);
    });
  // 配列以外の応答（ストア接続失敗時の `null` 等）は未所有扱いにはせず例外にし、前回保存済みの購入状態を維持させる
  const pick = (list: unknown, ids: string[]) => {
    if (!Array.isArray(list)) throw new Error("店につながりません");
    return list.map(String).filter((x) => ids.includes(x));
  };
  const results: readonly BuyResult[] = ["purchased", "pending", "cancelled", "failed", "opened"];
  const bridge: StoreBridge = {
    name: ios ? "ios" : "android",
    owned: async (ids) => pick(await call("owned"), ids),
    buy: async (id) => {
      const r = await call("buy", id);
      return results.includes(r as BuyResult) ? (r as BuyResult) : "failed";
    },
    restore: async (ids) => pick(await call("restore"), ids),
  };
  nativeBridges.set(w, bridge);
  return bridge;
}

/** 指定ストアに対応する「ゲーム内商品名 → ストア商品 ID」のマップを抽出する。 */
export function storeIds(products: StoreProducts, store: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, ids] of Object.entries(products)) {
    const id = ids[store];
    if (id !== undefined && id !== "") out.set(name, String(id));
  }
  return out;
}

/**
 * ストアに所有状態を問い合わせて `system.purchases` を更新・永続化する（ストア通信失敗時は既存の保存状態を維持し `null` を返す）。
 * 成功時は所有しているゲーム内商品名の一覧を返す。
 */
export async function syncPurchases(products: StoreProducts, bridge: StoreBridge, system: Pick<SystemController, "systemVariables" | "importData">, restore = false): Promise<string[] | null> {
  const ids = storeIds(products, bridge.name);
  if (ids.size === 0) return [];
  let owned: string[];
  try {
    owned = restore ? await bridge.restore([...ids.values()]) : await bridge.owned([...ids.values()]);
  } catch (e) {
    console.warn("店に購入を確かめられませんでした", e);
    return null;
  }
  const names = [...ids].filter(([, id]) => owned.includes(id)).map(([name]) => name);
  const purchases: Record<string, Value> = Object.fromEntries(Object.keys(products).map((name) => [name, names.includes(name)]));
  if (system.importData) system.importData({ system: { purchases } });
  else if (system.systemVariables) system.systemVariables.purchases = purchases;
  return names;
}

/**
 * シナリオからの `@purchase` および `@restore-purchases` リクエストを処理する（それ以外は `false` を返す）。
 * 結果に応じたトースト通知を表示し、`system.purchases` を更新する。
 */
export async function storeRequest(
  req: SystemRequest,
  o: { products: StoreProducts; system: Pick<SystemController, "systemVariables" | "importData">; layer: HTMLElement | null; bridge?: StoreBridge | null; say?: (message: string) => void },
): Promise<boolean> {
  if (req.name !== "purchase" && req.name !== "restore-purchases") return false;
  const bridge = o.bridge === undefined ? storeBridge() : o.bridge;
  const say = o.say ?? ((m: string) => o.layer && toast(o.layer, m, 3000));
  if (!bridge) {
    say(TEXT.store.unavailable);
    return true;
  }
  if (req.name === "restore-purchases") {
    const names = await syncPurchases(o.products, bridge, o.system, true);
    say(names === null ? TEXT.store.failed : names.length > 0 ? TEXT.store.restored : TEXT.store.nothingToRestore);
    return true;
  }
  const name = String(req.args.product ?? "");
  const id = storeIds(o.products, bridge.name).get(name);
  if (!id) {
    console.warn(`商品 ${name} の ${bridge.name} の ID が liminalia.json の build.store.products にありません`);
    say(TEXT.store.unavailable);
    return true;
  }
  let result: BuyResult;
  try {
    result = await bridge.buy(id);
  } catch {
    // ストア呼び出しで例外が発生した場合は購入失敗として通知する
    result = "failed";
  }
  if (result === "purchased") {
    // ストア側で購入確定（iOS の署名検証済みトランザクション、Android の購入完了状態）が返った場合、所有一覧 API への反映遅延に備えて即座に記録する
    const purchases = { ...((o.system.systemVariables?.purchases as Record<string, Value> | undefined) ?? {}), [name]: true };
    if (o.system.importData) o.system.importData({ system: { purchases } });
    else if (o.system.systemVariables) o.system.systemVariables.purchases = purchases;
  }
  say(TEXT.store[result]);
  return true;
}

/** 起動時に購入状態を同期し、フォーカス復帰・可視化時（外部ストア画面から戻った際など）にも再同期する。 */
export function watchPurchases(products: StoreProducts, system: SystemController): void {
  const bridge = storeBridge();
  if (!bridge || storeIds(products, bridge.name).size === 0) return;
  void syncPurchases(products, bridge, system);
  let last = Date.now();
  const again = () => {
    // 短時間の連続フォーカス移動による過剰な問い合わせをスロットリングする
    if (Date.now() - last < 5000) return;
    last = Date.now();
    void syncPurchases(products, bridge, system);
  };
  window.addEventListener("focus", again);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") again();
  });
}
