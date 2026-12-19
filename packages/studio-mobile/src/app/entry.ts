import "./theme.ts";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import type { PluginsInfo } from "../protocol.ts";
import { FOLDER_KEY } from "../folder-key.ts";
import { kvGet, kvSet } from "../sw/db.ts";
import { english, tr } from "../lang.ts";
import { mobileApi } from "./api.ts";
import { entryLinks, resetLink } from "./entry-links.ts";
import { connectStudioWorker } from "./worker-update.ts";
import { studioLoading } from "../../../studio/src/client/loading-screen.ts";
import { draftKeys, savedDrafts } from "../../../studio/src/client/unsaved-backup.ts";
import "../../../studio/src/client/fonts.css";
import "./entry.css";

const app = document.getElementById("app")!;
if (english) document.documentElement.lang = "en";
declare global {
  interface Window {
    showDirectoryPicker(options?: { mode?: "read" | "readwrite"; id?: string }): Promise<FileSystemDirectoryHandle>;
  }
  interface FileSystemHandle {
    queryPermission(options?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
    requestPermission(options?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") e.className = String(v);
    else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c !== null) e.append(c);
  return e;
}

function show(...children: (Node | string | null)[]): void {
  app.replaceChildren(...children.filter((c): c is Node | string => c !== null));
}

const errorLine = (text: string) => el("p", { class: "error", role: "alert" }, text);
const busy = (text: string) => show(studioLoading(text));
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

function showEntry(title: string, ...children: (Node | null)[]): void {
  show(el("div", { class: "project-entry" },
    el("div", { class: "project-entry-art" },
      el("img", { src: "/sample-hero.webp", alt: "" }),
      el("p", { class: "project-entry-art-caption" },
        el("span", {}, tr("サンプル作品", "Sample project")), tr("星を待つ丘", "The Hill That Awaits the Stars"))),
    el("section", { class: "project-entry-panel", "aria-labelledby": "project-entry-title" },
      el("header", { class: "project-entry-brand" },
        el("img", { src: "/icon.svg", alt: "", width: 32, height: 32 }), "Liminalia Studio"),
      el("div", { class: "project-entry-content" },
        el("h1", { id: "project-entry-title" }, title),
        ...children),
      el("nav", { class: "project-entry-links", "aria-label": tr("このアプリについて", "About this app") },
        ...entryLinks(english).map(({ label, ...attrs }) => el("a", attrs, label)),
        el("a", { href: resetLink(english).href }, resetLink(english).label))),
  ));
}

/** 控えは読取専用。別作品や旧形式の原稿を、いま開いている作品に自動で入れない。 */
function showDrafts(recent: string | null): void {
  const drafts = savedDrafts();
  const list = el("select", { class: "entry-drafts", "aria-label": tr("原稿の控え", "Saved drafts") });
  for (const draft of drafts) {
    const time = draft.at ? new Date(draft.at).toLocaleString(english ? "en" : "ja") : "";
    const source = draft.legacy ? tr("旧形式", "Legacy") : "";
    list.append(el("option", {}, [draft.label, time, source].filter(Boolean).join("  ")));
  }
  const body = el("textarea", { class: "entry-drafts", readonly: true, rows: 9, spellcheck: "false", translate: "no", "aria-label": tr("控えの本文", "Draft text") });
  const select = () => { body.value = drafts[list.selectedIndex]?.text ?? ""; };
  list.onchange = select;
  select();
  showEntry(tr("未保存の原稿", "Unsaved drafts"),
    el("p", { class: "note" }, drafts.length ? tr(
      "別のフォルダにある作品の控えも含みます。本文を確認し、必要な部分をコピーしてください。作品には書き込みません。",
      "Drafts may belong to other folders. Check the text and copy what you need. This view does not write to your project.",
    ) : tr("読み取れる控えがありません。", "No readable drafts are available.")),
    drafts.length ? list : null,
    drafts.length ? body : null,
    el("div", { class: "project-entry-actions" },
      drafts.length ? el("button", { type: "button", class: "primary", onclick: () => { body.focus(); body.select(); } }, tr("本文を選択", "Select text")) : null,
      el("button", { type: "button", class: "secondary", onclick: () => showProjects(recent) }, tr("作品選択に戻る", "Back to project picker"))));
}

function showProjects(recent: string | null, error?: string): void {
  const canPick = typeof window.showDirectoryPicker === "function";
  const pick = async () => {
    try {
      const handle = await window.showDirectoryPicker({ mode: "readwrite", id: "liminalia-project" });
      await kvSet(FOLDER_KEY, handle);
      await enterFolder(handle.name);
    } catch (e) {
      // ユーザーがフォルダ選択ダイアログをキャンセルしただけの場合はエラー表示しない
      if ((e as DOMException).name !== "AbortError") showProjects(recent, message(e));
    }
  };
  const again = async () => {
    try {
      const handle = await kvGet<FileSystemDirectoryHandle>(FOLDER_KEY);
      if (!handle) return void pick();
      if ((await handle.requestPermission({ mode: "readwrite" })) !== "granted") return;
      await enterFolder(handle.name);
    } catch (e) {
      showProjects(recent, message(e));
    }
  };
  const openFolder = tr("PC のフォルダを開く", "Open a folder on your computer");
  const openRecent = recent && canPick ? el("button", {
    class: "entry-recent", type: "button", "aria-label": tr(`フォルダ「${recent}」を開き直す`, `Reopen the folder "${recent}"`), onclick: () => void again(),
  }, el("span", { class: "entry-folder-icon", "aria-hidden": "true" }),
    el("span", { class: "entry-recent-copy" }, el("small", {}, tr("前回のフォルダ", "Last folder")), el("strong", {}, recent)),
    el("span", { class: "entry-arrow", "aria-hidden": "true" }, "↗")) : null;
  showEntry(tr("プロジェクトを開く", "Open a project"),
    el("p", { class: "note" }, canPick
      ? tr("liminalia.json が入っているプロジェクトフォルダを選択します。", "Choose the project folder that contains liminalia.json.")
      : tr("スマホでは Mac の Studio の「スマホと接続」から QR コードを読み取ってください。PC の Chrome または Edge ではフォルダを直接開けます。", "On a phone, scan the QR code from Connect phone in Studio on your Mac. On a computer, open a folder in Chrome or Edge.")),
    error ? errorLine(error) : null,
    draftKeys().length ? el("button", { class: "secondary", type: "button", onclick: () => showDrafts(recent) }, tr("未保存の原稿を確認", "Review unsaved drafts")) : null,
    canPick ? el("div", { class: "project-entry-actions" }, openRecent,
      el("button", { class: openRecent ? "secondary" : "primary", type: "button", onclick: () => void pick() }, openFolder)) : null,
    canPick ? el("p", { class: "entry-privacy" }, tr("プロジェクトのファイルは、この端末の中で直接開いて保存します。", "Your project files are read and written on this device.")) : null);
}

async function enterFolder(folder: string): Promise<void> {
  busy(tr(`「${folder}」を開いています…`, `Opening “${folder}”…`));
  await mobileApi.openFolder();
  const info = await mobileApi.plugins();
  if (info.plugins.length > 0 && info.consent === null) return pluginScreen(info);
  location.replace(STUDIO_PAGE);
}

async function pluginScreen(info: PluginsInfo): Promise<void> {
  busy(tr("プラグインの内容を確認しています…", "Checking the plugin files…"));
  let error: string | undefined;
  const review = await import("./plugins.ts").then((m) => m.reviewPlugins(info)).catch((e: unknown) => {
    // 組み立てられないときも、プラグインを使わずに制作画面を開けるようにする。
    error = message(e);
    return null;
  });
  const decide = async (allow: boolean) => {
    busy(tr("制作画面を準備しています…", "Preparing the workspace…"));
    try {
      await mobileApi.pluginConsent(allow && review ? { allow: true, stamp: info.stamp, ...review } : { allow: false, stamp: info.stamp });
      location.replace(STUDIO_PAGE);
    } catch (e) {
      // 確認中にフォルダやファイルが変わった場合、同じ版への許可を再送しない。
      showEntry(tr("もう一度内容を確認してください", "Check the plugins again"), errorLine(message(e)),
        el("button", { class: "primary", onclick: () => location.assign("/app/?choose=1") }, tr("フォルダを開き直す", "Reopen folder")));
    }
  };
  const files = new Set([...(review?.bundle.inputs ?? []), ...(review?.distribution?.inputs ?? [])].filter(([, hash]) => hash !== null).map(([path]) => path));
  showEntry(tr("プロジェクトのプラグインを実行しますか？", "Run the project's plugins?"),
    el("p", { class: "note" }, tr("実行すると、このプロジェクトのカスタムコマンドをチェックし、プレビューに反映できます。", "Running these plugins enables custom commands in checks and previews.")),
    el("ul", { class: "entry-plugin-list" }, ...info.plugins.map(({ spec }) =>
      el("li", {}, spec === "." ? tr("プロジェクトフォルダそのもの", "The project folder itself") : spec))),
    files.size ? el("details", {}, el("summary", {}, tr(`確認したファイル ${files.size} 件`, `${files.size} files checked`)),
      el("ul", { class: "entry-plugin-list" }, ...[...files].sort().map((path) => el("li", {}, path)))) : null,
    el("p", { class: "note" }, tr("プラグインは、このアプリと同じ権限で動きます。開いているフォルダの中のファイルを見たり書き換えたりできるうえ、別のプロジェクトの設定や、これから書き出すゲームにも手を加えられます。自分や信頼できる人が書いたコードのときだけ選んでください。",
      "Plugins run with the same access as this app. They can read and write the open folder, and can also change settings for your other projects and the games you export later. Choose this only for code written by you or someone you trust.")),
    error ? errorLine(error) : null,
    el("div", { class: "project-entry-actions" },
      review ? el("button", { class: "primary", onclick: () => void decide(true) }, tr("実行する", "Run")) : el("button", { class: "primary", onclick: () => location.assign("/app/?choose=1") }, tr("フォルダを開き直す", "Reopen folder")),
      el("button", { class: "secondary", "aria-describedby": "entry-plugin-decline", onclick: () => void decide(false) }, tr("実行しない", "Don't run"))),
    el("p", { class: "entry-privacy", id: "entry-plugin-decline" }, tr("実行しない場合は、カスタムコマンドが未定義として表示されます。", "Custom commands are reported as unknown when plugins are turned off.")),
  );
}

async function main(): Promise<void> {
  busy(tr("準備しています", "Getting ready"));
  try {
    if (!("serviceWorker" in navigator)) throw new Error(tr("このブラウザでは使えません。最新の Chrome、Edge、または Safari などの対応ブラウザで開いてください。", "This browser isn't supported. Open Studio in a current browser such as Chrome, Edge, or Safari."));
    await connectStudioWorker(navigator.serviceWorker);
    const session = await mobileApi.session();
    if (session.folder && !new URLSearchParams(location.search).has("choose")) {
      // 再度開いたフォルダでもプラグイン実行への同意が未回答なら先に確認画面を出す（実行許可はフォルダの実体とプラグインの内容ごとに保持）。
      // 権限失効や別タブでのクローズによりフォルダを開けない場合はそのまま Studio 画面へ遷移させ、Service Worker 側のリダイレクトで選択画面へ戻す
      const info = await mobileApi.plugins().catch(() => {
        // フォルダ未オープン時は null とし、後続の Studio 画面遷移時に Service Worker が選択画面へリダイレクトする
        return null;
      });
      if (info && info.plugins.length > 0 && info.consent === null) return pluginScreen(info);
      return location.replace(STUDIO_PAGE);
    }
    const recent = session.waitingFolder ?? (await kvGet<FileSystemDirectoryHandle>(FOLDER_KEY))?.name ?? null;
    showProjects(recent);
  } catch (e) {
    showEntry(tr("Studio を開けませんでした", "Couldn't open Studio"), errorLine(message(e)),
      el("button", { class: "secondary", type: "button", onclick: () => location.reload() }, tr("再読み込み", "Reload")));
  }
}
void main();
