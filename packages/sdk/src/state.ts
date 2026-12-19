import type { Value } from "@liminalia/runtime";

/**
 * 型付きプラグイン状態ヘルパー（セーブデータに含まれる stage.extra の特定キーに対する読み書きラッパー）。
 * コマンド側の apply / run と、描画側の renderers / restorers の双方から同一の型で安全にアクセスできる。
 * ```ts
 * interface Stamps { list: { image: string; x: number }[] }
 * export const stamps = defineState<Stamps>("stamp.list", () => ({ list: [] }));
 * // コマンド側: apply(args, extra) { stamps.update(extra, (s) => { s.list.push({ image: String(args.image), x: Number(args.x) }); }); }
 * // 描画側: restorers: [(ctx, stage) => draw(stamps.read(stage.extra))]
 * ```
 * 格納する値は JSON シリアライズ可能なプレーン値のみとする（関数、Map、Date、undefined は不可）。キー名には他プラグインと衝突しないようプラグイン名のプレフィックスを付ける。
 * ランタイムでのスキーマ検証までは行わないため、旧セーブデータのマイグレーションが必要な場合は read 後に補正する。
 */
export interface PluginState<T> {
  /** stage.extra 上の保存キー名。 */
  readonly key: string;
  /** 現在保存されている値を返す（未設定なら undefined）。 */
  get(extra: Readonly<Record<string, Value>>): T | undefined;
  /** 現在の値（未設定なら初期値、初期値未指定なら undefined）のクローンを返す。戻り値を直接変更しても状態には反映されないため、更新には update を使う。 */
  read(extra: Readonly<Record<string, Value>>): T;
  /** 状態の値をディープコピーして保存する。 */
  set(extra: Record<string, Value>, value: T): void;
  /** 現在の値（未設定なら初期値）のクローンを change に渡して更新・保存し、保存後の値を返す（change が新しい値を返した場合はその値を採用する）。 */
  update(extra: Record<string, Value>, change: (value: T) => T | void): T;
  /** stage.extra からキーごと削除する（状態が空になった際に削除するとセーブサイズを抑えられる）。 */
  clear(extra: Record<string, Value>): void;
}

/**
 * 型付きのプラグイン状態アクセサを作成する。initial には未設定時の初期値生成関数を渡す（呼び出しごとに新しい値を生成）。
 * initial を省略した場合、未設定時の read / update には undefined が渡され、型も `T | undefined` になる。
 */
export function defineState<T>(key: string, initial: () => T): PluginState<T>;
export function defineState<T>(key: string): PluginState<T | undefined>;
export function defineState<T>(key: string, initial?: () => T): PluginState<T> {
  const copy = (v: T): T => (v === undefined || v === null || typeof v !== "object" ? v : (structuredClone(v) as T));
  const fresh = (): T => (initial ? initial() : (undefined as T));
  return {
    key,
    get: (extra) => (Object.hasOwn(extra, key) ? (extra[key] as unknown as T) : undefined),
    read: (extra) => (Object.hasOwn(extra, key) ? copy(extra[key] as unknown as T) : fresh()),
    set: (extra, value) => {
      if (value === undefined) delete extra[key];
      else extra[key] = copy(value) as unknown as Value;
    },
    update: (extra, change) => {
      const current = Object.hasOwn(extra, key) ? copy(extra[key] as unknown as T) : fresh();
      const result = change(current);
      const next = (result === undefined ? current : result) as T;
      if (next === undefined) delete extra[key];
      else extra[key] = next as unknown as Value;
      return next;
    },
    clear: (extra) => {
      delete extra[key];
    },
  };
}
