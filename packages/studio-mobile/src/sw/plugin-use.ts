import type { PluginBundle } from "../protocol.ts";

/** 同じサーバーで並行した照合だけをまとめる。完了後は失敗でも成功でもキャッシュしない。 */
export function shareCheck<Key extends object, Value>(check: (key: Key) => Promise<Value>): (key: Key) => Promise<Value> {
  const pending = new WeakMap<Key, Promise<Value>>();
  return (key) => {
    const earlier = pending.get(key);
    if (earlier) return earlier;
    const result = check(key).finally(() => { pending.delete(key); });
    pending.set(key, result);
    return result;
  };
}

/** 画面が取得した版と完全に一致する JS / CSS だけを提供する。別の版の準備完了で代用しない。 */
export function pluginAsset(bundle: PluginBundle | null, stamp: string | null): PluginBundle | null {
  return bundle && stamp && bundle.stamp === stamp ? bundle : null;
}
