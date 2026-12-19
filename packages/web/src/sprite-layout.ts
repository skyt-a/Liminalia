import { AUTO_POSITION, autoLayoutPosition, autoLayoutSlots, byCountPosition, byCountTarget, framePosition, frameSize, isPortrait, layoutPercent, positionCenters, type AutoLayoutContext, type CastVariant } from "@liminalia/lang";
import type { Sprite } from "@liminalia/runtime";

export interface Size {
  width: number;
  height: number;
}

export interface Box extends Size {
  /** 左上基準の座標（px）。 */
  x: number;
  y: number;
}

/** 立ち絵 1 体分のレイアウト入力。`natural` は元画像の実寸（`frame` 未指定差分のサイズ算出に使用）。 */
export interface SpriteLayoutInput {
  sprite: Sprite;
  variant: CastVariant;
  natural: Size;
}

/** 差分の基準表示サイズを返す。`frame` 定義があればフレームサイズ（既定 632×843）、なければ画像の実寸。 */
export function spriteSize(variant: CastVariant, natural: Size): Size {
  return variant.frame ? frameSize(variant.frame) : natural;
}

/**
 * 表示中の全立ち絵の座標とサイズをステージ状態のみから純粋に計算する（ロード・復元時にも同じ配置になるよう直前の DOM 状態に依存しない）。
 * `sprites` は登場順（`stage.sprites` の並び順）で渡す。
 *
 * - `at` が `"auto"` の立ち絵同士は横方向に等間隔配置する（後から登場した立ち絵ほど左になり、画面幅を `人数 + 1` 等分した位置に中心を合わせ、下端を画面下端に揃える。TyranoScript の `pos_mode` 互換）
 * - 名前付き位置の `at` は、`frame` 付き差分なら `frame.positions[at]`（未定義なら `center` → `(0, 0)`）、`frame` なし差分なら画面下端の水平中央に配置する
 * - 名前付き位置の立ち絵でも、現在の表示人数が `autoLayout.byCount` のルールと一致する場合は対応する置換先ポジションへ再配置する
 *   （フレーム側に置換先ポジションがない場合や `x` が明示指定されている立ち絵は置換しない）
 * - 縦画面プロジェクトでフレームに指定位置も `center` も定義されていない場合は、`(0, 0)` ではなく画面下端の `left` / `center` / `right` 既定中心座標（`positionCenters`）を使う
 * - `x` / `y` が明示指定されている軸は `at` の位置より優先する
 */
export function layoutSprites(sprites: ReadonlyArray<readonly [string, SpriteLayoutInput]>, screen: Size, layout?: AutoLayoutContext): Map<string, Box> {
  const out = new Map<string, Box>();
  // `@chara` で `width` / `height` が明示されていれば差分の基準サイズより優先する
  const sizes = new Map(sprites.map(([who, s]) => {
    const size = spriteSize(s.variant, s.natural);
    return [who, { width: s.sprite.width ?? size.width, height: s.sprite.height ?? size.height }] as const;
  }));
  const auto = sprites.filter(([, s]) => s.sprite.at === AUTO_POSITION).reverse();
  const space = Math.floor(screen.width / (auto.length + 1));
  const autoX = new Map(auto.map(([who], i) => [who, (i + 1) * space - Math.floor(sizes.get(who)!.width / 2)]));

  // 新方式の自動レイアウトでは、明示位置のキャラクターを固定したまま空いているスロットへ登場順に配置する
  // 旧式の明示 `at=auto` は後方互換のため独立した等間隔配置グループとして扱う
  const slots = autoLayoutSlots(sprites.map(([who, s]) => [who, s.sprite] as const), layout);
  const layoutRules = layout?.rules;

  for (const [who, { sprite, variant }] of sprites) {
    const size = sizes.get(who)!;
    let x = (screen.width - size.width) / 2;
    let y = screen.height - size.height;
    const layout = slots.get(who);
    const slot = layout?.index;
    const rules = layoutRules;
    const count = layout?.count ?? 0;
    // 自動レイアウトのスロット位置を解決する（位置名または画面幅パーセンテージ。ルール未定義の 4 人以上は左右余白間を等分配置）
    const position = slot === undefined ? sprite.at : autoLayoutPosition(layout!, rules);
    const percent = slot === undefined ? null : layoutPercent(position);
    const spread = slot !== undefined && position === AUTO_POSITION;
    const named = slot === undefined
      ? (byCountTarget(sprite) ? byCountPosition(sprite.at, sprites.length, rules, (name) => !!variant.frame?.positions?.[name]) : sprite.at)
      : spread || percent !== null ? "center" : position;
    if (variant.frame && sprite.at !== AUTO_POSITION) {
      if (isPortrait(screen) && !variant.frame.positions?.[named] && !variant.frame.positions?.center) {
        const centers = positionCenters(screen);
        x = screen.width * (centers[named as keyof typeof centers] ?? centers.center) - size.width / 2;
      } else ({ left: x, top: y } = framePosition(variant.frame, named));
      if (spread) {
        const left = framePosition(variant.frame, "left");
        const right = framePosition(variant.frame, "right");
        const ratio = slot / (count - 1);
        x = left.left + (right.left - left.left) * ratio;
        y = left.top + (right.top - left.top) * ratio;
      }
    } else if (slot !== undefined && sprite.at !== AUTO_POSITION && percent === null) {
      x = screen.width * (slot + 1) / (count + 1) - size.width / 2;
    }
    if (percent !== null) x = screen.width * percent - size.width / 2;
    x = sprite.x ?? autoX.get(who) ?? x;
    y = sprite.y ?? y;
    out.set(who, { x, y, width: size.width, height: size.height });
  }
  return out;
}
