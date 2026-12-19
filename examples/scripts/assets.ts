/**
 * サンプルプロジェクト（examples/lighthouse と examples/lighthouse-en）用のアセットを生成するスクリプト。
 * 外部ツールや AI を使わず、このスクリプト単体で画像（PNG）の描画と音声（WAV）の合成を行う。
 * 固定シードの擬似乱数を使うため、毎回同一のバイナリが出力される。
 * プロジェクトフォルダ単体でコピーしても動作するよう、両プロジェクトの assets/ に同じアセットを書き出す。
 *
 *   npx tsx examples/scripts/assets.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const OUTS = ["lighthouse", "lighthouse-en"].map((name) => resolve(import.meta.dirname, "..", name, "assets"));

// ---- 乱数 ----

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- PNG ----

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** スキャンラインごとに PNG の 5 種類のフィルタを試し、差分の絶対値和が最小になるフィルタを採用する。 */
function encodePng(img: Canvas, alpha: boolean): Buffer {
  const bpp = alpha ? 4 : 3;
  const stride = img.width * bpp;
  const raw = Buffer.alloc(stride * img.height);
  for (let i = 0; i < img.width * img.height; i++) {
    for (let c = 0; c < bpp; c++) raw[i * bpp + c] = Math.round(Math.max(0, Math.min(1, img.data[i * 4 + c]!)) * 255);
  }
  const out = Buffer.alloc((stride + 1) * img.height);
  const line = Buffer.alloc(stride);
  for (let y = 0; y < img.height; y++) {
    const cur = raw.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? raw.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    let best = -1;
    let bestScore = Infinity;
    let bestLine = Buffer.alloc(stride);
    for (let f = 0; f < 5; f++) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? cur[x - bpp]! : 0;
        const b = prev[x]!;
        const c = x >= bpp ? prev[x - bpp]! : 0;
        let pred = 0;
        if (f === 1) pred = a;
        else if (f === 2) pred = b;
        else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const v = (cur[x]! - pred) & 0xff;
        line[x] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        best = f;
        bestLine = Buffer.from(line);
      }
    }
    out[y * (stride + 1)] = best;
    bestLine.copy(out, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(out, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- 描画（符号付き距離関数 SDF で図形を定義し、1px 幅のアンチエイリアスで塗る） ----

type Rgb = [number, number, number];
type Sdf = (x: number, y: number) => number;

const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** カラーストップ（0〜1 の位置と色の組）間を線形補間するグラデーション関数を返す。 */
function gradient(stops: [number, string][]): (t: number) => Rgb {
  const s = stops.map(([p, c]) => [p, hex(c)] as const);
  return (t) => {
    if (t <= s[0]![0]) return s[0]![1];
    for (let i = 1; i < s.length; i++) {
      const [p1, c1] = s[i]!;
      const [p0, c0] = s[i - 1]!;
      if (t <= p1) return mix(c0, c1, (t - p0) / (p1 - p0));
    }
    return s[s.length - 1]![1];
  };
}

class Canvas {
  readonly data: Float32Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Float32Array(width * height * 4);
  }

  /** 全ピクセルを指定した関数で不透明（alpha=255）に塗りつぶす。 */
  paint(fn: (x: number, y: number) => Rgb): void {
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const [r, g, b] = fn(x + 0.5, y + 0.5);
        const i = (y * this.width + x) * 4;
        this.data.set([r, g, b, 1], i);
      }
    }
  }

  /** SDF で定義した図形の内側を塗る。color には単色または座標ごとの色関数を指定でき、box で走査範囲を限定する。 */
  fill(sdf: Sdf, color: Rgb | ((x: number, y: number) => Rgb), opacity = 1, box: [number, number, number, number] = [0, 0, this.width, this.height], soft = 1): void {
    const [x0, y0, x1, y1] = box.map(Math.round) as [number, number, number, number];
    for (let y = Math.max(0, y0); y < Math.min(this.height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(this.width, x1); x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const a = clamp01(0.5 - sdf(px, py) / soft) * opacity;
        if (a <= 0) continue;
        const c = typeof color === "function" ? color(px, py) : color;
        const i = (y * this.width + x) * 4;
        const da = this.data[i + 3]!;
        const oa = a + da * (1 - a);
        for (let k = 0; k < 3; k++) this.data[i + k] = (c[k]! * a + this.data[i + k]! * da * (1 - a)) / oa;
        this.data[i + 3] = oa;
      }
    }
  }
}

const circle = (cx: number, cy: number, r: number): Sdf => (x, y) => Math.hypot(x - cx, y - cy) - r;
const ellipse = (cx: number, cy: number, rx: number, ry: number): Sdf => (x, y) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry);
const capsule = (ax: number, ay: number, bx: number, by: number, r: number): Sdf => (x, y) => {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t) - r;
};
const union = (...s: Sdf[]): Sdf => (x, y) => Math.min(...s.map((f) => f(x, y)));
const subtract = (a: Sdf, b: Sdf): Sdf => (x, y) => Math.max(a(x, y), -b(x, y));
const intersect = (a: Sdf, b: Sdf): Sdf => (x, y) => Math.max(a(x, y), b(x, y));

/** 頂点列から多角形の SDF を生成する。 */
function polygon(points: [number, number][]): Sdf {
  return (x, y) => {
    let d = Infinity;
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[j]!;
      const [bx, by] = points[i]!;
      const ex = bx - ax;
      const ey = by - ay;
      const t = clamp01(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey));
      d = Math.min(d, Math.hypot(x - ax - ex * t, y - ay - ey * t));
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? -d : d;
  };
}

/** 円弧のストローク SDF を返す（中心座標、半径、開始/終了角度［度、0=右・90=下］、線幅）。 */
function arc(cx: number, cy: number, r: number, from: number, to: number, width: number): Sdf {
  const parts: Sdf[] = [];
  const n = 12;
  for (let i = 0; i < n; i++) {
    const a0 = ((from + ((to - from) * i) / n) * Math.PI) / 180;
    const a1 = ((from + ((to - from) * (i + 1)) / n) * Math.PI) / 180;
    parts.push(capsule(cx + r * Math.cos(a0), cy + r * Math.sin(a0), cx + r * Math.cos(a1), cy + r * Math.sin(a1), width / 2));
  }
  return union(...parts);
}

/** 稜線関数 ridge(x) より下側の領域を表す SDF。 */
const below = (ridge: (x: number) => number): Sdf => (x, y) => ridge(x) - y;


// ---- 背景（岬の灯台と海。夕方、夜、朝） ----

const W = 1280;
const H = 720;
/** 水平線の Y 座標（px）。 */
const HORIZON = 430;

interface Scene {
  sky: (t: number) => Rgb;
  sea: (t: number) => Rgb;
  /** 海面に映る太陽や月の反射光の色。 */
  glint: Rgb | null;
  cliff: (t: number) => Rgb;
  tower: Rgb;
  stripe: Rgb;
  /** 灯台の灯りを点灯させるか（夜間シーン用）。 */
  lit: boolean;
  stars: number;
  sun?: { x: number; y: number; r: number; color: Rgb; glow: number };
  moon?: boolean;
}

/** 右側の岬の稜線（X 座標に対する Y 座標）。灯台の土台部分は平坦にする。 */
const cliffRidge = (x: number) => (x < 780 ? 900 : x < 950 ? 900 - ((x - 780) * 410) / 170 : 490 + 8 * Math.sin((x - 950) / 40) * Math.min(1, (x - 950) / 120));

function background(s: Scene): Canvas {
  const c = new Canvas(W, H);
  c.paint((x, y) => {
    if (y < HORIZON) {
      let col = s.sky(y / HORIZON);
      if (s.sun) {
        const d = Math.hypot(x - s.sun.x, y - s.sun.y);
        col = mix(col, s.sun.color, clamp01(1 - d / s.sun.glow) ** 2 * 0.55);
      }
      return col;
    }
    let col = s.sea((y - HORIZON) / (H - HORIZON));
    // 海面の波筋（横方向のハイライト）
    const band = Math.sin(y * 0.9 + Math.sin(x / 41) * 2) * Math.sin(x / 13 + y / 7);
    col = mix(col, mix(col, hex("#ffffff"), 0.25), clamp01(band - 0.7) * 1.5);
    if (s.glint && s.sun) {
      const spread = 30 + (y - HORIZON) * 0.6;
      col = mix(col, s.glint, clamp01(1 - Math.abs(x - s.sun.x) / spread) ** 2 * 0.45 * clamp01(band + 0.6));
    }
    return col;
  });
  const r = rng(7);
  for (let i = 0; i < s.stars; i++) {
    const x = r() * W;
    const y = r() * (HORIZON - 40);
    const size = r() < 0.08 ? 1.6 : 0.7 + r() * 0.5;
    const b = 0.35 + r() * 0.65;
    c.fill(circle(x, y, size), hex("#fff8e8"), b, [x - 4, y - 4, x + 4, y + 4]);
  }
  if (s.moon) {
    c.fill(circle(260, 130, 70), hex("#fff4d6"), 0.08, [160, 30, 360, 230], 60);
    c.fill(subtract(circle(260, 130, 34), circle(276, 118, 30)), hex("#fbf1d2"), 1, [210, 80, 310, 180]);
  }
  if (s.sun) c.fill(circle(s.sun.x, s.sun.y, s.sun.r), mix(s.sun.color, hex("#ffffff"), 0.4), 1, [s.sun.x - s.sun.r - 2, s.sun.y - s.sun.r - 2, s.sun.x + s.sun.r + 2, s.sun.y + s.sun.r + 2]);
  // 夜間の灯台の光線（灯室から左方の海上へ伸びるビーム）
  if (s.lit) {
    const beam = polygon([[1010, 214], [-200, 80], [-200, 370], [1010, 232]]);
    c.fill(beam, hex("#ffe7a8"), 0.14, [0, 40, 1020, 420], 40);
    c.fill(circle(1010, 222, 70), hex("#ffe7a8"), 0.25, [880, 90, 1140, 350], 60);
  }
  // 灯台の塔（台形の塔、横縞、灯室、屋根。根元は後から描画する岬で隠す）
  const tower = polygon([[970, 510], [1050, 510], [1036, 250], [984, 250]]);
  c.fill(tower, s.tower, 1, [960, 240, 1060, 510]);
  for (const y of [300, 380, 460]) c.fill(intersect(tower, (_x, py) => Math.abs(py - y) - 14), s.stripe, 1, [960, y - 20, 1060, y + 20]);
  c.fill(polygon([[976, 252], [1044, 252], [1044, 244], [976, 244]]), s.stripe, 1, [970, 240, 1050, 256]);
  c.fill(polygon([[990, 244], [1030, 244], [1030, 204], [990, 204]]), s.lit ? hex("#ffe7a8") : mix(s.tower, hex("#000000"), 0.35), 1, [985, 200, 1035, 248]);
  c.fill(polygon([[982, 206], [1038, 206], [1010, 178]]), s.stripe, 1, [978, 174, 1042, 210]);
  c.fill(capsule(1010, 178, 1010, 166, 2.5), s.stripe, 1, [1000, 160, 1020, 182]);
  // 岬（灯台の根元に重ねて描画する）
  c.fill(below(cliffRidge), (_x, y) => s.cliff((y - 470) / 250), 1, [760, 460, W, H]);
  return c;
}

const SCENES: Record<string, Scene> = {
  "cape_dusk.png": {
    sky: gradient([[0, "#2b3a67"], [0.45, "#7a5d8c"], [0.78, "#e09b7b"], [1, "#f6c98f"]]),
    sea: gradient([[0, "#6b5a7c"], [1, "#2a2440"]]),
    glint: hex("#ffd9a0"),
    cliff: gradient([[0, "#3a2f48"], [1, "#1c1726"]]),
    tower: hex("#e8dfe6"),
    stripe: hex("#a8475a"),
    lit: false,
    stars: 20,
    sun: { x: 330, y: 418, r: 30, color: hex("#ffd9a0"), glow: 380 },
  },
  "cape_night.png": {
    sky: gradient([[0, "#060a1c"], [0.6, "#122046"], [1, "#24345e"]]),
    sea: gradient([[0, "#16244a"], [1, "#05070f"]]),
    glint: null,
    cliff: gradient([[0, "#0d1224"], [1, "#05070f"]]),
    tower: hex("#7d849c"),
    stripe: hex("#4a2d3c"),
    lit: true,
    stars: 380,
    moon: true,
  },
  "cape_morning.png": {
    sky: gradient([[0, "#8fb6e0"], [0.6, "#cfe0ee"], [1, "#fbe3c8"]]),
    sea: gradient([[0, "#7ea6c4"], [1, "#3e6680"]]),
    glint: hex("#fff1d0"),
    cliff: gradient([[0, "#5f7f74"], [1, "#3e5a52"]]),
    tower: hex("#f6f2ee"),
    stripe: hex("#c25a63"),
    lit: false,
    stars: 0,
    sun: { x: 180, y: 410, r: 28, color: hex("#fff1d0"), glow: 420 },
  },
};

// ---- 立ち絵（抽象的なシルエット。表情差分は目元と口元のみで表現する） ----

const SW = 440;
const SH = 680;

interface Figure {
  body: Rgb;
  accent: Rgb;
  face: Rgb;
  hair: Rgb;
  ink: Rgb;
  /** 頭部中心の Y 座標（身長差の表現に使用）。 */
  headY: number;
  hair_shape: (cx: number, cy: number) => Sdf;
  accent_shape: (cx: number, cy: number) => Sdf;
}

const FIGURES: Record<string, Figure> = {
  // ユイカ: 後ろでまとめた髪と、肩掛けの鞄の紐
  yuika: {
    body: hex("#5d7fb0"),
    accent: hex("#e9d9b8"),
    face: hex("#f4dccb"),
    hair: hex("#3b2a2a"),
    ink: hex("#241818"),
    headY: 196,
    hair_shape: (cx, cy) => union(subtract(circle(cx, cy - 8, 102), polygon([[cx - 80, cy - 26], [cx - 20, cy - 12], [cx + 40, cy - 22], [cx + 80, cy - 34], [cx + 82, cy + 140], [cx - 82, cy + 140]])), circle(cx + 84, cy - 30, 30)),
    accent_shape: (cx, cy) => capsule(cx - 100, cy + 150, cx + 90, SH - 40, 10),
  },
  // ハル: 短い髪と、厚手の上着の襟
  haru: {
    body: hex("#4f5d4a"),
    accent: hex("#c9b48a"),
    face: hex("#e6cdb4"),
    hair: hex("#4a4a52"),
    ink: hex("#16181c"),
    headY: 172,
    hair_shape: (cx, cy) => union(intersect(circle(cx, cy - 6, 98), (_x, y) => y - (cy - 26)), ellipse(cx - 20, cy - 70, 70, 30)),
    accent_shape: (cx, cy) => union(polygon([[cx - 60, cy + 126], [cx, cy + 190], [cx - 92, cy + 170]]), polygon([[cx + 60, cy + 126], [cx, cy + 190], [cx + 92, cy + 170]])),
  },
};

type Expression = "normal" | "smile" | "surprised";

function sprite(f: Figure, expression: Expression): Canvas {
  const c = new Canvas(SW, SH);
  const cx = SW / 2;
  const cy = f.headY;
  const shade = (base: Rgb) => (_x: number, y: number) => mix(base, mix(base, hex("#000000"), 0.35), clamp01((y - cy - 120) / 420));
  c.fill(capsule(cx, cy + 70, cx, cy + 130, 28), mix(f.face, hex("#000000"), 0.12));
  const torso = polygon([[cx - 50, cy + 132], [cx + 50, cy + 132], [cx + 118, cy + 160], [cx + 146, cy + 210], [cx + 162, SH + 20], [cx - 162, SH + 20], [cx - 146, cy + 210], [cx - 118, cy + 160]]);
  c.fill((x, y) => torso(x, y) - 14, shade(f.body));
  c.fill(f.accent_shape(cx, cy), f.accent);
  c.fill(ellipse(cx, cy, 86, 96), f.face);
  c.fill(f.hair_shape(cx, cy), f.hair);
  const ex = 34;
  const ey = cy + 14;
  if (expression === "normal") {
    for (const s of [-1, 1]) c.fill(ellipse(cx + s * ex, ey, 6.5, 10), f.ink);
    c.fill(arc(cx, cy + 34, 24, 65, 115, 4), f.ink);
  } else if (expression === "smile") {
    for (const s of [-1, 1]) c.fill(arc(cx + s * ex, ey + 6, 11, 200, 340, 4.5), f.ink);
    c.fill(arc(cx, cy + 36, 22, 30, 150, 4.5), f.ink);
    for (const s of [-1, 1]) c.fill(ellipse(cx + s * 54, cy + 40, 16, 9), hex("#ec8f86"), 0.35, [0, 0, SW, SH], 4);
  } else {
    for (const s of [-1, 1]) {
      c.fill(circle(cx + s * ex, ey, 11), f.ink);
      c.fill(circle(cx + s * ex + 3, ey - 4, 3), hex("#ffffff"), 0.9);
    }
    c.fill(ellipse(cx, cy + 62, 8, 10), f.ink);
  }
  return c;
}

// ---- WAV ----

const RATE = 22050;

function encodeWav(samples: Float32Array, level = 0.7): Buffer {
  const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  const gain = level / peak;
  const body = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) body.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]! * gain)) * 32767), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + body.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(body.length, 40);
  return Buffer.concat([head, body]);
}

/** 波音のループ BGM（8 秒周期）。ローパスを通したノイズに波のうねりのエンベロープを掛け、継ぎ目が出ないよう先頭と末尾をクロスフェードさせる。 */
function waves(): Float32Array {
  const seconds = 8;
  const n = RATE * seconds;
  const overlap = RATE;
  const r = rng(31);
  const raw = new Float32Array(n + overlap);
  let low = 0;
  let lower = 0;
  for (let i = 0; i < raw.length; i++) {
    const t = i / RATE;
    low += 0.08 * (r() * 2 - 1 - low);
    lower += 0.02 * (low - lower);
    const swell = 0.35 + 0.65 * Math.sin((Math.PI * t) / 4) ** 2;
    raw[i] = (low * 0.6 + lower * 1.6) * swell;
  }
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i < overlap) {
      const k = i / overlap;
      buf[i] = raw[i]! * k + raw[n + i]! * (1 - k);
    } else buf[i] = raw[i]!;
  }
  return buf;
}

/** 灯台の鐘の SE。低めの基音に非整数次倍音を重ねて金属的な響きを合成する。 */
function bell(): Float32Array {
  const buf = new Float32Array(Math.floor(RATE * 2.4));
  const f = 440 * 2 ** ((67 - 69) / 12);
  for (let i = 0; i < buf.length; i++) {
    const t = i / RATE;
    const attack = Math.min(1, t / 0.003);
    const tail = Math.min(1, (buf.length - 1 - i) / (RATE * 0.05));
    buf[i] = attack * tail * (Math.exp(-t * 1.6) * Math.sin(2 * Math.PI * f * t) + 0.5 * Math.exp(-t * 2.6) * Math.sin(2 * Math.PI * f * 2.4 * t) + 0.3 * Math.exp(-t * 5) * Math.sin(2 * Math.PI * f * 4.1 * t));
  }
  return buf;
}

// ---- ファイル出力 ----

function write(rel: string, data: Buffer): void {
  for (const out of OUTS) {
    const file = join(out, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  console.log(`${rel}  ${(data.length / 1024).toFixed(1)} KB`);
}

for (const [name, scene] of Object.entries(SCENES)) write(`backgrounds/${name}`, encodePng(background(scene), false));
for (const [who, figure] of Object.entries(FIGURES)) {
  for (const e of ["normal", "smile", "surprised"] as const) write(`characters/${who}/${e}.png`, encodePng(sprite(figure, e), true));
}
write("bgm/waves.wav", encodeWav(waves(), 0.5));
write("sound/bell.wav", encodeWav(bell()));
