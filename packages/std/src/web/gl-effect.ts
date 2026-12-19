import { backingScale } from "./pixels.ts";

/**
 * WebGL シェーダーによる画面エフェクト（radial-blur / zoom-blur / mosaic / ripple およびカスタムシェーダー）。
 * 対象コンテナ（画面全体ならカメラ、個別指定なら対象レイヤー）内の描画要素（<img> / <canvas> / <video> / 背景塗りつぶし）を1枚のオフスクリーン 2D キャンバスに転写し、
 * フラグメントシェーダーを適用した結果を最前面の WebGL キャンバスに描画する（元の要素は転写にのみ使い非表示にする）。
 * マスク指定時（mask）は元要素に範囲外のみ見せるマスクを掛け、WebGL キャンバスを要素の直後に兄弟配置してマスク範囲内のみ重ねる。
 * 転写対象は座標・サイズ・不透明度・CSS フィルタ（左右反転を除く回転等の変形は対象外）。
 * WebKit 等での 2D→WebGL テクスチャ転送負荷を抑えるため、描画対象の構成キー（画像 URL・動画時刻・座標・不透明度・フィルタ等）が前フレームと同一なら再転写を省略し、
 * 動的要素（canvas、アニメーション SVG、未判定 SVG、再生進行中の video）がある場合のみ毎フレーム再転写する（GIF / APNG / アニメーション WebP は HTML 仕様上 drawImage が先頭フレームのみを描画するため静止画扱い）。
 * WebGL 側の再描画も、テクスチャ・強度・サイズが変化したとき、または u_time を参照するシェーダーで時刻が進んだときのみ実行する。
 */

/** フラグメントシェーダー共通ヘッダ（カスタムシェーダーも同じ uniform / varying 名で受け取る）。 */
export const SHADER_HEADER = `precision mediump float;
uniform sampler2D u_texture;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_strength;
uniform vec2 u_center;
varying vec2 v_uv;
`;

const VERTEX = `attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

/** 組み込みエフェクトのフラグメントシェーダー本体（SHADER_HEADER の後に連結する）。u_strength の単位はエフェクト種別ごとに異なる。 */
export const BUILTIN_SHADERS: Record<string, string> = {
  // 放射ブラー（回転）: 中心点まわりに u_strength 度回転させたサンプルを重ね合わせる
  "radial-blur": `void main() {
  float aspect = u_resolution.x / u_resolution.y;
  vec2 d = v_uv - u_center;
  d.x *= aspect;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 24; i++) {
    float a = radians(u_strength) * (float(i) / 23.0 - 0.5);
    vec2 r = vec2(d.x * cos(a) - d.y * sin(a), d.x * sin(a) + d.y * cos(a));
    r.x /= aspect;
    acc += texture2D(u_texture, u_center + r);
  }
  gl_FragColor = acc / 24.0;
}`,
  // ズームブラー: 中心点に向かって u_strength % まで縮小したサンプルを重ね合わせる
  "zoom-blur": `void main() {
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 24; i++) {
    float s = 1.0 - u_strength * 0.01 * float(i) / 23.0;
    acc += texture2D(u_texture, u_center + (v_uv - u_center) * s);
  }
  gl_FragColor = acc / 24.0;
}`,
  // モザイク: u_strength px 四方のセル中心色をサンプリングする
  mosaic: `void main() {
  vec2 cell = vec2(max(u_strength, 1.0)) / u_resolution;
  gl_FragColor = texture2D(u_texture, (floor(v_uv / cell) + 0.5) * cell);
}`,
  // 波紋: 中心から広がる同心円波で最大 u_strength px 外側へ変位させる
  ripple: `void main() {
  float aspect = u_resolution.x / u_resolution.y;
  vec2 d = v_uv - u_center;
  d.x *= aspect;
  float r = length(d);
  float w = sin(r * 48.0 - u_time * 6.0) * (u_strength / u_resolution.y) * smoothstep(1.2, 0.0, r);
  vec2 off = r > 0.0 ? d / r * w : vec2(0.0);
  off.x /= aspect;
  gl_FragColor = texture2D(u_texture, v_uv + off);
}`,
};

/** カスタムシェーダーのソースを整形する（precision 宣言や標準 uniform / varying が省略されていれば先頭に補う）。 */
export function shaderSource(body: string): string {
  const missing = SHADER_HEADER.split("\n").filter((line) => {
    const name = /(\w+);$/.exec(line)?.[1];
    if (line.startsWith("precision")) return !/precision\s+\w+\s+float/.test(body);
    return name !== undefined && !new RegExp(`\\b${name}\\b\\s*;`).test(body.replace(/\/\/.*$/gm, ""));
  });
  return `${missing.join("\n")}\n${body}`;
}

export interface GlPass {
  /** 1フレーム分を描画する（t は経過秒数）。 */
  render(t: number): void;
  /** エフェクト強度（u_strength）を更新する（@effect fade= によるフェード補間用）。 */
  setStrength(strength: number): void;
  dispose(): void;
}

/**
 * root 配下の描画要素にフラグメントシェーダーを適用するレンダーパスを生成する。values はカスタムシェーダー用の追加 float uniform（名前 → 値）。
 * WebGL 非対応環境またはシェーダーのコンパイル失敗時は null を返し、元の表示を維持する。
 */
export function createGlPass(
  root: HTMLElement,
  fragment: string,
  o: { strength: number; center: [number, number]; values?: Record<string, number>; speed: number; mask?: { inside: string; outside: string } },
): GlPass | null {
  const canvas = document.createElement("canvas");
  canvas.className = "lim-gl-effect";
  Object.assign(canvas.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", pointerEvents: "none", visibility: "visible" });
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn(`シェーダーを組めません: ${gl.getShaderInfoLog(s) ?? ""}`);
      return null;
    }
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl.FRAGMENT_SHADER, fragment);
  if (!vs || !fs) return null;
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn(`シェーダーを組めません: ${gl.getProgramInfoLog(program) ?? ""}`);
    return null;
  }
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const [k, v] of [
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ] as const)
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const u = (name: string) => gl.getUniformLocation(program, name);
  const uTime = u("u_time");
  const uResolution = u("u_resolution");
  gl.uniform1i(u("u_texture"), 0);
  const uStrength = u("u_strength");
  gl.uniform1f(uStrength, o.strength);
  // 中心座標は左上基準の % を WebGL の左下基準 UV（0〜1）に変換する
  gl.uniform2f(u("u_center"), o.center[0] / 100, 1 - o.center[1] / 100);
  for (const [name, value] of Object.entries(o.values ?? {})) gl.uniform1f(u(name), value);

  const source = document.createElement("canvas");
  const g = source.getContext("2d");
  if (!g) return null;
  const mask = o.mask;
  if (mask) {
    // マスク範囲指定時: 範囲内はシェーダー出力、範囲外は元画像を表示する（境界はフェードで重ねる）。
    // root 側に「シェーダーが完全に覆う内側領域を隠す」マスクを適用するため、WebGL キャンバスを root の子にすると一緒にマスクされて黒抜けしてしまう。
    // そのためキャンバスは root の直後に兄弟要素として配置し、毎フレーム root の矩形・変形・不透明度・フィルタ・z-index に追従させる（follow）。
    Object.assign(canvas.style, { maskImage: mask.inside, webkitMaskImage: mask.inside, visibility: "" });
    Object.assign(root.style, { maskImage: mask.outside, webkitMaskImage: mask.outside });
    root.after(canvas);
  } else {
    root.append(canvas);
    // 元の描画要素を非表示にする（同一要素に複数パスが重なっている場合はすべて解除されるまで維持する）
    root.dataset.glPasses = String(Number(root.dataset.glPasses ?? 0) + 1);
    root.style.visibility = "hidden";
  }

  let scale = 1;
  let recheck = 0;
  let lastWidth = 0;
  // u_time を本文中で参照しないシェーダー（mosaic など）は時間経過だけでは再描画しない
  const usesTime = /\bu_time\b/.test(fragment.replace(/uniform\s+float\s+u_time\s*;/g, ""));
  /** 直前に転写した描画構成キー（null は未転写）と、直前にシェーダー描画した時刻・サイズ。 */
  let captured: string | null = null;
  let drawnTime = Number.NaN;
  let drawnSize = "";
  /** 強度変更などでシェーダーの再描画が必要かどうか。 */
  let restyled = true;
  return {
    render(t) {
      const width = root.offsetWidth;
      const height = root.offsetHeight;
      if (width === 0 || height === 0) return;
      // バッキング解像度は実表示ピクセル密度に合わせ（高 DPI 環境でのぼやけ防止）、u_resolution には論理ゲーム解像度 px を渡して強度単位を一定に保つ
      if (--recheck <= 0 || width !== lastWidth) {
        recheck = 30;
        lastWidth = width;
        scale = backingScale(root, width);
      }
      if (mask) follow(root, canvas, width, height);
      const bw = Math.round(width * scale);
      const bh = Math.round(height * scale);
      if (source.width !== bw || source.height !== bh) {
        // キャンバスサイズ変更時はバッファがクリアされるため、再転写・再描画フラグを立てる
        source.width = canvas.width = bw;
        source.height = canvas.height = bh;
        captured = null;
      }
      const p = plan(root, canvas, bw, bh);
      const recapture = p.live || p.key !== captured;
      if (recapture) {
        paint(g, p.paints, bw, bh);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        captured = p.key;
      }
      const time = usesTime ? t * o.speed : 0;
      const size = `${bw}x${bh}:${width}x${height}`;
      if (!recapture && !restyled && time === drawnTime && size === drawnSize) return;
      restyled = false;
      drawnTime = time;
      drawnSize = size;
      gl.viewport(0, 0, bw, bh);
      gl.uniform2f(uResolution, width, height);
      gl.uniform1f(uTime, time);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    setStrength(strength) {
      gl.uniform1f(uStrength, strength);
      restyled = true;
    },
    dispose() {
      canvas.remove();
      if (mask) {
        root.style.removeProperty("mask-image");
        root.style.removeProperty("-webkit-mask-image");
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        return;
      }
      const left = Number(root.dataset.glPasses ?? 1) - 1;
      if (left > 0) root.dataset.glPasses = String(left);
      else {
        delete root.dataset.glPasses;
        root.style.visibility = "";
      }
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/**
 * root の直後に配置したマスク用 WebGL キャンバスを、root と同じ位置・見た目に同期させる。
 * 親要素内での座標・サイズ、transform（カメラやレイヤーの移動）、opacity、filter（@filter や被写界深度）、z-index をコピーする。
 */
function follow(root: HTMLElement, canvas: HTMLCanvasElement, width: number, height: number): void {
  const s = getComputedStyle(root);
  Object.assign(canvas.style, {
    left: `${root.offsetLeft}px`,
    top: `${root.offsetTop}px`,
    width: `${width}px`,
    height: `${height}px`,
    transform: s.transform === "none" ? "" : s.transform,
    transformOrigin: s.transformOrigin,
    opacity: s.opacity,
    filter: s.filter === "none" ? "" : s.filter,
    zIndex: s.zIndex === "auto" ? "" : s.zIndex,
  });
}

/** オフスクリーンキャンバスへ転写する1要素分の描画パラメータ（座標、サイズ、不透明度、CSS フィルタ、左右反転、背景塗りの色）。 */
interface Paint {
  el: HTMLElement;
  media: boolean;
  alpha: number;
  filter: string;
  x: number;
  y: number;
  w: number;
  h: number;
  flip: boolean;
  fill: string;
}

/**
 * root 配下から転写対象要素を収集する（自身や他パスの WebGL キャンバスは除外）。
 * key は描画内容（画像 URL、動画の再生時刻、座標、サイズ、不透明度、フィルタ、反転、背景色）が同一なら一致するキャッシュ判定文字列。
 * live は子孫に <canvas> やアニメーション SVG が含まれ、毎フレーム再転写が必要な場合に true になる。
 */
function plan(root: HTMLElement, self: HTMLCanvasElement, width: number, height: number): { paints: Paint[]; key: string; live: boolean } {
  const paints: Paint[] = [];
  const keys: string[] = [];
  let live = false;
  const box = root.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return { paints, key: "", live };
  const sx = width / box.width;
  const sy = height / box.height;
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (el === self || el.classList.contains("lim-gl-effect")) continue;
    const isMedia = el instanceof HTMLImageElement || el instanceof HTMLCanvasElement || el instanceof HTMLVideoElement;
    if (!isMedia && !el.classList.contains("fill")) continue;
    const style = getComputedStyle(el);
    const fill = isMedia ? "" : style.backgroundColor;
    if (el instanceof HTMLImageElement && (!el.complete || el.naturalWidth === 0)) continue;
    const alpha = opacityOf(el, root);
    if (alpha <= 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const p: Paint = { el, media: isMedia, alpha, filter: filterOf(el, root), x: (r.left - box.left) * sx, y: (r.top - box.top) * sy, w: r.width * sx, h: r.height * sy, flip: isMedia && /matrix\(-1/.test(style.transform), fill };
    paints.push(p);
    // ソース識別子（画像は URL、動画は URL・再生時刻・readyState）を組み立てる。canvas とアニメーション SVG は内容変化を検知できないため毎フレーム転写する
    let what = "fill";
    if (el instanceof HTMLImageElement) {
      what = `img ${el.currentSrc || el.src}`;
      if (animatedImage(el.currentSrc || el.src) !== false) live = true;
    } else if (el instanceof HTMLVideoElement) what = `video ${el.currentSrc || el.src} ${el.currentTime} ${el.readyState}`;
    else if (el instanceof HTMLCanvasElement) {
      what = "canvas";
      live = true;
    }
    keys.push(`${what}|${p.x},${p.y},${p.w},${p.h}|${alpha}|${p.filter}|${p.flip ? 1 : 0}|${fill}`);
  }
  return { paints, key: keys.join("\n"), live };
}

/** 画像 URL ごとに drawImage の結果が時間変化するかどうかを保持するキャッシュ（判定中は Promise）。 */
const animated = new Map<string, boolean | Promise<void>>();

/** 拡張子または Data URL から非 SVG ラスタ画像と判別できるパターン（内容検査なしで静止扱いとする）。 */
const RASTER = /^(?:blob:|data:image\/(?!svg)|[^?#]*\.(?:png|apng|jpe?g|gif|webp|avif|bmp)(?:[?#]|$))/i;

/**
 * drawImage の描画結果が時間変化する画像（アニメーション SVG）か判定する。
 * SVG の可能性がある URL は初回のみ内容をフェッチして検査し、判定完了までは undefined を返して毎フレーム転写させる。
 */
function animatedImage(url: string): boolean | undefined {
  const hit = animated.get(url);
  if (typeof hit === "boolean") return hit;
  if (hit) return undefined;
  if (RASTER.test(url)) {
    animated.set(url, false);
    return false;
  }
  animated.set(
    url,
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => void animated.set(url, drawsAnimated(new Uint8Array(b))))
      // フェッチ失敗時は安全側に倒して動的画像扱い（毎フレーム転写）とする
      .catch(() => void animated.set(url, true)),
  );
  return undefined;
}

/**
 * 画像バイナリが drawImage ごとに変化するアニメーション SVG（<animate> / <set> または CSS アニメーションを含む SVG）か判定する。
 * GIF / APNG / アニメーション WebP は Canvas 2D の仕様により常に先頭フレームのみが描画されるため false とする。
 */
export function drawsAnimated(b: Uint8Array): boolean {
  const text = new TextDecoder().decode(b.subarray(0, 512 * 1024));
  return /<svg[\s>]/i.test(text) && /<animate|<set[\s/>]|@keyframes|animation\s*:/i.test(text);
}

/** plan で収集した描画リストを width × height のオフスクリーン 2D キャンバスに描画する。 */
function paint(g: CanvasRenderingContext2D, paints: readonly Paint[], width: number, height: number): void {
  g.clearRect(0, 0, width, height);
  for (const p of paints) {
    g.globalAlpha = p.alpha;
    g.filter = p.filter;
    try {
      if (p.media) {
        // 立ち絵の左右反転（scaleX(-1)）のみ 2D コンテキスト側で再現する
        if (p.flip) {
          g.save();
          g.translate(p.x + p.w, p.y);
          g.scale(-1, 1);
          g.drawImage(p.el as CanvasImageSource, 0, 0, p.w, p.h);
          g.restore();
        } else g.drawImage(p.el as CanvasImageSource, p.x, p.y, p.w, p.h);
      } else {
        g.fillStyle = p.fill;
        g.fillRect(p.x, p.y, p.w, p.h);
      }
    } catch {
      // デコード未完了の動画など drawImage が例外を投げる要素はスキップする
    }
  }
  g.globalAlpha = 1;
  g.filter = "none";
}

/** 要素から root 手前までの親チェーンの不透明度の積を返す（非表示要素が含まれる場合は 0）。 */
function opacityOf(el: Element, root: Element): number {
  let a = 1;
  for (let e: Element | null = el; e && e !== root; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.display === "none") return 0;
    a *= Number(s.opacity);
  }
  return a;
}

/** 要素から root 手前までの CSS filter を連結して返す（SVG フィルタ参照の url(...) は除外する）。 */
function filterOf(el: Element, root: Element): string {
  const parts: string[] = [];
  for (let e: Element | null = el; e && e !== root; e = e.parentElement) {
    const f = getComputedStyle(e).filter;
    if (f && f !== "none") parts.push(f.replace(/url\([^)]*\)/g, "").trim());
  }
  return parts.filter(Boolean).join(" ") || "none";
}
