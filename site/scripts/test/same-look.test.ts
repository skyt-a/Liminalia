import { describe, expect, it } from "vitest";
import { type Area, lookDiff, type Pixels, samePixels } from "../shots/same-look.ts";

/**
 * スクリーンショットの視覚的同一性判定（scripts/shots/same-look.ts）の単体テスト。
 * 単純な差分ピクセル率（0.01% 未満を同一とする閾値）だけではフィールド名 4 文字の変化（fade → time: 全体の 0.007〜0.009%）を
 * 見落としていたため、出力画像サイズ（1800×1125）の白背景上に 5×7 ビットマップ文字を 2 倍サイズで描画してクラスタ判定を検証する。
 */

const W = 1800;
const H = 1125;
const PAPER = [250, 250, 251] as const;
const INK = [55, 58, 66] as const;

/** テスト描画用の 5×7 ビットマップフォント定義（"#" が文字ピクセル）。 */
const GLYPHS: Record<string, string[]> = {
  f: ["..##.", ".#...", "####.", ".#...", ".#...", ".#...", ".#..."],
  a: [".....", ".....", ".###.", "....#", ".####", "#...#", ".####"],
  d: ["....#", "....#", ".####", "#...#", "#...#", "#...#", ".####"],
  e: [".....", ".....", ".###.", "#...#", "#####", "#....", ".###."],
  t: [".#...", ".#...", "####.", ".#...", ".#...", ".#..#", "..##."],
  i: ["..#..", ".....", ".##..", "..#..", "..#..", "..#..", ".###."],
  m: [".....", ".....", "##.#.", "#.#.#", "#.#.#", "#.#.#", "#.#.#"],
};

function paper(): Pixels {
  const data = new Uint8Array(W * H * 3);
  for (let i = 0; i < data.length; i += 3) data.set(PAPER, i);
  return { width: W, height: H, data };
}

function dot(p: Pixels, x: number, y: number, color: readonly number[]): void {
  p.data.set(color, (y * p.width + x) * 3);
}

/** 指定座標にビットマップ文字を scale 倍のドットで描画する（字間は 2 ドット、ink で文字色を指定可能）。 */
function write(p: Pixels, text: string, x: number, y: number, ink: readonly number[] = INK, scale = 2): void {
  for (const [n, ch] of [...text].entries()) {
    const rows = GLYPHS[ch]!;
    for (const [r, row] of rows.entries())
      for (const [c, cell] of [...row].entries()) {
        if (cell !== "#") continue;
        for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) dot(p, x + n * 6 * scale + c * scale + dx, y + r * scale + dy, ink);
      }
  }
}

/** フィールド名を並べた疑似フォーム画面を生成する（3行目のラベルのみ引数 field で差し替える）。 */
function form(field: string): Pixels {
  const p = paper();
  write(p, "mate", 200, 300);
  write(p, field, 200, 340);
  write(p, "tide", 200, 380);
  return p;
}

/** テストの再現性を保つためのシード付き疑似乱数生成器。 */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

describe("撮り直した写真が前と同じか", () => {
  it("欄の名前の 4 文字だけ違う二枚は、違う画素が 0.01% 未満でも変わったとみなす", () => {
    const before = form("fade");
    const after = form("time");
    const d = lookDiff(before, after)!;
    // 面積比 0.01% 未満の小さな文字変化でもクラスタ判定によって「変化あり」と検出できることを確認する
    expect(d.differ).toBeGreaterThan(0);
    expect(d.differ / d.pixels).toBeLessThan(0.0001);
    expect(samePixels(before, after)).toBe(false);
  });

  it("ばらばらの揺れ（文字の縁のにじみ、枠の線の 1 画素のずれ、小さな点）だけの二枚は、同じとみなす", () => {
    const before = form("fade");
    const after = form("fade");
    const next = random(7);
    // 画面全体に散らばった微細な色差ノイズ（フォント境界のにじみや WebP 再圧縮誤差を模擬）
    for (let n = 0; n < 120; n++) {
      const x = 20 + Math.floor(next() * (W - 40));
      const y = 20 + Math.floor(next() * (H - 40));
      const k = 40 + Math.floor(next() * 60);
      dot(after, x, y, [PAPER[0] - k, PAPER[1] - k, PAPER[2] - k]);
    }
    // 枠線の 1px ずれを模擬した水平の 1px 線
    for (let x = 900; x < 930; x++) dot(after, x, 600, INK);
    // テキストカーソルを模擬した垂直の 1px 線
    for (let y = 700; y < 720; y++) dot(after, 1200, y, INK);
    // 2×2 ピクセルの微小な点
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) dot(after, 1500 + dx, 900 + dy, INK);
    const d = lookDiff(before, after)!;
    expect(d.differ).toBeGreaterThan(150);
    expect(samePixels(before, after)).toBe(true);
  });

  it("薄く出かけている文字（文字の表示の途中。地の色との差が 60 ほどで、強く違う画素が無い）は、同じとみなす", () => {
    const faint = form("fade");
    write(faint, "time", 600, 800, [PAPER[0] - 60, PAPER[1] - 60, PAPER[2] - 60]);
    expect(samePixels(form("fade"), faint)).toBe(true);
    // 同じ文字列でも十分なコントラストで描画されていれば「変化あり」と判定する
    const shown = form("fade");
    write(shown, "time", 600, 800);
    expect(samePixels(form("fade"), shown)).toBe(false);
  });

  it("クリック待ちの印の点滅は、比べない所（撮った画面で繰り返し動く小さな要素の範囲）を渡せば同じとみなす", () => {
    const before = form("fade");
    const after = form("fade");
    // クリック待ちアイコン（▼）が点滅途中で濃淡変化したケース。文字サイズ相当の塊になるため ignore 未指定だと変化あり、指定時は同一と判定される
    for (let y = 600; y < 612; y++) for (let x = 900 + (y - 600) / 2; x < 912 - (y - 600) / 2; x++) dot(after, Math.floor(x), y, INK);
    expect(samePixels(before, after)).toBe(false);
    expect(samePixels(before, after, [{ x: 894, y: 594, width: 24, height: 24 }])).toBe(true);
    // ignore 領域の外側で起きたラベル変化は「変化あり」と判定する
    write(after, "time", 200, 420);
    expect(samePixels(before, after, [{ x: 894, y: 594, width: 24, height: 24 }])).toBe(false);
  });

  it("まったく同じ二枚は同じ、大きさの違う二枚と広く違う二枚は変わったとみなす", () => {
    expect(samePixels(form("fade"), form("fade"))).toBe(true);
    const small = { width: 10, height: 10, data: new Uint8Array(300) };
    expect(samePixels(form("fade"), small)).toBe(false);
    // クラスタを形成していなくても全体の 0.01% 以上に差分が広がっていれば「変化あり」と判定する
    const after = form("fade");
    const next = random(11);
    for (let n = 0; n < 400; n++) dot(after, Math.floor(next() * W), Math.floor(next() * H), INK);
    expect(samePixels(form("fade"), after)).toBe(false);
  });
});

/**
 * 夜空背景に白文字の台詞を並べた疑似ゲーム画面を生成する。sky で背景色を指定でき、
 * 台詞文字は本文サイズ相当（36×40px）の矩形内に太さ 3px の縦横ストロークをシード値 chars に応じて 9 本引いた疑似漢字で表現する。
 */
function stage(chars: number[], sky: readonly number[] = [22, 26, 64]): Pixels {
  const data = new Uint8Array(W * H * 3);
  for (let i = 0; i < data.length; i += 3) data.set(sky, i);
  const p = { width: W, height: H, data };
  for (const [n, c] of chars.entries()) {
    const next = random(1000 + c);
    const left = 240 + n * 44;
    for (let k = 0; k < 9; k++) {
      const across = next() < 0.5;
      const at = Math.floor(next() * 37);
      const from = Math.floor(next() * 18);
      const to = 20 + Math.floor(next() * 20);
      for (let i = from; i < to; i++) for (let w = 0; w < 3; w++) dot(p, left + (across ? i : at + w), 900 + (across ? at + w : i), [240, 240, 236]);
    }
  }
  return p;
}

/** 疑似ゲーム画面上にシード値に応じたランダム配置でパーティクル（snow: 白い円、rain: 細い縦線）を描画する。 */
function withParticles(p: Pixels, kind: "snow" | "rain", seed: number): Pixels {
  const out = { width: p.width, height: p.height, data: p.data.slice() };
  const next = random(seed);
  for (let n = 0; n < (kind === "snow" ? 160 : 220); n++) {
    const cx = Math.floor(next() * W);
    const cy = Math.floor(next() * H);
    if (kind === "snow") {
      const r = 3 + Math.floor(next() * 4);
      for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r && cx + x >= 0 && cx + x < W && cy + y >= 0 && cy + y < H) dot(out, cx + x, cy + y, [236, 240, 248]);
    } else {
      const len = 30 + Math.floor(next() * 24);
      for (let y = 0; y < len; y++) for (let x = 0; x < 2; x++) if (cx + x < W && cy + y < H) dot(out, cx + x, cy + y, [170, 186, 214]);
    }
  }
  return out;
}

describe("粒（雨や雪）の写る写真", () => {
  const whole: Area[] = [{ x: 0, y: 0, width: W, height: H }];

  for (const kind of ["snow", "rain"] as const) {
    it(`${kind}: 粒の位置だけ違う二枚は、粒を隠して撮った絵を渡せば同じとみなす`, () => {
      const scene = stage([1, 2, 3, 4, 5, 6]);
      const before = withParticles(scene, kind, 3);
      const after = withParticles(scene, kind, 5);
      // パーティクル領域を指定しない通常比較では画面全体の差分として「変化あり」になり、clean 画像付きのパーティクル比較では「同一」と判定される
      expect(samePixels(before, after)).toBe(false);
      expect(samePixels(before, after, [], { areas: whole, clean: scene })).toBe(true);
    });

    it(`${kind}: 粒の下の台詞が 2 文字違えば、変わったとみなす`, () => {
      const before = withParticles(stage([1, 2, 3, 4, 5, 6]), kind, 3);
      const scene = stage([1, 2, 7, 8, 5, 6]);
      expect(samePixels(before, withParticles(scene, kind, 5), [], { areas: whole, clean: scene })).toBe(false);
    });

    it(`${kind}: 粒の下の色が全体に変われば（色調）、変わったとみなす`, () => {
      const before = withParticles(stage([1, 2, 3, 4, 5, 6]), kind, 3);
      const scene = stage([1, 2, 3, 4, 5, 6], [52, 56, 94]);
      expect(samePixels(before, withParticles(scene, kind, 5), [], { areas: whole, clean: scene })).toBe(false);
    });
  }

  it("粒の所の外の違いは、いつもの決め方で見る", () => {
    const area: Area[] = [{ x: 0, y: 0, width: W, height: 800 }];
    const scene = stage([1, 2, 3, 4, 5, 6]);
    // パーティクルを上部の高さ 800px 領域のみに描画するヘルパー（下部のメッセージ領域はパーティクル範囲外）
    const upper = (p: Pixels, seed: number): Pixels => {
      const out = withParticles(p, "snow", seed);
      out.data.set(p.data.subarray(W * 800 * 3), W * 800 * 3);
      return out;
    };
    const before = upper(scene, 3);
    expect(samePixels(before, upper(scene, 5), [], { areas: area, clean: scene })).toBe(true);
    const changed = stage([1, 2, 3, 4, 5, 9]);
    expect(samePixels(before, upper(changed, 5), [], { areas: area, clean: changed })).toBe(false);
  });
});
