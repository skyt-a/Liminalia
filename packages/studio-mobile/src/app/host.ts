import { STUDIO_LANGUAGE_HEADER } from "@liminalia/studio/protocol";
import type { MobileContext, MobileHost as Host } from "@liminalia/studio/client";
import { ExportHelpError } from "../../../studio/src/client/export-dialog.tsx";
import { closeOnBack } from "../../../studio/src/client/mobile-back.ts";
import { EXPORT_PAYLOAD_BYTES_HEADER, HOT_CHANNEL, LARGE_EXPORT_BYTES, MOBILE_API, SAVE_PROBLEM_EVENT, exportZipFilename, type LoadedPlugins, type SaveProblem, type WebExportGuidance, type WebExportPlan } from "../protocol.ts";
import { english, tr } from "../lang.ts";
import { mobileApi } from "./api.ts";
import { confirmBrowserExport } from "./export-target.ts";
import { ExportProgress } from "./export-progress.ts";
import { buildWebExportBundle } from "./plugins.ts";
import { watchPlugins, type PluginUpdate } from "./plugin-session.ts";
import { explain, saveProblemText } from "./problem.ts";
import { checkForWorkerUpdate } from "./worker-update.ts";
import "./host.css";
const SAVE_RETRY_GAP = 10_000;
const FOLDER_SCAN_GAP = 3000;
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

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const stoppedExport = () => tr(
  "書き出し処理が途中で止まりました。プロジェクトフォルダへのアクセスと、保存先の書き込み権限や空き容量を確認してください。",
  "Export stopped before finishing. Check access to the project folder, plus write permission and free space at the destination.",
);
async function exportError(response: Response, saveStudioOnly?: (folderSession: string, plugins: string[]) => Promise<void>): Promise<Error> {
  const body = await response.json().catch(() => {
    // 旧バージョンの Service Worker に当たると JSON 以外が返る場合があるため、その際は HTTP ステータスコードを表示する
    return null;
  }) as { error?: string; guidance?: WebExportGuidance } | null;
  const detail = typeof body?.error === "string" ? body.error.trim() : "";
  const reason = detail && !["undefined", "null", "[object Object]"].includes(detail) ? detail : stoppedExport();
  const guidance = body?.guidance;
  if (!guidance) return new Error(reason);
  const { encrypted, outsidePlugins, folderSession } = guidance;
  return new ExportHelpError(reason, {
    encrypted,
    ...(outsidePlugins.length && saveStudioOnly ? { studioOnly: {
      plugins: outsidePlugins,
      save: (plugins: string[]) => saveStudioOnly(folderSession, plugins),
    } } : {}),
  });
}

async function chooseZipFile(filename: string): Promise<FileSystemFileHandle | null> {
  const picker = window as Window & { showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle> };
  if (!picker.showSaveFilePicker) throw new Error(tr(
    "このブラウザでは大きい ZIP を直接保存できません。PC 版の Chrome や Edge、またはデスクトップ版 Studio で書き出してください。",
    "This browser can't save a large ZIP directly. Use Chrome or Edge on a computer, or export with desktop Studio.",
  ));
  try {
    return await picker.showSaveFilePicker({ suggestedName: filename, types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }] });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") return null;
    throw new Error(tr("ZIP の保存先を選べませんでした。", "Could not choose where to save the ZIP."), { cause });
  }
}

async function saveExportResponse(response: Response, filename: string, destination: FileSystemFileHandle | null, progress: ExportProgress): Promise<void> {
  try {
    if (!response.body) throw new Error("Missing ZIP response body");
    const writer = destination ? await destination.createWritable() : null;
    progress.transfer(Number(response.headers.get(EXPORT_PAYLOAD_BYTES_HEADER)), filename, !!writer);
    const tracked = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, stream) {
        stream.enqueue(chunk);
        progress.advance(chunk.byteLength);
      },
      flush() {
        progress.stage(writer
          ? tr("保存を確定しています…", "Finalizing the saved file…")
          : tr("ダウンロードを準備しています…", "Preparing the download…"));
      },
    }));
    if (writer) {
      await tracked.pipeTo(writer);
      return;
    }
    const url = URL.createObjectURL(await new Response(tracked, { headers: { "Content-Type": "application/zip" } }).blob());
    const download = el("a", { href: url, download: filename });
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (cause) {
    if (response.body && !response.body.locked) await response.body.cancel(cause).catch((error: unknown) => {
      console.debug("Could not cancel the ZIP response", error);
    });
    throw new Error(stoppedExport(), { cause });
  }
}
/** Recover a tab already open across a deploy without reloading its editor. */
async function tryWorkerUpdate(previous: ServiceWorker | null): Promise<boolean> {
  const workers = navigator.serviceWorker;
  const registration = await workers?.getRegistration();
  if (!registration) return false;
  return new Promise((resolve) => {
    const finish = (updated: boolean) => {
      clearTimeout(timer);
      workers.removeEventListener("controllerchange", check);
      resolve(updated);
    };
    const check = () => {
      if (workers.controller && workers.controller !== previous) finish(true);
    };
    const timer = setTimeout(() => finish(false), 20_000);
    workers.addEventListener("controllerchange", check);
    check();
    void registration.update().then(() => {
      check();
      if (!registration.installing && !registration.waiting && registration.active === previous) finish(false);
    }, (error: unknown) => {
      console.warn("Could not update the Studio service worker", error);
      finish(false);
    });
  });
}

const reloadForExport = () => new Error(tr(
  "書き出し機能の更新が必要です。編集中の内容を保存してから、このページを再読み込みし、書き出し直してください。",
  "Export needs a Studio update. Save your edits, reload this page, then choose Export again.",
));

export class MobileHost implements Host {
  loadedPlugins?: LoadedPlugins;
  draftScope?: string;
  get keepDraftOnLeave(): boolean {
    return this.folderChanged || !!this.draftScope;
  }
  private ctx!: MobileContext;
  private sample = false;
  private folder: string | null = null;
  private folderChanged = false;
  private exporting = false;
  private exportProgress: ExportProgress | null = null;
  private sheet: HTMLDialogElement | null = null;
  private releaseSheet: (() => void) | null = null;
  private alarm: HTMLElement | null = null;
  private saveRetry: ReturnType<typeof setInterval> | null = null;
  private pageWorker = navigator.serviceWorker?.controller;
  private updateNotice: HTMLElement | null = null;
  private readonly button = el("button", { type: "button", class: "sync-btn", "aria-label": tr("フォルダ", "Folder"), onclick: () => void this.openSheet() }, el("span", { class: "sync-icon", "aria-hidden": "true" }, "▣"));

  constructor(readonly startupScreen: HTMLElement) {}

  syncButton(ctx: MobileContext): HTMLElement {
    const first = !this.ctx;
    this.ctx = ctx;
    if (first) {
      this.watchSaving();
      this.watchUpdates();
      if (this.loadedPlugins) watchPlugins(this.loadedPlugins, (reason) => this.showUpdateNotice(reason));
      void mobileApi.session().then((session) => { this.sample = session.sample; if (session.folder) this.startFolder(session.folder); }, (error: unknown) => console.warn(error));
    }
    return this.button;
  }
  async flushFolder(): Promise<void> {
    const { problem } = await mobileApi.flush();
    if (problem) throw new Error(saveProblemText(problem));
  }
  async exportWeb(flush: () => Promise<void>): Promise<void> {
    if (this.exporting) return;
    this.exporting = true;
    this.exportProgress?.remove();
    const progress = this.exportProgress = new ExportProgress();
    let completed = false;
    try {
      await flush();
      progress.stage(tr("プロジェクトと素材を確認しています…", "Checking the project and its assets…"));
      const headers = { "Content-Type": "application/json", ...(english ? { [STUDIO_LANGUAGE_HEADER]: "en" } : {}) };
      const endpoint = `${MOBILE_API}/export`;
      const saveStudioOnly = async (folderSession: string, plugins: string[]) => {
        const response = await fetch(`${endpoint}/studio-only`, { method: "POST", headers, body: JSON.stringify({ folderSession, plugins }) });
        if (response.status === 404) throw reloadForExport();
        if (!response.ok) throw await exportError(response);
      };
      const previous = navigator.serviceWorker?.controller ?? null;
      let plan = await fetch(endpoint, { headers });
      if (plan.status === 404) {
        await plan.body?.cancel();
        progress.stage(tr("書き出し機能を更新しています…", "Updating the export tools…"));
        if (await tryWorkerUpdate(previous)) plan = await fetch(endpoint, { headers });
        if (plan.status === 404) throw reloadForExport();
      }
      if (!plan.ok) throw await exportError(plan, saveStudioOnly);
      const prepared = await plan.json() as WebExportPlan;
      const large = prepared.assetBytes >= LARGE_EXPORT_BYTES;
      if (large) progress.stage(tr("書き出し形式の選択を待っています", "Waiting for an export format"));
      if (!(await confirmBrowserExport(large))) return;
      if (large) progress.stage(tr("保存先の選択を待っています", "Waiting for a save location"));
      const destination = large ? await chooseZipFile(exportZipFilename(prepared.projectId)) : null;
      if (large && !destination) return;
      progress.stage(tr("ゲームのプログラムを準備しています…", "Preparing the game code…"));
      const bundle = await buildWebExportBundle(prepared);
      progress.stage(tr("ZIP に入れるシナリオと素材を準備しています…", "Preparing scripts and assets for the ZIP…"));
      const response = await fetch(`${endpoint}?target=browser`, { method: "POST", headers, body: JSON.stringify({ folderSession: prepared.folderSession, stamp: prepared.stamp, bundle }) });
      if (response.status === 404) throw reloadForExport();
      if (!response.ok) throw await exportError(response, saveStudioOnly);
      const filename = /filename="([A-Za-z0-9_-]+\.zip)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
      if (!filename) {
        await response.body?.cancel();
        throw new Error(tr("書き出し結果を受け取れませんでした。", "Could not read the export response."));
      }
      await saveExportResponse(response, filename, destination, progress);
      progress.complete(!!destination);
      completed = true;
    } finally {
      this.exporting = false;
      if (!completed) {
        progress.remove();
        this.exportProgress = null;
      }
    }
  }

  private watchSaving(): void {
    const channel = new BroadcastChannel(HOT_CHANNEL);
    channel.addEventListener("message", (e: MessageEvent<{ event?: string; data?: SaveProblem | null; folderSession?: string } | null>) => {
      if (this.folderChanged || (e.data?.folderSession && e.data.folderSession !== this.loadedPlugins?.folderSession)) return;
      if (e.data?.event === SAVE_PROBLEM_EVENT) this.showSaveProblem(e.data.data ?? null);
    });
    void mobileApi.saving().then((r) => this.showSaveProblem(r.problem), () => undefined);
  }

  private watchUpdates(): void {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    const changed = () => {
      const controller = workers.controller;
      if (!controller || controller === this.pageWorker) return;
      const hadWorker = !!this.pageWorker;
      this.pageWorker = controller;
      if (hadWorker && !this.updateNotice) this.showUpdateNotice();
    };
    workers.addEventListener("controllerchange", changed);
    changed();
    let lastCheck = 0;
    const check = () => {
      const now = Date.now();
      if (now - lastCheck < 30_000) return;
      lastCheck = now;
      void checkForWorkerUpdate();
    };
    window.addEventListener("focus", check);
    check();
  }

  private showUpdateNotice(reason?: PluginUpdate): void {
    if (this.folderChanged) return;
    if (reason === "folder") {
      this.folderChanged = true;
      this.showSaveProblem(null);
    }
    this.updateNotice?.remove();
    const reload = el("button", { type: "button" }, reason ? tr("保存して開き直す", "Save and reopen") : tr("保存して再読み込み", "Save and reload"));
    const later = el("button", { type: "button", class: "ghost" }, tr("あとで", "Later"));
    const notice = el("aside", { class: "studio-update-notice" },
      el("p", { role: "status" }, reason === "folder"
        ? tr("別の作品が開かれたか、作品が閉じられました。未保存の編集を控えてから、このタブを閉じてください。", "The project changed or closed. Copy your unsaved edits before closing this tab.")
        : reason === "plugins"
          ? tr("プラグインの再確認が必要です。この画面には前の版が残っています。", "Review the plugins again. This tab still has the previous version loaded.")
          : tr("Studio の新しいバージョンが使えます", "A new version of Studio is ready")),
      el("div", {}, reason === "folder" ? el("button", {
        type: "button", onclick: () => window.open("/app/?choose=1", "_blank", "noopener"),
      }, tr("作品選択を別タブで開く", "Open the project picker in a new tab")) : reload, later));
    reload.onclick = async () => {
      if (this.exporting) {
        this.ctx.notify(tr("書き出しが終わってから再読み込みしてください。", "Reload after the export has finished."));
        return;
      }
      reload.disabled = true;
      try {
        if (this.folderChanged || (this.loadedPlugins && (await mobileApi.plugins()).folderSession !== this.loadedPlugins.folderSession)) {
          this.showUpdateNotice("folder");
          return;
        }
        await this.ctx.flush();
        if (reason) location.assign("/app/?choose=1");
        else location.reload();
      } catch (error) {
        this.ctx.notify(typeof error === "string" ? error : explain(error).text);
        reload.disabled = false;
      }
    };
    later.onclick = () => { notice.remove(); this.updateNotice = null; };
    this.updateNotice = notice;
    document.body.append(notice);
  }

  private showSaveProblem(problem: SaveProblem | null): void {
    if (problem && this.folderChanged) return;
    if (!problem) {
      this.alarm?.remove();
      this.alarm = null;
      if (this.saveRetry) clearInterval(this.saveRetry);
      this.saveRetry = null;
      return;
    }
    const retry = async () => {
      // 再保存に失敗した場合は警告バナーを残す（次回の保存時に再度フラッシュを試みる）
      const r = await mobileApi.flush().catch(() => null);
      if (r) this.showSaveProblem(r.problem);
    };
    const bar = el(
      "div",
      { class: "save-alarm", role: "alert" },
      el("p", {}, saveProblemText(problem)),
      el("button", { type: "button", class: "save-alarm-retry", onclick: () => void retry() }, tr("もう一度保存", "Save again")),
    );
    if (this.alarm) this.alarm.replaceWith(bar);
    else document.body.append(bar);
    this.alarm = bar;
    this.saveRetry ??= setInterval(() => {
      if (!document.hidden) void retry();
    }, SAVE_RETRY_GAP);
  }

  private startFolder(name: string): void {
    this.folder = name;
    this.button.setAttribute("aria-label", tr(`フォルダ ${name}`, `Folder ${name}`));
    this.button.querySelector(".sync-icon")!.textContent = "▣";
    let busy = false;
    let failing = false;
    const scan = async (all: boolean) => {
      if (this.folderChanged || busy || document.hidden) return;
      busy = true;
      try {
        await mobileApi.rescan(all);
        failing = false;
      } catch (e) {
        if ((e as { status?: number })?.status === 412) {
          this.showUpdateNotice("folder");
          return;
        }
        // 再読み込みに失敗している間はフォルダ側の外部変更が反映されない（権限失効時など）。連続失敗時の通知は初回のみ行う
        if (!failing) this.ctx.notify(tr(`フォルダを読み込み直せませんでした。フォルダでの変更が反映されません: ${message(e)}`, `Couldn't reload the folder, so changes made there aren't reflected: ${message(e)}`));
        failing = true;
      } finally {
        busy = false;
      }
    };
    setInterval(() => void scan(false), FOLDER_SCAN_GAP);
    window.addEventListener("focus", () => void scan(true));
    document.addEventListener("visibilitychange", () => void scan(true));
  }

  private openFolderSheet(box: HTMLElement): void {
    box.replaceChildren(
      el("div", { class: "sync-head" }, el("b", {}, tr("フォルダ", "Folder")), el("button", { type: "button", class: "sync-close", onclick: () => this.close() }, tr("閉じる", "Close"))),
      el("p", { class: "sync-where" }, this.folder ?? ""),
      el("p", { class: "sync-note" }, this.sample ? tr("サンプルの変更はこのブラウザに保存されます。", "Sample edits are saved in this browser.") : tr("このフォルダのファイルを直接開いています。保存するとすぐフォルダに反映されます。", "This folder is read and written directly, so saved changes are reflected right away.")),
      el("button", { type: "button", class: "sync-secondary", onclick: () => void this.switchProject() }, tr("別のプロジェクトを開く", "Open another project")),
    );
  }

  /**
   * 別のプロジェクトに切り替える。未保存の変更を先にフラッシュし、保存失敗や競合がある場合は遷移を中止して理由を通知する
   * （PWA / ホーム画面追加アプリでは beforeunload の確認ダイアログが表示されない場合があるため）。
   */
  async switchProject(): Promise<void> {
    try {
      await this.ctx.flush();
    } catch (e) {
      this.ctx.notify(typeof e === "string" ? e : explain(e).text);
      return;
    }
    location.assign("/app/?choose=1");
  }

  private close(fromBack = false): void {
    const sheet = this.sheet;
    this.sheet = null;
    if (sheet?.open) sheet.close();
    sheet?.remove();
    const release = this.releaseSheet;
    this.releaseSheet = null;
    if (!fromBack) release?.();
  }

  /** 画面下部のフォルダメニューをボトムシート（dialog.showModal()）で開く。背面の Studio 画面を操作・読み上げ対象から外し、Esc や戻る操作で閉じる。 */
  private async openSheet(): Promise<void> {
    if (this.sheet) return;
    const box = el("div", { class: "sync-box" });
    const sheet = el("dialog", { class: "sync-sheet", "aria-label": tr("フォルダ", "Folder") }, box) as HTMLDialogElement;
    // ダイアログ外側のバックドロップをクリックしたら閉じる
    sheet.addEventListener("click", (e) => {
      if (e.target === sheet) this.close();
    });
    sheet.addEventListener("cancel", (e) => {
      e.preventDefault();
      this.close();
    });
    this.sheet = sheet;
    document.body.append(sheet);
    sheet.showModal();
    this.releaseSheet = closeOnBack(() => this.close(true));
    this.openFolderSheet(box);
  }

}
