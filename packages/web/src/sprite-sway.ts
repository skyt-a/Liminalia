import { estimateFace, estimateHead, type CastVariant } from "@liminalia/lang";
import { createFace, hasFace, type SpritePart, type SpritePartContext } from "./sprite-face.ts";

/**
 * 1 枚の立ち絵静止画に呼吸や揺れアニメーションを付与するパーツ（差分の `model.type` が `"sway"`）。
 * 呼吸による肩・胸の上下動、首を軸にした頭部の緩やかな傾き、髪先の揺れ、足元を支点とした体全体の微細な揺れを合成し、
 * 口パク・まばたきの重ね画像（`lip` / `blink`）も同じメッシュ変形を適用して描画する。
 *
 * ピクセルごとの変位量を部位別ウェイトの総和で求め、逆写像近似でサンプリング座標をずらして描画する。
 * 頭部領域は肌色クラスタから自動推定し（`face-fit.ts` の `estimateFace`、未検出時は `head-fit.ts` の `estimateHead`）、
 * 頭部と胴体の境界をなだらかにブレンドすることで推定誤差があっても顔が歪まないようにしている。手動補正する場合は `model.head` に元画像の px 座標を指定する。
 *
 * `model` オプション:
 * - `strength`: 揺れ全体の振幅倍率（デフォルト `1`、`0.5` で半分）
 * - `hair`: 髪の揺れの振幅倍率（デフォルト `1`）
 * - `head`: `{ chinX, chinY, top, width }`（画像左上基準の px。省略時は自動推定）
 */
export function createSway(ctx: SpritePartContext): SpritePart {
  const gl = sharedGl();
  const canvas = document.createElement("canvas");
  const out = canvas.getContext("2d");
  if (!gl || !out) {
    // WebGL が利用できない環境では通常の静止画立ち絵（口パク・まばたきのみ）にフォールバックする
    console.warn(`立ち絵を揺らせません（WebGL が使えません）。静止画で表示します: ${ctx.who}`);
    return hasFace(ctx.variant) ? createFace(ctx) : { update() {}, dispose() {} };
  }
  const sg: Shared = gl;
  canvas.className = "sprite-sway";
  // 揺れでフレーム外にはみ出した部分がクリップされないよう、コンテナより一回り広いキャンバスを確保する
  Object.assign(canvas.style, { position: "absolute", left: `${-PAD_X * 100}%`, top: `${-PAD_Y * 100}%`, width: `${(1 + 2 * PAD_X) * 100}%`, height: `${(1 + 2 * PAD_Y) * 100}%`, pointerEvents: "none" });
  ctx.el.append(canvas);

  // 口パクとまばたきのフレーム制御は非表示コンテナ内の `createFace` に委譲し、表示中のオーバーレイ画像 URL のみを参照する
  const holder = document.createElement("div");
  holder.style.display = "none";
  const face = createFace({ ...ctx, el: holder });
  const overlays = () => [...holder.querySelectorAll("img")].filter((img) => img.style.visibility === "visible").map((img) => img.src);

  /** この立ち絵インスタンスが参照カウントを保持しているテクスチャ URL 集合（全参照解放時に GPU メモリから破棄される）。 */
  const held = new Set<string>();
  const hold = (url: string) => {
    if (!held.has(url)) {
      held.add(url);
      acquire(url);
    }
    return sg.textures.get(url)!;
  };

  let variant: CastVariant = ctx.variant;
  let baseUrl = "";
  let options = readOptions(variant);
  /** 頭部領域の正規化座標（画像幅・高さを `1` とした比率）。 */
  let head = { chinX: 0.5, chinY: 0.22, top: 0.04, width: 0.3 };
  let aspect = 1.5;
  let measured = "";

  function measure(image: HTMLImageElement): void {
    measured = image.src;
    aspect = image.naturalHeight / image.naturalWidth;
    const given = options.head;
    if (given) {
      head = { chinX: given.chinX / image.naturalWidth, chinY: given.chinY / image.naturalHeight, top: given.top / image.naturalHeight, width: given.width / image.naturalWidth };
      return;
    }
    const mark = headOf(image);
    if (mark) head = mark;
  }

  function update(next: CastVariant): void {
    variant = next;
    options = readOptions(next);
    const url = ctx.asset("characters", next.image);
    if (baseUrl && baseUrl !== url && !overlays().includes(baseUrl)) {
      held.delete(baseUrl);
      release(baseUrl);
    }
    baseUrl = url;
    hold(baseUrl);
    measured = "";
    face.update(next);
  }
  update(ctx.variant);

  // キャラクターごとに揺れの初期位相をずらし、複数人並んだ際に動きが揃わないようにする
  const phase = Math.random() * 100;
  const motion = { roll: 0, rollV: 0, rollGoal: 0, yaw: 0, yawV: 0, yawGoal: 0, next: 0, last: 0 };

  function draw(now: number): void {
    const base = sg.textures.get(baseUrl);
    if (!base?.ready) return;
    if (measured !== base.image.src) measure(base.image);
    // コンテナの表示サイズに応じて描画解像度を決定する
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    // 最大テクスチャサイズを超える場合は縦横を同一倍率で縮小し、アスペクト比を維持する
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const fit = Math.min(1, MAX_SIZE / (rect.width * dpr), MAX_SIZE / (rect.height * dpr));
    const w = Math.max(1, Math.round(rect.width * dpr * fit));
    const h = Math.max(1, Math.round(rect.height * dpr * fit));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const dt = motion.last ? Math.min(0.05, (now - motion.last) / 1000) : 0;
    motion.last = now;
    const t = now / 1000 + phase;

    // 数秒ごとに頭部の目標角度（傾き・向き）を更新し、バネ減衰で滑らかに追従させる
    if (now > motion.next) {
      motion.rollGoal = (Math.random() - 0.5) * 0.09;
      motion.yawGoal = (Math.random() - 0.5) * 1.2;
      motion.next = now + 1800 + Math.random() * 3200;
    }
    const k = 6;
    const damp = 2 * Math.sqrt(k);
    motion.rollV += (k * (motion.rollGoal - motion.roll) - damp * motion.rollV) * dt;
    motion.yawV += (k * (motion.yawGoal - motion.yaw) - damp * motion.yawV) * dt;
    motion.roll += motion.rollV * dt;
    motion.yaw += motion.yawV * dt;

    const layers = [baseUrl, ...overlays()].map(hold).filter((x) => x.ready);
    render(sg, w, h, layers, {
      aspect,
      head,
      time: t,
      strength: options.strength,
      hair: options.hair,
      roll: motion.roll + Math.sin(t * 0.37) * 0.015,
      yaw: motion.yaw,
    });
    // 共有 WebGL キャンバスの左下領域に描画した結果を、この立ち絵の 2D キャンバスへ転送する
    out!.clearRect(0, 0, w, h);
    out!.drawImage(sg.canvas, 0, sg.canvas.height - h, w, h, 0, 0, w, h);
  }

  return {
    coversImage: true,
    update,
    tick(now, mouth) {
      face.tick?.(now, mouth);
      draw(now);
    },
    dispose() {
      face.dispose();
      for (const url of held) release(url);
      held.clear();
      canvas.remove();
    },
  };
}

/** 描画解像度の最大辺長（px）。 */
const MAX_SIZE = 2048;

type Texture = { tex: WebGLTexture | null; image: HTMLImageElement; ready: boolean; users: number };
type Shared = {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: NonNullable<ReturnType<typeof build>>;
  textures: Map<string, Texture>;
};

/**
 * すべての `sway` 立ち絵で共有する単一の WebGL コンテキスト。
 * ブラウザが同時保持できる WebGL コンテキスト数には上限（Chrome で 16 個）があり、立ち絵ごとに生成するとキャラクター増加時に古いコンテキストが破棄されるため、
 * 共有オフスクリーン WebGL で描画してから各立ち絵の 2D キャンバスへコピーする。
 */
let shared: Shared | null | undefined;
function sharedGl(): Shared | null {
  if (shared !== undefined) return shared;
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 2;
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
  const program = gl ? build(gl) : null;
  if (!gl || !program) return (shared = null);
  const s: Shared = { canvas, gl, program, textures: new Map() };
  // GPU リセット等で WebGL コンテキストが失われた場合は、復帰時にシェーダを再コンパイルして全テクスチャを再アップロードする
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => {
    const again = build(gl);
    if (!again) return;
    s.program = again;
    for (const t of s.textures.values()) {
      t.tex = null;
      if (t.ready) upload(s, t);
    }
  });
  return (shared = s);
}

function upload(s: Shared, t: Texture): void {
  const gl = s.gl;
  t.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t.tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, t.image);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** テクスチャの参照を取得する（初回取得時は画像をロードして GPU へアップロードする）。 */
function acquire(url: string): void {
  const s = shared!;
  let t = s.textures.get(url);
  if (!t) {
    const image = new Image();
    const entry: Texture = { tex: null, image, ready: false, users: 0 };
    image.onload = () => {
      if (!s.textures.has(url)) return;
      upload(s, entry);
      entry.ready = true;
    };
    image.src = url;
    s.textures.set(url, entry);
    t = entry;
  }
  t.users++;
}

/** テクスチャの参照を解放する（参照数が 0 になった時点で GPU テクスチャを破棄する）。 */
function release(url: string): void {
  const s = shared;
  const t = s?.textures.get(url);
  if (!s || !t) return;
  if (--t.users > 0) return;
  if (t.tex) s.gl.deleteTexture(t.tex);
  s.textures.delete(url);
}

/** 縮小画像の肌色領域およびシルエットから頭部座標を推定する（同一画像 URL につき 1 回のみ計算してキャッシュ）。 */
const heads = new Map<string, { chinX: number; chinY: number; top: number; width: number } | null>();
function headOf(image: HTMLImageElement): { chinX: number; chinY: number; top: number; width: number } | null {
  if (heads.has(image.src)) return heads.get(image.src)!;
  let found: { chinX: number; chinY: number; top: number; width: number } | null = null;
  try {
    const scale = Math.min(1, 320 / image.naturalWidth);
    const w = Math.max(1, Math.round(image.naturalWidth * scale));
    const h = Math.max(1, Math.round(image.naturalHeight * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(image, 0, 0, w, h);
    const data = g.getImageData(0, 0, w, h).data;
    // 顔の肌色領域から推定し、検出できない画像（仮面や非肌色キャラクター等）ではシルエット幅ベースの推定にフォールバックする
    const mark = estimateFace(data, w, h) ?? estimateHead(data, w, h);
    if (mark) found = { chinX: mark.chinX / w, chinY: mark.chinY / h, top: mark.top / h, width: mark.width / w };
  } catch {
    // クロスオリジン制約等でピクセル読み取りに失敗した場合はデフォルトの頭部比率を維持する
  }
  heads.set(image.src, found);
  return found;
}

type Pose = { aspect: number; head: { chinX: number; chinY: number; top: number; width: number }; time: number; strength: number; hair: number; roll: number; yaw: number };

/** 共有 WebGL キャンバスの左下 `w × h` 領域に変形後の立ち絵とオーバーレイを描画する。 */
function render(s: Shared, w: number, h: number, layers: Texture[], pose: Pose): void {
  const gl = s.gl;
  if (gl.isContextLost() || layers.length === 0) return;
  // 共有キャンバスはこれまでに描画した最大サイズに合わせて拡張のみ行う（毎フレームのリサイズ再確保を避ける）
  if (s.canvas.width < w || s.canvas.height < h) {
    s.canvas.width = Math.max(s.canvas.width, w);
    s.canvas.height = Math.max(s.canvas.height, h);
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const { program, uniforms: u } = s.program;
  gl.useProgram(program);
  for (let i = 0; i < 3; i++) {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, (layers[i] ?? layers[0]!).tex);
    gl.uniform1i(u[`uTex${i}`]!, i);
  }
  gl.uniform1f(u.uLayers!, layers.length);
  gl.uniform2f(u.uPad!, PAD_X, PAD_Y);
  gl.uniform1f(u.uAspect!, pose.aspect);
  gl.uniform4f(u.uHead!, pose.head.chinX, pose.head.chinY, pose.head.top, pose.head.width);
  gl.uniform1f(u.uTime!, pose.time);
  gl.uniform1f(u.uStrength!, pose.strength);
  gl.uniform1f(u.uHair!, pose.hair);
  gl.uniform1f(u.uRoll!, pose.roll);
  gl.uniform1f(u.uYaw!, pose.yaw);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
}

/** はみ出し防止用に確保するキャンバス外周余白（コンテナ幅・高さに対する比率）。 */
const PAD_X = 0.06;
const PAD_Y = 0.03;

function readOptions(variant: CastVariant): { strength: number; hair: number; head?: { chinX: number; chinY: number; top: number; width: number } } {
  const m = variant.model ?? { type: "sway" };
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const h = m.head as Record<string, unknown> | undefined;
  const head = h && ["chinX", "chinY", "top", "width"].every((k) => typeof h[k] === "number") ? (h as { chinX: number; chinY: number; top: number; width: number }) : undefined;
  return head ? { strength: num(m.strength, 1), hair: num(m.hair, 1), head } : { strength: num(m.strength, 1), hair: num(m.hair, 1) };
}

const VERTEX = `attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT = `precision mediump float;
uniform sampler2D uTex0, uTex1, uTex2;
uniform float uLayers, uAspect, uTime, uStrength, uHair, uRoll, uYaw;
uniform vec2 uPad;
uniform vec4 uHead;
varying vec2 v_uv;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

// 絵の点 r（0〜1、y は下向き）がどれだけ動くか。
vec2 pose(vec2 r) {
  vec2 k = vec2(1.0, uAspect);
  float chinX = uHead.x;
  float chinY = uHead.y;
  float top = uHead.z;
  float hw = uHead.w;
  float hh = max(0.02, chinY - top);
  float dx = abs(r.x - chinX);
  vec2 off = vec2(0.0);

  // 頭: 首（顎の少し下）を軸に傾く。頭から下がる長い髪も、裾へ行くほど弱くついてくる
  float neckY = chinY + hh * 0.18;
  // 境目は広くなだらかにする。顎の推定が口や鼻の高さに外れても、顔の上下で回り方がほとんど変わらない
  float head = smoothstep(neckY + hh * 0.5, neckY - hh * 0.4, r.y) * smoothstep(hw * 1.6, hw * 0.6, dx);
  float hang = smoothstep(hw * 0.3, hw * 0.55, dx) * smoothstep(1.0, chinY, r.y) * step(chinY - hh * 0.2, r.y);
  float follow = max(head, hang * 0.5);
  vec2 a = r * k;
  vec2 pivot = vec2(chinX, neckY) * k;
  vec2 d = a - pivot;
  float c = cos(uRoll);
  float s = sin(uRoll);
  off += (pivot + vec2(c * d.x - s * d.y, s * d.x + c * d.y) - a) * follow;
  // 向きは、頭全体を少しずらすだけ（顔の中だけを動かすと、推定が外れたときに目鼻がずれる）
  off.x += uYaw * 0.006 * head * k.x;

  // 呼吸: 肩と胸が上下する（頭も少し持ち上がる）
  float breath = sin(uTime * 1.15) * 0.5 + 0.5;
  float chest = smoothstep(chinY, chinY + hh * 0.5, r.y) * smoothstep(chinY + hh * 3.2, chinY + hh * 1.4, r.y);
  off.y -= breath * 0.006 * (chest + head * 0.7) * k.y;
  off.x += (r.x - chinX) * breath * 0.009 * chest;

  // 足元から、体全体がわずかに揺れる
  off.x += sin(uTime * 0.29) * 0.008 * (1.0 - r.y);

  // 長い髪の毛先が、裾へ向かって流れる揺れ
  float tips = smoothstep(hw * 0.45, hw * 0.75, dx) * smoothstep(chinY, 1.0, r.y);
  off.x += (sin(r.y * 9.0 - uTime * 1.3 + sign(r.x - chinX) * 1.3) * 0.5 + noise(vec2(r.y * 6.0 - uTime * 0.5, r.x * 3.0)) - 0.5) * 0.0105 * uHair * tips;

  return off / k * uStrength;
}

vec4 layer(sampler2D tex, vec2 q) {
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return vec4(0.0);
  // 画像は上の行から読み込んである（上下を返していない）ので、y は下向きのまま引ける
  return texture2D(tex, q);
}

void main() {
  // キャンバスは枠より一回り大きい。枠の中の位置（y は下向き）に直す
  vec2 r = vec2(v_uv.x, 1.0 - v_uv.y) * (1.0 + 2.0 * uPad) - uPad;
  vec2 q = r - pose(r);
  vec4 c = layer(uTex0, q);
  // 重ね画像（まばたき、口）は同じ大きさなので、同じ位置で上に重ねる
  if (uLayers > 1.5) {
    vec4 o = layer(uTex1, q);
    c = o + c * (1.0 - o.a);
  }
  if (uLayers > 2.5) {
    vec4 o = layer(uTex2, q);
    c = o + c * (1.0 - o.a);
  }
  gl_FragColor = c;
}`;

function build(gl: WebGLRenderingContext): { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> } | null {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn(gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  };
  const vs = shader(gl.VERTEX_SHADER, VERTEX);
  const fs = shader(gl.FRAGMENT_SHADER, FRAGMENT);
  if (!vs || !fs) return null;
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const names = ["uTex0", "uTex1", "uTex2", "uLayers", "uPad", "uAspect", "uHead", "uTime", "uStrength", "uHair", "uRoll", "uYaw"];
  return { program, uniforms: Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(program, n)])) };
}

/** 組み込みの立ち絵パーツファクトリ（差分の `model.type` に対応。同名でプラグイン登録された場合はプラグイン側を優先）。 */
export const BUILTIN_SPRITE_PARTS = { sway: createSway } as const;
