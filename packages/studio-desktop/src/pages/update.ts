import "./lang.ts";
import { tr } from "../shared/i18n.ts";
import type { UpdateApi, UpdateState } from "../shared/update-api.ts";
import { setTheme } from "./theme.ts";

/** アプリ更新画面のフロントエンドスクリプト（dist/pages/update.html）。メインプロセスとの通信は preload-update が公開する `window.liminaliaStudioUpdate` のみを使用する。 */

declare global {
  interface Window {
    liminaliaStudioUpdate: UpdateApi;
  }
}

const api = window.liminaliaStudioUpdate;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

function heading(s: UpdateState): string {
  switch (s.phase) {
    case "available":
      return tr("新しいバージョンがあります", "A new version is available");
    case "downloading":
      return tr("ダウンロードしています", "Downloading");
    case "preparing":
      return tr("新しいバージョンを確認しています", "Checking the new version");
    case "closing":
      return tr("プロジェクトを保存して閉じています", "Saving and closing your projects");
    case "restarting":
      return tr("起動し直します", "Restarting");
    case "downloaded":
      return tr("ダウンロードしました", "Downloaded");
    case "failed":
      return tr("更新できませんでした", "The update didn't finish");
  }
}

function startLabel(s: UpdateState): string {
  if (!s.hasFile) return tr("ダウンロードのページを開く", "Open the Download Page");
  if (!s.canReplace) return tr("ダウンロード", "Download");
  return s.phase === "failed" ? tr("もう一度試す", "Try Again") : tr("更新して起動し直す", "Update and Restart");
}

function placeText(s: UpdateState): string {
  const foreign = s.foreign.slice(0, 5).join(", ");
  if (s.phase === "downloaded" && s.foreign.length > 0) return tr(`このアプリのフォルダに、アプリ以外のファイルが含まれています（${foreign}）。フォルダごと入れ替えるとそれらのファイルも消えてしまうため、自動入れ替えは行わず、次の場所へダウンロードしました。アプリを閉じてから、新しいフォルダに展開して使ってください。\n${s.downloaded}`, `This app's folder contains files that aren't part of the app (${foreign}). Replacing the folder would delete them, so the update was only saved here. Quit the app and unzip the update into a folder of its own.\n${s.downloaded}`);
  if (s.phase === "available" && s.hasFile && s.foreign.length > 0) return tr(`このアプリのフォルダに、アプリ以外のファイルが含まれています（${foreign}）。フォルダごと入れ替えるとそれらのファイルも消えてしまうため、ダウンロードのみ行います。`, `This app's folder contains files that aren't part of the app (${foreign}). Replacing the folder would delete them, so the update will only be downloaded.`);
  if (s.phase === "downloaded") return tr(`このアプリの保存場所には変更を書き込めないため、自動入れ替えは行わず、次の場所へダウンロードしました。アプリを閉じてから、展開したものと置き換えてください。\n${s.downloaded}`, `This app's location can't be written to, so it wasn't replaced. The update was saved here. Quit the app and replace it with the unzipped copy.\n${s.downloaded}`);
  if (s.phase === "failed" && s.downloaded) return tr(`ダウンロードしたファイル:\n${s.downloaded}`, `Downloaded file:\n${s.downloaded}`);
  if (s.phase === "available" && s.hasFile && !s.canReplace) return tr("このアプリの保存場所（書き込みができないディスクやフォルダなど）には自動入れ替えができないため、ダウンロードのみ行います。", "This app's location (such as a read-only disk or folder) can't be updated in place, so the update will only be downloaded.");
  return "";
}

function render(s: UpdateState): void {
  if (s.theme) setTheme(s.theme);
  $("heading").textContent = heading(s);
  $("versions").textContent = tr(`現在のバージョン ${s.current} → 新しいバージョン ${s.version}`, `Current ${s.current} → New ${s.version}`);
  $("notes").textContent = s.notes;
  $("notes-box").hidden = s.notes.trim() === "";

  const working = s.phase === "downloading" || s.phase === "preparing" || s.phase === "closing" || s.phase === "restarting";
  $("progress").hidden = !working;
  const bar = $<HTMLProgressElement>("bar");
  if (s.phase === "downloading" && s.total > 0) {
    bar.max = s.total;
    bar.value = s.done;
    $("progress-text").textContent = `${mb(s.done)} / ${mb(s.total)}`;
  } else {
    bar.removeAttribute("value");
    $("progress-text").textContent = s.phase === "downloading" ? mb(s.done) : "";
  }

  const error = $("error");
  error.hidden = !s.message;
  error.textContent = s.phase === "failed" ? `${s.message ?? ""}\n${tr("今のアプリはそのままです。", "This app hasn't changed.")}` : (s.message ?? "");

  const place = placeText(s);
  $("where").hidden = place === "";
  $("where").textContent = place;

  const reveal = $<HTMLButtonElement>("reveal");
  reveal.hidden = !s.downloaded || (s.phase !== "downloaded" && s.phase !== "failed");
  reveal.textContent = s.platform === "mac" ? tr("Finder で表示", "Show in Finder") : tr("エクスプローラーで表示", "Show in Explorer");

  const start = $<HTMLButtonElement>("start");
  start.hidden = working || s.phase === "downloaded";
  start.textContent = startLabel(s);
  const later = $<HTMLButtonElement>("later");
  later.hidden = working;
  later.textContent = s.phase === "available" ? tr("後で", "Later") : tr("閉じる", "Close");
  $("cancel").hidden = s.phase !== "downloading";
}

$("start").addEventListener("click", () => void api.start());
$("later").addEventListener("click", () => void api.later());
$("cancel").addEventListener("click", () => void api.cancel());
$("reveal").addEventListener("click", () => void api.reveal());
api.onChange(render);
void api.state().then(render);
