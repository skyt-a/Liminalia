import { createSignal, flush, For } from "solid-js";
import type { JSX } from "@solidjs/web";

/*
 * 関数呼び出し型のモーダル・ポップオーバー（`askConfirm`・`askText`・`pickImages`・ショートカット一覧など）をマウントするルートレイヤーホスト。
 * 独立した `createRoot` を都度作らず、Studio ルートツリー内に1つ配置した `<Layers>` の Owner スコープ下で描画する（実 DOM は `Portal` で `document.body` 直下に出力）。
 * イベントハンドラや非同期処理から `pushLayer` で追加した直後に同期描画（`flush`）を完了させ、呼び出し元が即座にサイズ計測やフォーカス移動を行えるようにする。
 */

interface Layer {
  render(): JSX.Element;
}

// Studio 全体で単一の動的レイヤースタック（どこからでも追加・削除できるよう ownedWrite を有効化）
const [layers, setLayers] = createSignal<readonly Layer[]>([], { ownedWrite: true });

/** 描画関数をレイヤースタックへ追加して即座に同期描画し、アンマウント用の解除関数（呼び出し時も同期描画）を返す。 */
export function pushLayer(render: () => JSX.Element): () => void {
  const layer: Layer = { render };
  setLayers((list) => [...list, layer]);
  // 追加直後に呼び出し元が要素サイズの計測やフォーカス移動を行えるよう同期描画する
  flush();
  return () => {
    setLayers((list) => list.filter((l) => l !== layer));
    // 削除直後に呼び出し元が元の要素へフォーカスを戻せるよう同期描画する
    flush();
  };
}

/** 登録された動的レイヤー群を描画するホストコンポーネント（Studio 外枠に1つ配置する）。 */
export function Layers() {
  return <For each={layers()}>{(layer) => layer.render()}</For>;
}
