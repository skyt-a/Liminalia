import type { CastVariant } from "@liminalia/lang";

/**
 * 立ち絵に連動して描画・更新されるアニメーションパーツ。組み込み実装は口パクとまばたき（差分の `lip` / `blink` 重ね画像）で、
 * プラグインは `WebPlugin.extensions.spriteParts`（差分の `model.type` に対応）で Live2D や Spine 等のモデル描画を同じインターフェースで追加できる。
 * `DomHost` が立ち絵ごとにインスタンスを生成し、差分変更時に `update`、毎フレーム `tick`（`mouth` は `0`〜`1` の開口度）を呼び出す。
 */
export interface SpritePart {
  /** 同一立ち絵の差分が切り替わったときに呼ばれる。`at` は切り替え先の差分名と立ち絵セット名（Live2D の表情や Spine アニメーションの選択用）。 */
  update(variant: CastVariant, at?: SpritePartVariant): void;
  /** 毎フレームの更新フック。`now` は現在時刻（ミリ秒）、`mouth` は発話に応じた開口度（`0`〜`1`、非発話時は `0`）。 */
  tick?(now: number, mouth: number): void;
  dispose(): void;
  /** `true` の場合、ベースの立ち絵静止画（`image`）を非表示にする（モデル全体を自前で描画するパーツ用）。 */
  readonly coversImage?: boolean;
}

/** 現在の差分名と立ち絵セット名。 */
export interface SpritePartVariant {
  /** 差分名（`cast.json` の `variants` キー。`@chara` で `smile+blush` 指定時は `smile`、省略時はデフォルト差分）。 */
  name: string;
  /** 立ち絵セット（appearance）の名前。 */
  appearance: string;
}

export interface SpritePartContext extends Partial<SpritePartVariant> {
  /** キャスト識別子。 */
  who: string;
  variant: CastVariant;
  /** 立ち絵コンテナ要素（フレーム座標・サイズを持ち、内部に追加した子要素は立ち絵と一緒に移動・退場する）。 */
  el: HTMLElement;
  /** `characters` 等のアセット URL を解決する。 */
  asset(kind: "characters" | "images" | "others", path: string): string;
  /** スキップ（早送り）中か判定する（表情やモーション遷移を補間せず完了状態へ即座に進めるために使用）。 */
  skipping?(): boolean;
  /**
   * 自動スクリーンショット撮影（`lim shot` やビルド後検証）を、返却された解除関数を呼ぶまで待機させる（モデル読み込みと初回フレーム描画が完了するまで撮影を保留する用途）。
   */
  holdShot?(): () => void;
}

export type SpritePartFactory = (ctx: SpritePartContext) => SpritePart;

/** まばたき発生間隔のランダム範囲（ミリ秒）と、1 コマあたりの表示時間（ミリ秒）。 */
const BLINK_GAP: [number, number] = [2200, 6000];
const BLINK_FRAME = 55;

/** 指定差分に口パク（`lip`）またはまばたき（`blink`）のオーバーレイ画像が定義されているか判定する。 */
export function hasFace(variant: CastVariant): boolean {
  return (variant.lip?.length ?? 0) > 0 || (variant.blink?.length ?? 0) > 0;
}

/** 口パク・まばたきの標準オーバーレイ実装。ベース立ち絵と同サイズの重ね画像を上に配置し、フレームに応じた 1 枚を表示する。 */
export function createFace(ctx: SpritePartContext): SpritePart {
  const root = document.createElement("div");
  root.className = "sprite-face";
  Object.assign(root.style, { position: "absolute", inset: "0", pointerEvents: "none" });
  const lipImg = layer();
  const blinkImg = layer();
  root.append(blinkImg, lipImg);
  ctx.el.append(root);
  let lip: string[] = [];
  let blink: string[] = [];
  let nextBlink = performance.now() + gap();
  let blinkStart = -1;
  /** 現在表示中のオーバーレイ画像インデックス（`-1` は非表示）。 */
  let lipShown = -1;
  let blinkShown = -1;

  function layer(): HTMLImageElement {
    const img = document.createElement("img");
    img.draggable = false;
    img.alt = "";
    Object.assign(img.style, { position: "absolute", inset: "0", width: "100%", height: "100%", visibility: "hidden" });
    return img;
  }
  function gap(): number {
    return BLINK_GAP[0] + Math.random() * (BLINK_GAP[1] - BLINK_GAP[0]);
  }
  function preload(paths: string[]): string[] {
    const urls = paths.map((p) => ctx.asset("characters", p));
    for (const u of urls) new Image().src = u;
    return urls;
  }
  function show(img: HTMLImageElement, frames: string[], i: number, current: number): number {
    if (i === current) return current;
    if (i < 0 || !frames[i]) img.style.visibility = "hidden";
    else {
      img.src = frames[i]!;
      img.style.visibility = "visible";
    }
    return i;
  }
  function update(variant: CastVariant): void {
    lip = preload(variant.lip ?? []);
    blink = preload(variant.blink ?? []);
    lipShown = show(lipImg, lip, -1, 0);
    blinkShown = show(blinkImg, blink, -1, 0);
  }
  update(ctx.variant);

  return {
    update,
    tick(now, mouth) {
      // 口パク: 開口度をオーバーレイ画像の段階にマッピングする（閾値未満は非表示＝ベースの閉じ口画像をそのまま見せる）
      if (lip.length > 0) {
        const step = mouth < 0.12 ? -1 : Math.min(lip.length - 1, Math.floor(mouth * lip.length));
        lipShown = show(lipImg, lip, step, lipShown);
      }
      // まばたき: 半目 → 閉じ目 → 半目 → 開き目の順でフレームを進める
      if (blink.length > 0) {
        if (blinkStart < 0 && now >= nextBlink) blinkStart = now;
        if (blinkStart >= 0) {
          const seq = [...blink.keys(), ...[...blink.keys()].reverse().slice(1)];
          const i = Math.floor((now - blinkStart) / BLINK_FRAME);
          if (i >= seq.length) {
            blinkStart = -1;
            nextBlink = now + gap();
            blinkShown = show(blinkImg, blink, -1, blinkShown);
          } else blinkShown = show(blinkImg, blink, seq[i]!, blinkShown);
        }
      }
    },
    dispose() {
      root.remove();
    },
  };
}


/** 旧版のモデル部品が使う素材種別だけを読み替える。公開 API の種別は増やさない。 */
export function spriteAssetKind(kind: Parameters<SpritePartContext["asset"]>[0] | "fgimage") {
  return kind === "fgimage" ? "characters" : kind;
}
