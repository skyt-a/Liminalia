/**
 * UI 画面プレビュー表示完了後の可視性検査（`run.ts` の `ready` 通知前、および `lim shot --screen` の撮影直前に実行）。
 * 対象画面が実際に視認可能かを DOM と重なり順から検証し、検出した問題のメッセージ配列を返す（問題なければ空配列）。
 *
 * - 対象画面の要素が存在しない、または非表示（サイズ 0、`visibility: hidden`、ほぼ透明）
 * - ステージの大半を覆う前面レイヤー（ロード用トランジション幕や全画面エフェクトなど）が画面の上に被さっている
 *   （`pointer-events: none` のオーバーレイも検出できるよう、検査中のみ一時的に `pointer-events: auto` を適用して `elementsFromPoint` で判定する。
 *   塗りのない透明コンテナ、対象画面の子孫要素、対象画面を内包する親要素は遮蔽物から除外する）
 * - データあり状態（`filled` / `long`）にもかかわらず、画面内にテキストも画像・メディア要素も存在しない
 *
 * 対象要素を特定できない場合（プラグインで差し替えられ `data-lm-screen` 属性もない画面など）は検査をスキップする。
 */

export interface InspectTarget {
  /** 検査対象画面のルート要素セレクタ（`null` の場合は検査しない）。 */
  selector: string | null;
  /** サンプルデータが入った状態か（`empty` 以外）。 */
  filled: boolean;
}

/** 前面遮蔽物とみなすステージ面積に対する最小被覆率。 */
const COVER_AREA = 0.85;
/** 非表示とみなす実効不透明度の下限閾値。 */
const FAINT = 0.05;
/** 前面遮蔽物としてカウントする最小不透明度（フェードアウト途中の幕も検出する）。 */
const COVER_OPACITY = 0.05;

/** 祖先要素まで乗算した実効不透明度を計算する。 */
function opacityOf(el: Element): number {
  let o = 1;
  for (let e: Element | null = el; e; e = e.parentElement) o *= Number.parseFloat(getComputedStyle(e).opacity || "1");
  return o;
}

/** CSS 色文字列のアルファ値を取得する（`rgba(...)` の alpha。解析不能な場合は `1`）。 */
function alphaOf(color: string): number {
  if (color === "transparent") return 0;
  const m = /rgba?\(([^)]+)\)/.exec(color);
  if (!m) return 1;
  const parts = m[1]!.split(/[ ,/]+/).filter(Boolean);
  if (parts.length < 4) return 1;
  const a = parts[3]!;
  return a.endsWith("%") ? Number.parseFloat(a) / 100 : Number.parseFloat(a);
}

/** 要素自体が視覚的な塗りやメディア描画を持っているか判定する。 */
function paints(el: Element): boolean {
  if (/^(IMG|CANVAS|VIDEO|SVG|IFRAME|PICTURE)$/i.test(el.tagName)) return true;
  const s = getComputedStyle(el);
  return alphaOf(s.backgroundColor) >= 0.5 || (s.backgroundImage !== "" && s.backgroundImage !== "none");
}

/** 診断メッセージ用に要素のタグ・ID・主要クラス名を整形する。 */
function describe(el: Element): string {
  const classes = [...el.classList].slice(0, 3).map((c) => `.${c}`).join("");
  return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${classes}`;
}

/** 要素が表示状態（1px 以上のサイズがあり、非表示や透明でない）か判定する。 */
function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
  if (getComputedStyle(el).visibility === "hidden") return false;
  return opacityOf(el) > FAINT;
}

/** 表示中の画面を検査し、検出した問題のメッセージ一覧（日本語）を返す。 */
export function inspectScreen(stage: HTMLElement, t: InspectTarget): string[] {
  // ビューポートサイズが 0（非表示の iframe 内など）またはセレクタ未指定の場合は検査をスキップする
  if (innerWidth < 1 || innerHeight < 1 || !t.selector) return [];
  const found: string[] = [];
  const all = [...document.querySelectorAll(t.selector)];
  const target = all.find(visible) ?? null;
  if (all.length === 0) return [`画面の要素（${t.selector}）がありません`];
  if (!target) return [`画面の要素（${t.selector}）が見えません（大きさが無いか、隠れているか、透明です）`];

  // 対象画面より前面を覆っている遮蔽レイヤーを検出する
  const stageRect = stage.getBoundingClientRect();
  const stageArea = Math.max(1, stageRect.width * stageRect.height);
  const box = target.getBoundingClientRect();
  const left = Math.max(box.left, 0);
  const top = Math.max(box.top, 0);
  const right = Math.min(box.right, innerWidth);
  const bottom = Math.min(box.bottom, innerHeight);
  const points: [number, number][] = [
    [(left + right) / 2, (top + bottom) / 2],
    [left + (right - left) * 0.25, top + (bottom - top) * 0.25],
    [left + (right - left) * 0.75, top + (bottom - top) * 0.25],
    [left + (right - left) * 0.25, top + (bottom - top) * 0.75],
    [left + (right - left) * 0.75, top + (bottom - top) * 0.75],
  ];
  const pointable = document.createElement("style");
  pointable.textContent = "*, *::before, *::after { pointer-events: auto !important; }";
  document.head.append(pointable);
  const covers = new Map<Element, number>();
  try {
    for (const [x, y] of points) {
      for (const el of document.elementsFromPoint(x, y)) {
        // 対象画面の内部要素または親コンテナに到達したら、それより背面は遮蔽物ではないため走査を打ち切る
        if (target.contains(el) || el.contains(target)) break;
        const r = el.getBoundingClientRect();
        const w = Math.max(0, Math.min(r.right, stageRect.right) - Math.max(r.left, stageRect.left));
        const h = Math.max(0, Math.min(r.bottom, stageRect.bottom) - Math.max(r.top, stageRect.top));
        if ((w * h) / stageArea < COVER_AREA) continue;
        if (!paints(el) || opacityOf(el) < COVER_OPACITY) continue;
        covers.set(el, (covers.get(el) ?? 0) + 1);
      }
    }
  } finally {
    pointable.remove();
  }
  for (const [el, hits] of covers) if (hits >= 2) found.push(`画面の上を ${describe(el)} が覆っています（ロードの幕や全画面の演出の層が残っています）`);

  // データあり状態にもかかわらずテキストも画像・メディアも描画されていない場合
  if (t.filled && found.length === 0) {
    const text = (target.textContent ?? "").trim();
    const media = target.querySelector("img, svg, canvas, video, picture") || [target, ...target.querySelectorAll("*")].some((e) => {
      const bg = getComputedStyle(e).backgroundImage;
      return bg !== "" && bg !== "none";
    });
    if (text === "" && !media) found.push(`画面（${t.selector}）に作り物の中身が出ていません（文字も絵もありません）`);
  }
  return found;
}
