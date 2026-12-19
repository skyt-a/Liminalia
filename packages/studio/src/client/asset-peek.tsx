import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import type { AssetFolderListing, AssetIndex } from "../protocol.ts";
import type { Api } from "./api.ts";
import type { CodeRenderer } from "./agent-text.tsx";
import { resolveAssetMention, type AssetRef } from "./model/asset-mention.ts";
import { mediaOf } from "./model/asset-kind.ts";
import { closeOnBackIfMobile } from "./mobile-back.ts";
import { middleTruncated } from "./dom.ts";
import { S } from "./strings.ts";
import { setThumb } from "./thumbs.ts";
import { Icon } from "./ui/icon.tsx";

/*
 * AI 応答内のインラインコード（`素材名`）をクリック可能なリンクに変換し、フローティングポップオーバーで素材プレビューを表示する。
 * - ホバー時は少し待ってからコンパクトなプレビュー（縮小画像、または種別とパス）を表示し、マウスが離れると閉じる。
 * - クリック時は詳細表示にピン留めする（プレビュー、種別・パス、ファイルサイズ・解像度、「フォルダで表示」）。
 *   再クリック・外側クリック・Esc・閉じるボタン・スクロール・ウィンドウリサイズで閉じる。同時に開くポップオーバーは画面全体で1つのみ。
 * - ファイルサイズと画像寸法は、初回ピン留め時に素材一覧 API（`GET /assets/list`）を取得して表示する。
 */

/** 素材プレビューポップオーバーが Studio 本体から受け取る依存オブジェクト。 */
export interface AssetPeekSource {
  api: Api;
  /** 現在の素材インデックス（テキスト中の名前と実素材の照合に使用）。 */
  assets(): AssetIndex;
  assetUrl(kind: string, path: string): string;
  /** OS のファイラーで該当フォルダを開いて素材を選択状態にする（モバイル版では未定義）。 */
  reveal?(kind: string, path: string): void;
}

export interface AssetPeek {
  /** `AgentText` の `code` レンダラ（素材名に一致すればクリック可能な要素、不一致なら `null` を返す）。 */
  code: CodeRenderer;
  /** フローティングポップオーバー要素（画面内に1つ配置する）。 */
  panel(): JSX.Element;
}

type AssetFile = AssetFolderListing["files"][number];

interface Peek {
  ref: AssetRef;
  anchor: HTMLElement;
  /** クリックでピン留めされた詳細表示モードか。 */
  pinned: boolean;
}

const OPEN_DELAY = 250;
const CLOSE_DELAY = 120;
const GAP = 6;
const MARGIN = 8;

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** 素材名インラインリンクとフローティングプレビューを生成する（画面コンポーネント内で初期化する）。 */
export function createAssetPeek(src: AssetPeekSource): AssetPeek {
  const [peek, setPeek] = createSignal<Peek | null>(null);
  /** ピン留め中の素材のファイル詳細（一覧取得後に `"種類/パス"` キーで保持）。 */
  const [info, setInfo] = createSignal<{ key: string; file: AssetFile | null } | null>(null);
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  /** `AssetIndex` インスタンスごとに素材詳細一覧の取得 Promise をキャッシュする（プロジェクト再読み込みでインデックスが更新されたら再取得）。 */
  const listings = new WeakMap<AssetIndex, Promise<Map<string, AssetFile>>>();
  let release: (() => void) | null = null;

  const clearTimers = () => {
    if (openTimer) clearTimeout(openTimer);
    if (closeTimer) clearTimeout(closeTimer);
    openTimer = closeTimer = null;
  };
  const show = (next: Peek | null) => {
    const was = peek();
    setPeek(next);
    if (next?.pinned && !was?.pinned) release = closeOnBackIfMobile(() => close());
    if (!next?.pinned && release) {
      release();
      release = null;
    }
  };
  function close(): void {
    clearTimers();
    if (peek()) show(null);
  }

  const filesOf = (index: AssetIndex) => {
    let p = listings.get(index);
    if (!p) {
      p = src.api.assetList().then((list) => new Map(list.flatMap((f) => f.files.map((file) => [`${f.kind}/${file.path}`, file] as const))));
      listings.set(index, p);
    }
    return p;
  };
  const loadInfo = (ref: AssetRef) => {
    const key = `${ref.kind}/${ref.path}`;
    if (info()?.key === key) return;
    setInfo({ key, file: null });
    void filesOf(src.assets())
      .then((m) => {
        if (info()?.key === key) setInfo({ key, file: m.get(key) ?? null });
      })
      // 一覧取得に失敗してもサイズ情報を省略するだけで、名前・プレビュー・「フォルダで表示」はそのまま利用できる
      .catch(() => undefined);
  };

  const hover = (ref: AssetRef, anchor: HTMLElement) => {
    if (peek()?.pinned) return;
    clearTimers();
    // すでに別の素材プレビューが表示中なら遅延なしで即座に切り替える
    if (peek()) show({ ref, anchor, pinned: false });
    else openTimer = setTimeout(() => show({ ref, anchor, pinned: false }), OPEN_DELAY);
  };
  const leave = () => {
    if (openTimer) clearTimeout(openTimer);
    openTimer = null;
    if (peek() && !peek()!.pinned) closeTimer = setTimeout(() => show(null), CLOSE_DELAY);
  };
  const toggle = (ref: AssetRef, anchor: HTMLElement) => {
    clearTimers();
    const cur = peek();
    if (cur?.pinned && cur.anchor === anchor) return close();
    loadInfo(ref);
    show({ ref, anchor, pinned: true });
  };

  const code: CodeRenderer = (text, target) => {
    // 応答テキストのレンダリング時に untrack で参照し、素材一覧の変化だけで応答全体が再構築されないようにする
    const index = untrack(() => src.assets());
    const ref = resolveAssetMention(target, index) ?? (target !== text ? resolveAssetMention(text, index) : null);
    if (!ref) return null;
    let el!: HTMLButtonElement;
    return (
      <button
        type="button"
        class="asset-mention"
        title={`${ref.kind}/${ref.path}`}
        aria-haspopup="dialog"
        ref={(b) => (el = b)}
        onPointerEnter={(e) => {
          if (e.pointerType !== "touch") hover(ref, el);
        }}
        onPointerLeave={leave}
        onClick={() => toggle(ref, el)}
      >
        <code>{text}</code>
      </button>
    );
  };

  function Panel(): JSX.Element {
    let panel!: HTMLElement;
    /**
     * アンカー要素の上下にポップオーバーを配置する（下側に収まらなければ上側）。アンカーが画面外へ消えていれば閉じる。
     * 横幅はオープン時のみ設定する（ResizeObserver 内で幅を変更すると再計測ループになるのを防ぐため）。
     */
    const position = (p: Peek | null, opened: boolean) => {
      if (!p || !panel) return;
      if (!p.anchor.isConnected) return close();
      const at = p.anchor.getBoundingClientRect();
      const width = Math.min(p.pinned ? 340 : 260, window.innerWidth - MARGIN * 2);
      if (opened) panel.style.width = `${width}px`;
      panel.style.left = `${Math.max(MARGIN, Math.min(at.left, window.innerWidth - width - MARGIN))}px`;
      const height = panel.offsetHeight;
      const below = at.bottom + GAP;
      const top = below + height <= window.innerHeight - MARGIN || at.top - GAP - height < MARGIN ? below : at.top - GAP - height;
      panel.style.top = `${Math.max(MARGIN, top)}px`;
    };
    createEffect(peek, (p) => position(p, true));
    onSettled(() => {
      // 画像読み込み完了などでポップオーバーの高さが変わったら位置を再調整する
      const sizes = new ResizeObserver(() => position(untrack(peek), false));
      sizes.observe(panel);
      const down = (e: PointerEvent) => {
        const p = untrack(peek);
        if (p?.pinned && !panel.contains(e.target as Node) && !p.anchor.contains(e.target as Node)) close();
      };
      const key = (e: KeyboardEvent) => {
        const p = untrack(peek);
        if (!p || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close();
        if (p.pinned) p.anchor.focus();
      };
      const scroll = (e: Event) => {
        if (untrack(peek) && !panel.contains(e.target as Node)) close();
      };
      document.addEventListener("pointerdown", down, true);
      document.addEventListener("keydown", key, true);
      document.addEventListener("scroll", scroll, true);
      window.addEventListener("resize", close);
      return () => {
        clearTimers();
        release?.();
        release = null;
        sizes.disconnect();
        document.removeEventListener("pointerdown", down, true);
        document.removeEventListener("keydown", key, true);
        document.removeEventListener("scroll", scroll, true);
        window.removeEventListener("resize", close);
      };
    });
    return (
      <Portal>
        <section
          class={["asset-peek", { "is-pinned": !!peek()?.pinned }]}
          role={peek()?.pinned ? "dialog" : "tooltip"}
          aria-label={peek() ? base(peek()!.ref.path) : undefined}
          hidden={!peek()}
          ref={(el) => (panel = el)}
        >
          <Show when={peek()} keyed>
            {(p) => (p.pinned ? <Detail asset={p.ref} /> : <Glance asset={p.ref} />)}
          </Show>
        </section>
      </Portal>
    );
  }

  /** 素材プレビュー本体（画像はサムネイル、音声・動画はピン留め時のみ再生コントロールを表示）。 */
  function Preview(props: { asset: AssetRef; size: number; play: boolean }): JSX.Element | null {
    const url = src.assetUrl(props.asset.kind, props.asset.path);
    const media = mediaOf(props.asset.path);
    if (media === "image") return <img class="asset-peek-img" alt="" decoding="async" draggable="false" ref={(img) => setThumb(img, url, props.size)} />;
    if (!props.play) return null;
    if (media === "audio") return <audio class="asset-peek-audio" controls preload="metadata" src={url} />;
    if (media === "video") return <video class="asset-peek-img" controls preload="metadata" src={url} />;
    return null;
  }

  function Glance(props: { asset: AssetRef }): JSX.Element {
    const name = () => base(props.asset.path);
    return (
      <>
        <Preview asset={props.asset} size={256} play={false} />
        <p class="asset-peek-name mono" title={name()}>{middleTruncated(name())}</p>
      </>
    );
  }

  function Detail(props: { asset: AssetRef }): JSX.Element {
    const file = () => {
      const i = info();
      return i?.key === `${props.asset.kind}/${props.asset.path}` ? i.file : null;
    };
    const size = () => {
      const f = file();
      if (!f) return "";
      return f.width && f.height ? `${S.assets.bytes(f.bytes)}  ${f.width}×${f.height}` : S.assets.bytes(f.bytes);
    };
    return (
      <>
        <div class="asset-peek-head">
          <strong class="asset-peek-title mono">{base(props.asset.path)}</strong>
          <button type="button" class="ghost icon-btn" title={S.statusProblems.close} aria-label={S.statusProblems.close} onClick={() => close()}>
            <Icon name="close" />
          </button>
        </div>
        <Preview asset={props.asset} size={640} play={true} />
        <p class="asset-peek-meta">
          <span class="asset-peek-kind">{S.assets.kinds[props.asset.kind] ?? props.asset.kind}</span>
          <span class="asset-peek-path mono">{`${props.asset.kind}/${props.asset.path}`}</span>
        </p>
        <Show when={size()}>
          <p class="asset-peek-size">{size()}</p>
        </Show>
        <Show when={src.reveal}>
          {(reveal) => (
            <div class="asset-peek-actions">
              <button type="button" class="ghost" title={S.inspectorRevealTitle} onClick={() => reveal()(props.asset.kind, props.asset.path)}>
                {S.inspectorReveal}
              </button>
            </div>
          )}
        </Show>
      </>
    );
  }

  return { code, panel: () => <Panel /> };
}
