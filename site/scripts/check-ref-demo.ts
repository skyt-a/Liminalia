/**
 * コマンドリファレンスの「この例を再生」およびインタラクティブなパラメータ切り替え（「組み立てて再生」）をヘッドレスブラウザで実再生して検証するスクリプト。
 * 事前ビルドされたデモプレイヤー（public/play-ref/、scripts/prepare-ref-demo.mjs で生成）を起動し、連続フレームをキャプチャして比較する。
 *
 * 検出項目:
 * - サンプル実行前の待機区間後に画面が一切変化しないケース（消去対象の要素がステージ上に存在しない等）
 * - パラメータ選択肢を切り替えても初期サンプルと画面が変化しない無効な選択肢（別パラメータとの併用が必要な値等）、または
 *   初期サンプルでは変化するのに特定値を選ぶと変化しなくなるケース（対象レイヤー不一致等）
 * - 再生中に発生したコンソールエラーや未処理例外
 * - `lim check` エラーにより再生対象から除外されたサンプル（ref-demo.json の failed / failedEn）および警告（warnings）
 *
 * 音声専用コマンド（SOUND）は画面比較を行わずエラー有無のみ検証する。
 * パーティクルやグリッチなどフレームごとのランダム揺らぎが大きいコマンドは基準再生同士の差分が大きくなるため「判定不能」として報告する。
 * 問題が検出された場合は prepare-ref-demo.mjs の specOf（事前セットアップ before、追加指定 add、除外パラメータ omit 等）を調整する。
 *
 *   npx tsx site/scripts/check-ref-demo.ts [コマンド名 …] [--jobs 4] [--frames <dir>] [--webkit] [--en]
 *
 * --en: 英語版リファレンス用のサンプル（ref-en.lim を ?lang=en で再生）を検証する
 * --webkit: iOS Safari 相当の WebKit エンジンで描画差分・不具合を検証する
 * --frames <dir>: 問題が検出されたケースの最終フレーム PNG を目視確認用に保存する（検出時は終了コード 1）
 * 環境変数 DEBUG_REF_FRAMES=<dir> 指定時は、各再生の連続フレーム（390ms 間隔 × 16 コマ）をタイル状に並べた確認画像を出力する。
 */
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright-core";
import sharp from "sharp";
import { findChromium } from "../../packages/cli/src/chromium.ts";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(site, "public/play-ref");

interface Param {
  name: string;
  kind: string;
  values: string[];
  default?: string;
  required: boolean;
  positional: number;
  value: string | null;
}
interface Builder {
  index: number;
  line: string;
  params: Param[];
}
interface Demo {
  file: string;
  fileEn: string;
  playable: Record<string, { played?: string }>;
  playableEn: Record<string, { played?: string }>;
  builder: Record<string, Builder>;
  builderEn: Record<string, Builder>;
  failed?: Record<string, string>;
  failedEn?: Record<string, string>;
  warnings?: { lang?: "ja" | "en"; name?: string; text: string }[];
}

/**
 * Playwright キャッシュ（~/Library/Caches/ms-playwright/webkit-*）から最新の WebKit 実行ファイルパスを探す。
 * Playwright パッケージが要求する厳密なリビジョンが未導入でも既存キャッシュがあれば利用し、無ければ Playwright 標準解決に委ねる。
 */
function webkitPath(): string | null {
  const root = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(root)) return null;
  const found = readdirSync(root).filter((d) => /^webkit-\d+$/.test(d)).sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)));
  for (const d of found) if (existsSync(join(root, d, "pw_run.sh"))) return join(root, d, "pw_run.sh");
  return null;
}

/** 音声のみを操作するコマンド（画面変化の比較対象外）。 */
const SOUND = new Set(["bgm", "stop-bgm", "pause-bgm", "resume-bgm", "bgm-volume", "se", "stop-se", "pause-se", "resume-se", "se-volume"]);
/**
 * 継続中のアニメーションやエフェクトを停止させるコマンド。
 * 停止自体が正常動作であり「待機後に画面が変化したか」では判定できないため、パラメータ選択肢の差分とエラー有無のみ検証する。
 */
const STOPS = new Set(["stop-anim", "stop-kanim", "particles-off", "emote-off"]);
/** 音声のみに影響するパラメータ名（画面変化の比較対象外）。 */
const SOUND_PARAMS = new Set(["filter", "loop"]);

const args = process.argv.slice(2);
const take = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const JOBS = Number(take("--jobs") ?? 4);
/** iOS Safari 相当の WebKit エンジンで検証するか。 */
const WEBKIT = args.includes("--webkit") ? (args.splice(args.indexOf("--webkit"), 1), true) : false;
const FRAMES = take("--frames");
/** 英語版リファレンスのサンプルを検証するか。 */
const EN = args.includes("--en") ? (args.splice(args.indexOf("--en"), 1), true) : false;
const only = new Set(args);

if (!existsSync(join(root, "index.html"))) throw new Error("public/play-ref/ がありません。先に node scripts/prepare-ref-demo.mjs を動かしてください");
const demo = JSON.parse(readFileSync(join(site, "src/data/ref-demo.json"), "utf8")) as Demo;
/** 対象言語のシナリオファイル名、再生可能コマンド一覧、およびパラメータビルダー定義。 */
const file = EN ? demo.fileEn : demo.file;
const playable = EN ? demo.playableEn : demo.playable;
const builders = EN ? demo.builderEn : demo.builder;

// ---- ビルド済みデモプレイヤーのローカル配信 ----

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".woff2": "font/woff2", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json", ".lim": "text/plain", ".txt": "text/plain" };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
  let file = join(root, path);
  if (!file.startsWith(root)) return void res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// ---- フレームキャプチャと比較 ----

const W = 320;
const H = 180;
/** 1 回の再生で記録する仮想時間長とフレーム取得間隔（ゲーム内時刻、ミリ秒）。 */
const LENGTH = 6500;
const STEP = 130;
/** ピクセル単位で色差ありとみなす閾値（0〜255）と、フレーム間で画面変化ありとみなす変更ピクセル率（320×180 で約 12px 相当。吹き出しのしっぽの向き変更も検出可能）。 */
const PIXEL = 24;
const SAME = 0.0002;
/** 2 つの再生シーケンスを比較する際に許容する開始フレームのオフセット幅（ステップ数）。 */
const SHIFT = 10;
/** サンプル実行前の待機区間（既定 800ms）と判定するための静止継続時間（ミリ秒）。 */
const QUIET = 600;
/** アセット読み込み完了後に画像デコード・描画反映を待つ実時間（ミリ秒）。 */
const SETTLE = 150;
/** メッセージのクリック待ち状態に入ってから自動クリックを送るまでのステップ数。 */
const CLICK_AFTER = 4;

interface Take {
  /** ステップごとの縮小キャプチャ画像（320×180 RGB バッファ）。 */
  frames: Buffer[];
  /** ステージが初回描画された仮想時刻（初期単色画面から変化した最初のフレーム。未描画なら -1）。 */
  stage: number;
  /** 最後に画面変化が検出された仮想時刻（ミリ秒）。 */
  last: number;
  /** QUIET ミリ秒以上の静止区間の後に画面変化があったか（事前待機の後にサンプルコマンドが画面を変化させたことを示す）。 */
  moved: boolean;
  /** 最終フレームのスクリーンショット（PNG）。 */
  png: Buffer;
  errors: string[];
}

/** 2 つの RGB フレームバッファ間で閾値 PIXEL を超えて変化したピクセルの割合（0〜1）を返す。 */
function diff(a: Buffer, b: Buffer): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i]! - b[i]!) > PIXEL || Math.abs(a[i + 1]! - b[i + 1]!) > PIXEL || Math.abs(a[i + 2]! - b[i + 2]!) > PIXEL) n++;
  return n / (a.length / 3);
}

/** ステージが描画されているか判定する（ロード中や暗転の単色画面でないこと。左上ピクセルと異なるピクセルが 5% 超なら描画済み）。 */
function pictured(f: Buffer): boolean {
  let n = 0;
  for (let i = 3; i < f.length; i += 3) if (Math.abs(f[i]! - f[0]!) > PIXEL || Math.abs(f[i + 1]! - f[1]!) > PIXEL || Math.abs(f[i + 2]! - f[2]!) > PIXEL) n++;
  return n / (f.length / 3) > 0.05;
}

/**
 * ブラウザ内の時間進行と乱数をテストハーネス側から決定論的に制御する初期化スクリプト（同一コマンド行なら同一フレームで同じ描画結果にする）。
 * - タイマー、requestAnimationFrame、時刻は Playwright の clock API で固定する
 * - Web Animations / CSS Animations は自動進行を一時停止し、ステップ進行（window.__tick）に合わせて currentTime を手動更新する
 * - Math.random は固定シードの LCG に差し替える（パーティクル等の再現性確保）
 */
function deterministic(): void {
  let seed = 20261114;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // requestAnimationFrame のコールバック引数を仮想時計の performance.now() に揃える（経過時間差分で補間する演出の再現性確保）
  const frame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => frame(() => callback(performance.now()));
  const started = new WeakMap<Animation, number>();
  const held = new WeakSet<Animation>();
  const pause = Animation.prototype.pause;
  const play = Animation.prototype.play;
  const animate = Element.prototype.animate;
  const adopt = (a: Animation): void => {
    started.set(a, performance.now());
    pause.call(a);
  };
  Element.prototype.animate = function (this: Element, ...rest: Parameters<Element["animate"]>) {
    const a = animate.apply(this, rest);
    adopt(a);
    return a;
  };
  // エンジン側が明示的に pause() したアニメーションは自動進行させない
  Animation.prototype.pause = function (this: Animation) {
    held.add(this);
    pause.call(this);
  };
  Animation.prototype.play = function (this: Animation) {
    held.delete(this);
    if (!started.has(this)) return play.call(this);
    started.set(this, performance.now() - Number(this.currentTime ?? 0));
  };
  (window as unknown as { __tick: () => void }).__tick = () => {
    const now = performance.now();
    for (const a of document.getAnimations()) {
      if (!started.has(a)) adopt(a);
      if (held.has(a) || a.playState === "idle" || a.playState === "finished") continue;
      const at = now - started.get(a)!;
      const end = a.effect?.getComputedTiming().endTime;
      if (typeof end === "number" && Number.isFinite(end) && at >= end) a.finish();
      else a.currentTime = at;
    }
  };
}

async function record(page: Page, name: string, line?: string): Promise<Take> {
  const errors: string[] = [];
  const onConsole = (m: { type(): string; text(): string }) => {
    if (m.type() === "error") errors.push(m.text());
  };
  const onError = (e: Error) => errors.push(e.message);
  let pending = 0;
  let active = Date.now();
  const onRequest = (): void => {
    pending++;
    active = Date.now();
  };
  const onDone = (): void => {
    pending--;
    active = Date.now();
  };
  page.on("console", onConsole);
  page.on("pageerror", onError);
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  /**
   * 仮想時計を止めたままネットワーク読み込みとデコード完了を待機する（ロード時間の揺らぎでフレームがずれるのを防ぐ）。
   * リクエスト完了後も画像展開のため SETTLE ミリ秒待機し、読み込みが無ければ即座に抜ける。
   */
  const settle = async (): Promise<void> => {
    while (pending > 0 || Date.now() - active < SETTLE) await new Promise((r) => setTimeout(r, 4));
    // Web フォントの遅延読み込み（対象文字が初出した時点で fetch される欧文フォント等）の完了も待機する。
    // フォント適用前後の切り替わりを跨いでキャプチャすると同一サンプルの 2 回計測で差分が出て判定不能になるのを防ぐ
    if (await page.evaluate(() => document.fonts.status === "loading")) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      active = Date.now();
      while (Date.now() - active < SETTLE) await new Promise((r) => setTimeout(r, 4));
    }
  };
  const url = `${origin}/index.html?start=${encodeURIComponent(`${file}#${name}`)}&autostart=1&lang=${EN ? "en" : "ja"}${line ? `&run=${encodeURIComponent(line)}` : ""}`;
  await page.goto("about:blank");
  await page.goto(url, { waitUntil: "commit" });
  const pngs: Buffer[] = [];
  let waited = 0;
  for (let t = 0; t < LENGTH; t += STEP) {
    await settle();
    await page.clock.runFor(STEP);
    const waiting = await page.evaluate(() => {
      const w = window as unknown as { __tick?: () => void; __liminalia?: { host?: { waiting?: boolean; choosing?: boolean } } };
      w.__tick?.();
      return !!w.__liminalia?.host?.waiting && !w.__liminalia.host.choosing;
    });
    pngs.push(await page.screenshot({ type: "png" }));
    // 本文がクリック待ちになったら一定ステップ後にクリックして進める（サンプル前後のテキストで停止させず、かつ仮想ステップ基準でタイミングを固定する）
    waited = waiting ? waited + 1 : 0;
    if (waited >= CLICK_AFTER) {
      await page.mouse.click(320, 60);
      waited = 0;
    }
  }
  const frames = await Promise.all(pngs.map((png) => sharp(png).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer()));
  const png = pngs.at(-1)!;
  if (process.env.DEBUG_REF_FRAMES) {
    mkdirSync(process.env.DEBUG_REF_FRAMES, { recursive: true });
    // デバッグ用: 3 ステップおきに最大 16 フレームを抽出し、4×4 のタイル画像（1280×720）に合成して保存する
    const picked = pngs.filter((_, i) => i % 3 === 0).slice(0, 16);
    const tiles = await Promise.all(picked.map(async (png, i) => ({ input: await sharp(png).resize(320, 180).toBuffer(), left: (i % 4) * 320, top: Math.floor(i / 4) * 180 })));
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: "#000" } }).composite(tiles).png().toFile(join(process.env.DEBUG_REF_FRAMES, `${EN ? "en-" : ""}${name}-${(line ?? "base").replace(/[^\w=-]+/g, "_").slice(-40)}.png`));
  }
  page.off("console", onConsole);
  page.off("pageerror", onError);
  page.off("request", onRequest);
  page.off("requestfinished", onDone);
  page.off("requestfailed", onDone);
  let stage = -1;
  let last = 0;
  let moved = false;
  // 緩やかなフェード等は隣接フレーム間の差分が閾値未満になりやすいため、最後に変化を検出した基準フレームと比較する
  let seen = frames[0]!;
  for (let i = 0; i < frames.length; i++) {
    if (stage < 0 && pictured(frames[i]!)) stage = i * STEP;
    if (diff(seen, frames[i]!) > SAME) {
      if (i * STEP - last >= QUIET) moved = true;
      last = i * STEP;
      seen = frames[i]!;
    }
  }
  return { frames, stage, last, moved, png, errors: [...new Set(errors)] };
}

/**
 * 比較対象 take の全フレームのうち、基準再生 bases 側の対応フレームと最も大きく異なるフレームの差分率を返す。
 * 初回ロード等で開始タイミングが数ステップ前後する場合があるため、±SHIFT の範囲でオフセットをずらして最小となる最大差分を採用する。
 */
function novelty(take: Take, bases: Take[]): number {
  let result = 1;
  for (let shift = -SHIFT; shift <= SHIFT; shift++) {
    let worst = 0;
    for (let i = 0; i < take.frames.length && worst < result; i++) {
      let best = 1;
      for (const b of bases) {
        const g = b.frames[i + shift];
        if (g) best = Math.min(best, diff(take.frames[i]!, g));
      }
      // シフト時に比較相手フレームが存在しない端のステップは集計から除外する
      if (best < 1) worst = Math.max(worst, best);
    }
    result = Math.min(result, worst);
  }
  return result;
}

/** ビルダーの基準コマンド行に対し、指定パラメータ p を value に書き換えたコマンド行を生成する（既定値と一致する場合はパラメータ指定を省略）。 */
function lineWith(b: Builder, p: Param, value: string): string {
  const tokens = b.line.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  const [head, ...rest] = tokens;
  const named = rest.findIndex((t) => t.startsWith(`${p.name}=`));
  if (named >= 0) rest[named] = `${p.name}=${value}`;
  else if (p.value !== null && p.positional >= 0) {
    const at = rest.findIndex((t) => t === p.value);
    if (at >= 0) rest[at] = value;
  } else rest.push(`${p.name}=${value}`);
  return [head, ...rest].join(" ");
}

/** デモ用シナリオ内で、対象コマンドのラベルからサンプル実行行までの間に @wait が挟まれているか判定する。 */
const scenario = readFileSync(join(site, "ref-demo/scenario", `${file}.lim`), "utf8").split("\n");
function waits(name: string): boolean {
  const from = scenario.indexOf(`# ${name}`);
  if (from < 0) return false;
  for (let i = from + 1; i < scenario.length && !scenario[i]!.startsWith("# "); i++) {
    if (scenario[i]!.startsWith("@wait ")) return true;
    if (scenario[i]!.split(/\s/)[0] === `@${name}`) return false;
  }
  return false;
}

interface Finding {
  kind: "failed" | "warning" | "still" | "noop" | "dead" | "error" | "unsure";
  name: string;
  text: string;
  png?: Buffer;
}
const TITLE = { failed: "lim check を通らず、再生を出さない例", warning: "見本の lim check の警告", still: "例を再生しても画面が変わらない", noop: "選んでも画面が変わらない値", dead: "選ぶと何も起きなくなる値", error: "コンソールのエラー", unsure: "判定できない（毎回絵が違う例）" } as const;
const found: Finding[] = [];
const findings = {
  push(f: Finding): void {
    found.push(f);
    console.log(`    ${TITLE[f.kind]}: ${label(f)}: ${f.text}`);
  },
};
/** レポート出力用のプレフィックス（個別コマンドに紐づかない全体警告は「デモプロジェクト」と表示）。 */
const label = (f: Finding): string => (f.name ? `@${f.name}` : "見本");
const names = Object.keys(playable).filter((n) => only.size === 0 || only.has(n));
// ビルド時に除外されたサンプル（failed）と静的チェック警告（warnings）はブラウザを起動せず ref-demo.json から集計する
for (const [name, text] of Object.entries((EN ? demo.failedEn : demo.failed) ?? {})) if (only.size === 0 || only.has(name)) findings.push({ kind: "failed", name, text });
for (const w of demo.warnings ?? []) {
  if (w.lang && w.lang !== (EN ? "en" : "ja")) continue;
  if (only.size === 0 || (w.name && only.has(w.name))) findings.push({ kind: "warning", name: w.name ?? "", text: w.text });
}
const queue = [...names];

const browser = WEBKIT ? await webkit.launch(webkitPath() ? { executablePath: webkitPath()! } : {}) : await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
async function worker(): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor: 1, locale: EN ? "en-US" : "ja-JP" });
  await page.clock.install({ time: 0 });
  // tsx のトランスパイルが関数へ注入する __name ヘルパーをブラウザコンテキスト側にも定義しておく
  await page.addInitScript("globalThis.__name ??= (f) => f;");
  await page.addInitScript(deterministic);
  // 仮想時計を一時停止状態にし、キャプチャループ側から一定刻みで進める
  await page.goto("about:blank");
  await page.clock.pauseAt(1000);
  for (let name = queue.shift(); name; name = queue.shift()) {
    let a = await record(page, name);
    for (const e of a.errors) findings.push({ kind: "error", name, text: e });
    const sound = SOUND.has(name);
    const still = (t: Take): boolean => !t.moved;
    // 事前 @wait を挟まないコマンド（ステージ初期表示と同時に結果が描画されるもの）は待機後の画面変化チェックをスキップする
    const paused = waits(name);
    if (!sound && !STOPS.has(name) && paused && still(a)) findings.push({ kind: "still", name, text: `待ちのあと画面が変わらない（最後の変化 ${a.last}ms）`, png: a.png });
    const b = builders[name];
    if (!b) {
      console.log(`  @${name}`);
      continue;
    }
    // 同一コマンド行を 2 回計測してベースライン間の揺らぎ（noise）を測り、それを有意に超える差分が出ればパラメータが効いていると判定する
    let again = await record(page, name);
    let noise = Math.max(novelty(again, [a]), novelty(a, [again]));
    // 揺らぎが大きい場合は最大 2 回再計測し、最も揺らぎの小さいペアを基準にする（一時的なロード遅延による単発のずれで判定不能になるのを防ぐ。
    // パーティクルなど毎回描画が変わるコマンドは再計測しても揺らぎが残る）。
    // 初回計測のみアセット遅延等でずれていた場合は初回を破棄し、再計測した 2 回分を基準ペアに採用する
    for (let retry = 0; retry < 2 && noise > 0.005; retry++) {
      const next = await record(page, name);
      const withFirst = Math.max(novelty(next, [a]), novelty(a, [next]));
      const warm = Math.max(novelty(next, [again]), novelty(again, [next]));
      if (warm < noise && warm <= withFirst) {
        noise = warm;
        a = again;
        again = next;
      } else if (withFirst < noise) {
        noise = withFirst;
        again = next;
      }
    }
    if (process.env.DEBUG_REF) console.log(`    @${name}: 舞台 ${a.stage}/${again.stage}ms、最後の変化 ${a.last}/${again.last}ms、ゆらぎ ${(noise * 100).toFixed(2)}%`);
    for (const p of b.params) {
      if (sound || SOUND_PARAMS.has(p.name)) continue;
      const current = p.value ?? p.default ?? null;
      for (const value of p.values) {
        if (value === current) continue;
        const line = lineWith(b, p, value);
        const v = await record(page, name, line);
        for (const e of v.errors) if (!a.errors.includes(e)) findings.push({ kind: "error", name, text: `${p.name}=${value}: ${e}` });
        const n = novelty(v, [a, again]);
        if (n > Math.max(noise * 1.5, SAME)) {
          // 初期サンプルでは画面が変化するのに、このパラメータ値に変えると一切変化しなくなるケース（対象要素が見つからない値など）を検出する
          if (paused && !still(a) && still(v)) findings.push({ kind: "dead", name, text: `${p.name}=${value}`, png: v.png });
          continue;
        }
        if (noise > 0.005) findings.push({ kind: "unsure", name, text: `${p.name}=${value}（ゆらぎ ${(noise * 100).toFixed(1)}%、差 ${(n * 100).toFixed(1)}%）` });
        else findings.push({ kind: "noop", name, text: `${p.name}=${value} を選んでも変わらない（差 ${(n * 100).toFixed(2)}%、ゆらぎ ${(noise * 100).toFixed(2)}%）`, png: v.png });
      }
    }
    console.log(`  @${name}`);
  }
  await page.close();
}
try {
  await Promise.all(Array.from({ length: Math.min(JOBS, names.length) }, worker));
} finally {
  await browser.close();
  server.close();
}

for (const kind of ["failed", "warning", "still", "noop", "dead", "error", "unsure"] as const) {
  const list = found.filter((f) => f.kind === kind).sort((x, y) => names.indexOf(x.name) - names.indexOf(y.name));
  if (list.length === 0) continue;
  console.log(`\n● ${TITLE[kind]}（${list.length} 件）`);
  for (const f of list) console.log(`  ${label(f)}: ${f.text}`);
}
if (FRAMES) {
  mkdirSync(FRAMES, { recursive: true });
  for (const f of found) if (f.png) await sharp(f.png).toFile(join(FRAMES, `${EN ? "en-" : ""}${f.kind}-${f.name}-${f.text.split(/[ （]/)[0]!.replace(/[^\w=-]/g, "_")}.png`));
}
const bad = found.filter((f) => f.kind !== "unsure").length;
console.log(bad === 0 ? `\n確かめた例 ${names.length} 件、見つかったものはありません` : `\n確かめた例 ${names.length} 件、見つかったもの ${bad} 件`);
process.exitCode = bad === 0 ? 0 : 1;
