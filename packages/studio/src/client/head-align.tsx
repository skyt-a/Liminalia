import { estimateHead, headImages, headReference, imageContentHash, planHeadAlign, savedHeadMark, type CastEntry, type FullFrame, type HeadAlignResult, type HeadMark, type Size } from "@liminalia/lang";
import { createEffect, createMemo, createSignal, For, Show, type Accessor, type Setter } from "solid-js";
import { loadImage } from "./asset-import.ts";
import { middleTruncated } from "./dom.ts";
import { S } from "./strings.ts";

/*
 * コンポーネント `HeadAlignOverlay`: 立ち絵の頭サイズ自動揃えモーダル（外枠 `div.overlay` を含む）。
 * - `target`: 対象キャラクター ID と `cast.json` エントリ（`null` なら非表示、新しいオブジェクトを渡すと画像を再読み込み）。
 * - `source`: 画像 URL 解決・確認済み測定点の読み書き（`studio.json`）・計算した配置枠の `cast.json` 反映・通知コールバック。
 * - 各立ち絵画像をキャッシュ無効で取得してコンテンツハッシュを計算しつつ、不透明ピクセルから顎先・頭頂・頭幅の初期測定点を自動推定する。
 * - 測定点はカード単位の Signal で保持し、ガイド線・点のドラッグ中は SVG 座標属性のみを更新して要素の再生成を避ける。
 * - 生成した Blob URL は再オープン・クローズ・アンマウント時の effect クリーンアップで解放する。
 */

/** 「頭のサイズを揃える」モーダルがキャラクター画面から受け取る依存インターフェース。 */
export interface HeadSource {
  /** `characters/` 配下の画像 URL を生成する。 */
  url(path: string): string;
  /** 保存済みの確認済み測定点マップ（画像パス → コンテンツハッシュ付きの測定点）を返す。 */
  marks(): Record<string, HeadMark>;
  /** 確認済み測定点マップを `studio.json` に保存する。 */
  saveMarks(marks: Record<string, HeadMark>): Promise<void>;
  /** 算出した配置フレーム（`"立ち絵セット/差分"` → フレーム）を `cast.json` に書き込む。成功時は `true`。 */
  apply(frames: Record<string, FullFrame>): Promise<boolean>;
  notify(text: string): void;
}

/** 立ち絵画像1枚分の測定カードデータ（`mark` はドラッグで高頻度に更新されるためカード単位の Signal で保持）。 */
export interface HeadCard {
  image: string;
  size: Size;
  /** 画像ファイルのコンテンツハッシュ（バイト列取得失敗時は `null`）。 */
  hash: string | null;
  /** 表示用画像 URL（取得バイト列から生成した Blob URL、取得失敗時は元の配信 URL）。 */
  src: string;
  mark: Accessor<HeadMark>;
  setMark: Setter<HeadMark>;
  confirmed: Accessor<boolean>;
  setConfirmed: Setter<boolean>;
}

/** 頭サイズ揃えの対象キャラクター情報（キャラクター ID と `cast.json` エントリ）。 */
export interface HeadTarget {
  who: string;
  entry: CastEntry;
}

/**
 * 画像ファイルをキャッシュ無効（`no-store`）で取得し、コンテンツハッシュ計算・画面表示・自動推定で同一のバイト列を使えるようにする。
 * 取得失敗時は `null` を返す。
 */
async function loadBytes(url: string): Promise<{ bytes: Uint8Array; blob: Blob } | null> {
  try {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) return null;
    const blob = await r.blob();
    return { bytes: new Uint8Array(await blob.arrayBuffer()), blob };
  } catch {
    // バイト取得に失敗した場合は通常 URL からの画像表示にフォールバックし、ハッシュ不明として再確認を促す
    return null;
  }
}

/** 画像の不透明ピクセル領域から顎先・頭頂・頭幅の測定点を自動推定する（推定不能時は `null`）。 */
function estimateFrom(img: HTMLImageElement): HeadMark | null {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(img, 0, 0);
  return estimateHead(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

/** 1枚の立ち絵画像を読み込み、保存済み測定点または自動推定値から測定カードを生成する（生成した Blob URL は `blobs` に登録）。 */
async function buildCard(src: HeadSource, image: string, saved: HeadMark | undefined, blobs: string[]): Promise<HeadCard | null> {
  const loaded = await loadBytes(src.url(image));
  const url = loaded ? URL.createObjectURL(loaded.blob) : src.url(image);
  if (loaded) blobs.push(url);
  const img = await loadImage(url);
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;
  const size = { width: img.naturalWidth, height: img.naturalHeight };
  const hash = loaded ? imageContentHash(loaded.bytes) : null;
  // 保存済み測定点は画像サイズとコンテンツハッシュが一致する場合のみ確認済みとして引き継ぎ、同名で画像が差し替えられていれば再推定する
  const kept = savedHeadMark(saved, size, hash);
  const mark = kept.mark ? { ...kept.mark } : (estimateFrom(img) ?? { chinX: size.width / 2, chinY: size.height * 0.2, top: size.height * 0.02, width: size.width * 0.3, imageWidth: size.width, imageHeight: size.height });
  const [markOf, setMark] = createSignal<HeadMark>(mark);
  const [confirmed, setConfirmed] = createSignal(kept.confirmed);
  return { image, size, hash, src: url, mark: markOf, setMark, confirmed, setConfirmed };
}

/**
 * 「頭のサイズを揃える」モーダル。キャラクターの各立ち絵上に顎先・頭頂・頭幅の推定ガイドを重ねてドラッグで微調整・確認させ、
 * 全画像の確認後に「揃える」で基準差分の位置を保ったまま他差分のスケール・配置枠を頭部基準で揃えて `cast.json` に保存する。
 */
export function HeadAlignOverlay(props: { target: Accessor<HeadTarget | null>; source: HeadSource; close(): void; loaded?(): void }) {
  /** 直近に開いた対象キャラクター（閉じた直後も次回オープンまで DOM 構造を維持するために保持）。 */
  const shown = createMemo<HeadTarget | null>((prev) => props.target() ?? prev ?? null);
  /** 立ち絵測定カード一覧（読み込み中は `null`、再オープン時にリセット）。 */
  const [cards, setCards] = createSignal<readonly HeadCard[] | null>((prev) => (props.target() ? null : (prev ?? null)));
  const [running, setRunning] = createSignal(false);
  /** 現在開いている対象と適用処理中フラグ（イベントハンドラ内で同一 tick の最新値を同期判定するためプリミティブ変数で保持）。 */
  let current: HeadTarget | null = null;
  let busy = false;

  // モーダルが開いたら画像を読み込み、再オープン・クローズ・アンマウント時は進行中の結果を破棄して Blob URL を解放する
  createEffect(
    () => props.target(),
    (t) => {
      current = t;
      if (!t) return;
      let live = true;
      const blobs: string[] = [];
      // 保存済み測定点や画像 URL の参照はリアクティブ追跡外（次 microtask）で実行する
      void Promise.resolve()
        .then(() => {
          const saved = props.source.marks();
          return Promise.all(headImages(t.entry).map((image) => buildCard(props.source, image, saved[image], blobs)));
        })
        .then((built) => {
          if (!live) return;
          setCards(built.filter((c): c is HeadCard => c !== null));
          props.loaded?.();
        });
      return () => {
        live = false;
        for (const url of blobs) URL.revokeObjectURL(url);
      };
    },
  );

  /** 指定カード群を「確認済み」状態にする（個別「確認」・「すべて確認」・ガイド線のドラッグ完了時に呼ばれる）。 */
  const accept = (list: readonly HeadCard[]) => {
    for (const c of list) c.setConfirmed(true);
  };

  const run = async (): Promise<void> => {
    const target = current;
    const list = cards() ?? [];
    if (!target || busy) return;
    busy = true;
    setRunning(true);
    try {
      const marks: Record<string, HeadMark> = {};
      const sizes: Record<string, Size> = {};
      for (const c of list) {
        const m = c.mark();
        marks[c.image] = { chinX: round(m.chinX), chinY: round(m.chinY), top: round(m.top), width: round(m.width), imageWidth: c.size.width, imageHeight: c.size.height, ...(c.hash ? { imageHash: c.hash } : {}) };
        sizes[c.image] = c.size;
      }
      const plan = planHeadAlign(target.entry, marks, sizes);
      await props.source.saveMarks(marks);
      const skipped = skippedText(plan.skipped);
      if (Object.keys(plan.frames).length === 0) {
        props.source.notify(skipped ? S.cast.head.notMatched(skipped) : S.cast.head.nothing);
        return;
      }
      if (await props.source.apply(plan.frames)) {
        const applied = S.cast.head.applied(Object.keys(plan.frames).length, plan.skipped.length);
        props.source.notify(skipped ? `${applied} ${S.cast.head.skipped(skipped)}` : applied);
        props.close();
      }
    } catch (e) {
      props.source.notify(S.cast.failed(e instanceof Error ? e.message : String(e)));
    } finally {
      busy = false;
      setRunning(false);
    }
  };

  return (
    <div
      class="overlay"
      hidden={!props.target()}
      onMouseDown={(e) => e.target === e.currentTarget && props.close()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          props.close();
        }
      }}
    >
      <HeadAlignDialog
        who={shown()?.who ?? ""}
        applyTitle={shown() ? S.cast.head.applyHint(headReference(shown()!.entry) ?? "normal") : ""}
        cards={cards()}
        running={running()}
        run={() => void run()}
        close={() => props.close()}
        accept={accept}
      />
    </div>
  );
}

/** 頭サイズ揃えダイアログ本体（ヘッダー・説明・立ち絵ごとの測定カード一覧を描画、`cards === null` の間は読み込み中表示）。 */
function HeadAlignDialog(props: { who: string; applyTitle: string; cards: readonly HeadCard[] | null; running: boolean; run(): void; close(): void; accept(cards: readonly HeadCard[]): void }) {
  const cards = () => props.cards ?? [];
  const siblings = createMemo(() => cards().map((c) => c.image));
  const pending = () => cards().filter((c) => !c.confirmed()).length;
  return (
    <div class="dialog parts head" role="dialog" aria-modal="true" aria-label={S.cast.head.title}>
      <header class="parts-head">
        <h3>{S.cast.head.title}</h3>
        <span class="parts-who mono">{props.who}</span>
        <span class="spacer" />
        <button type="button" hidden={pending() === 0} onClick={() => props.accept(cards())}>
          {S.cast.head.confirmAll}
        </button>
        <button type="button" class="primary" title={props.applyTitle} disabled={props.running || cards().length === 0 || pending() > 0} onClick={() => props.run()}>
          {S.cast.head.apply}
        </button>
        <button type="button" class="ghost" onClick={() => props.close()}>
          {S.cast.head.cancel}
        </button>
      </header>
      <p class="chars-soft">{S.cast.head.hint}</p>
      <div class="head-grid">
        <Show when={props.cards} fallback={<p class="chars-empty">{S.cast.loading}</p>}>
          {(list) => (
            <Show when={list().length > 0} fallback={<p class="chars-empty">{S.cast.head.noTargets}</p>}>
              <For each={list()}>{(card) => <HeadCardView card={card} siblings={siblings()} accept={() => props.accept([card])} />}</For>
            </Show>
          )}
        </Show>
      </div>
    </div>
  );
}

/** 立ち絵1枚分の測定カード（立ち絵上に顎先点・頭頂線・頭幅線を描画し、透明な太いヒット領域のドラッグで位置を調整する）。 */
function HeadCardView(props: { card: HeadCard; siblings: readonly string[]; accept(): void }) {
  const size = () => props.card.size;
  const mark = () => props.card.mark();
  const half = () => mark().width / 2;
  let stage: SVGSVGElement | undefined;
  const at = (e: PointerEvent) => {
    const m = stage?.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: Math.min(size().width, Math.max(0, p.x)), y: Math.min(size().height, Math.max(0, p.y)) };
  };
  /** SVG ハンドルのドラッグ操作から新しい測定点座標を計算して更新し、ドロップ時に確認済み状態にするディレクティブ。 */
  const drag = (move: (m: HeadMark, p: { x: number; y: number }) => HeadMark) => (target: SVGElement) => {
    // タッチ端末でハンドルをドラッグした際に背面の一覧がスクロールしないよう、ハンドル起点の touchstart のみ既定動作を抑止する
    target.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
    target.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      target.setPointerCapture(ev.pointerId);
      const onMove = (m: PointerEvent) => {
        const p = at(m);
        props.card.setMark((prev) => move({ ...prev }, p));
      };
      const up = () => {
        target.removeEventListener("pointermove", onMove);
        target.removeEventListener("pointerup", up);
        target.removeEventListener("pointercancel", up);
        props.accept();
      };
      target.addEventListener("pointermove", onMove);
      target.addEventListener("pointerup", up);
      target.addEventListener("pointercancel", up);
    });
  };
  const topDrag = drag((m, p) => ({ ...m, top: Math.min(p.y, m.chinY - 1) }));
  const chinDrag = drag((m, p) => ({ ...m, chinX: p.x, chinY: Math.max(p.y, m.top + 1) }));
  const leftDrag = drag((m, p) => ({ ...m, width: Math.max(2, (m.chinX - p.x) * 2) }));
  const rightDrag = drag((m, p) => ({ ...m, width: Math.max(2, (p.x - m.chinX) * 2) }));
  const radius = () => Math.max(4, size().width * 0.012);
  return (
    <figure class="head-card">
      <div class="head-stage">
        <img src={props.card.src} alt="" draggable="false" />
        {/* ドラッグ用の透明ヒット領域を表示ガイド線の上に重ね、顎先ポイントを線より前面に配置して交差箇所でも掴めるようにする */}
        <svg viewBox={`0 0 ${size().width} ${size().height}`} class="head-guide" preserveAspectRatio="xMidYMid meet" ref={(el) => (stage = el)}>
          <line class="head-line top" vector-effect="non-scaling-stroke" x1="0" x2={String(size().width)} y1={String(mark().top)} y2={String(mark().top)} />
          <line class="head-line side" vector-effect="non-scaling-stroke" x1={String(mark().chinX - half())} x2={String(mark().chinX - half())} y1={String(mark().top)} y2={String(mark().chinY)} />
          <line class="head-line side" vector-effect="non-scaling-stroke" x1={String(mark().chinX + half())} x2={String(mark().chinX + half())} y1={String(mark().top)} y2={String(mark().chinY)} />
          <circle class="head-chin" r={String(radius())} cx={String(mark().chinX)} cy={String(mark().chinY)} />
          <line class="head-hit top" vector-effect="non-scaling-stroke" x1="0" x2={String(size().width)} y1={String(mark().top)} y2={String(mark().top)} ref={topDrag} />
          <line class="head-hit side" vector-effect="non-scaling-stroke" x1={String(mark().chinX - half())} x2={String(mark().chinX - half())} y1={String(mark().top)} y2={String(mark().chinY)} ref={leftDrag} />
          <line class="head-hit side" vector-effect="non-scaling-stroke" x1={String(mark().chinX + half())} x2={String(mark().chinX + half())} y1={String(mark().top)} y2={String(mark().chinY)} ref={rightDrag} />
          <circle class="head-hit head-chin-hit" r={String(radius())} vector-effect="non-scaling-stroke" cx={String(mark().chinX)} cy={String(mark().chinY)} ref={chinDrag} />
        </svg>
      </div>
      <figcaption>
        <span class="mono head-name" title={props.card.image}>{middleTruncated(props.card.image, props.siblings)}</span>
        <span class={["head-badge", { on: props.card.confirmed() }]}>{props.card.confirmed() ? S.cast.head.confirmed : S.cast.head.estimated}</span>
        <button type="button" class="ghost" hidden={props.card.confirmed()} onClick={() => props.accept()}>
          {S.cast.head.confirm}
        </button>
      </figcaption>
    </figure>
  );
}

const round = (n: number) => Math.round(n * 10) / 10;

/** 完了通知メッセージ内に列挙するスキップ差分の最大件数。 */
const SKIPPED_SHOWN = 4;

/** 自動揃えをスキップした差分とその理由の通知用サマリー文を整形する（0件なら `""`）。 */
export function skippedText(skipped: HeadAlignResult["skipped"]): string {
  const items = skipped.slice(0, SKIPPED_SHOWN).map((s) => S.cast.head.skippedItem(s.key, S.cast.head.skipReason[s.reason](s.reference ?? "")));
  if (skipped.length > SKIPPED_SHOWN) items.push(S.cast.head.skippedMore(skipped.length - SKIPPED_SHOWN));
  return items.join(S.listSep);
}
