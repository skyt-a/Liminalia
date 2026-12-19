import * as S from "../commands/image.ts";
import type { StageState, Value } from "@liminalia/runtime";
import type { AssetKind, Renderer, RenderContext, Restorer } from "@liminalia/web";
import type { Look } from "../commands/anim.ts";
import { applyLook } from "./look.ts";
import "./image.css";

/**
 * 画像配置・前景レイヤー・ブレンド合成・CSS フィルタ・立ち絵移動の描画処理。
 *
 * レイヤー構成（TyranoScript のレイヤー → Liminalia の DOM レイヤー）:
 *   base（背景）        → layers.background
 *   0（立ち絵）         → layers.sprites（立ち絵および fg0 指定の @image を同一スタッキング内に配置）
 *   1 / 2               → layers.images 内の fg1 / fg2（カメラ内側、立ち絵より前面）
 *   [layermode]（z=99） → layers.fx（カメラ外側、メッセージウィンドウより背面）
 *
 * 他コマンドやプラグインが生成した要素をレイヤー単位で一括消去対象に含めたい場合（TyranoScript の [freeimage layer=0] 互換など）は、
 * 要素に data-layer="fg0" 等を付与しておくと @free-image 実行時に併せて消去される。
 */

type Args = Record<string, Value>;

const num = (v: Value | undefined, d = 0): number => (typeof v === "number" ? v : d);
const str = (v: Value | undefined, d = ""): string => (typeof v === "string" ? v : d);
const asset = (ctx: RenderContext, folder: string, path: string): string => ctx.asset(folder as AssetKind, path);

// ---- レイヤー管理 ----

function layerRoot(ctx: RenderContext): HTMLDivElement {
  let root = ctx.layers.images.querySelector<HTMLDivElement>(":scope > .lim-img-root");
  if (!root) {
    root = document.createElement("div");
    root.className = "lim-img-root";
    for (const name of S.IMAGE_LAYERS) {
      const layer = document.createElement("div");
      layer.className = "lim-img-layer";
      layer.dataset.layer = name;
      root.append(layer);
    }
    // 他モジュールが layers.images に追加する一時演出要素より背面に配置する
    ctx.layers.images.prepend(root);
  }
  return root;
}

export function imageLayer(ctx: RenderContext, name: string): HTMLDivElement {
  // fg0 は立ち絵レイヤー（layers.sprites）を直接共有し、zindex と @chara の z が同一空間で前後比較されるようにする。
  // 前景アイテムのみを取得する際は layerItems / fg0Images で立ち絵要素（.sprite 等）を除外する。
  if (name === "fg0") return ctx.layers.sprites;
  return layerRoot(ctx).querySelector<HTMLDivElement>(`:scope > [data-layer="${name}"]`)!;
}

/** 立ち絵レイヤー（fg0）の子要素から、立ち絵本体およびクロスフェード用の一時要素を除いた前景アイテム要素一覧を返す。 */
function fg0Images(scope: HTMLDivElement): HTMLElement[] {
  return ([...scope.children] as HTMLElement[]).filter((el) => !el.classList.contains("sprite") && el.dataset.snapshot === undefined && el.dataset.dissolve === undefined);
}

/**
 * 指定レイヤー内の永続アイテム要素一覧を状態の並び順どおりに返す。
 * フェードアウト中の要素やセーブ状態に残らない一時要素（data-transient 付き）は除外する。
 */
export function layerItems(ctx: RenderContext, name: string): HTMLElement[] {
  const all = name === "fg0" ? fg0Images(imageLayer(ctx, name)) : ([...imageLayer(ctx, name).children] as HTMLElement[]);
  return all.filter((el) => el.dataset.transient === undefined);
}

/** 指定レイヤー名に対応するコンテナ要素配列を返す（fg0 は立ち絵レイヤー全体を含む）。 */
export function layerTargets(ctx: RenderContext, name: string): HTMLElement[] {
  if (name === "base") return [ctx.layers.background];
  if (name === "fg0") return [ctx.layers.sprites];
  return [imageLayer(ctx, name)];
}

// ---- 要素生成ヘルパー ----

/**
 * 画像要素を読み込んで返す。SVG も他の画像形式と同様に <img> で読み込む
 * （旧実装の <object> では SVG 内スクリプトがゲームのオリジンで実行されてしまうため。<img> ではスクリプト実行を防げる一方、外部画像参照は読み込まれない）。
 */
export async function loadElement(ctx: RenderContext, url: string): Promise<HTMLElement> {
  return ctx.image(url);
}

export function fadeIn(ctx: RenderContext, el: HTMLElement, ms: number, to = 1): Promise<void> {
  el.style.opacity = "0";
  return ctx.fade(el, to, ctx.time(ms));
}

export async function fadeOutAndRemove(ctx: RenderContext, els: HTMLElement[], ms: number): Promise<void> {
  for (const el of els) el.dataset.transient = "";
  const t = ctx.time(ms);
  if (t > 0) await Promise.all(els.map((el) => ctx.fade(el, 0, t)));
  for (const el of els) el.remove();
}

// ---- [image] ----

/** 画像の指定矩形領域のみを canvas に切り出して描画する（@image の sx / sy / sw / sh 指定用）。 */
async function croppedImage(ctx: RenderContext, url: string, crop: NonNullable<S.PlacedImage["crop"]>): Promise<HTMLElement> {
  const img = await ctx.image(url);
  const canvas = Object.assign(document.createElement("canvas"), { width: crop.width, height: crop.height });
  canvas.getContext("2d")?.drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return canvas;
}

async function buildImage(ctx: RenderContext, item: S.PlacedImage): Promise<HTMLElement> {
  const url = asset(ctx, item.folder, item.file);
  const el = item.crop ? await croppedImage(ctx, url, item.crop) : await loadElement(ctx, url);
  el.classList.add("lim-img");
  if (item.flip) el.classList.add("lim-img--flip");
  if (item.name) el.dataset.name = item.name;
  Object.assign(el.style, { left: `${item.x}px`, top: `${item.y}px`, zIndex: String(item.zindex) });
  if (item.width !== null) el.style.width = `${item.width}px`;
  if (item.height !== null) el.style.height = `${item.height}px`;
  return el;
}

async function showImage(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  const item: S.PlacedImage = {
    kind: "image",
    file: str(a.file),
    folder: str(a.folder, "characters"),
    name: str(a.name),
    x: num(a.x),
    y: num(a.y),
    width: typeof a.width === "number" ? a.width : null,
    height: typeof a.height === "number" ? a.height : null,
    ...(typeof a.sw === "number" && typeof a.sh === "number" ? { crop: { x: num(a.sx), y: num(a.sy), width: a.sw, height: a.sh } } : {}),
    zindex: num(a.zindex, 1),
    flip: a.flip === true,
  };
  const el = await buildImage(ctx, item);
  const layer = imageLayer(ctx, str(a.layer, "fg1"));
  el.style.opacity = "0";
  if (a.depth === "back") layer.prepend(el);
  else layer.append(el);
  const done = fadeIn(ctx, el, num(a.time));
  if (wait) await done;
}

async function freeImage(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  const name = str(a.layer);
  const only = str(a.name);
  let els: HTMLElement[];
  if (name === "base") {
    els = [...ctx.layers.background.children] as HTMLElement[];
  } else if (only) {
    // name= 指定時は一致する名前のアイテムのみ消去する
    els = (name === "fg0" ? fg0Images(imageLayer(ctx, name)) : ([...imageLayer(ctx, name).children] as HTMLElement[])).filter((el) => el.dataset.name === only);
  } else {
    els = name === "fg0" ? fg0Images(imageLayer(ctx, name)) : ([...imageLayer(ctx, name).children] as HTMLElement[]);
    // プラグイン等が data-layer 属性で同じ論理レイヤーに関連付けた要素も併せて消去対象に含める
    els.push(...ctx.stage.querySelectorAll<HTMLElement>(`[data-layer="${name}"]:not(.lim-img-layer)`));
  }
  const done = fadeOutAndRemove(ctx, els, num(a.time));
  if (wait) await done;
}

// ---- [layopt] ----

function applyLayerOption(ctx: RenderContext, name: string, o: S.LayerOption): void {
  for (const el of layerTargets(ctx, name)) {
    el.style.display = o.visible === false ? "none" : "";
    el.style.opacity = o.opacity === undefined ? "" : String(o.opacity);
    el.style.translate = o.left === undefined && o.top === undefined ? "" : `${o.left ?? 0}px ${o.top ?? 0}px`;
  }
}

// ---- 拡張レイヤーアイテムの登録 ----

/** 前景レイヤーに配置されるカスタム種別（kind）ごとのロード時 DOM 構築関数マップ（"image" は組み込み処理）。 */
const itemBuilders = new Map<string, (ctx: RenderContext, item: S.ForeignLayerItem) => Promise<HTMLElement>>();

/**
 * @image 以外の要素を前景レイヤー（fg0〜fg2）へ配置するコマンド向けに、セーブデータロード時の DOM 構築関数を登録する。
 * 状態データは stage.extra のレイヤーアイテム配列（@liminalia/std/commands の readExtra / writeExtra）に kind 付きで保持される。
 */
export function registerLayerItem(kind: string, build: (ctx: RenderContext, item: S.ForeignLayerItem) => Promise<HTMLElement>): void {
  itemBuilders.set(kind, build);
}

async function buildItem(ctx: RenderContext, item: S.LayerItem): Promise<HTMLElement | null> {
  if (item.kind === "image") return buildImage(ctx, item as S.PlacedImage);
  const build = itemBuilders.get(item.kind);
  if (!build) {
    console.warn(`レイヤーの項目の種類 ${item.kind} の描画処理が登録されていません`);
    return null;
  }
  const el = await build(ctx, item as S.ForeignLayerItem);
  // @anim / @kanim 等から名前で対象要素を検索できるよう data-name を付与する
  if (typeof item.name === "string" && item.name !== "") el.dataset.name = item.name;
  return el;
}

// ---- [layermode] ----

function buildBlend(ctx: RenderContext, b: S.Blend): { el: HTMLElement; ready: Promise<void> } {
  if (b.movie) return { el: buildBlendMovie(ctx, b, b.movie, true), ready: Promise.resolve() };
  const el = document.createElement("div");
  el.className = "lim-blend";
  el.dataset.blend = b.name;
  if (b.color) el.style.backgroundColor = b.color;
  el.style.mixBlendMode = b.mode;
  if (!b.graphic) return { el, ready: Promise.resolve() };
  const url = asset(ctx, b.folder, b.graphic);
  // TyranoScript と同様に、画像の読み込みが完了してから背景画像を設定して表示を開始する
  const ready = ctx.image(url).then(() => { el.style.backgroundImage = `url("${url}")`; });
  return { el, ready };
}

/**
 * @blend-movie 用の合成動画要素を生成する。TyranoScript の [layermode_movie] と同様に fit=true で画面全体をカバーし、
 * fit=false で高さを基準に合わせる。メタデータ読み込み完了を待たずに要素を返し、再生開始次第表示させる。
 */
function buildBlendMovie(ctx: RenderContext, b: S.Blend, m: S.BlendMovie, loop: boolean): HTMLVideoElement {
  const video = document.createElement("video");
  video.className = "lim-blend lim-blend-movie";
  video.dataset.blend = b.name;
  video.src = ctx.asset("video", m.file);
  video.loop = loop;
  // 無音指定（volume=0）の動画はブラウザの自動再生制限にブロックされないよう muted にする
  video.muted = m.volume === 0;
  // 実効音量は コマンドの volume × コンフィグの動画音量（ui.sound.movie の分類）× マスター音量
  ctx.audio.bindMedia(video, m.volume);
  video.playsInline = true;
  video.style.mixBlendMode = b.mode;
  video.style.objectFit = m.fit ? "cover" : "contain";
  for (const k of ["left", "top", "width", "height"] as const) if (m[k] !== null) video.style[k] = `${m[k]}px`;
  if (m.width !== null || m.height !== null || m.left !== null || m.top !== null) video.style.inset = "auto";
  video.addEventListener("loadedmetadata", () => (video.playbackRate = m.speed), { once: true });
  // 音声付き自動再生がブロックされた場合はミュートして再試行し、それでも失敗した場合（非対応コーデック等）はコンソールに警告を出す
  video.play().catch(() => {
    video.muted = true;
    void video.play().catch((e: unknown) => console.warn(`動画を再生できません: ${m.file}`, e));
  });
  return video;
}

async function showBlendMovie(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  const loop = a.loop !== false;
  const b: S.Blend & { movie: S.BlendMovie } = {
    name: str(a.name),
    graphic: "",
    folder: "images",
    color: "",
    mode: str(a.mode, "multiply"),
    opacity: Math.max(0, Math.min(1, num(a.opacity, 255) / 255)),
    movie: {
      file: str(a.file),
      volume: num(a.volume, 0),
      speed: num(a.speed, 1),
      fit: a.fit !== false,
      left: typeof a.left === "number" ? a.left : null,
      top: typeof a.top === "number" ? a.top : null,
      width: typeof a.width === "number" ? a.width : null,
      height: typeof a.height === "number" ? a.height : null,
    },
  };
  const el = buildBlendMovie(ctx, b, b.movie, loop);
  el.style.opacity = "0";
  ctx.layers.fx.append(el);
  const shown = ctx.fade(el, b.opacity, ctx.time(num(a.time, 500)));
  // 非ループ動画は再生終了時に自動でフェードアウト除去する（セーブ状態にも保持しない）
  const ended = loop
    ? shown
    : new Promise<void>((resolve) => {
        const end = () => {
          el.remove();
          resolve();
        };
        el.addEventListener("ended", end, { once: true });
        el.addEventListener("error", end, { once: true });
      });
  if (wait) await (loop ? shown : ended);
}

async function showBlend(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  const b: S.Blend = {
    name: str(a.name),
    graphic: str(a.graphic),
    folder: str(a.folder, "images"),
    color: str(a.color),
    mode: str(a.mode, "multiply"),
    opacity: Math.max(0, Math.min(1, num(a.opacity, 255) / 255)),
  };
  const { el, ready } = buildBlend(ctx, b);
  // 画像読み込み待機中も DOM 上の重なり順を確保し、直後の @blend-off で確実に除去できるようにしておく
  el.hidden = true;
  el.style.opacity = "0";
  ctx.layers.fx.append(el);
  const job = ready.then(() => {
    if (!el.isConnected) return;
    el.hidden = false;
    return ctx.fade(el, b.opacity, ctx.time(num(a.time, 500)));
  }, (error: unknown) => {
    el.remove();
    throw error;
  });
  if (wait) await job;
  else void job.catch((error: unknown) => console.warn("@blend の表示に失敗しました", error));
}

async function hideBlend(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  const name = str(a.name);
  const els = [...ctx.layers.fx.querySelectorAll<HTMLElement>(":scope > .lim-blend")].filter((el) => name === "" || el.dataset.blend === name);
  for (const el of els) if (el.hidden) el.remove();
  const done = fadeOutAndRemove(ctx, els.filter((el) => el.isConnected), num(a.time, 500)).then(() => {
    for (const el of els) if (el instanceof HTMLVideoElement) el.pause();
  });
  if (wait) await done;
}

// ---- [filter] ----

/**
 * @filter のステージ状態を DOM に反映する（fade 指定時は直前のフィルタからアニメーション遷移する）。
 * マスク範囲付きフィルタ（filterMasks）は対象レイヤー直上のオーバーレイ要素の backdrop-filter として適用する。
 */
function applyFilters(ctx: RenderContext, stage: StageState, fade = 0): Promise<void> {
  const filters = S.readExtra(stage.extra, "filters") ?? {};
  const masks = S.readExtra(stage.extra, "filterMasks") ?? {};
  const jobs: Promise<unknown>[] = [];
  for (const name of S.FILTER_LAYERS) {
    for (const el of layerTargets(ctx, name)) {
      const before = el.dataset.cssFilter ?? "";
      const after = filters[name] ?? "";
      el.dataset.cssFilter = after;
      composeFilter(el);
      // 直前のフィルタ値から補間遷移する（フィルタ関数列が同種なら滑らかに補間され、異なる場合は切り替わる）
      if (fade > 0 && before !== after) jobs.push(el.animate([{ filter: before || "none" }, { filter: after || "none" }], { duration: fade, easing: "ease" }).finished.catch(() => undefined));
    }
    jobs.push(syncMaskedFilter(ctx, name, masks[name], fade));
  }
  return Promise.all(jobs).then(() => undefined);
}

/**
 * マスク範囲付きフィルタのオーバーレイ配置位置を返す。
 * 背面要素を透過合成するためカメラ直下の対象レイヤー直後に配置する（fg0〜fg2 コンテナ内に置くと WebKit で背面レイヤーが backdrop-filter に映らないため）。
 */
function maskSlot(ctx: RenderContext, name: S.FilterLayer): { parent: HTMLElement; after: HTMLElement } {
  return { parent: ctx.camera, after: name === "base" ? ctx.layers.background : name === "fg0" ? ctx.layers.sprites : ctx.layers.images };
}

/**
 * ブラウザが backdrop-filter をサポートしているか判定する（@layer 対応ブラウザで非対応なのは Firefox 97〜102 のみ）。
 * Safari および iOS WKWebView は実画面では描画される（Playwright WebKit や WKWebView.takeSnapshot のキャプチャにのみ映らない）。
 */
let backdropSupport: boolean | undefined;
function canBackdrop(): boolean {
  backdropSupport ??= typeof CSS !== "undefined" && (CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)"));
  return backdropSupport;
}

/**
 * マスク範囲付きフィルタ用オーバーレイ要素を状態に合わせて追加・更新・除去する（fade ミリ秒でフェード）。
 * backdrop-filter 非対応ブラウザでは範囲外まで変質するのを避けるため適用をスキップし、初回のみコンソールに警告を出す。
 */
async function syncMaskedFilter(ctx: RenderContext, name: S.FilterLayer, want: S.MaskedFilter | undefined, fade: number): Promise<void> {
  if (want && !canBackdrop()) {
    if (!warnedBackdrop) console.warn("このブラウザは backdrop-filter を描けないため、範囲を決めた @filter（mask=）は出しません");
    warnedBackdrop = true;
    want = undefined;
  }
  const { parent, after } = maskSlot(ctx, name);
  const current = parent.querySelector<HTMLElement>(`:scope > .lim-filter-mask[data-filter-layer="${name}"]:not([data-leaving])`);
  const key = want ? JSON.stringify(want) : "";
  if (current?.dataset.mask === key) return;
  const jobs: Promise<unknown>[] = [];
  if (current) {
    current.dataset.leaving = "";
    jobs.push(fadeOutAndRemove(ctx, [current], fade));
  }
  if (want) {
    const el = document.createElement("div");
    el.className = "lim-filter-mask";
    // data-layer を付けると @free-image の一括消去に巻き込まれるため専用属性 data-filter-layer を使う
    el.dataset.filterLayer = name;
    el.dataset.transient = "";
    el.dataset.mask = key;
    const image = S.maskImage(want);
    Object.assign(el.style, { backdropFilter: want.css, webkitBackdropFilter: want.css, maskImage: image, webkitMaskImage: image });
    after.after(el);
    if (fade > 0) jobs.push(fadeIn(ctx, el, fade));
  }
  await Promise.all(jobs);
}

let warnedBackdrop = false;

/** 要素の style.filter を、@effect の SVG フィルタ（data-fx-filter）と @filter の CSS フィルタ（data-css-filter）を合成した値に更新する。 */
export function composeFilter(el: HTMLElement): void {
  // 本体側がレイヤーの --dof-layer 変数に設定する被写界深度（@dof）のぼかしをインライン filter で上書き消去しないよう末尾に連結する
  const own = [el.dataset.fxFilter ?? "", el.dataset.cssFilter ?? ""].filter((x) => x !== "");
  if (own.length > 0 && el.matches(".layer.background, .layer.sprites, .layer.images")) own.push("var(--dof-layer,)");
  el.style.filter = own.join(" ");
}

// ---- [chara_move] / tb_chara_shake ----

/** jQuery easing 名から CSS timing-function への変換表（jQuery の既定は swing）。 */
export const EASINGS: Record<string, string> = ({
  swing: "cubic-bezier(0.37, 0, 0.63, 1)",
  linear: "linear",
  easeInSine: "cubic-bezier(0.12, 0, 0.39, 0)",
  easeOutSine: "cubic-bezier(0.61, 1, 0.88, 1)",
  easeInOutSine: "cubic-bezier(0.37, 0, 0.63, 1)",
  easeInQuad: "cubic-bezier(0.11, 0, 0.5, 0)",
  easeOutQuad: "cubic-bezier(0.5, 1, 0.89, 1)",
  easeInOutQuad: "cubic-bezier(0.45, 0, 0.55, 1)",
  easeInCubic: "cubic-bezier(0.32, 0, 0.67, 0)",
  easeOutCubic: "cubic-bezier(0.33, 1, 0.68, 1)",
  easeInOutCubic: "cubic-bezier(0.65, 0, 0.35, 1)",
  easeInQuart: "cubic-bezier(0.5, 0, 0.75, 0)",
  easeOutQuart: "cubic-bezier(0.25, 1, 0.5, 1)",
  easeInOutQuart: "cubic-bezier(0.76, 0, 0.24, 1)",
  easeInExpo: "cubic-bezier(0.7, 0, 0.84, 0)",
  easeOutExpo: "cubic-bezier(0.16, 1, 0.3, 1)",
  easeInOutExpo: "cubic-bezier(0.87, 0, 0.13, 1)",
  easeInBack: "cubic-bezier(0.36, 0, 0.66, -0.56)",
  easeOutBack: "cubic-bezier(0.34, 1.56, 0.64, 1)",
  easeInOutBack: "cubic-bezier(0.68, -0.6, 0.32, 1.6)",
} satisfies Record<(typeof S.EASING_NAMES)[number], string>);

/** イージング指定（CSS timing-function または jQuery easing 名）を CSS の値に正規化する。未知の名前は fallback にフォールバックする。 */
export function easing(name: string, fallback = "ease"): string {
  if (EASINGS[name]) return EASINGS[name]!;
  if (/^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/.test(name) || /^(cubic-bezier|steps)\(.*\)$/.test(name)) return name;
  // anime.js 形式の cubicBezier(...) 記法も受け付ける
  const m = /^cubicBezier\((.*)\)$/.exec(name);
  if (m) return `cubic-bezier(${m[1]})`;
  if (name !== "") console.warn(`イージング ${name} は不明なため、${fallback} を使います`);
  return fallback;
}

export function spriteEl(ctx: RenderContext, who: string): HTMLElement | null {
  return ctx.layers.sprites.querySelector<HTMLElement>(`.sprite[data-who="${CSS.escape(who)}"]`);
}

type Geometry = Partial<Record<"left" | "top" | "width" | "height", string>>;

function geometry(m: Record<string, unknown>): Geometry {
  const g: Geometry = {};
  for (const k of ["left", "top", "width", "height"] as const) if (typeof m[k] === "number") g[k] = `${m[k]}px`;
  return g;
}

async function moveSprite(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  await ctx.spriteReady(str(a.who));
  const el = spriteEl(ctx, str(a.who));
  if (!el) return;
  const to = geometry(a);
  const time = ctx.time(num(a.time, 600));
  let done: Promise<void>;
  if (time === 0) {
    Object.assign(el.style, to);
    return;
  }
  if (a.anim === true) {
    const style = getComputedStyle(el);
    const from: Geometry = {};
    for (const k of Object.keys(to) as (keyof Geometry)[]) from[k] = style[k];
    Object.assign(el.style, to);
    done = el
      .animate([from, to] as Keyframe[], { duration: time, easing: EASINGS[str(a.ease, "swing")] ?? EASINGS.swing! })
      .finished.then(() => undefined);
  } else {
    // anim=false の場合は前半の時間でフェードアウトし、座標を更新してから後半の時間でフェードインする
    done = ctx.fade(el, 0, time / 2).then(() => {
      Object.assign(el.style, to);
      return ctx.fade(el, 1, time / 2);
    });
  }
  if (wait) await done;
}

async function shakeSprite(ctx: RenderContext, a: Args): Promise<void> {
  await ctx.spriteReady(str(a.who));
  const el = spriteEl(ctx, str(a.who));
  const time = ctx.time(num(a.time, 500));
  // コンフィグの「画面の揺れ: 控えめ」が有効な場合は立ち絵振動を省略する
  if (!el || time === 0 || ctx.reduceShake) return;
  const swing = num(a.swing);
  const peak = a.direction === "x" ? `translate(${swing}px, 0)` : `translate(0, ${swing}px)`;
  // TyranoScript の [kanim]（a3d）互換の 0% → 50% → 100% 往復アニメーション（既定イージングは linear）
  el.animate([{ transform: "translate(0, 0)" }, { transform: peak }, { transform: "translate(0, 0)" }], {
    duration: time,
    iterations: Math.max(1, num(a.count, 5)),
    easing: "linear",
  });
}

// ---- 状態復元（ロード時） ----

async function restore(ctx: RenderContext, stage: StageState): Promise<void> {
  for (const layer of layerRoot(ctx).children) layer.replaceChildren();
  for (const el of ctx.layers.fx.querySelectorAll(":scope > .lim-blend")) {
    if (el instanceof HTMLVideoElement) el.pause();
    el.remove();
  }

  const images = S.readExtra(stage.extra, "images") ?? {};
  for (const name of S.IMAGE_LAYERS) {
    const layer = imageLayer(ctx, name);
    for (const item of images[name] ?? []) {
      const el = await buildItem(ctx, item);
      if (!el) continue;
      layer.append(el);
      // @anim / @kanim 適用後の見た目状態を復元する（相対オフセットは初期配置座標を基準に加算される）
      if (item.look) applyLook(ctx, el, item.look as Look);
    }
  }
  const options = S.readExtra(stage.extra, "layerOptions") ?? {};
  for (const name of S.IMAGE_LAYERS) applyLayerOption(ctx, name, options[name] ?? {});
  for (const b of S.readExtra(stage.extra, "blends") ?? []) {
    const { el, ready } = buildBlend(ctx, b);
    await ready;
    el.style.opacity = String(b.opacity);
    ctx.layers.fx.append(el);
  }
  for (const el of ctx.stage.querySelectorAll(".lim-filter-mask")) el.remove();
  await applyFilters(ctx, stage);
  // 立ち絵 DOM は DomHost が先に復元済みのため、移動記録時と同じ立ち絵キーのキャラクターにのみ移動後の座標を適用する
  for (const [who, move] of Object.entries(S.readExtra(stage.extra, "spriteMoves") ?? {})) {
    const el = spriteEl(ctx, who);
    if (el && move.sprite === S.spriteKey(stage.sprites[who])) Object.assign(el.style, geometry(move as unknown as Record<string, unknown>));
  }
}

export const renderers: Record<string, Renderer> = {
  image: (ctx, a, wait) => showImage(ctx, a, wait),
  "free-image": (ctx, a, wait) => freeImage(ctx, a, wait),
  layer: (ctx, a, _wait, stage) => {
    const name = str(a.layer);
    if (name !== "message1") applyLayerOption(ctx, name, S.readExtra(stage.extra, "layerOptions")?.[name as S.ImageLayer] ?? {});
  },
  blend: (ctx, a, wait) => showBlend(ctx, a, wait),
  "blend-off": (ctx, a, wait) => hideBlend(ctx, a, wait),
  "blend-movie": (ctx, a, wait) => showBlendMovie(ctx, a, wait),
  filter: async (ctx, a, wait, stage) => {
    const done = applyFilters(ctx, stage, ctx.time(num(a.time)));
    if (wait) await done;
  },
  "filter-off": async (ctx, a, wait, stage) => {
    const done = applyFilters(ctx, stage, ctx.time(num(a.time)));
    if (wait) await done;
  },
  "chara-move": (ctx, a, wait) => moveSprite(ctx, a, wait),
  "chara-shake": (ctx, a) => shakeSprite(ctx, a),
};

export const restorers: Restorer[] = [restore];
