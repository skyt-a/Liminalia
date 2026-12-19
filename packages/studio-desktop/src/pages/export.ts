import "./lang.ts";
import { englishBuildLine } from "@liminalia/project/build-lines-en";
import { exportFileNames, fileNameProblems, suggestFileName } from "@liminalia/project/file-names";
import type { VideoScene } from "../shared/video-scenes.ts";
import type { ExportApi, ExportEvent, ExportJobKind, ExportState, ExportTargetId, PackagingId } from "../shared/export-api.ts";
import { appLanguage, tr } from "../shared/i18n.ts";
import { nameProblemEn, nameWhatEn } from "../shared/name-problems-en.ts";
import { guidesFor, type GuideId } from "../shared/export-guide.ts";
import { exportWarnings, type SigningState } from "../shared/release.ts";
import { setTheme } from "./theme.ts";

/**
 * ゲームエクスポートおよび動画書き出し画面のフロントエンドスクリプト（dist/pages/export.html）。
 * メインプロセスとの通信は preload-export が公開する `window.liminaliaExport` のみを使用する。
 * 配色テーマは Studio 側の選択値に同期する（初期値は `?theme=` で受け取り、変更時は `onTheme` で更新）。
 *
 * 画面は設定選択ビュー（対象プラットフォーム、エディション、関連プロジェクト設定、出力先）と実行進捗ビュー（現在のフェーズ、警告件数、出力ファイル一覧、ログ）の 2 段階で構成され、
 * アクションボタン類はウィンドウ下部のフッターに固定表示される。
 * 出力されたブラウザ版はその場で「ブラウザで開く」によるローカル試遊や「通しプレイで確認」（lim playtest 相当）を実行できる。
 */

declare global {
  interface Window {
    liminaliaExport: ExportApi;
  }
}

const api = window.liminaliaExport;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const english = appLanguage() === "en";
const videoMode = new URLSearchParams(location.search).get("mode") === "video";

const LABELS: Record<ExportTargetId, [title: string, note: string]> = {
  browser: [tr("ブラウザ", "Browser"), tr("Web サイトに置いて遊べるフォルダ", "A folder you can put on a website and play")],
  mac: ["Mac", tr("Mac 用アプリ", "Mac app")],
  windows: ["Windows", tr("Windows 用フォルダと zip", "Windows folder and zip")],
  linux: ["Linux", tr("Linux 用フォルダとアーカイブ", "Linux folder and archive")],
  android: ["Android", tr("Android 用アプリ（テスト用。Android Studio が必要）", "Android app (for testing; requires Android Studio)")],
  ios: ["iOS", tr("iOS 用プロジェクト（Xcode で開いて仕上げます）", "iOS project (finish in Xcode)")],
};
const CHOSEN_KEY = "liminalia.export.targets";
/** 前回選択したエディションの保存キー（エクスポート画面はローカルファイルオリジンで全プロジェクト共通のため、outDir ごとにマップで保持する）。 */
const EDITION_KEY = "liminalia.export.edition";
/** 配布アーカイブ形式オプション定義（liminalia.json の build.mac.zip, build.mac.dmg, build.browser.zip）。対応プラットフォーム選択時のみ行内に表示する。 */
const PACKAGING: [id: PackagingId, target: ExportTargetId, title: string][] = [
  ["macZip", "mac", tr("配布用の zip も作る", "Also create a zip for distribution")],
  ["macDmg", "mac", tr("Mac 用インストーラー（dmg）も作る", "Also create a Mac installer (dmg)")],
  ["browserZip", "browser", tr("配布用の zip も作る", "Also create a zip for distribution")],
];

let state: ExportState | null = null;
let videoScenes: VideoScene[] = [];
/** 現在の表示モード（form: 設定選択画面 / running: ジョブ実行中 / done: 完了または中断後）。 */
let view: "form" | "running" | "done" = "form";
/** パッチ作成時にランタイム本体の差分が検出された際、次回実行をアセット・シナリオのみの強制パッチ（--force）にするフラグ。 */
let patchForce = false;
/** 直近のエクスポートで出力されたパス一覧（「通しプレイで確認」実行後も一覧表示を維持するために保持）。 */
let exported: string[] = [];

function chosen(): ExportTargetId[] {
  return [...document.querySelectorAll<HTMLInputElement>("#targets input[data-target-id]:checked")].map((i) => i.value as ExportTargetId);
}

function render(): void {
  if (!state) return;
  $("title").textContent = videoMode ? tr(`「${state.title}」を録画`, `Record "${state.title}"`) : tr(`「${state.title}」を書き出す`, `Export "${state.title}"`);
  $("game-form").hidden = videoMode;
  $("video-form").hidden = !videoMode;
  renderTargets();
  renderChoices();
  renderSettings();
  renderOutDir();
  sync();
}

/** 出力先プラットフォーム一覧を描画する。選択不可の環境では理由を表示し、Mac とブラウザ版は選択中に配布アーカイブ形式オプションを展開表示する。 */
function renderTargets(): void {
  if (!state) return;
  let remembered: ExportTargetId[] = ["browser"];
  try {
    remembered = JSON.parse(localStorage.getItem(CHOSEN_KEY) ?? '["browser"]') as ExportTargetId[];
  } catch {
    // 保存値の読み取りに失敗した場合はデフォルトのブラウザ版のみを選択状態にする
  }
  $("targets").replaceChildren(
    ...state.targets.map((t) => {
      const [title, note] = LABELS[t.id];
      const input = el("input", { type: "checkbox", value: t.id, checked: t.available && remembered.includes(t.id) });
      input.dataset.targetId = t.id;
      input.addEventListener("change", () => {
        try {
          localStorage.setItem(CHOSEN_KEY, JSON.stringify(chosen()));
        } catch {
          // localStorage への保存失敗は無視する
        }
        sync();
      });
      const row = el("div", { className: `export-target${t.available ? "" : " is-off"}` }, el("label", { className: "export-row export-target-main" }, input, el("b", { className: "export-target-name" }, title), el("span", { className: "export-row-value export-target-note" }, t.available ? note : (t.note ?? ""))));
      const packs = PACKAGING.filter(([, target]) => target === t.id);
      if (t.available && packs.length > 0) {
        row.append(
          el(
            "div",
            { className: "export-target-packs" },
            ...packs.map(([id, , text]) => {
              const box = el("input", { type: "checkbox", checked: state!.packaging[id] });
              box.addEventListener("change", () => {
                if (state) state.packaging[id] = box.checked;
                void api.setPackaging(id, box.checked);
              });
              return el("label", { className: "export-pack" }, box, el("span", {}, text));
            }),
          ),
        );
      }
      return row;
    }),
  );
}

/** エディション（build.variants）および Steam ビルド設定（build.steam）の選択欄を描画する（プロジェクトに未定義の場合は非表示）。 */
function renderChoices(): void {
  if (!state) return;
  const option = (value: string, text: string) => el("option", { value, textContent: text });
  const editions = state.editions;
  $("edition-field").hidden = editions.length === 0;
  const edition = $<HTMLSelectElement>("edition");
  edition.replaceChildren(option("", tr("標準", "Standard")), ...editions.map((name) => option(name, name)));
  let remembered = "";
  try {
    remembered = (JSON.parse(localStorage.getItem(EDITION_KEY) ?? "{}") as Record<string, string>)[state.outDir] ?? "";
  } catch {
    // 保存値の読み取りに失敗した場合は標準エディション（空文字列）にする
  }
  edition.value = editions.includes(remembered) ? remembered : "";
  const steam = state.steam;
  $("steam-field").hidden = !steam;
  if (steam) {
    const label = steam.integration ? tr("既定", "Default") : tr("配信のみ", "Distribution only");
    $<HTMLSelectElement>("steam").replaceChildren(
      option("", tr(`${label}（App ID ${steam.appId}）`, `${label} (App ID ${steam.appId})`)),
      ...Object.entries(steam.variants).map(([name, id]) => option(name, tr(`${name}（App ID ${id}）`, `${name} (App ID ${id})`))),
      option("off", tr("Steam 向けにしない", "Non-Steam build")),
    );
  }
}

$("steam").addEventListener("change", sync);
$("install-steam").addEventListener("click", async () => {
  const button = $<HTMLButtonElement>("install-steam");
  button.disabled = true;
  const label = button.textContent;
  button.textContent = tr("追加中…", "Installing…");
  try {
    if (await api.installSteam() && state?.steam) state.steam.installed = true;
  } finally {
    button.disabled = false;
    button.textContent = label;
    sync();
  }
});

$("edition").addEventListener("change", () => {
  if (!state) return;
  try {
    const all = JSON.parse(localStorage.getItem(EDITION_KEY) ?? "{}") as Record<string, string>;
    all[state.outDir] = $<HTMLSelectElement>("edition").value;
    localStorage.setItem(EDITION_KEY, JSON.stringify(all));
  } catch {
    // localStorage への保存失敗は無視する
  }
});

/** コード署名設定の現在状態ラベルと要確認警告フラグを返す。 */
function signingText(platform: "mac" | "windows", s: SigningState): [value: string, warn: boolean] {
  if (s.state === "off") return [platform === "mac" ? tr("配布用の署名なし（自分の Mac での確認向け）", "Not signed for distribution (for local testing)") : tr("しない", "Off"), false];
  if (s.state === "problem") {
    if (platform === "mac") return [tr("Apple の確認用アカウント情報が不足しています", "Apple notarization credentials are incomplete"), true];
    if (s.detail === "{file}") return [tr("署名コマンドの設定に不備があります", "The signing command setting is incomplete"), true];
    return [/^[A-Z_][A-Z0-9_]*$/.test(s.detail) ? tr("署名用証明書のパスワードが設定されていません", "The signing certificate password isn't set") : tr("署名用の証明書ファイルが見つかりません", "The signing certificate file wasn't found"), true];
  }
  if (platform === "mac") return [s.notarize ? tr("配布用に署名し、Apple の確認を受ける", "Signed for distribution and notarized by Apple") : tr("配布用に署名する（Apple の確認はなし）", "Signed for distribution (without Apple notarization)"), false];
  return [s.via === "command" ? tr("外部ツールで署名する", "Signed with an external tool") : tr("証明書で署名する", "Signed with a certificate"), false];
}

/** エクスポートに関連するプロジェクト設定一覧を描画する。各行をクリックすると Studio ウィンドウ側の該当設定セクションを開く（フォーカス復帰時に再取得）。 */
function renderSettings(): void {
  if (!state) return;
  const s = state.settings;
  const r = state.release;
  const where = s.savesLocation === "portable" ? tr("ゲーム本体と同じフォルダ", "Same folder as the game") : tr("PC の標準の保存先", "Standard PC save folder");
  const icon: [string, boolean] = !r.icon.path ? [tr("未設定", "Not set"), true] : r.icon.found ? [r.icon.path, false] : [tr(`${r.icon.path} が見つかりません`, `${r.icon.path} wasn't found`), true];
  /** target 指定がある行は該当プラットフォーム選択時のみ表示する。warn: true は配布前に確認すべき未設定・不備項目を表す。 */
  interface Row {
    label: string;
    value: string;
    path: string;
    warn?: boolean;
    target?: ExportTargetId;
  }
  const signing = (label: string, platform: "mac" | "windows", st: SigningState, path: string): Row => {
    const [value, warn] = signingText(platform, st);
    return { label, value, path, warn, target: platform };
  };
  const rows: Row[] = [
    { label: tr("バージョン", "Version"), value: r.version ?? tr("未設定（1.0.0 で書き出します）", "Not set (exported as 1.0.0)"), path: "version" },
    { label: tr("アイコン", "Icon"), value: icon[0], path: "build.icon", warn: icon[1] },
    ...(r.mac ? [signing(tr("Mac 版の署名", "Mac signing"), "mac", r.mac, "build.mac.signIdentity")] : []),
    signing(tr("Windows 版の署名", "Windows signing"), "windows", r.windows, "build.windows.sign.pfx"),
    { label: tr("暗号化", "Encryption"), value: s.encrypt ? tr("素材とシナリオを暗号化する", "Assets and scripts are encrypted") : tr("しない", "Off"), path: "build.encrypt" },
    { label: tr("セーブデータの保存先", "Save location"), value: where, path: "saves.location" },
    { label: tr("セーブデータの保護", "Save protection"), value: s.savesProtect ? tr("暗号化して保存する", "Saved in an unreadable form") : tr("しない", "Off"), path: "saves.protect" },
  ];
  $("settings").replaceChildren(
    ...rows.map(({ label, value, path, warn, target }) => {
      const b = el("button", { type: "button", className: `export-row is-link${warn ? " is-warn" : ""}`, title: tr("プロジェクト設定で変更", "Change in project settings") }, el("span", { className: "export-row-name" }, label), el("span", { className: "export-row-value" }, value));
      b.dataset.path = path;
      if (target) b.dataset.target = target;
      b.addEventListener("click", () => void api.openSetting(path));
      return b;
    }),
  );
}

function renderOutDir(): void {
  if (!state) return;
  $("where").textContent = state.outDir;
  $("where").title = state.outDir;
  $("open-out").hidden = !state.outDirExists;
}
$("open-out").addEventListener("click", () => state && void api.reveal(state.outDir));

// Studio ウィンドウ側で設定を変更してこのウィンドウへ戻ってきた際に最新状態を再取得する
window.addEventListener("focus", () => {
  if (view === "running") return;
  if (videoMode && state && videoScenes.length > 0 && view === "form") void loadVideoScenes();
  void api.state().then((s) => {
    if (!state) return;
    state.settings = s.settings;
    state.release = s.release;
    state.outDirExists = s.outDirExists;
    renderSettings();
    renderOutDir();
    sync();
  });
});

/** ファイル名バリデーションのエラー文言を整形する（英語 UI 時は英語メッセージへ変換してカンマ区切りで連結）。 */
const shownProblems = (messages: readonly string[]) => (english ? messages.map(nameProblemEn).join(", ") : messages.join("、"));

/**
 * 選択中のプラットフォームに対して出力ファイル名（build.executableName、未設定時はタイトル）が有効か検証する。
 * 使えない文字が含まれる場合はその場で理由と出力ファイル名入力欄を表示し（エクスポート開始時に build.executableName へ保存）、入力値が有効かを返す。
 */
function checkNames(): boolean {
  if (!state) return true;
  const OS = { windows: "Windows", mac: "Mac", linux: "Linux" } as const;
  const bad = exportFileNames(state.names, chosen(), state.host).filter((n) => n.problems.some((p) => p.level === "error"));
  const box = $("names");
  const input = $<HTMLInputElement>("name");
  if (bad.length === 0) {
    box.hidden = true;
    return true;
  }
  $("names-problem").textContent = [
    tr("書き出すファイルの名前に使えない文字があります。書き出すファイル名を指定してください。", "The file name can't be used. Choose an output file name."),
    ...bad.flatMap((n) =>
      n.problems
        .filter((p) => p.level === "error")
        .map((p) => (english ? `${nameWhatEn(n.what)} "${n.name}" (${OS[n.platform]}): ${nameProblemEn(p.message)}` : `${n.what}「${n.name}」（${OS[n.platform]}）: ${p.message}`)),
    ),
  ].join("\n");
  if (box.hidden) input.value = suggestFileName(state.names.build?.executableName ?? state.names.title, state.names.id);
  box.hidden = false;
  // 追加入力欄では全デスクトップ OS（Windows / Mac / Linux）で共通して有効なファイル名のみ許可する
  const problems = (["windows", "mac", "linux"] as const).flatMap((p) => fileNameProblems(input.value, p).filter((x) => x.level === "error").map((x) => x.message));
  $("name-error").textContent = shownProblems([...new Set(problems)]);
  return problems.length === 0;
}

/** 現在の view と選択状態に合わせて各セクションの表示・非表示およびボタンの活性状態を同期する。 */
function sync(): void {
  const form = view === "form";
  $("form").hidden = !form;
  $("progress").hidden = form;
  $("bar").hidden = view !== "running";
  $("patch").hidden = !form || videoMode;
  $("start").hidden = !form || videoMode;
  $("video-record").hidden = !form || !videoMode;
  $<HTMLButtonElement>("video-record").disabled = videoScenes.length === 0;
  $("back").hidden = view !== "done";
  $("cancel").hidden = view !== "running";
  $("close").hidden = view !== "done" || patchForce;
  $("force").hidden = view !== "done" || !patchForce;
  const namesOk = checkNames();
  const needsSteam = state?.steam?.integration && !state.steam.installed && $<HTMLSelectElement>("steam").value !== "off" && chosen().some((t) => t === "mac" || t === "windows" || t === "linux");
  $("steam-plugin").hidden = !needsSteam;
  $<HTMLButtonElement>("start").disabled = chosen().length === 0 || !namesOk || !!needsSteam;
  // 配布アーカイブ形式オプションやコード署名設定の行は、対応するプラットフォームが選択されている場合のみ表示する
  const targets = new Set(chosen());
  document.querySelectorAll<HTMLElement>(".export-target").forEach((row) => {
    const id = row.querySelector<HTMLInputElement>("input[data-target-id]")?.value as ExportTargetId | undefined;
    const on = !!id && targets.has(id);
    row.classList.toggle("is-on", on);
    const packs = row.querySelector<HTMLElement>(".export-target-packs");
    if (packs) packs.hidden = !on;
  });
  document.querySelectorAll<HTMLElement>("#settings [data-target]").forEach((row) => {
    row.hidden = !targets.has(row.dataset.target as ExportTargetId);
  });
  document.querySelectorAll<HTMLInputElement>("#targets input[data-target-id]").forEach((i) => {
    i.disabled = !state?.targets.find((x) => x.id === i.value)?.available;
  });
}

/** 進捗表示ビューへ切り替える。what は実行対象ラベル（プラットフォーム名または「パッチ」等）。 */
function begin(what: string, status: string): void {
  view = "running";
  $("what").textContent = what;
  $("log").textContent = "";
  $("outputs").replaceChildren();
  $("outputs").hidden = true;
  $("warnings").hidden = true;
  $<HTMLDetailsElement>("log-box").open = false;
  $("status").classList.remove("is-error");
  $("status").textContent = status;
  sync();
}

/** ビルドプロセスが出力する日本語の進捗ログ行を、英語 UI 時は対応する英語表現へ変換する。 */
const shownLine = (text: string): string => (english ? englishBuildLine(text) : text);

/** 出力パスがブラウザ版のディレクトリ出力（`<出力先>/browser/<id>`、.zip 以外）かどうかを判定する（メインプロセス側でも index.html の実在を検証）。 */
const isBrowserBuild = (path: string) => /[\\/]browser[\\/][^\\/]+$/.test(path) && !/\.zip$/i.test(path);

/** 出力成果物 1 件分の行要素を生成する。ブラウザ版ディレクトリには「ブラウザで開く」と「通しプレイで確認」ボタンを併設する。 */
function outputRow(path: string): HTMLElement {
  const reveal = state?.host === "mac" ? tr("Finder で表示", "Show in Finder") : state?.host === "windows" ? tr("エクスプローラーで表示", "Show in Explorer") : tr("フォルダで表示", "Show in folder");
  const action = (text: string, run: () => void, cls = "") => {
    const b = el("button", { type: "button", className: `export-row-action${cls}` }, text);
    b.addEventListener("click", run);
    return b;
  };
  const row = el("div", { className: "export-row", title: path }, el("span", { className: "export-row-value export-path" }, path.split(/[\\/]/).slice(-2).join("/")));
  if (isBrowserBuild(path)) {
    row.append(
      action(tr("ブラウザで開く", "Open in browser"), () => {
        void api.openInBrowser(path).then((error) => {
          if (error) showStatus(error, true);
        });
      }, " is-open"),
      action(tr("通しプレイで確認", "Run a playthrough"), () => {
        begin(tr("通しプレイ", "Playthrough"), tr("開始しています…", "Starting…"));
        void api.playtest(path);
      }, " is-playtest"),
    );
  }
  row.append(action(reveal, () => void api.reveal(path)));
  return el("li", {}, row);
}

/** 公開・配布手順ガイド（公式ドキュメントを既定ブラウザで開くリンク行）を生成する。 */
function guideRow(id: GuideId): HTMLElement {
  const label = id === "web" ? tr("Web で公開する手順", "How to publish on the web") : tr("配布の手順", "How to distribute");
  const row = el("button", { type: "button", className: "export-row is-link export-guide" }, el("span", { className: "export-row-value" }, label));
  row.dataset.guide = id;
  row.addEventListener("click", () => void api.openGuide(id));
  return el("li", {}, row);
}

function showStatus(text: string, error: boolean): void {
  $("status").textContent = text;
  $("status").classList.toggle("is-error", error);
}

/** ジョブ完了時のステータスメッセージを返す。 */
function doneText(kind: ExportJobKind, ok: boolean, message: string | undefined): string {
  if (kind === "video") return ok ? tr("録画が完了しました", "Recording completed") : (message || tr("録画を停止しました", "Recording stopped"));
  if (!ok) return message ? shownLine(message) : kind === "patch" ? tr("パッチを作れませんでした", "Couldn't make the patch") : tr("書き出しを中止しました", "Export stopped");
  if (kind === "playtest") return tr("通しプレイで最後まで進みました", "The playthrough reached the end");
  if (kind === "patch") return tr("パッチを作りました", "Made the patch");
  return tr("書き出しが完了しました", "Exported");
}

/** ビルドプロセスからの進捗イベントを処理し、`● ` で始まるフェーズ見出し行をステータス欄に反映する。 */
function onEvent(e: ExportEvent): void {
  const log = $("log");
  if (e.type === "line") {
    const text = shownLine(e.text);
    log.textContent += `${text}\n`;
    log.scrollTop = log.scrollHeight;
    const step = /^● (.+)$/.exec(text.trim());
    if (step) $("status").textContent = `${step[1]}…`;
    return;
  }
  view = "done";
  showStatus(doneText(e.kind, e.ok, e.message), !e.ok);
  // パッチ作成でランタイム本体や設定の変更により拒否された場合、次回シナリオ・アセットのみのパッチ作成（--force）を選択可能にする
  if (e.kind === "patch" && !e.ok && log.textContent?.includes("--force")) {
    patchForce = true;
    $("status").textContent = tr("ゲーム本体やプロジェクト設定が前の書き出しから変わっているため、パッチだけでは反映できません。本体を配り直すか、シナリオと素材だけのパッチを作成してください", "The game itself or project settings changed since the previous export, so a patch can't cover it. Distribute a full build, or create a patch with scripts and assets only");
  }
  // エクスポート成功時もビルド中の警告件数と一覧を展開可能なサマリーとして表示する
  if (e.kind === "export") {
    exported = e.ok ? e.outputs : [];
    renderWarnings(exportWarnings((log.textContent ?? "").split("\n")));
  }
  const shown = e.kind === "playtest" ? [...exported, ...e.outputs] : e.outputs;
  // エクスポート完了後は出力対象に応じた公開・配布ガイドへのリンク行を末尾に並べる
  const guides = e.kind === "export" || e.kind === "playtest" ? guidesFor(exported) : [];
  $("outputs").replaceChildren(...shown.map(outputRow), ...guides.map(guideRow));
  $("outputs").hidden = shown.length === 0;
  if (!e.ok) $<HTMLDetailsElement>("log-box").open = true;
  if (state) state.outDirExists = true;
  sync();
}

/** 「警告 N 件」の折りたたみ一覧を描画する（英語 UI 時は各警告行を英語表記に変換して表示）。 */
function renderWarnings(w: { count: number; items: string[] }): void {
  const box = $<HTMLDetailsElement>("warnings");
  box.hidden = w.count === 0;
  if (w.count === 0) return;
  $("warnings-count").textContent = tr(`警告 ${w.count} 件`, `${w.count} ${w.count === 1 ? "warning" : "warnings"}`);
  $("warnings-list").replaceChildren(...w.items.slice(0, 50).map((line) => el("li", {}, shownLine(line))));
  box.open = w.count <= 5;
}

$("name").addEventListener("input", () => sync());
$("start").addEventListener("click", async () => {
  const list = chosen();
  if (list.length === 0) return;
  // 出力ファイル名入力欄が表示されている場合は、エクスポート開始前に build.executableName へ保存する
  if (!$("names").hidden && state) {
    const name = $<HTMLInputElement>("name").value;
    const error = await api.setName(name);
    if (error) {
      $("name-error").textContent = shownProblems(error.split("\n"));
      return;
    }
    state.names = { ...state.names, build: { ...state.names.build, executableName: name } };
    $("names").hidden = true;
  }
  const edition = state?.editions.length ? $<HTMLSelectElement>("edition").value : "";
  const steam = state?.steam ? $<HTMLSelectElement>("steam").value : "";
  begin([...list.map((t) => LABELS[t][0]), ...(edition ? [edition] : []), ...($<HTMLInputElement>("feedback").checked ? [tr("テスト版", "Test build")] : [])].join(tr("、", ", ")), tr("開始しています…", "Starting…"));
  const feedback = $<HTMLInputElement>("feedback").checked;
  void api.start(list, steam || undefined, edition || undefined, feedback);
});
function syncVideoOptions(): void {
  const split = $<HTMLSelectElement>("video-split").value;
  const mode = $<HTMLSelectElement>("video-mode");
  if (split === "none") mode.value = "new";
  $("video-mode-row").hidden = split === "none";
  $("video-redo-row").hidden = split === "none" || mode.value !== "redo";
}
$("video-split").addEventListener("change", syncVideoOptions);
$("video-mode").addEventListener("change", syncVideoOptions);
function selectLabels(fileId: "start" | "end", preferred = ""): void {
  const file = $<HTMLSelectElement>(`video-${fileId}`).value;
  const selector = $<HTMLSelectElement>(fileId === "start" ? "video-start-label" : "video-until");
  const labels = videoScenes.find((scene) => scene.file === file)?.labels ?? [];
  selector.replaceChildren(el("option", { value: "" }, fileId === "start" ? tr("先頭から", "From the beginning") : tr("シナリオの最後まで", "To the end of the script")), ...labels.map((label) => el("option", { value: label.name }, `#${label.name}`)));
  selector.value = labels.some((label) => label.name === preferred) ? preferred : "";
}
async function loadVideoScenes(): Promise<void> {
  try {
    const scenes = await api.videoScenes();
    const initial = videoScenes.length === 0;
    videoScenes = scenes;
    const start = $<HTMLSelectElement>("video-start");
    const end = $<HTMLSelectElement>("video-end");
    const [entryFile, entryLabel] = (state?.entry ?? "").split("#");
    const startFile = start.value || entryFile || "";
    const startLabel = initial ? (entryLabel ?? "") : $<HTMLSelectElement>("video-start-label").value;
    const endFile = end.value || startFile;
    const endLabel = $<HTMLSelectElement>("video-until").value;
    for (const select of [start, end]) select.replaceChildren(...scenes.map((scene) => el("option", { value: scene.file }, scene.file)));
    start.value = scenes.some((scene) => scene.file === startFile) ? startFile : (scenes[0]?.file ?? "");
    end.value = scenes.some((scene) => scene.file === endFile) ? endFile : start.value;
    selectLabels("start", startLabel);
    selectLabels("end", endLabel);
    $("video-scenes-error").hidden = scenes.length > 0;
    $("video-scenes-error").textContent = scenes.length ? "" : tr("シナリオがありません", "There are no scripts");
  } catch (error) {
    console.error(error);
    videoScenes = [];
    $("video-scenes-error").hidden = false;
    $("video-scenes-error").textContent = tr("シナリオ一覧を読み込めませんでした。プロジェクトを開き直してからもう一度お試しください", "Could not load the script list. Reopen the project and try again");
  }
  sync();
}
$("video-start").addEventListener("change", () => { selectLabels("start"); });
$("video-end").addEventListener("change", () => { selectLabels("end"); });
$("video-range").addEventListener("change", () => {
  const range = $<HTMLSelectElement>("video-range").value;
  $("video-pages-row").hidden = range !== "pages";
  $("video-end-row").hidden = range !== "end";
  $("video-until-row").hidden = range !== "end";
});
$("video-record").addEventListener("click", () => {
  const input = (id: string) => $<HTMLInputElement>(`video-${id}`);
  const select = (id: string) => $<HTMLSelectElement>(`video-${id}`);
  const split = select("split").value as "none" | "file" | "chapter";
  const mode = select("mode").value as "new" | "resume" | "redo";
  const chosenRange = select("range").value;
  const until = select("until").value;
  const range: "label" | "file" | "pages" | "all" = chosenRange === "end" ? (until ? "label" : "file") : chosenRange as "pages" | "all";
  const start = select("start").value + (select("start-label").value ? `#${select("start-label").value}` : "");
  const options = { range, showLine: input("show-line").checked, avoidBadEndings: input("avoid-bad").checked, start, endFile: select("end").value, out: input("out").value.trim(), split, mode,
    redo: input("redo").valueAsNumber, pages: input("pages").valueAsNumber, readMs: input("read").valueAsNumber,
    auto: input("auto").checked, audio: input("audio").checked, until, choose: input("choose").value.trim() };
  begin(tr("動画の録画", "Video recording"), tr("開始しています…", "Starting…"));
  void api.recordVideo(options);
});
$("cancel").addEventListener("click", () => void api.cancel());
$("back").addEventListener("click", () => {
  view = "form";
  patchForce = false;
  sync();
});
$("close").addEventListener("click", () => window.close());

// パッチ作成: 比較元の過去ビルドを選択して差分パッチを生成する（本体変更時はコンテンツ限定パッチへの切り替えに対応）
function makePatch(): void {
  const force = patchForce;
  patchForce = false;
  begin(force ? tr("パッチ（中身だけ）", "Patch (content only)") : tr("パッチ", "Patch"), tr("前の書き出しを選択してください…", "Choose the previous export…"));
  void api.patch(force).then(() => {
    // フォルダ選択ダイアログがキャンセルされた場合（ログ出力なしのまま戻った場合）は設定画面へ戻す
    if (view === "running" && !$("log").textContent) {
      view = "form";
      sync();
    }
  });
}
$("patch").addEventListener("click", makePatch);
$("force").addEventListener("click", makePatch);

// ジョブ未実行時は Escape キーでウィンドウを閉じる（実行中は誤操作による中断確認ダイアログを避けるため無効）
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && view !== "running" && !(e.target instanceof HTMLSelectElement)) window.close();
});

api.onEvent(onEvent);
api.onTheme(setTheme);

void api.state().then((s) => {
  state = s;
  render();
  if (videoMode) void loadVideoScenes();
  if (s.running) {
    // ジョブ実行中にウィンドウが開き直された場合（言語変更やプロジェクト再オープン時）は蓄積済みログを再生して進捗画面を復元する
    begin("", tr("書き出しています…", "Exporting…"));
    for (const text of s.log) onEvent({ type: "line", text });
  }
});
