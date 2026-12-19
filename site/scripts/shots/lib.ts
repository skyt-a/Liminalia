/**
 * ドキュメント用スクリーンショット撮影の共通ヘルパー。
 * 対象プロジェクトで開発サーバーを起動し、Playwright で Studio とゲーム画面を操作してキャプチャする。
 * 出力先は public/shots/<名前>.webp（最大幅 1800px）。注目要素には赤枠（Radix Red 9）を描画する。
 * 英語版（lang === "en"）では Studio とゲームを英語 UI に切り替え、public/shots/en/<名前>.webp に出力する。
 */
import { execFileSync } from "node:child_process";
import { connect as connectNet, createServer as createNetServer } from "node:net";
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { findChromium } from "../../../packages/cli/src/chromium.ts";
import { startPlayerServer } from "../../../packages/cli/src/web.ts";
import { S as STUDIO_JA } from "../../../packages/studio/src/client/strings.ts";
import { S_EN as STUDIO_EN } from "../../../packages/studio/src/client/strings-en.ts";
import { TEXT as GAME_JA } from "../../../packages/screens/src/strings.ts";
import { TEXT_EN as GAME_EN } from "../../../packages/screens/src/strings-en.ts";
import { openCategory, openCategoryFirst } from "./actions.ts";
import { MARK_WIDTH, missingSides, type Side } from "./mark-sides.ts";
import { hideParticles, toImage, type Unstable, unstableBoxes } from "./moving.ts";
import { samePixels, type Area as LookArea, type Pixels } from "./same-look.ts";
import type { Lang } from "./story.ts";

export const SITE = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const ENGINE = resolve(SITE, "..");
export const OUT = join(SITE, "public/shots");
/** 指定言語のスクリーンショット出力先ディレクトリ（日本語は public/shots、英語は public/shots/en）。 */
export const outDir = (lang: Lang) => (lang === "ja" ? OUT : join(OUT, lang));
/** チュートリアル用素材キットのディレクトリ（ドキュメントサイトでも配布する）。 */
export const KIT = join(SITE, "tutorial-kit");

type Box = { x: number; y: number; width: number; height: number };

export interface ShotOptions {
  /** 赤枠で強調する要素。指定があり full でなければ周辺領域のみを切り出す。 */
  mark?: Locator[];
  /** 切り出し範囲（Locator または矩形座標）。 */
  clip?: Locator | Box;
  /** Studio メイン画面以外の撮影対象ページ（ランチャー画面、書き出しウィンドウ、ゲーム画面など）。 */
  page?: Page;
  /** mark 指定時も切り出さずビューポート全体を撮影する。 */
  full?: boolean;
}

export interface PlayOptions {
  /** 開始シナリオ（ファイル名または ファイル名#ラベル）。省略時は start。 */
  start?: string;
  /** 表示するページ番号（1 始まり。0 と 1 はいずれも最初のページ）。 */
  skip?: number;
  /** 選択肢が表示されたときに順番に選ぶラベル文字列。 */
  choose?: string[];
  /** 起動ゲート（「クリックで開始」）を通過してタイトル画面を撮影する。 */
  title?: boolean;
  /** 撮影前の待機時間（ミリ秒。演出の途中を撮影する場合などに指定）。 */
  wait?: number;
  /** 撮影直前にゲーム画面上で実行する追加操作。 */
  before?: (g: Page) => Promise<void>;
}

export class Studio {
  readonly fields: Locator;
  /** スクリーンショットの出力先ディレクトリ。 */
  readonly out: string;
  /** UI 文言の翻訳辞書（日本語ラベルから現在の撮影言語のラベルを引く）。 */
  readonly words: Words;
  private constructor(
    readonly dir: string,
    readonly url: string,
    readonly browser: Browser,
    readonly page: Page,
    readonly lang: Lang,
    private readonly close_: () => Promise<void>,
    /** 実際に撮影を行うかどうかの判定関数（途中経過をスキップして一部のみ撮影する場合に使用）。 */
    public shooting: () => boolean = () => true,
  ) {
    this.fields = page.locator(".inspector-fields");
    this.out = outDir(lang);
    this.words = new Words(lang);
  }

  /**
   * Studio を起動する。o.ai が true の場合は初期レイアウト（左ペインに AI パネルを表示）のまま開き、
   * 省略時はエディタと右ペインを広く見せるため AI パネルを閉じた状態で開く。
   */
  static async launch(dir: string, port: number, lang: Lang = "ja", o: { ai?: boolean } = {}): Promise<Studio> {
    // FSEvents によるファイル変更通知が届かない環境では、CHOKIDAR_USEPOLLING=1 指定時にポーリング監視へ切り替える
    // （Vite の watcher は FSEvents が利用可能だと環境変数だけでは切り替わらず、撮影中に追加した素材が一覧に反映されなくなる）
    const poll = /^(1|true)$/i.test(process.env.CHOKIDAR_USEPOLLING ?? "");
    const { server, url } = await startPlayerServer(loadProject(dir), await openPort(port), true, poll ? { server: { watch: { usePolling: true, interval: 200 } } } : {});
    const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: locale(lang) });
    // 初回ツアーは非表示にし、UI 言語はブラウザ locale と localStorage の両方で固定する。
    // パネル配置は Studio の初期レイアウト（packages/studio の layoutV2 と同じくフロー・パーツ・目次・サムネイルを閉じた状態）をベースに、
    // 既定では AI パネルのみ閉じておく（再読み込み時は各撮影スクリプトが開閉した状態を維持する）。
    await page.addInitScript(
      ([l, ai]) => {
        localStorage.setItem("liminalia.studio.tourDone", "1");
        localStorage.setItem("liminalia.studio.language", l as string);
        if (!ai && localStorage.getItem("liminalia.studio.layoutV2") !== "1") {
          localStorage.setItem("liminalia.studio.layoutV2", "1");
          localStorage.setItem("liminalia.studio.closedPanels", '["flow","parts","toc","filmstrip"]');
          localStorage.setItem("liminalia.studio.rightTab", "detail");
        }
      },
      [lang, !!o.ai] as const,
    );
    await gameLanguage(page, lang);
    openCategoryFirst(page);
    return new Studio(dir, url, browser, page, lang, async () => {
      await browser.close();
      await server.close();
    });
  }

  /** Studio と同じ言語設定で新しいタブ（ランチャー画面、書き出し画面、ゲーム画面など）を開く。 */
  async newPage(width: number, height: number, deviceScaleFactor = 2): Promise<Page> {
    const page = await this.browser.newPage({ viewport: { width, height }, deviceScaleFactor, locale: locale(this.lang) });
    await gameLanguage(page, this.lang);
    return page;
  }

  /** 日本語の UI 文言から現在の撮影言語の文言を取得する（words.t のショートカット）。 */
  t(ja: string, key?: string): string {
    return this.words.t(ja, key);
  }

  close(): Promise<void> {
    return this.close_();
  }

  // ---- スクリーンショット撮影 ----

  async shot(name: string, o: ShotOptions = {}): Promise<void> {
    if (!this.shooting()) return;
    // サイト内のどのページからも参照されていない画像は撮影しない（廃止された画面の画像を現在の UI で再生成しないため）
    if (!usedOnSite(name)) {
      console.log(`  （どのページも使っていないので撮らない: ${name}）`);
      return;
    }
    const p = o.page ?? this.page;
    const marked: Locator[] = [];
    for (const m of o.mark ?? []) if (await m.count()) marked.push(m.first());
    // ハイライト対象が「ゲーム設定」の折りたたまれたカテゴリ内にある場合は展開してから撮影する
    if (marked[0]) await openCategory(marked[0]);
    // ハイライト対象が表示領域外にある場合は見える位置までスクロールする（右ペインのフォームなど）
    for (const m of marked) await m.evaluate((el: HTMLElement) => el.scrollIntoView({ block: "nearest" }), undefined, { timeout: 1000 }).catch(() => {});
    const png = join(this.out, `.${name}.png`);
    // 赤枠が欠けずに収まるまで撮影位置・オフセットを調整する（mark-sides.ts）。まず通常の外側枠で試し、欠けがあれば要素をコンテナ端から少し内側へスクロールし、
    // それでも欠ける場合（横幅いっぱいの行、連続行の下辺、画面端など）は枠線を要素の内側に描画する。
    // いずれの方法でも欠けが残る場合は、欠けた辺が最も少ない試行結果を採用する。
    const scrolled: Locator[] = [];
    let clip: Box | null | undefined;
    let unstable: Unstable = { moving: [], times: [], typing: [], particles: [] };
    let shown: Box = { x: 0, y: 0, width: 0, height: 0 };
    const take = async (offset: number): Promise<Cut[]> => {
      // CSP により style 要素を追加できない画面もあるため、各要素のインライン style で赤枠を描画する
      await paintMarks(p, marked, offset);
      await p.waitForTimeout(250);
      clip = o.clip && "evaluate" in o.clip ? await o.clip.boundingBox() : o.clip;
      if (!clip && !o.full && marked.length > 0 && p === this.page) clip = await focus(marked);
      // 撮影ごとに変化する領域（クリック待ちアイコンの点滅、日時表示、文字送り途中の本文）は既存画像との差分比較から除外する。
      // パーティクル（雨・雪など）が含まれる場合は、パーティクルを非表示にした画像も併せて撮影して比較する（moving.ts、same-look.ts）。
      unstable = await unstableBoxes(p);
      shown = clip ?? { x: 0, y: 0, ...p.viewportSize()! };
      await p.screenshot({ path: png, ...(clip ? { clip } : {}) });
      return cutMarks(png, marked, shown, offset);
    };
    // 再撮影時に再描画で赤枠が消えるのを防ぐため、各試行の画像と座標を保持しておき最も欠けの少ない試行結果を採用する
    const kept: { png: string; clip: Box | null | undefined; shown: Box; unstable: Unstable }[] = [];
    const keep = () => {
      const copy = join(this.out, `.${name}.try${kept.length}.png`);
      copyFileSync(png, copy);
      kept.push({ png: copy, clip, shown, unstable });
    };
    const first = await take(2);
    if (first.length > 0) {
      keep();
      const tried: { scroll: boolean; offset: number; cut: Cut[] }[] = [{ scroll: false, offset: 2, cut: first }];
      const moved = await scrollAway(first.map((c) => marked[c.index]!), scrolled);
      for (const [scroll, offset] of (moved ? [[true, 2], [true, -MARK_WIDTH], [false, -MARK_WIDTH]] : [[false, -MARK_WIDTH]]) as [boolean, number][]) {
        if (!scroll) await scrollBack(scrolled);
        const cut = await take(offset);
        keep();
        tried.push({ scroll, offset, cut });
        if (cut.length === 0) break;
      }
      const sides = (cut: Cut[]) => cut.reduce((n, c) => n + c.sides.length, 0);
      const best = tried.reduce((b, t) => (sides(t.cut) < sides(b.cut) ? t : b));
      const at = tried.indexOf(best);
      if (at !== tried.length - 1) {
        // 後続のパーティクル非表示撮影に備えてスクロール位置と赤枠を採用した試行と同じ状態に揃え、画像はその試行で撮影済みのものを使う
        if (best.scroll) await scrollAway(first.map((c) => marked[c.index]!), scrolled);
        else await scrollBack(scrolled);
        await paintMarks(p, marked, best.offset);
        copyFileSync(kept[at]!.png, png);
        ({ clip, shown, unstable } = kept[at]!);
      }
      for (const k of kept) rmSync(k.png, { force: true });
      const how = best.scroll && best.offset < 0 ? "欄を送り、枠を内側に付けて" : best.scroll ? "欄を送って" : best.offset < 0 ? "枠を内側に付けて" : "いつもの付け方で";
      console.log(`  ${name}: 枠が欠けたので${how}撮りました（${cutText(first)}）${best.cut.length > 0 ? `。まだ欠けています（${cutText(best.cut)}）` : ""}`);
    }
    const cleanPng = join(this.out, `.${name}.clean.png`);
    if (unstable.particles.length > 0) {
      await hideParticles(p, true);
      await p.screenshot({ path: cleanPng, ...(clip ? { clip } : {}) });
      await hideParticles(p, false);
    }
    await paintMarks(p, marked, null);
    // 後続の撮影に影響しないよう、一時的にずらしたスクロール位置を元に戻す
    await scrollBack(scrolled);
    for (const m of scrolled) await m.evaluate((el: Kept) => delete el.__limScroll, undefined, { timeout: 1000 }).catch(() => {});
    const fresh = join(this.out, `.${name}.new.webp`);
    const clean = join(this.out, `.${name}.clean.webp`);
    const dest = join(this.out, `${name}.webp`);
    const webp = (from: string, to: string) => execFileSync("cwebp", ["-quiet", "-q", "82", "-resize", clip && clip.width < 900 ? "0" : "1800", "0", from, "-o", to]);
    webp(png, fresh);
    rmSync(png, { force: true });
    if (unstable.particles.length > 0) {
      webp(cleanPng, clean);
      rmSync(cleanPng, { force: true });
    }
    // 既存の画像と視覚的な差分がなければファイルを更新しない（リポジトリに同一内容の差分を増やさないため）
    const width = (await sharp(fresh).metadata()).width!;
    const ignore = toImage([...unstable.moving, ...unstable.times, ...unstable.typing], shown, width);
    const particles = unstable.particles.length > 0 ? { areas: toImage(unstable.particles, shown, width), clean } : undefined;
    if (process.env.SHOTS_DEBUG) console.log(`    比べない所: 動き ${unstable.moving.length}、時刻 ${unstable.times.length}、出している途中の本文 ${unstable.typing.length}、粒 ${unstable.particles.length}`);
    const same = existsSync(dest) && (await sameLook(dest, fresh, ignore, particles));
    rmSync(clean, { force: true });
    if (same) {
      rmSync(fresh, { force: true });
      console.log(`  ${name}（変わらず）`);
      return;
    }
    renameSync(fresh, dest);
    console.log(`  ${name}`);
  }

  /**
   * 撮影済みスクリーンショットの一部を切り抜いて別名で保存する（モバイル表示用など）。
   * region は元画像（WebP）上のピクセル座標で指定し、size にリサイズして出力する。既存画像と見た目が同じなら更新しない。
   */
  async crop(from: string, name: string, region: Box, size: [number, number]): Promise<void> {
    if (!this.shooting()) return;
    const fresh = join(this.out, `.${name}.new.webp`);
    const dest = join(this.out, `${name}.webp`);
    await sharp(join(this.out, `${from}.webp`))
      .extract({ left: region.x, top: region.y, width: region.width, height: region.height })
      .resize(size[0], size[1])
      .webp({ quality: 82 })
      .toFile(fresh);
    if (existsSync(dest) && (await sameLook(dest, fresh))) {
      rmSync(fresh, { force: true });
      console.log(`  ${name}（変わらず）`);
      return;
    }
    renameSync(fresh, dest);
    console.log(`  ${name}`);
  }

  /** ゲーム画面を別タブ（1280×720）で開いてスクリーンショットを撮影する。 */
  async play(name: string, o: PlayOptions = {}): Promise<void> {
    if (!this.shooting()) return;
    const g = await this.newPage(1280, 720, 1);
    // 英語版では URL クエリでもゲーム言語を指定する（プロジェクトの languages に含まれていればコンフィグやブラウザ言語より優先される）
    const lang = this.lang === "ja" ? "" : `lang=${this.lang}`;
    if (o.title) {
      await g.goto(new URL(lang ? `?${lang}` : "", this.url).href, { waitUntil: "networkidle" });
      await g.getByText(this.t("クリックで開始", "web.gate")).first().click();
    } else await g.goto(new URL(`?start=${encodeURIComponent(o.start ?? "start")}&autostart=1&skip=${o.skip ?? 0}${lang ? `&${lang}` : ""}`, this.url).href, { waitUntil: "networkidle" });
    for (const text of o.choose ?? []) {
      const option = g.getByText(text, { exact: true }).first();
      try {
        await option.waitFor({ timeout: 30000 });
      } catch (e) {
        // 期待した選択肢が表示されずにタイムアウトした場合は、原因調査用にその時点の画面を一時フォルダに保存する
        const stuck = join(tmpdir(), `liminalia-shot-stuck-${name}.png`);
        await g.screenshot({ path: stuck }).catch(() => {});
        console.log(`  選択肢「${text}」が出ませんでした。そのときの画面: ${stuck}`);
        throw e;
      }
      await g.waitForTimeout(500);
      await option.click();
    }
    await g.waitForTimeout(o.wait ?? 4000);
    if (o.before) await o.before(g);
    // 開発サーバー専用の「ファイル名:行番号」表示とシナリオ更新通知バナーを非表示にする
    await g.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>("body *")) if (el.children.length === 0 && /^[\w/-]+:\d+$/.test(el.textContent ?? "")) el.style.visibility = "hidden";
      document.querySelectorAll<HTMLElement>(".lm-play-dev-banner").forEach((el) => (el.style.visibility = "hidden"));
    });
    await this.shot(name, { page: g });
    await g.close();
  }

  // ---- Studio の操作 ----

  /**
   * 「ゲーム設定」の指定カテゴリ（data-section 名: theme / keys / commandDefaults など）を展開して返す。
   * CSS セレクタ経由の入力操作では openCategoryFirst で自動展開されるが、折りたたまれたカテゴリ内のボタンを
   * getByRole で探す場合は非表示だと見つからないため、先にこのメソッドで展開する。
   */
  async gameSection(id: string): Promise<Locator> {
    const section = this.page.locator(`.game-section[data-section="${id}"]`).first();
    const button = section.locator(".game-category-button");
    if ((await button.getAttribute("aria-expanded")) !== "true") {
      await button.click();
      await this.page.waitForTimeout(300);
    }
    return section;
  }

  async open(): Promise<void> {
    // 負荷が高いと networkidle まで完了しないことがあるため、左サイドレール（画面切り替えバー）の表示完了を基準に待機する
    await this.page.goto(new URL("__liminalia/studio", this.url).href, { waitUntil: "load", timeout: 90000 });
    await this.page.locator("aside.rail .rail-btn").first().waitFor({ timeout: 90000 });
    await this.page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    await this.page.waitForTimeout(1500);
  }

  /** 左サイドレールの画面切り替えボタンを返す。name には日本語の画面名を渡す。 */
  tab(name: string): Locator {
    // 旧画面名で書かれたスクリプトとの互換性を保つ（「編集」→「シナリオ」、「ゲームの設定」→「ゲーム設定」）
    if (name === "編集") name = "シナリオ";
    if (name === "ゲームの設定") name = "ゲーム設定";
    // プロジェクト設定は左サイドレール最上部のプロジェクトアイコンボタン
    if (name === "プロジェクト") return this.page.locator("aside.rail button.rail-proj").first();
    return this.page.locator(`aside.rail button.rail-btn[aria-label="${this.t(name, VIEW_KEYS[name])}"]`).first();
  }

  /** Studio の表示画面を切り替える。name には日本語の画面名を渡す。 */
  async view(name: string): Promise<void> {
    await this.page.locator("aside.rail .rail-btn").first().waitFor({ state: "visible" });
    const tab = this.tab(name);
    if ((await tab.count()) && (await tab.isVisible())) await tab.click();
    else {
      // 画面パーツとCSS、タイムライン、コメント、ボイス、ごみ箱はサイドレールの「その他の画面」メニューから開く
      await this.page.locator("aside.rail button.rail-btn:has(svg.icon-parts)").first().click();
      await this.page.locator(".ctx-menu .ctx-item", { hasText: new RegExp(`^${escape(this.t(name, VIEW_KEYS[name]))}`) }).first().click();
    }
    await this.page.waitForTimeout(1000);
  }

  /**
   * シナリオ画面上部ツールバーのトグルボタンでサブパネルを開閉する（open が false なら閉じる）。
   * label は日本語のボタン名、key は翻訳キー。開いている状態では aria-pressed="true" になる。
   */
  private async toggle(label: string, key: string, open: boolean): Promise<void> {
    const button = this.page.locator(`.script-tools button[aria-label="${this.t(label, key)}"]`).first();
    await button.waitFor({ timeout: 10000 });
    if (((await button.getAttribute("aria-pressed")) === "true") === open) return;
    await button.click();
    // 開いたパネルの要素上にカーソルが残るとツールチップが表示されるため、ポインタを退避する
    await this.page.mouse.move(1000, 880);
    await this.page.waitForTimeout(500);
  }

  /** シナリオ画面でパーツ一覧パネルを開閉する。 */
  async parts(open: boolean): Promise<void> {
    await this.toggle("パーツの欄の表示を切り替え", "panels.parts", open);
  }

  /** シナリオ画面でシーン一覧パネルを開閉する。 */
  async toc(open: boolean): Promise<void> {
    await this.toggle("シーン一覧の表示を切り替え", "panels.toc", open);
  }

  /** シナリオ画面で左側の AI パネルを開閉する。 */
  async ai(open: boolean): Promise<void> {
    await this.toggle("AI", "top.aiTab", open);
  }

  /** シナリオ画面でサムネイル（フィルムストリップ）パネルを開閉する。 */
  async filmstrip(open: boolean): Promise<void> {
    await this.toggle("サムネイル", "panelNames.filmstrip", open);
  }

  /** エディタ上で指定テキストを含む行の行番号を右クリックし、コンテキストメニュー（「ここからテストプレイ」「コメントを付ける」など）を開く。 */
  async lineMenu(text: string | RegExp): Promise<void> {
    const line = await this.cmLine(text);
    const box = (await line.boundingBox())!;
    const gutter = this.page.locator(".cm-lineNumbers").first();
    const g = (await gutter.boundingBox())!;
    await this.page.mouse.click(g.x + g.width / 2, box.y + Math.min(box.height / 2, 14), { button: "right" });
    await this.page.locator(".ctx-menu").first().waitFor({ timeout: 5000 });
    await this.page.waitForTimeout(300);
  }

  /** シナリオ画面に切り替えてパーツ一覧パネルを開く（追加したパーツはエディタのカーソル行の直後に挿入される）。 */
  async blocks(): Promise<void> {
    await this.view("シナリオ");
    await this.parts(true);
  }

  /** シナリオ画面に切り替えてパーツ一覧パネルを閉じ、エディタ領域を広く表示する。 */
  async code(): Promise<void> {
    await this.view("シナリオ");
    await this.parts(false);
  }

  /**
   * エディタ上で指定テキストを含む行を返す。仮想スクロールにより画面外の行は DOM に描画されないため
   * （特に英語版は折り返しで行高が増える）、見つからない場合は文書先頭から順にスクロールして探し、画面中央に表示する。
   */
  async cmLine(text: string | RegExp): Promise<Locator> {
    const line = this.row(text);
    if (!(await line.count())) {
      await this.page.locator(".cm-content").first().click();
      await this.page.keyboard.press("Meta+ArrowUp");
      await this.page.waitForTimeout(200);
      for (let i = 0; i < 40 && !(await line.count()); i++) {
        await this.page.keyboard.press("PageDown");
        await this.page.waitForTimeout(150);
      }
    }
    await line.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await this.page.waitForTimeout(200);
    return line;
  }

  /**
   * パーツ一覧内のパーツ要素を返す。label は日本語のパーツ名、key は同名の日本語ラベルを区別するための翻訳キー。
   * 同名パーツが複数カテゴリにある場合は section（common / text / flow / screen / sprite / sound / motion / system / work）で絞り込む。
   */
  part(label: string, section?: string, key?: string): Locator {
    // 検索フィルタ入力中はカテゴリ別セクションではなく「検索結果」セクションに並ぶ
    const sections = section ? `.blk-sec-${section} .blk-part:visible, .blk-sec-results .blk-part:visible` : ".blk-part:visible";
    const name = this.t(label, key ?? PART_KEYS[label]);
    return this.page.locator(sections).filter({ has: this.page.locator(".blk-part-label", { hasText: new RegExp(`^${escape(name)}$`) }) }).first();
  }

  /** パーツ一覧を検索ワードで絞り込む。 */
  async searchParts(q: string): Promise<void> {
    await this.page.locator(".blk-search").fill(q);
    await this.page.waitForTimeout(400);
  }

  /** エディタ上で現在 DOM に描画されている行の中から指定テキストを含む最初の行を返す（画面外までスクロールして探す場合は cmLine を使う）。 */
  row(text: string | RegExp): Locator {
    return this.page.locator(".cm-content .cm-line", { hasText: text }).first();
  }

  /** 行内のボタンやバッジを避けてテキスト部分をクリックする（バッジ等をクリックしてもカーソルが移動しないため）。 */
  async pick(r: Locator, o: { button?: "left" | "right"; timeout?: number } = {}): Promise<void> {
    const at = await r.evaluate(
      (el) => {
        const box = el.getBoundingClientRect();
        for (const y of [8, box.height / 2]) {
          for (let x = 40; x < box.width - 40; x += 20) {
            const hit = document.elementFromPoint(box.left + x, box.top + y);
            if (hit && el.contains(hit) && !hit.closest("button, input, select, a")) return { x, y };
          }
        }
        return { x: 40, y: 8 };
      },
      undefined,
      o.timeout ? { timeout: o.timeout } : undefined,
    );
    await r.click({ position: at, ...o });
  }

  async select(text: string | RegExp): Promise<void> {
    await this.selectRow(await this.cmLine(text), String(text));
  }

  /** 指定行をクリックしてカーソルを移動する。以降に追加するパーツはこの行の直後に挿入され、コマンド行であれば右ペインにパラメータフォームが開く。 */
  async selectRow(r: Locator, what = "行"): Promise<void> {
    await r.scrollIntoViewIfNeeded();
    await this.pick(r);
    await this.page.waitForTimeout(300);
    // カーソルが対象行に移動していないと後続のパーツ挿入位置がずれて誤ったスクリーンショットになるため、アクティブ行でなければエラーにする
    if (!(await r.evaluate((el) => el.classList.contains("cm-activeLine")))) throw new Error(`行を選べませんでした: ${what}`);
  }

  /** シナリオ末尾の非空行にカーソルを移動する（以降に追加するパーツはシナリオ末尾に挿入される）。 */
  async toEnd(): Promise<void> {
    await this.page.locator(".cm-content").first().click();
    await this.page.evaluate(() => {
      const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: { view?: EditorLike } & EditorLike } } }).__liminaliaStudioApp.debug.editor;
      const view = ed.view ?? ed;
      let n = view.state.doc.lines;
      while (n > 1 && view.state.doc.line(n).text.trim() === "") n--;
      const line = view.state.doc.line(n);
      view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
      view.focus();
    });
    await this.page.waitForTimeout(300);
  }

  /** 指定したコマンド行を選択し、右ペインのパラメータフォームが表示されるまで待機する。 */
  async edit(text: string | RegExp): Promise<void> {
    await this.select(text);
    await this.fields.waitFor({ timeout: 3000 }).catch(() => {});
    await this.page.waitForTimeout(300);
  }

  /** 旧ブロック表示のインライン編集終了用メソッド（コード表示への統一後は何もしないが、既存スクリプトとの互換用に残す）。 */
  async leaveEdit(): Promise<void> {}

  /** 現在のカーソル行の直後に、指定パーツをダブルクリックして挿入する。 */
  async dblclickPart(label: string, section?: string): Promise<void> {
    await this.part(label, section).dblclick();
    await this.page.waitForTimeout(300);
  }

  /** 指定行（省略時は末尾行）にカーソルを移動し、パーツをダブルクリックで挿入する。挿入後はその行が選択され、コマンド行なら右ペインにフォームが開く。 */
  async addPart(label: string, after?: string | RegExp, section?: string): Promise<void> {
    if (after) await this.select(after);
    else await this.toEnd();
    await this.page.waitForTimeout(200);
    await this.dblclickPart(label, section);
    // パーツ一覧上にカーソルが残るとツールチップが表示されるため、ウィンドウ上端の余白へポインタを退避する
    await this.page.mouse.move(1300, 4);
    await this.page.waitForTimeout(700);
  }

  /**
   * 現在のカーソル行を指定テキストに書き換える（台詞は話者名と括弧ごと、地の文は先頭の全角空白ごと渡す）。
   * before を渡すと入力直後・保存前に実行する。row を渡すと先に対象行へカーソルを移動する。
   */
  async typeLine(text: string, before?: () => Promise<void>, row?: string): Promise<void> {
    if (row) await this.select(row);
    await this.page.evaluate((text) => {
      const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: { view?: EditorLike } & EditorLike } } }).__liminaliaStudioApp.debug.editor;
      const view = ed.view ?? ed;
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      view.dispatch({ changes: { from: line.from, to: line.to, insert: text }, selection: { anchor: line.from + text.length }, userEvent: "input.type", scrollIntoView: true });
      view.focus();
    }, text);
    await this.page.waitForTimeout(400);
    if (before) await before();
  }

  /** CodeMirror エディタの現在の全文を取得する。 */
  async docText(): Promise<string> {
    await this.page.waitForFunction(() => Boolean((window as unknown as { __liminaliaStudioApp?: { debug?: { editor?: EditorLike } } }).__liminaliaStudioApp?.debug?.editor));
    return this.page.evaluate(() => {
      const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: { view?: EditorLike } & EditorLike } } }).__liminaliaStudioApp.debug.editor;
      return (ed.view ?? ed).state.doc.toString();
    });
  }

  /**
   * エディタ上のシナリオ全文に変換関数 f を適用して保存する（差分のみをユーザー入力トランザクションとして反映し、変更箇所の末尾にカーソルを置く）。
   * ドキュメントのコード編集手順を再現するときに insertAfter や replaceLine と組み合わせて使う。
   */
  async rewrite(f: (text: string) => string): Promise<void> {
    await this.code();
    const now = await this.docText();
    const next = f(now);
    if (next === now) throw new Error("シナリオの書き換えで、変わった所がありません");
    let a = 0;
    while (a < now.length && a < next.length && now[a] === next[a]) a++;
    let b = 0;
    while (b < now.length - a && b < next.length - a && now[now.length - 1 - b] === next[next.length - 1 - b]) b++;
    await this.page.evaluate(
      ({ from, to, insert }) => {
        const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: { view?: EditorLike } & EditorLike } } }).__liminaliaStudioApp.debug.editor;
        const view = ed.view ?? ed;
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type", scrollIntoView: true });
        view.focus();
      },
      { from: a, to: now.length - b, insert: next.slice(a, next.length - b) },
    );
    await this.page.waitForTimeout(400);
    await this.save();
    if ((await this.docText()) !== next) throw new Error("シナリオの欄が、書き換えた形になっていません");
  }

  /** 右ペインのインスペクタから指定パラメータ名のフィールド要素を返す（パラメータ名は UI 言語に依存しない）。 */
  field(name: string): Locator {
    return this.fields.locator(":is(label, div).field", { hasText: new RegExp(`^${escape(name)}`) }).first();
  }

  async setSelect(name: string, value: string): Promise<void> {
    // 立ち絵の差分（variant）は select 要素ではなくサムネイル一覧のボタンをクリックして選択する
    const face = this.field(name).locator(`[data-variant="${value}"]`);
    if (await face.count()) await face.first().click();
    else await this.field(name).locator("select").selectOption(value);
    await this.page.waitForTimeout(400);
  }

  async setText(name: string, value: string): Promise<void> {
    const input = this.field(name).locator("input").first();
    await input.fill(value);
    await input.press("Tab");
    await this.page.waitForTimeout(400);
  }

  async setCheck(name: string, on: boolean): Promise<void> {
    await this.field(name).locator("input[type=checkbox]").setChecked(on);
    await this.page.waitForTimeout(400);
  }

  /** 素材指定フィールド（image / file など）の候補リストからファイルを選択する。 */
  async pickAsset(name: string, file: string): Promise<void> {
    // 候補リストの表示件数には上限があるため、ファイル名を入力して絞り込んでから選択する
    const input = this.field(name).locator("input[type=text]").first();
    await input.click();
    await input.fill(file);
    await this.page.waitForTimeout(400);
    await this.page.locator(".asset-list:not([hidden]) li", { hasText: file }).first().click();
    await this.page.waitForTimeout(500);
  }

  async save(): Promise<void> {
    await this.page.keyboard.press("Meta+s");
    await this.page.waitForTimeout(800);
  }

  /** プレビューが現在の行の描画を完了するまで待機する。 */
  async settle(ms = 2500): Promise<void> {
    await this.page.waitForTimeout(ms);
  }

  // ---- ファイル ----

  read(file: string): string {
    return readFileSync(join(this.dir, file), "utf8");
  }

  write(file: string, text: string): void {
    writeFileSync(join(this.dir, file), text);
  }

  scenario(name = "start"): string {
    return this.read(`scenario/${name}.lim`);
  }

  writeScenario(text: string, name = "start"): void {
    this.write(`scenario/${name}.lim`, text);
  }
}

const locale = (lang: Lang) => (lang === "ja" ? "ja-JP" : "en-US");

/**
 * デスクトップ版 Studio の書き出しウィンドウ（packages/studio-desktop/dist/pages/export.html）を、
 * IPC ブリッジ（window.liminaliaExport: shared/export-api.ts の ExportApi）のモックを注入して開く。
 * モックの初期状態は Mac 版 Studio でチュートリアル完成版を開いた状態（全ターゲット選択可、アドホック署名、アイコン未設定）に合わせ、
 * ウィンドウサイズも実アプリと同じ 640×760 にする。完了イベントは window.__exportDone(成果物情報) で擬似発火できる。
 */
export async function openExport(s: Studio, o: { title: string; editions?: string[] }): Promise<Page> {
  const w = await s.newPage(640, 760);
  const outDir = `/Users/you/Documents/Liminalia/${o.title}/dist`;
  await w.addInitScript({
    content: `(() => {
      const listeners = [];
      window.__exportDone = (outputs) => listeners.forEach((l) => l({ type: "done", ok: true, kind: "export", outputs }));
      window.liminaliaExport = {
        state: async () => ({
          title: ${JSON.stringify(o.title)}, outDir: ${JSON.stringify(outDir)}, outDirExists: false, running: false, log: [], host: "mac",
          names: { id: "library_shiori", title: ${JSON.stringify(o.title)} },
          targets: ["browser", "mac", "windows", "linux", "android", "ios"].map((id) => ({ id, available: true })),
          editions: ${JSON.stringify(o.editions ?? [])},
          settings: { encrypt: false, savesProtect: false },
          packaging: { macZip: false, macDmg: false, browserZip: false },
          release: { version: "1.0.0", icon: { path: null, found: false }, mac: { state: "off" }, windows: { state: "off" } },
        }),
        start: async () => {}, cancel: async () => {}, setName: async () => null, setPackaging: async () => {}, patch: async () => {},
        openSetting: async () => {}, reveal: async () => {}, openInBrowser: async () => null, playtest: async () => {}, openGuide: async () => {},
        onEvent: (l) => listeners.push(l), onTheme: () => {},
      };
    })();`,
  });
  await w.goto(`file://${join(ENGINE, "packages/studio-desktop/dist/pages/export.html")}${s.lang === "en" ? "?lang=en" : ""}`);
  await w.waitForTimeout(800);
  return w;
}

/** 書き出し画面で指定したターゲット ID のみにチェックを入れる。 */
export async function chooseTargets(w: Page, ids: string[]): Promise<void> {
  for (const id of ["browser", "mac", "windows", "linux", "android", "ios"]) await w.locator(`#targets input[data-target-id=${id}]`).setChecked(ids.includes(id));
  await w.waitForTimeout(400);
}

/** 書き出し画面の指定ターゲット行（チェックボックスや「zip も作る」などの追加オプションを含む行）を返す。 */
export const targetRow = (w: Page, id: string): Locator => w.locator(`.export-target:has(input[data-target-id=${id}])`);

/**
 * 指定したポートとホストで待ち受け可能か判定する。他プロセスが使用中なら不可とする（IPv4/IPv6 の片方だけでも使用中だと
 * ブラウザが別サーバーへ接続してしまう）。macOS ではワイルドカード待ち受け中のポートにも個別アドレスで bind できてしまうため、実際に接続を試みて応答がないことも確認する。
 */
function canListen(port: number, host: string): Promise<boolean> {
  const answered = new Promise<boolean>((done) => {
    const socket = connectNet({ port, host });
    socket.setTimeout(500);
    socket.once("connect", () => (socket.destroy(), done(true)));
    socket.once("timeout", () => (socket.destroy(), done(false)));
    socket.once("error", () => done(false));
  });
  return answered.then(
    (busy) =>
      !busy &&
      new Promise<boolean>((done) => {
        const probe = createNetServer();
        probe.unref();
        probe.once("error", (e: NodeJS.ErrnoException) => done(e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT"));
        probe.listen({ port, host, exclusive: true }, () => probe.close(() => done(true)));
      }),
  );
}

/**
 * 指定ポート以降で、Studio 用とプレイヤー用の連続する2ポート（p と p + 1）が空いている最初のポート番号を返す。
 * ローカルで別の開発サーバー（lim dev など）が規定ポートを使用中だった場合に別プロジェクトを誤って撮影するのを防ぐ。
 */
export async function openPort(port: number): Promise<number> {
  for (let p = port; p < port + 200; p++) {
    let free = true;
    for (const q of [p, p + 1]) for (const host of ["127.0.0.1", "::1"]) if (free && !(await canListen(q, host))) free = false;
    if (free) return p;
  }
  throw new Error(`no free port near ${port}`);
}

let siteText: string | null = null;

/**
 * サイトのソース（site/src 配下の .astro / .md / .ts など）から参照されているスクリーンショット名か判定する。
 * テーマ一覧画像（theme-*）は動的にファイル名を組み立てて参照するため常に撮影対象とし、SHOTS_ALL=1 指定時も全件撮影する。
 */
export function usedOnSite(name: string): boolean {
  if (process.env.SHOTS_ALL === "1" || name.startsWith("theme-")) return true;
  siteText ??= readdirSync(join(SITE, "src"), { recursive: true })
    .map(String)
    .filter((f) => /\.(astro|md|mdx|ts|json|css)$/.test(f))
    .map((f) => readFileSync(join(SITE, "src", f), "utf8"))
    .join("\n");
  return siteText.includes(`${name}.webp`) || siteText.includes(`${name}"`) || siteText.includes(`${name}'`);
}

/** 撮影処理がエラーで停止した時点の Studio 画面を一時フォルダに保存し、ログに出力する。 */
export async function stuckShot(s: Studio, name: string): Promise<void> {
  const file = join(tmpdir(), `liminalia-shot-stuck-${name}.png`);
  await s.page.screenshot({ path: file }).catch(() => {});
  console.log(`  止まったときの画面: ${file}`);
}

async function gameLanguage(page: Page, lang: Lang): Promise<void> {
  if (lang === "ja") return;
  await page.route(/virtual:liminalia\/project/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("export const commandPlugins", `if (!project.languages) project.languages = ${JSON.stringify([lang])};\nexport const commandPlugins`);
    await route.fulfill({ response, body });
  });
}

/**
 * UI 文言の日英対訳ヘルパー。Studio（packages/studio の strings.ts / strings-en.ts）と Web プレイヤー（packages/web の strings.ts / strings-en.ts、
 * キー先頭に "web." プレフィックスを付与）は日英で同じキー構造を持つため、日本語文言から翻訳キーを逆引きして対応する英語文言を返す。
 * 撮影スクリプトを日本語の UI 文言ベースで記述しつつ、英語版撮影時に自動で英語ラベルへ変換するために使う。
 */
export class Words {
  private static index: Map<string, Map<string, string>> | null = null;
  constructor(readonly lang: Lang) {}

  /** 日本語文言から（翻訳キー → 英語文言）への逆引きマップを構築・取得する。 */
  private static table(): Map<string, Map<string, string>> {
    if (Words.index) return Words.index;
    const index = new Map<string, Map<string, string>>();
    const walk = (ja: unknown, en: unknown, path: string) => {
      if (typeof ja === "string") {
        if (typeof en !== "string") return;
        const keys = index.get(ja) ?? new Map<string, string>();
        keys.set(path, en);
        index.set(ja, keys);
      } else if (ja && typeof ja === "object") for (const k of Object.keys(ja)) walk((ja as Record<string, unknown>)[k], (en as Record<string, unknown> | undefined)?.[k], path ? `${path}.${k}` : k);
    };
    walk(STUDIO_JA, STUDIO_EN, "");
    walk(GAME_JA, GAME_EN, "web");
    Words.index = index;
    return index;
  }

  /**
   * 日本語の UI 文言に対応する現在の撮影言語の文言を返す（日本語撮影時はそのまま返す）。
   * 同一の日本語に対して複数の異なる英語訳が存在する場合は key（"blocks.say" や Web 側の "web.gate" など）で明示的に指定する（未指定時はエラー）。
   */
  t(ja: string, key?: string): string {
    if (this.lang === "ja") return ja;
    const keys = Words.table().get(ja);
    if (!keys) throw new Error(`文言の表に「${ja}」がありません`);
    if (key) {
      const en = keys.get(key);
      if (en === undefined) throw new Error(`「${ja}」の鍵 ${key} がありません（あるのは ${[...keys.keys()].join(", ")}）`);
      return en;
    }
    const values = new Set(keys.values());
    if (values.size > 1) throw new Error(`「${ja}」の英語が一つに決まりません。鍵を渡してください: ${[...keys].map(([k, v]) => `${k}=${v}`).join(", ")}`);
    return [...values][0]!;
  }

  /** 引数を取るフォーマット関数型の翻訳文言を Studio の翻訳キーから取得する。 */
  f(key: string): (...args: (string | number)[]) => string {
    const pick = (root: unknown) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], root);
    const fn = pick(this.lang === "ja" ? STUDIO_JA : STUDIO_EN);
    if (typeof fn !== "function") throw new Error(`文言 ${key} は関数ではありません`);
    return fn as (...args: (string | number)[]) => string;
  }
}

/** 画面名から翻訳キーへの対応表（他の箇所と同名の日本語ラベルがある画面を区別するため）。 */
const VIEW_KEYS: Record<string, string> = {
  シナリオ: "surfaces.desk",
  フローチャート: "mapView",
  チェック: "surfaces.check",
  キャラクター: "castView",
  素材: "assetsView",
  変数: "variablesView",
  プラグイン: "plugins.view",
  ゲーム設定: "gameView",
  タイムライン: "timeline.title",
  コメント: "reviews.title",
  ボイス: "voices.title",
  ごみ箱: "trash.title",
  プロジェクト: "projectView",
};

/** パーツ名から翻訳キーへの対応表（他の箇所と同名の日本語ラベルがあるパーツを区別するため）。 */
const PART_KEYS: Record<string, string> = {
  背景: "blocks.names.bg",
  立ち絵: "blocks.short.chara",
  台詞: "blocks.say",
  BGM: "blocks.names.bgm",
  効果音: "blocks.names.se",
  選択肢: "blocks.choice",
  変数: "blocks.set",
  場面転換: "blocks.names.scene-change",
  表示名: "blocks.names.name",
  縦書き: "blocks.tile.vertical",
  ぼかし: "blocks.tile.dof",
  テキスト速度を元に戻す: "blocks.tile.text-speed-reset",
  クリック待ち: "blocks.tile.wait-click",
  それ以外: "blocks.elseBlock",
  退場: "blocks.short.chara-hide",
  色調: "blocks.tile.tone",
  立ち絵の動作: "blocks.tile.chara-config",
  "BGM の音量": "blocks.tile.bgm-volume",
  ボイス: "blocks.names.voice",
  画面効果: "blocks.tile.effect",
  通知: "blocks.tile.notify",
  画像: "blocks.tile.image",
  画像を消す: "blocks.tile.free-image",
  動画: "blocks.tile.movie",
  背景動画: "blocks.tile.bg-movie",
  背景動画を消す: "blocks.tile.stop-bg-movie",
  実績: "blocks.tile.achieve",
  回想の終わり: "blocks.tile.replay-end",
  タイトルへ: "blocks.tile.title-screen",
};

/** ハイライト対象の全要素を含み、周囲に余白を持たせた 16:10 の切り出し矩形を算出する（ビューポート内に収める）。 */
async function focus(marked: Locator[]): Promise<Box | undefined> {
  const boxes = (await Promise.all(marked.map((m) => m.boundingBox().catch(() => null)))).filter((b): b is NonNullable<typeof b> => !!b);
  if (boxes.length === 0) return undefined;
  const vw = 1440;
  const vh = 900;
  const left = Math.min(...boxes.map((b) => b.x)) - 120;
  const top = Math.min(...boxes.map((b) => b.y)) - 120;
  const right = Math.max(...boxes.map((b) => b.x + b.width)) + 120;
  const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + 120;
  const width = Math.min(Math.max(right - left, 880, ((bottom - top) * 16) / 10), vw);
  const height = Math.min((width * 10) / 16, vh);
  const x = Math.max(0, Math.min(vw - width, (left + right) / 2 - width / 2));
  const y = Math.max(0, Math.min(vh - height, (top + bottom) / 2 - height / 2));
  return { x, y, width, height };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 前後の空白を除いて一致する行、または正規表現にマッチする最初の行の直下に指定行を挿入する。 */
export function insertAfter(text: string, anchor: string | RegExp, add: string[]): string {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => typeof anchor === "string" ? line.trim() === anchor.trim() : line.search(anchor) >= 0);
  if (at < 0) throw new Error(`シナリオに次の行がありません: ${anchor}`);
  lines.splice(at + 1, 0, ...add);
  return lines.join("\n");
}

/** 条件に一致する最初の行を指定した行配列で置き換える（Studio.rewrite 用のヘルパー）。 */
export function replaceLine(text: string, match: (line: string) => boolean, to: string[]): string {
  const lines = text.split("\n");
  const at = lines.findIndex(match);
  if (at < 0) throw new Error("シナリオに置き換える行がありません");
  lines.splice(at, 1, ...to);
  return lines.join("\n");
}

interface EditorLike {
  state: { doc: { lines: number; line(n: number): { from: number; to: number; text: string }; lineAt(pos: number): { from: number; to: number; text: string }; toString(): string }; selection: { main: { head: number } } };
  dispatch(spec: { changes?: { from: number; to: number; insert: string }; selection?: { anchor: number }; userEvent?: string; scrollIntoView?: boolean }): void;
  focus(): void;
}

/**
 * 2枚のスクリーンショットの見た目が実質的に同一か判定する（判定ロジックは same-look.ts を参照）。a が既存画像、b が新規撮影画像。
 * ignore には比較対象外にするピクセル領域（点滅アイコン、日時文字列、文字送り途中の本文など: moving.ts）を渡す。
 * particles にはパーティクル描画キャンバスの領域と、パーティクルを非表示にして撮影した比較用画像のパスを渡す。
 */
export async function sameLook(a: string, b: string, ignore: LookArea[] = [], particles?: { areas: LookArea[]; clean: string }): Promise<boolean> {
  const read = async (f: string): Promise<Pixels> => {
    const { data, info } = await sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data };
  };
  const [x, y, clean] = await Promise.all([read(a), read(b), particles ? read(particles.clean) : null]);
  return samePixels(x, y, ignore, particles && clean ? { areas: particles.areas, clean } : undefined);
}

const SIDE_NAMES: Record<Side, string> = { top: "上", bottom: "下", left: "左", right: "右" };

/** 赤枠が欠けている箇所の情報（ハイライト要素のインデックスと欠けた辺の一覧）。 */
type Cut = { index: number; sides: Side[] };
const cutText = (cut: Cut[]): string => cut.map((c) => `${c.index + 1} つ目の印の${c.sides.map((x) => SIDE_NAMES[x]).join("、")}`).join("、");

type Kept = HTMLElement & { __limScroll?: [Element, number, number][] };

/**
 * ハイライト要素がスクロールコンテナの端から赤枠幅以上の余白を確保できるようスクロール位置を調整する。
 * 初回調整前のスクロール位置を要素に記録しておき、撮影後に scrollBack で復元する。1つでもスクロールが発生したら true を返す。
 */
async function scrollAway(marks: Locator[], scrolled: Locator[]): Promise<boolean> {
  let moved = false;
  for (const m of marks) {
    const before = await m.boundingBox().catch(() => null);
    await m
      .evaluate((el: Kept) => {
        if (!el.__limScroll) {
          const kept: [Element, number, number][] = [];
          for (let a = el.parentElement; a; a = a.parentElement) kept.push([a, a.scrollTop, a.scrollLeft]);
          el.__limScroll = kept;
        }
        el.style.scrollMargin = "12px";
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        el.style.scrollMargin = "";
      }, undefined, { timeout: 1000 })
      .catch(() => {});
    if (!scrolled.includes(m)) scrolled.push(m);
    const after = await m.boundingBox().catch(() => null);
    if (before && after && (before.x !== after.x || before.y !== after.y)) moved = true;
  }
  return moved;
}

/** scrollAway でずらしたスクロール位置を逆順で元の位置に復元する。 */
async function scrollBack(scrolled: Locator[]): Promise<void> {
  for (const m of [...scrolled].reverse())
    await m
      .evaluate((el: Kept) => {
        for (const [a, top, left] of el.__limScroll ?? []) {
          a.scrollTop = top;
          a.scrollLeft = left;
        }
      }, undefined, { timeout: 1000 })
      .catch(() => {});
}

/**
 * ハイライト要素に赤枠（3px の outline）を描画する。off は outline-offset（CSS px）で、null を渡すと赤枠を解除する。
 * CodeMirror の行要素（.cm-content 内）に直接インライン style を付けるとエディタの再描画で消されるため、
 * 行と同じ位置・サイズのオーバーレイ要素を .cm-scroller 内に配置して枠線を描画する（スクロールに追従し、エディタ領域外へはみ出さない）。
 */
async function paintMarks(p: Page, marked: Locator[], off: number | null): Promise<void> {
  await p.evaluate(() => document.querySelectorAll(".lim-shot-mark").forEach((el) => el.remove())).catch(() => {});
  for (const m of marked) {
    await m
      .evaluate(
        (el: HTMLElement, off) => {
          const scroller = el.closest(".cm-content") ? el.closest<HTMLElement>(".cm-scroller") : null;
          if (!scroller) {
            Object.assign(el.style, off === null ? { outline: "", outlineOffset: "" } : { outline: "3px solid #e5484d", outlineOffset: `${off}px` });
            return;
          }
          if (off === null) return;
          const r = el.getBoundingClientRect();
          const b = scroller.getBoundingClientRect();
          const box = document.createElement("div");
          box.className = "lim-shot-mark";
          Object.assign(box.style, {
            position: "absolute",
            left: `${r.left - b.left + scroller.scrollLeft}px`,
            top: `${r.top - b.top + scroller.scrollTop}px`,
            width: `${r.width}px`,
            height: `${r.height}px`,
            outline: "3px solid #e5484d",
            outlineOffset: `${off}px`,
            borderRadius: getComputedStyle(el).borderRadius,
            pointerEvents: "none",
            zIndex: "20",
          });
          scroller.append(box);
        },
        off,
        { timeout: 1000 },
      )
      .catch(() => {});
  }
}

/** 撮影した PNG 画像を検査し、ハイライト要素の赤枠が欠けている箇所の一覧を返す。shown は撮影領域（CSS px）、offset は outline-offset。 */
async function cutMarks(png: string, marked: Locator[], shown: Box, offset: number): Promise<Cut[]> {
  if (marked.length === 0) return [];
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = { width: info.width, height: info.height, data };
  const k = info.width / shown.width;
  const out: Cut[] = [];
  for (const [index, m] of marked.entries()) {
    const b = await m.boundingBox().catch(() => null);
    if (!b || b.width < 4 || b.height < 4) continue;
    const sides = missingSides(px, { x: (b.x - shown.x) * k, y: (b.y - shown.y) * k, width: b.width * k, height: b.height * k }, k, offset);
    if (sides.length > 0) out.push({ index, sides });
  }
  return out;
}
