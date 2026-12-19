import { withCastImageVersion } from "@liminalia/editor/image-revisions";
import { createSignal, flush, For, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { pushLayer } from "../ui/layers.tsx";
import { workScreen } from "../work-screen.ts";
import type { EditorView } from "@codemirror/view";
import { peekImageSize, placePeek, type Peek } from "../model/peek.ts";
import { S } from "../strings.ts";
import { ctxOf } from "./context.ts";

/**
 * エディタの演出レーン・ミニマップ・要約チップにホバーした際のフローティングプレビュー。画面全体で単一インスタンスを使い回す。
 * 画像がある場合は予定サイズ（画面内に収まるよう縮小した枠）を先に確保して読み込み中メッセージを表示し、読み込み失敗時はエラーを表示する。
 * ポインタ座標の上下左右のうちビューポートからはみ出さない側へ自動配置する。
 */

/** ホバープレビューの表示内容（`key` が同一の間は DOM を再生成せず座標のみ追従させる）。 */
interface PeekContent {
  key: string;
  peek: Peek;
  /** プレビュー画像の表示枠サイズと URL 取得関数（画像なしの項目では `null`）。 */
  image: { url: () => string; width: number; height: number } | null;
}

let box: HTMLElement | null = null;
/** ルートのレイヤーホストへマウント済みかのフラグ（マウント完了後は `box` に要素が入る）。 */
let placed = false;
const [content, setContent] = createSignal<PeekContent | null>(null);
const [open, setOpen] = createSignal(false);

/** ホバープレビューを指定スクリーン座標 `(x, y)` 基準で表示する。 */
export function showPeek(view: EditorView, peek: Peek, x: number, y: number): void {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const size = peek.image ? peekImageSize(peek.image.folder, viewport, workScreen()) : null;
  const key = JSON.stringify([peek, size]);
  if (!placed) {
    placed = true;
    // アプリ生存中は常駐させるため Studio ルートのレイヤーホストに初回のみマウントして維持する
    pushLayer(() => (
      <Portal>
        <PeekBox content={content()} open={open()} ref={(el) => (box = el)} />
      </Portal>
    ));
    // ホバー元要素が再描画で消えると mouseleave が届かないため、スクロールやキー入力が発生したら閉じる
    window.addEventListener("scroll", hidePeek, true);
    window.addEventListener("keydown", hidePeek, true);
  }
  if (key !== content()?.key) {
    const image = peek.image;
    const url = image && (() => withCastImageVersion(ctxOf(view.state).assetUrl(image.folder, image.path), image.cacheKey));
    setContent({ key, peek, image: url && size ? { url, width: size.width, height: size.height } : null });
  }
  setOpen(true);
  // 同期描画後にポップオーバーの実サイズを計測して表示座標を決定する
  flush();
  if (!box) return;
  const r = box.getBoundingClientRect();
  const { left, top } = placePeek({ width: r.width, height: r.height }, { x, y }, viewport);
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}

export function hidePeek(): void {
  // レーンやチップの再描画途中からも呼ばれるため、ここでは flush せず非表示 Signal の更新のみ行う
  if (box) setOpen(false);
}

/** ホバープレビューの外枠コンポーネント（座標 `left` / `top` はサイズ計測後に `showPeek` が設定し、説明文は画像幅に合わせて折り返す）。 */
export function PeekBox(props: { content: PeekContent | null; open: boolean; ref?(el: HTMLElement): void }) {
  return (
    <div
      ref={(el) => props.ref?.(el)}
      class="lim-peek"
      role="tooltip"
      hidden={!props.open}
      style={{ "max-width": props.content?.image ? `${props.content.image.width}px` : undefined, "box-sizing": props.content?.image ? "content-box" : undefined }}
    >
      <Show when={props.content} keyed>
        {(c) => <PeekBody content={c} />}
      </Show>
    </div>
  );
}

/** プレビュー内部コンテンツ（見出し・説明・画像または読み込み失敗表示。対象 `key` が変わるたびに再マウントして画像ロード状態をリセットする）。 */
function PeekBody(props: { content: PeekContent }) {
  return (
    <>
      <b class="lim-peek-title">{props.content.peek.title}</b>
      <For each={props.content.peek.notes}>{(n) => <span class="lim-peek-note">{n}</span>}</For>
      <Show when={props.content.image} fallback={props.content.peek.missing ? <span class="lim-peek-status is-failed">{props.content.peek.missing}</span> : null}>
        {(image) => <PeekImage folder={props.content.peek.image!.folder} path={props.content.peek.image!.path} title={props.content.peek.title} url={image().url()} width={image().width} height={image().height} />}
      </Show>
    </>
  );
}

function PeekImage(props: { folder: string; path: string; title: string; url: string; width: number; height: number }) {
  const [state, setState] = createSignal<"loading" | "loaded" | "failed">("loading");
  return (
    <span
      class={["lim-peek-image", `is-${props.folder}`, { "is-loaded": state() === "loaded", "is-failed": state() === "failed" }]}
      style={{ width: `${props.width}px`, height: `${props.height}px` }}
    >
      <Show when={state() !== "loaded"}>
        <span class="lim-peek-status">{state() === "failed" ? S.peekFailed(props.path) : S.peekLoading}</span>
      </Show>
      <img alt={props.title} decoding="async" src={props.url} onLoad={() => setState("loaded")} onError={() => setState("failed")} hidden={state() === "failed"} />
    </span>
  );
}
