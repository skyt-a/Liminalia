import "./lang.ts";
import { appLanguage, tr } from "../shared/i18n.ts";
import { defaultTitle, validProjectId, type ProjectIdSource } from "../shared/names.ts";
import { titleHue, type StoryLine } from "@liminalia/studio/project-look";
import { TERMS_URL } from "../shared/terms.ts";
import { IMPORT_KINDS, type ImportKind, type ImportPick, type RecentItem, type RecentLook, type WelcomeApi, type WelcomePanel, type WelcomeState } from "../shared/welcome-api.ts";
import { DEFAULT_REPORT_PAGE, reportText, reportTitle, type ReportDraft } from "../shared/report.ts";
import { setTheme } from "./theme.ts";

/**
 * スタート画面のフロントエンドスクリプト（dist/pages/welcome.html）。メインプロセスとの通信は preload が公開する `window.liminaliaStudio` のみを使用する。
 * スタート・新規プロジェクト・ヘルプ・問題報告の各パネルを持ち、現行利用規約に未同意の間は利用規約パネルを表示する。
 * スタートパネルでは選択中プロジェクトのカバーアートを全面に表示し、前回編集していたシナリオ行をメッセージ枠風にプレビュー表示する。
 */

declare global {
  interface Window {
    liminaliaStudio: WelcomeApi;
  }
}

const api = window.liminaliaStudio;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let current: WelcomeState | null = null;
let parent = "";
let busy = false;
let selected: string | null = null;
let typing: ReturnType<typeof setInterval> | null = null;
/** プロジェクト ID 欄をユーザーが手動編集したかどうか（手動編集されるまではタイトル入力から自動生成し直す）。 */
let idEdited = false;
/** 自動生成されたプロジェクト ID の生成元種別（入力欄下部の補足説明の切り替えに使用）。 */
let idFrom: ProjectIdSource = "title";
/** 選択済みのインポート元プロジェクト情報（テンプレートで「ほかの制作ツールのプロジェクトから」を選択した際に使用）。 */
let importPick: ImportPick | null = null;
/** インポート元から自動入力されたタイトル（ユーザーが手動変更していなければ、インポート元を選び直した際に上書きする）。 */
let importTitle: string | null = null;
/** 「AI を使う」スイッチをユーザーが手動操作したかどうか（手動操作するまでは前回保存された初期値に追従する）。 */
let aiTouched = false;
const looks = new Map<string, RecentLook>();
const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

function show(panel: WelcomePanel): void {
  for (const name of ["start", "new", "help", "terms", "report"] as const) $(`panel-${name}`).hidden = name !== panel;
  if (panel === "report") void openReport();
  document.body.classList.toggle("on-start", panel === "start");
  $("show-help").hidden = panel === "terms";
  if (panel === "terms") $("terms-accept").focus();
  if (panel === "new") {
    const title = $<HTMLInputElement>("title");
    if (title.value.trim() === "") title.value = defaultTitle();
    $("new-error").hidden = true;
    title.focus();
    title.select();
    syncLanguage();
    void updateWhere();
  }
  if (panel === "help") window.scrollTo(0, 0);
}

async function refresh(): Promise<void> {
  current = await api.state();
  if (!parent) parent = current.defaultParent;
  // ユーザーがまだスイッチを操作していなければ、前回保存された「AI を使う」の選択値を初期状態として反映する
  if (!aiTouched) $<HTMLInputElement>("use-ai").checked = current.ai;
  // 「プロジェクトを開く」から他エンジンのプロジェクトが引き継がれた場合は、そのまま新規作成パネルのインポート欄へセットする
  if (current.importPick) useImport(current.importPick);
  $("version").textContent = tr(`バージョン ${current.version}`, `Version ${current.version}`);
  document.body.dataset.platform = current.platform;
  orderHelp(current.platform);
  // Apple 公証済み（Windows はコード署名済み）の配布ビルドでは、未署名アプリの OS ブロック解除手順を非表示にする
  if (current.trusted) for (const id of current.platform === "mac" ? ["help-mac", "help-mac-en"] : ["help-windows", "help-windows-en"]) $(id).hidden = true;
  renderRecent(current);
  $("parent").textContent = parent;
}

function renderRecent(state: WelcomeState): void {
  const list = $("recent-list");
  list.replaceChildren();
  $("recent-heading").hidden = state.recent.length === 0;
  document.body.classList.toggle("no-recent", state.recent.length === 0);
  state.recent.forEach((r, i) => list.append(recentCard(r, i)));
  if (!state.recent.some((r) => r.root === selected)) selected = state.recent[0]?.root ?? null;
  renderHero();
  void loadLooks(state);
}

function recentCard(r: RecentItem, index: number): HTMLElement {
  const li = document.createElement("li");
  li.className = r.exists ? "recent-item" : "recent-item missing";
  li.dataset.root = r.root;
  li.style.setProperty("--order", String(index));
  li.style.setProperty("--hue", String(titleHue(r.title)));
  const open = document.createElement("button");
  open.type = "button";
  open.className = "recent-open";
  open.title = r.exists ? tr(`${r.place} を開く`, `Open ${r.place}`) : tr(`${r.place} が見つかりません`, `${r.place} can't be found`);
  const title = document.createElement("span");
  title.className = "recent-title";
  title.textContent = r.title;
  const opened = document.createElement("span");
  opened.className = "recent-opened";
  opened.textContent = r.exists ? r.opened : tr("見つかりません", "Not found");
  open.append(title, opened);
  open.addEventListener("click", () => void run(() => api.openRecent(r.root)));
  open.addEventListener("focus", () => select(r.root));
  li.addEventListener("pointerenter", () => select(r.root));
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "recent-forget";
  forget.textContent = tr("外す", "Remove");
  forget.title = tr("最近使ったプロジェクトの一覧から外す（プロジェクトのフォルダは削除されません）", "Remove from the recent list (the project folder isn't deleted)");
  forget.setAttribute("aria-label", tr(`「${r.title}」を一覧から外す`, `Remove "${r.title}" from the list`));
  forget.addEventListener("click", () => void api.forget(r.root));
  li.append(open, forget);
  paintCard(li, looks.get(r.root));
  return li;
}

function paintCard(li: HTMLElement, look: RecentLook | undefined): void {
  if (!look?.cover || li.querySelector(".recent-cover")) return;
  const img = document.createElement("img");
  img.className = "recent-cover";
  img.alt = "";
  img.src = look.cover;
  li.querySelector(".recent-open")?.prepend(img);
}

/** 最近使ったプロジェクト一覧を先に描画したあと、各プロジェクトのカバー画像と冒頭行プレビューを順次非同期取得する。 */
async function loadLooks(state: WelcomeState): Promise<void> {
  const ordered = [...state.recent].sort((a, b) => Number(b.root === selected) - Number(a.root === selected));
  for (const r of ordered) {
    if (!r.exists) continue;
    const look = await api.look(r.root);
    looks.set(r.root, look);
    const li = [...$("recent-list").children].find((el) => (el as HTMLElement).dataset.root === r.root) as HTMLElement | undefined;
    if (li) paintCard(li, look);
    if (r.root === selected) renderHero();
  }
}

function select(root: string): void {
  if (root === selected) return;
  selected = root;
  renderHero();
}

function renderHero(): void {
  for (const li of $("recent-list").children) (li as HTMLElement).classList.toggle("selected", (li as HTMLElement).dataset.root === selected);
  const r = current?.recent.find((p) => p.root === selected);
  if (!r) {
    showWelcomeHero();
    return;
  }
  const look = looks.get(r.root);
  const key = `${r.root}\n${look?.story?.text ?? ""}\n${r.opened}`;
  const hero = $("hero");
  showCover(look?.cover ?? null, titleHue(r.title));
  if (hero.dataset.key === key) return;
  hero.dataset.key = key;
  $("hero-eyebrow").textContent = r.exists ? tr(`前回 ${r.opened}`, `Last opened ${r.opened}`) : tr("見つかりません", "Not found");
  $("hero-title").textContent = r.title;
  renderMiddlePath($("hero-place"), r.place);
  const go = $<HTMLButtonElement>("hero-go");
  go.textContent = tr("続きを開く", "Continue");
  go.disabled = !r.exists;
  showLine(look?.story ?? null);
  replay(hero);
}

/** パス文字列が横幅を超えた際に中央省略（middle ellipsis）できるよう前後 2 つの span に分割して描画する（Studio 本体の middleTruncated と同一方式）。 */
function renderMiddlePath(el: HTMLElement, text: string): void {
  el.title = text;
  const chars = [...text];
  const wrap = document.createElement("span");
  wrap.className = "trunc-mid";
  const head = document.createElement("span");
  head.className = "trunc-head";
  if (chars.length <= 12) {
    head.textContent = `\u200e${text}\u200e`;
    wrap.append(head);
  } else {
    const at = chars.length - 8;
    head.textContent = `\u200e${chars.slice(0, at).join("")}`;
    const tail = document.createElement("span");
    tail.className = "trunc-tail";
    tail.textContent = `${chars.slice(at).join("")}\u200e`;
    wrap.append(head, tail);
  }
  el.replaceChildren(wrap);
}

/** 最近使ったプロジェクトが 0 件の初期状態用に、デフォルトテンプレートの背景画像とサンプル台詞をヒーロー領域に表示する。 */
function showWelcomeHero(): void {
  const hero = $("hero");
  showCover("sample-hero.webp", 0);
  if (hero.dataset.key === "welcome") return;
  hero.dataset.key = "welcome";
  $("hero-eyebrow").textContent = tr("ようこそ", "Welcome");
  $("hero-title").textContent = tr("最初のプロジェクトを作成", "Let's make your first story");
  const place = $("hero-place");
  place.removeAttribute("title");
  place.textContent = tr("サンプルの物語「星を待つ丘」を書き換えるところから始められます", "You can start by rewriting the sample story, Waiting for Stars");
  const go = $<HTMLButtonElement>("hero-go");
  go.textContent = tr("サンプルから始める", "Start from the sample");
  go.disabled = false;
  showLine({ speaker: tr("アカリ", "Akari"), text: tr("「着いた……っ。この坂、こんなに長かったっけ」", "“Made it…! Was this hill always this long?”"), file: "", line: 0, resume: false });
  replay(hero);
}

let coverSeq = 0;

function showCover(src: string | null, hue: number): void {
  const motes = $("motes");
  const top = motes.previousElementSibling as HTMLElement | null;
  const id = src ?? `hue:${hue}`;
  if (top?.dataset.id === id) return;
  const seq = ++coverSeq;

  const mount = (art: HTMLElement) => {
    if (seq !== coverSeq) return;
    art.dataset.id = id;
    motes.before(art);
    const cleanup = () => {
      let previous = art.previousElementSibling;
      while (previous) {
        const gone = previous;
        previous = previous.previousElementSibling;
        gone.remove();
      }
    };
    if (calm.matches) {
      art.classList.add("is-shown");
      cleanup();
      return;
    }
    requestAnimationFrame(() => {
      if (seq !== coverSeq) {
        art.remove();
        return;
      }
      art.classList.add("is-shown");
    });
    art.addEventListener(
      "transitionend",
      (e) => {
        if (e.propertyName === "opacity" && art.classList.contains("is-shown")) cleanup();
      },
      { once: true },
    );
  };

  if (src) {
    const img = document.createElement("img");
    img.alt = "";
    img.className = "hero-art";
    img.src = src;
    // デコード完了を待ってからクロスフェードし、ホバー切替時のチラつきを防ぐ
    void img
      .decode()
      .catch(() => {
        // デコード失敗時もそのまま表示を試みる
      })
      .then(() => mount(img));
  } else {
    const div = document.createElement("div");
    div.className = "hero-art no-cover";
    div.style.setProperty("--hue", String(hue));
    mount(div);
  }
}

function showLine(story: StoryLine | null): void {
  if (typing) clearInterval(typing);
  typing = null;
  const box = $("line-window");
  box.hidden = !story;
  if (!story) return;
  const speaker = $("line-speaker");
  speaker.textContent = story.speaker ?? "";
  speaker.hidden = !story.speaker;
  $("line-from").textContent = !story.file ? "" : story.resume ? tr(`${story.file}　${story.line} 行目から`, `${story.file}, from line ${story.line}`) : tr(`${story.file}　物語のはじまり`, `${story.file}, the opening`);
  // タイプライター表示中にメッセージ枠の高さが変動しないよう、未表示部分を透明にした全文をあらかじめ配置してレイアウト領域を確保する
  const text = $("line-text");
  const shown = document.createElement("span");
  const rest = document.createElement("span");
  rest.className = "line-rest";
  text.replaceChildren(shown, rest);
  text.setAttribute("aria-label", story.text);
  box.classList.remove("done");
  const chars = [...story.text];
  if (calm.matches) {
    shown.textContent = story.text;
    box.classList.add("done");
    return;
  }
  let n = 0;
  rest.textContent = story.text;
  typing = setInterval(() => {
    n += 1;
    shown.textContent = chars.slice(0, n).join("");
    rest.textContent = chars.slice(n).join("");
    if (n >= chars.length) {
      if (typing) clearInterval(typing);
      typing = null;
      box.classList.add("done");
    }
  }, 34);
}

function replay(el: HTMLElement): void {
  el.classList.remove("enter");
  void el.offsetWidth;
  el.classList.add("enter");
}

/** ヒーロー背景上に光のパーティクルを描画する（OS の視差効果軽減設定 `prefers-reduced-motion` が有効な場合やタブ非表示時は停止）。 */
function startMotes(): void {
  if (calm.matches) return;
  const canvas = $<HTMLCanvasElement>("motes");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const motes = Array.from({ length: 34 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.8, speed: 0.00004 + Math.random() * 0.00012, sway: Math.random() * Math.PI * 2, light: 0.15 + Math.random() * 0.5 }));
  let last = performance.now();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (document.hidden || $("panel-start").hidden) {
      last = now;
      return;
    }
    const scale = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
    }
    const dt = Math.min(now - last, 100);
    last = now;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const isDark = document.documentElement.classList.contains("dark-theme");
    for (const m of motes) {
      m.y -= m.speed * dt;
      if (m.y < -0.02) {
        m.y = 1.02;
        m.x = Math.random();
      }
      const x = (m.x + Math.sin(now / 5000 + m.sway) * 0.012) * w;
      const twinkle = 0.65 + Math.sin(now / 1400 + m.sway * 3) * 0.35;
      ctx.beginPath();
      ctx.arc(x, m.y * h, m.r, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? `rgba(226, 214, 255, ${m.light * twinkle})` : `rgba(108, 126, 238, ${m.light * twinkle * 0.85})`;
      ctx.shadowColor = isDark ? "rgba(180, 150, 255, 0.9)" : "rgba(156, 114, 190, 0.7)";
      ctx.shadowBlur = m.r * 5;
      ctx.fill();
    }
  };
  requestAnimationFrame(frame);
}

/** ヘルプパネルの OS 別案内で、現在実行中のホスト OS のセクションを先頭に並べ替える（日本語・英語両方）。 */
function orderHelp(platform: WelcomeState["platform"]): void {
  if (platform === "windows") {
    $("help-mac").before($("help-windows"));
    $("help-mac-en").before($("help-windows-en"));
  }
  for (const p of document.querySelectorAll<HTMLElement>("[data-platform]")) p.hidden = platform !== "other" && p.dataset.platform !== platform;
}

async function updateWhere(): Promise<void> {
  const title = $<HTMLInputElement>("title").value;
  const r = await api.previewNew(title, parent);
  $("where").textContent = tr(`「${r.place}」フォルダを作成します。`, `Creates the folder "${r.place}".`);
  if (!idEdited) {
    $<HTMLInputElement>("project-id").value = r.id;
    idFrom = r.idFrom;
  }
  checkId();
}

/**
 * プロジェクト ID 入力値を検証し、無効な場合は入力欄下部に理由を表示する（空欄時はタイトルからの自動生成値を使用）。
 * タイトルを ASCII 化できず日時等からフォールバック生成した場合は、出力フォルダ名やセーブキーに使われる旨を添えて手動指定できることを案内する。
 */
function checkId(): boolean {
  const value = $<HTMLInputElement>("project-id").value.trim();
  const ok = value === "" || validProjectId(value);
  const hint = $("project-id-hint");
  hint.classList.toggle("is-error", !ok);
  if (!ok) $<HTMLDetailsElement>("new-advanced").open = true;
  const made = idEdited ? "title" : idFrom;
  hint.textContent = !ok
    ? tr("英数字、_、- を使い、英数字で始めます", "Use letters, digits, _ and -, starting with a letter or digit")
    : made === "date"
      ? tr("タイトルをローマ字にできないため、日時から作りました。書き出したフォルダとセーブデータの名前になるので、英数字で入力できます", "The title can't be romanized, so this uses the date and time. It names the export folder and the save data, so you can type your own")
      : made === "partial"
        ? tr("タイトルのうち、ローマ字にできた部分から作りました。書き出したフォルダとセーブデータの名前になります", "Made from the part of the title that could be romanized. It names the export folder and the save data")
        : tr("英数字、_、-。書き出したフォルダとセーブデータの名前になります", "Letters, digits, _ and -. It names the export folder and the save data");
  return ok;
}

/** 現在選択されている新規作成テンプレート種別（"sample" | "blank" | "import"）を返す。 */
function startKind(): string {
  return ($<HTMLFormElement>("new-form").elements.namedItem("start") as RadioNodeList).value ?? "";
}

/** 「ほかの制作ツールのプロジェクトから」が選択されている場合、現在選択中のインポート元エンジン種別を返す（それ以外は null）。 */
function importKind(): ImportKind | null {
  if (startKind() !== "import") return null;
  const value = $<HTMLSelectElement>("import-kind").value;
  return IMPORT_KINDS.find((k) => k === value) ?? "tyrano";
}

/**
 * 原文言語セレクトボックスとテンプレート選択状態を同期する。
 * サンプルテンプレートでは日本語なら「星を待つ丘」、English なら英語版サンプル「Waiting for Stars」から作成する（lim new --lang en 相当）。
 * 他ツールからのインポート選択時は形式・インポート元選択欄を表示し、変換元シナリオから自動決定されるテキスト表示形式欄は非表示にする。
 */
function syncLanguage(): void {
  const kind = importKind();
  const select = $<HTMLSelectElement>("source-language");
  const pick = kind && importPick?.kind === kind ? importPick : null;
  if (!select.dataset.chosen) select.value = kind === "tyrano" ? "ja" : kind ? (pick?.language ?? appLanguage()) : appLanguage();
  $("import-kind-field").hidden = kind === null;
  $("import-field").hidden = kind === null;
  $("style-field").hidden = kind !== null;
  renderImport();
}

/** インポート元パスの表示を更新する（未選択または現在選択中の形式と異なる場合は「選んでいません」を表示）。 */
function renderImport(): void {
  const place = $("import-source");
  const pick = importPick && importPick.kind === importKind() ? importPick : null;
  place.textContent = pick ? `\u200e${pick.place}\u200e` : tr("選んでいません", "Not chosen");
  place.classList.toggle("is-empty", !pick);
}

/** インポート元プロジェクト情報をフォームに反映し、未編集であればタイトルと画面サイズも変換元の値に合わせる。 */
function useImport(pick: ImportPick): void {
  importPick = pick;
  $<HTMLInputElement>("start-import").checked = true;
  $<HTMLSelectElement>("import-kind").value = pick.kind;
  const title = $<HTMLInputElement>("title");
  if (title.value.trim() === "" || title.value === defaultTitle() || title.value === importTitle) title.value = pick.title;
  importTitle = pick.title;
  const screen = $<HTMLSelectElement>("screen");
  const value = `${pick.screen.width}x${pick.screen.height}`;
  if (![...screen.options].some((o) => o.value === value)) screen.append(new Option(`${pick.screen.width}×${pick.screen.height}`, value));
  screen.value = value;
  $("new-error").hidden = true;
  syncLanguage();
  void updateWhere();
}

/** 非同期アクションの多重実行を防ぐ排他ラッパー。 */
async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (busy) return undefined;
  busy = true;
  document.body.classList.add("busy");
  try {
    return await fn();
  } finally {
    busy = false;
    document.body.classList.remove("busy");
  }
}

$("new").addEventListener("click", () => show("new"));
$("hero-go").addEventListener("click", () => {
  if (selected) {
    void run(() => api.openRecent(selected as string));
    return;
  }
  $<HTMLInputElement>("start-sample").checked = true;
  show("new");
});
$("open").addEventListener("click", () => void run(() => api.open()));
$("show-help").addEventListener("click", () => show("help"));
$("close-help").addEventListener("click", () => show("start"));
$("cancel-new").addEventListener("click", () => show("start"));
$<HTMLAnchorElement>("terms-link").href = TERMS_URL;
$("terms-accept").addEventListener("click", () => void run(() => api.acceptTerms()));
$("terms-quit").addEventListener("click", () => void api.quit());
$("open-log").addEventListener("click", () => void api.openLog());
$("open-log-en").addEventListener("click", () => void api.openLog());
for (const id of ["show-report", "show-report-en"]) $(id).addEventListener("click", () => show("report"));

// ---- 問題報告パネル（shared/report.ts。送信前にレポート全文をプレビュー表示し、添付項目を選択可能にする） ----

let draft: ReportDraft | null = null;
const reportChoice = () => ({ what: $<HTMLTextAreaElement>("report-what").value, app: $<HTMLInputElement>("report-app").checked, project: $<HTMLInputElement>("report-project").checked, log: $<HTMLInputElement>("report-log").checked });
const currentReport = () => (draft ? reportText(draft, reportChoice(), appLanguage() === "en") : "");

async function openReport(): Promise<void> {
  const send = $<HTMLButtonElement>("report-send");
  send.disabled = true;
  $("report-status").hidden = true;
  draft = await api.reportDraft();
  $("report-project-row").hidden = draft.project === null;
  $("report-project-name").textContent = draft.projectTitle ? tr(`（${draft.projectTitle}）`, ` (${draft.projectTitle})`) : "";
  $("report-log-row").hidden = draft.log === "";
  const page = new URL(draft.reportUrl);
  const publicIssue = `${page.origin}${page.pathname}` === DEFAULT_REPORT_PAGE;
  $("report-destination-name").textContent = publicIssue ? tr("Liminalia 公式の不具合報告ページ（GitHub）", "Official Liminalia bug report page (GitHub)") : `${page.host}${page.pathname}`;
  $("report-public").hidden = !publicIssue;
  $("report-destination").hidden = false;
  send.textContent = publicIssue ? tr("GitHub で下書きを開く", "Open draft on GitHub") : tr("報告ページを開く", "Open report page");
  send.disabled = false;
  renderReport();
  $<HTMLTextAreaElement>("report-what").focus();
}

function renderReport(): void {
  $("report-preview").textContent = currentReport();
}

function reportDone(text: string): void {
  const status = $("report-status");
  status.textContent = text;
  status.hidden = false;
}

for (const id of ["report-what", "report-app", "report-project", "report-log"]) $(id).addEventListener("input", renderReport);
$("report-cancel").addEventListener("click", () => show("start"));
$("report-copy").addEventListener("click", () => {
  void api.reportCopy(currentReport()).then(() => reportDone(tr("報告の内容をコピーしました", "Copied the report")));
});
$("report-save").addEventListener("click", () => {
  void api.reportSave(currentReport()).then((saved) => {
    if (saved) reportDone(tr("報告の内容を保存しました", "Saved the report"));
  });
});
$("report-send").addEventListener("click", () => {
  void api.reportSend(currentReport(), reportTitle(reportChoice().what, appLanguage() === "en")).then((r) => {
    if (!r.ok) {
      reportDone(tr("ブラウザを開けませんでした。報告をコピーして、報告先のページに貼り付けてください。", "Couldn't open your browser. Copy the report and paste it on the report page."));
    } else if (r.copied) {
      reportDone(tr("報告ページを開きました。コピーした本文を貼り付けてください。", "The report page is open. Paste the report from the clipboard."));
    } else {
      reportDone(tr("報告ページを開きました", "Opened the report page"));
    }
  });
});
$("title").addEventListener("input", () => void updateWhere());
$("use-ai").addEventListener("change", () => {
  aiTouched = true;
});
$("project-id").addEventListener("input", () => {
  // プロジェクト ID 欄が空に戻された場合は、再びタイトルからの自動生成モードに戻す
  idEdited = $<HTMLInputElement>("project-id").value.trim() !== "";
  checkId();
});
for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="start"]')) radio.addEventListener("change", syncLanguage);
// インポート形式を切り替えた際にインポート元表示を更新する（別形式で選択されたパスは流用しない）
$("import-kind").addEventListener("change", syncLanguage);
$("source-language").addEventListener("change", () => {
  $<HTMLSelectElement>("source-language").dataset.chosen = "1";
});
// 最近使ったプロジェクト一覧は横スクロール配置のため、縦方向のマウスホイール入力も横スクロールに変換する
$("recent-list").addEventListener(
  "wheel",
  (e) => {
    const list = $("recent-list");
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || list.scrollWidth <= list.clientWidth) return;
    e.preventDefault();
    list.scrollLeft += e.deltaY;
  },
  { passive: false },
);
$("choose-import").addEventListener("click", () =>
  void run(async () => {
    const picked = await api.chooseImport(importKind() ?? "tyrano");
    if (!picked) return;
    if ("problem" in picked) {
      const error = $("new-error");
      error.textContent = tr(`${picked.problem.title}。${picked.problem.message} ${picked.problem.next}`, `${picked.problem.title}. ${picked.problem.message} ${picked.problem.next}`);
      error.hidden = false;
      return;
    }
    useImport(picked);
  }),
);
$("choose-parent").addEventListener("click", () =>
  void run(async () => {
    const picked = await api.chooseParent(parent);
    if (!picked) return;
    parent = picked;
    $("parent").textContent = parent;
    await updateWhere();
  }),
);
$("new-form").addEventListener("submit", (e) => {
  e.preventDefault();
  void run(async () => {
    const error = $("new-error");
    error.hidden = true;
    $("create").textContent = tr("作成しています…", "Creating…");
    const form = $<HTMLFormElement>("new-form");
    const [width, height] = $<HTMLSelectElement>("screen").value.split("x").map(Number) as [number, number];
    const kind = startKind();
    const blank = kind === "blank";
    const from = importKind();
    const pick = from && importPick?.kind === from ? importPick : null;
    if (from && !pick) {
      $("create").textContent = tr("作成", "Create");
      error.textContent = tr("インポート元が選ばれていません。「インポート元」の「選択…」から選んでください。", "No import source chosen. Use Choose… next to Import from to pick one.");
      error.hidden = false;
      $("choose-import").focus();
      return;
    }
    // インポート作成時はアセットコピーを伴い時間がかかるためボタンラベルを切り替える
    if (from) $("create").textContent = tr("インポートしています…", "Importing…");
    const id = $<HTMLInputElement>("project-id").value.trim();
    const r = await api.create($<HTMLInputElement>("title").value, parent, {
      screen: { width, height },
      novel: !from && (form.elements.namedItem("style") as RadioNodeList).value === "novel",
      titleScreen: $<HTMLInputElement>("title-screen").checked,
      blank,
      // 「AI を使う」の選択値を渡す（OFF 時のみアプリ側でローカル設定に記録され、今回の選択値が次回の初期値として記憶される）
      ai: $<HTMLInputElement>("use-ai").checked,
      ...(id ? { id } : {}),
      // 原文言語コード（サンプル作成時も選択言語に対応するテンプレートが使用される）
      language: $<HTMLSelectElement>("source-language").value,
      ...(pick ? { importFrom: { kind: pick.kind, root: pick.root } } : {}),
    });
    $("create").textContent = tr("作成", "Create");
    if (!r.ok) {
      error.textContent = tr(`${r.problem.title}。${r.problem.message} ${r.problem.next}`, `${r.problem.title}. ${r.problem.message} ${r.problem.next}`);
      error.hidden = false;
      return;
    }
    // 次回の新規作成に備えてプロジェクト ID の手動編集フラグとインポート元選択状態をリセットする
    idEdited = false;
    // 「AI を使う」は今回選択した値（アプリ側で次回初期値として保存済み）をそのまま維持する
    aiTouched = false;
    $<HTMLInputElement>("project-id").value = "";
    importPick = null;
    importTitle = null;
    show("start");
  });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("panel-start").hidden && $("panel-terms").hidden && !busy) show("start");
});

api.onChange((e) => {
  if (e.theme) setTheme(e.theme);
  if (e.refresh) void refresh();
  if (e.panel) show(e.panel);
});

const initial = new URLSearchParams(location.search).get("panel");
startMotes();
void refresh().then(() => show(current?.termsPending ? "terms" : initial === "new" || initial === "help" || initial === "report" ? initial : "start"));
