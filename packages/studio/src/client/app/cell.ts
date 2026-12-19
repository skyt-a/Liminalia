import { createSignal, type Accessor } from "solid-js";

/**
 * usecase や手続き型レイヤー（境界ツール・公開 API）のどこからでも書き込み可能な Signal と、書き込み直後に最新値を即座に返せる peek の組を生成する。
 * Solid の Signal は flush まで旧値を返すため、書き込み直後に値を参照する手続き型コードは peek を使い、UI コンポーネントは第 1 要素のリアクティブ Accessor を購読する。
 */
export function cell<T>(initial: T): [Accessor<T>, (v: T) => void, () => T] {
  const [get, set] = createSignal<T>(initial as Exclude<T, Function>, { ownedWrite: true });
  let now = initial;
  return [
    get,
    (v) => {
      now = v;
      set(() => v as Exclude<T, Function>);
    },
    () => now,
  ];
}
