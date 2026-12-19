import { imageRevision, updateImageRevisions, withCastImageVersion, type ImageRevisions } from "@liminalia/editor/image-revisions";
import { createEffect, createSignal, createStore } from "solid-js";
import { estimateHead, type Cast, type HeadMark } from "@liminalia/lang";
import { FACE_CROP, type FaceCrop, type StageMarks, type StageTrack } from "../protocol.ts";
import { spriteImage } from "./model/peek.ts";
import { thumbUrl } from "./thumbs.ts";

/** 顔アイコン切り出し用に読み込む立ち絵サムネイルの長辺サイズ（顔領域は立ち絵の一部を拡大表示するため通常一覧より高解像度にする）。 */
export const FACE_THUMB = 768;

/** 素材配信 URL を生成する関数型（フォルダ名・相対パス・任意のキャッシュバスターを受け取る）。 */
export type AssetUrl = (folder: string, path: string, cacheKey?: string) => string;

/** 顔切り出し位置が未設定の立ち絵について、透過余白を除いた頭部位置を自動推定してキャッシュする（実描画には元画像を使用）。 */
const autoCrops = new Map<string, Promise<FaceCrop | null>>();
function autoCrop(url: string): Promise<FaceCrop | null> {
  const cached = autoCrops.get(url);
  if (cached) return cached;
  const task = new Promise<FaceCrop | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 256 / img.naturalWidth);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const head = estimateHead(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
        if (!head) return resolve(null);
        const factor = Math.min(12, Math.max(1.5, 0.72 * canvas.width / head.width));
        const height = factor * canvas.height / canvas.width;
        const position = (center: number, extent: number) => extent <= 1 ? 50 : Math.max(0, Math.min(100, 100 * (center * extent - 0.5) / (extent - 1)));
        resolve({ x: position(head.chinX / canvas.width, factor), y: position((head.top + head.chinY) / (2 * canvas.height), height), size: factor * 100 });
        // 頭部領域を検出できなかった画像は位置補正なしで表示する
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
  autoCrops.set(url, task);
  return task;
}

/**
 * Studio 全体で共有するキャラクター外観ヘルパー。テーマカラーは `cast.json` の `color`（ゲーム内名前欄の色）を使い、未設定時はグレーにする。
 * 顔アイコンは基準差分の立ち絵から `.liminalia/studio.json` の `faces` 設定に従って切り出す（いずれもゲーム本編データには書き込まない）。
 */
export class Look {
  cast: Cast = {};
  faces: Record<string, FaceCrop> = {};
  /** 立ち絵画像パス → 確認済みの頭部測定点マップ（`.liminalia/studio.json` の `heads`）。 */
  heads: Record<string, HeadMark> = {};
  /** キャスト名 → 立ち絵セット → 差分名 → シナリオ内使用回数の集計マップ（`GET /cast/usage` の `variants`、顔ピッカーの頻度順ソート用）。 */
  variantUse: Record<string, Record<string, Record<string, number>>> = {};

  private readonly images = createStore<ImageRevisions>({});

  constructor(private readonly baseUrl: AssetUrl, readonly lazyFaces = false) {}

  imagesChanged(paths?: readonly string[]): void {
    this.images[1](draft => updateImageRevisions(draft, paths));
  }

  readonly assetUrl: AssetUrl = (folder, path, cacheKey) => {
    const base = withCastImageVersion(this.baseUrl(folder, path), cacheKey);
    const rev = imageRevision(this.images[0], `${folder}/${path}`);
    return rev ? `${base}${base.includes("?") ? "&" : "?"}studioImage=${rev}` : base;
  };

  /**
   * 台詞の話者名に対応するキャスト ID を解決する（`cast.json` の `speaker` 一致を含む、該当なしは `null`）。
   * 完全一致がない場合は話者名を部分文字列として含むキャスト（「高瀬」→「高瀬陽一」）を探し、`onStage`（その行の表示中キャラ）内、または全キャスト中で一意に定まる場合のみ返す。
   */
  castOf(speaker: string, onStage: readonly string[] = []): string | null {
    const entry = this.cast[speaker];
    if (entry && (entry.speaker === undefined || entry.speaker === speaker)) return speaker;
    const named = Object.entries(this.cast).find(([, c]) => c.speaker === speaker)?.[0] ?? (entry ? speaker : null);
    if (named || !speaker) return named;
    const shown = onStage.filter((who) => who.includes(speaker));
    if (shown.length === 1) return shown[0]!;
    const all = Object.keys(this.cast).filter((who) => who.includes(speaker));
    return all.length === 1 ? all[0]! : null;
  }

  /** キャスト ID または話者名からテーマカラー文字列を返す（未設定時は `null`）。 */
  color(who: string): string | null {
    const key = this.castOf(who) ?? who;
    return this.cast[key]?.color?.trim() || null;
  }

  /** 指定要素にキャラクターカラーの CSS カスタムプロパティ（`--who`・`--who-soft`）を設定する（色未設定時はグレー）。 */
  paint<T extends HTMLElement>(el: T, who: string | null): T {
    const color = who ? this.color(who) : null;
    if (color) {
      el.style.setProperty("--who", color);
      el.style.setProperty("--who-soft", softColor(color));
    } else {
      el.style.removeProperty("--who");
      el.style.removeProperty("--who-soft");
    }
    return el;
  }

  /**
   * 顔アイコン要素（`LookFace`）を非 JSX の DOM 要素として生成する。現在の Owner スコープ下で生成されるため、Solid コンポーネント外（CodeMirror 補完候補など）から呼ぶ場合は
   * `editor/widget-dom.ts` の `widgetDom` 内で呼び出すこと。通常の Solid コンポーネント内では `<LookFace>` を直接使用する。
   */
  face(who: string, cls = "", appearance = "", variant = ""): HTMLElement {
    return (<LookFace look={this} who={who} class={cls} appearance={appearance} variant={variant} />) as HTMLElement;
  }

  /**
   * 顔アイコンの背景画像と切り出し位置を非同期解決する。縮小サムネイル（`thumbs.ts`）の準備完了時および頭部自動推定の完了時にコールバックで反映する
   * （切り出し位置・倍率は `%` 指定のため縮小画像でも同じ領域が切り出される）。
   */
  faceSource(who: string, appearance: string, variant: string) {
    const key = this.castOf(who) ?? who;
    const image = this.cast[key] ? spriteImage(this.cast, key, appearance, variant) : null;
    return image ? { key, url: this.assetUrl("characters", image.path, image.cacheKey) } : null;
  }

  loadFace(key: string, url: string, paint: (background: string) => void): void {
    const draw = (src: string, crop: FaceCrop) => paint(`url("${src}") ${crop.x}% ${crop.y}% / ${crop.size}% auto no-repeat, ${FACE_GROUND}`);
    void thumbUrl(url, FACE_THUMB).then((src) => {
      draw(src, this.faces[key] ?? FACE_CROP);
      if (!this.faces[key])
        void autoCrop(src).then((crop) => {
          if (crop && !this.faces[key]) draw(src, crop);
        });
    });
  }

  /** 背景画像の CSS `url("…")` 文字列を返す（未指定時は空文字）。 */
  background(path: string | null | undefined): string {
    return path ? `url("${this.assetUrl("backgrounds", path)}")` : "";
  }
}

/** 顔アイコンのデフォルト背景色（キャラクターカラーの淡色、未設定時は `--bg3` グレー）。 */
const FACE_GROUND = "var(--who-soft, var(--bg3))";

/** キャラクターカラーを背景色と混色した淡色 CSS 値を返す。 */
const softColor = (color: string) => `color-mix(in srgb, ${color} 20%, var(--bg1))`;

/** キャラクターの丸型顔アイコンコンポーネント。 */
/**
 * キャラクターの丸型顔アイコン（サイズは `.face-20` 等の CSS クラスで指定）。
 * 初期はテーマカラーの背景のみで描画し、縮小サムネイルの取得や顔位置推定が完了し次第スタイルを更新する。
 */
export function LookFace(props: { look: Look; who: string; class?: string; appearance?: string; variant?: string }) {
  const [background, setBackground] = createSignal(FACE_GROUND);
  const face = (<Face class={`face ${props.class ?? ""}`.trim()} who={props.who} color={props.look.color(props.who)} background={background()} />) as HTMLElement;
  createEffect(
    () => ({ look: props.look, source: props.look.faceSource(props.who, props.appearance ?? "", props.variant ?? "") }),
    ({ look, source }) => {
      if (!source) return;
      let live = true;
      const load = () => look.loadFace(source.key, source.url, (bg) => {
        if (live) setBackground(bg);
      });
      let observer: IntersectionObserver | undefined;
      if (look.lazyFaces) {
        observer = new IntersectionObserver(entries => {
          if (!live || !entries.some(entry => entry.isIntersecting)) return;
          observer?.disconnect();
          load();
        });
        observer.observe(face);
      } else load();
      return () => {
        observer?.disconnect();
        live = false;
      };
    },
  );
  return face;
}

export function Face(props: { class: string; who: string; color: string | null; background: string }) {
  return (
    <span
      class={props.class}
      title={props.who}
      aria-hidden="true"
      style={{ "--who": props.color ?? undefined, "--who-soft": props.color ? softColor(props.color) : undefined, background: props.background }}
    />
  );
}

/** `StageTrack` ごとの状態保持行番号リスト（昇順）と対応ステージ状態のソート済みインデックスキャッシュ。 */
const indexes = new WeakMap<StageTrack, { lines: number[]; marks: StageMarks[] }>();

function indexOf(track: StageTrack): { lines: number[]; marks: StageMarks[] } {
  let index = indexes.get(track);
  if (!index) {
    const lines = Object.keys(track.lines).map(Number).sort((a, b) => a - b);
    index = { lines, marks: lines.map((l) => track.states[track.lines[l]!]!) };
    indexes.set(track, index);
  }
  return index;
}

/**
 * `StageTrack` から行範囲 `[from, to]` における背景と登場立ち絵一覧を二分探索で高速に取得する。
 * 背景はその範囲内の最初の状態行（範囲内に状態行がなければ直前の最新状態行）のものを使い、立ち絵は範囲内に登場する全キャラクターを登場順に返す。
 */
export function marksIn(track: StageTrack | null | undefined, from: number, to: number): { background: string | null; sprites: string[]; first: StageMarks | null } {
  if (!track) return { background: null, sprites: [], first: null };
  const { lines, marks } = indexOf(track);
  // 二分探索で from 以上の最初の状態行インデックスを求める
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  const sprites: string[] = [];
  let first: StageMarks | null = null;
  for (let i = lo; i < lines.length && lines[i]! <= to; i++) {
    const m = marks[i];
    if (!m) continue;
    first ??= m;
    for (const who of Object.keys(m.sprites)) if (!sprites.includes(who)) sprites.push(who);
  }
  const shown = first ?? (lo > 0 ? (marks[lo - 1] ?? null) : null);
  return { background: shown?.background ?? null, sprites, first: shown };
}
