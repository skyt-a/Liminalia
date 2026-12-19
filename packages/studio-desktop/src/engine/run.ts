import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import type { BuildTarget } from "@liminalia/cli/src/commands/build.ts";
import type { VideoRequest } from "../shared/export-api.ts";
import type { NewProjectOptions } from "../shared/welcome-api.ts";
import { classifyError, type EngineCommand, type EngineError, type EngineMessage, type Imported } from "../shared/engine-protocol.ts";
import type { DevServer } from "./server.ts";
import { electronPages } from "./electron-pages.ts";
import { CODE_VERSION_ENV, STUDIO_VERSION_ENV, reviewJob, versionedJob } from "../shared/code-review.ts";

/**
 * エンジン側ワーカープロセスのメイン処理（entry.mjs から読み込まれる）。実行ジョブ種別はコマンドライン引数で受け取る（shared/engine-protocol.ts）。
 * メインプロセスとの IPC は、Electron の utilityProcess 起動時は process.parentPort、child_process.fork 起動時は process.send を使用する。
 * 標準出力（Vite のログなど）はメインプロセス側でキャプチャされログファイルに記録される。
 */

interface ParentPort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (e: { data: unknown }) => void): void;
}
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

function send(message: EngineMessage): void {
  if (parentPort) parentPort.postMessage(message);
  else process.send?.(message);
}

function onCommand(listener: (command: EngineCommand) => void): void {
  if (parentPort) parentPort.on("message", (e) => listener(e.data as EngineCommand));
  else process.on("message", (m) => listener(m as EngineCommand));
}

function fail(error: EngineError): never {
  console.error(`[エラー] ${error.message}`);
  send({ type: "error", error });
  // IPC メッセージが親プロセスへ確実に到達するのを待ってから終了する
  setTimeout(() => process.exit(1), 200);
  throw new Error(error.message);
}

const [job, ...args] = process.argv.slice(2);

// デスクトップの再起動や録画・書き出しにも、起動元のパスや前のプロセスの判定だけを流用しない。
const expected = process.env[CODE_VERSION_ENV];
const appVersion = process.env[STUDIO_VERSION_ENV] ?? "";
delete process.env[CODE_VERSION_ENV];
delete process.env[STUDIO_VERSION_ENV];
if (parentPort && versionedJob(job)) {
  // 作業コピー検証用の固定プラグイン指定をデスクトップのプロジェクトに継承しない。
  delete process.env.LIMINALIA_AGENT_PLUGINS;
  const restricted = process.env.LIMINALIA_RESTRICTED === "1";
  const action = await reviewJob(job!, args[0] ?? "", appVersion, expected, restricted);
  if (action !== "allow") {
    if (!restricted) send({ type: "approval-expired" });
    process.env.LIMINALIA_RESTRICTED = "1";
    process.env.LIMINALIA_AGENTS_OFF = "1";
    if (action === "stop") {
      send({ type: "built", ok: false, outputs: [], message: "実行するコードの許可を確認できません。作品を開き直して、プラグインを確認してください。 / Reopen the project and review its plugins before exporting." });
      await new Promise((resolve) => setTimeout(resolve, 200));
      process.exit(1);
    }
  }
}

if (job === "lim") {
  // 内蔵 CLI サブコマンド実行モード（AI タスクの検証ゲート `lim gate` や作業コピー用 MCP など、Studio サーバーの agents.ts が LIMINALIA_LIM 経由で起動する）。
  // @liminalia/cli の main.ts は import されると process.argv のコマンドを実行して終了する
  process.argv = [process.argv[0]!, "lim", ...args];
  await import("@liminalia/cli/src/main.ts");
} else if (job === "mcp") {
  // 外部 AI アシスタント向け MCP サーバーモード（main/assistants.ts が登録し、アプリ実行ファイルを ELECTRON_RUN_AS_NODE=1 で起動する）。
  // 標準出力は MCP の JSON-RPC 通信に使用するため、余分なログ出力は一切行わない
  const { runMcp } = await import("@liminalia/cli/src/commands/mcp.ts");
  const roots: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === "--root" && args[i + 1]) roots.push(args[++i]!);
  await runMcp(roots);
  process.exit(0);
} else if (job === "serve") {
  const [root = "", cacheDir = ""] = args;
  // スクリーンショット撮影およびパフォーマンス計測では、メインプロセス側の非表示 Electron ウィンドウを使用する（Chromium や playwright-core は同梱していないため）
  if (parentPort) {
    const { setBrowserProvider } = await import("@liminalia/studio/browser");
    setBrowserProvider(electronPages(send, onCommand));
  }
  let server: DevServer;
  try {
    const { startDevServer } = await import("./server.ts");
    server = await startDevServer(root, { cacheDir, sharingChanged: active => send({ type: "lan-sharing", active }) });
  } catch (e) {
    fail(classifyError(e, "serve"));
  }
  console.log(`開発サーバー: ${server.url}`);
  // 稼働中の開発サーバー情報をプロジェクトの .liminalia/studio-server.json に記録する（終了時に自動削除）。MCP サーバーが重複起動せずこのサーバーと撮影機能を利用できるようにする
  const { announceStudio } = await import("@liminalia/studio/running");
  announceStudio(root, server.url, "desktop");
  send({ type: "ready", url: server.url, gameUrl: server.gameUrl, ...(process.env.LIMINALIA_RESTRICTED === "1" ? { restricted: true } : {}) });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    // サーバーのクローズに失敗した場合でもプロセス自体は確実に終了させる
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  onCommand((c) => {
    if (c.type === "stop") void stop();
  });
  // 親プロセスとの IPC チャネルが切断された場合（アプリ本体の強制終了時など）は自身も停止する
  process.on("disconnect", () => void stop());
  await checkPlugins(root);
} else if (job === "new") {
  const [dest = "", title = "", id = "", json] = args;
  let imported: Imported | undefined;
  try {
    const o = json ? (JSON.parse(json) as Partial<NewProjectOptions>) : {};
    const from = o.importFrom;
    const common = {
      title,
      id,
      ...(o.screen ? { screen: o.screen } : {}),
      ...(o.titleScreen === false ? { titleScreen: false } : {}),
      ...(typeof o.language === "string" ? { language: o.language } : {}),
    };
    if (from?.kind === "tyrano" && typeof from.root === "string") {
      // TyranoScript プロジェクトからのインポート新規作成（lim new --from-tyrano 相当。シナリオとアセットを変換しレポートを出力）
      const { createFromTyrano } = await import("@liminalia/cli/src/commands/import.ts");
      const r = await createFromTyrano(dest, { source: from.root, ...common });
      imported = { kind: "tyrano", reportPath: r.reportPath, entry: r.entry, counts: r.counts };
    } else if ((from?.kind === "renpy" || from?.kind === "ink" || from?.kind === "yarn" || from?.kind === "twine") && typeof from.root === "string") {
      // Ren'Py / Ink / Yarn Spinner / Twine からのインポート新規作成（lim new --from-<形式> 相当。シナリオおよび Ren'Py のアセット・翻訳を変換しレポートを出力）
      const { createFromStory } = await import("@liminalia/cli/src/commands/import-story.ts");
      const r = await createFromStory(from.kind, dest, { source: from.root, ...common });
      imported = { kind: from.kind, reportPath: r.reportPath, entry: r.entry, counts: r.counts };
    } else {
      const { runNew } = await import("@liminalia/cli/src/commands/new.ts");
      runNew(dest, {
        title,
        id,
        ...(o.screen ? { screen: o.screen } : {}),
        ...(o.novel ? { novel: true } : {}),
        ...(o.titleScreen === false ? { titleScreen: false } : {}),
        ...(o.blank ? { blank: true } : {}),
        ...(typeof o.language === "string" ? { language: o.language } : {}),
      });
    }
  } catch (e) {
    fail(classifyError(e, "new"));
  }
  send({ type: "created", root: dest, title, ...(imported ? { imported } : {}) });
  setTimeout(() => process.exit(0), 200);
} else if (job === "build") {
  const [root = "", json = "[]", steam = "", edition = "", test = ""] = args;
  const outputs: string[] = [];
  let ok = false;
  let message: string | undefined;
  try {
    // エクスポート関連モジュール（@electron/packager や Vite build）は必要時のみ動的 import する。Chromium による起動検証（verify）はデスクトップ版 Studio では省略する
    const { runBuild } = await import("@liminalia/cli/src/commands/build.ts");
    ok = await runBuild(root, { targets: JSON.parse(json) as BuildTarget[], import: true, verify: false, results: outputs, ...(steam ? { steam } : {}), ...(edition ? { variant: edition } : {}), ...(test === "feedback" ? { feedback: true } : {}) });
    if (!ok) message = "書き出しを中止しました（理由はログにあります）";
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
    console.error(`[エラー] ${message}`);
  }
  send({ type: "built", ok, outputs, ...(message ? { message } : {}) });
  setTimeout(() => process.exit(0), 200);
} else if (job === "video") {
  const [root = "", json = "{}", out = ""] = args;
  let ok = false;
  let message: string | undefined;
  let cancelled = false;
  let snapshot: { root: string; cleanup(): Promise<void> } | undefined;
  onCommand((c) => { if (c.type === "stop") cancelled = true; });
  try {
    const o = JSON.parse(json) as VideoRequest;
    const { videoSnapshot } = await import("./video-snapshot.ts");
    const { resolveShotTarget } = await import("@liminalia/studio/target");
    const { projectScripts } = await import("@liminalia/project");
    console.log("● 録画用のプロジェクトを準備しています");
    snapshot = await videoSnapshot(root, out, o.split !== "none", o.mode !== "new");
    if (cancelled) throw new Error("録画を中止しました");
    const { loadProject } = await import("@liminalia/project");
    const project = loadProject(snapshot.root);
    const start = resolveShotTarget(project, o.start);
    const file = start.split("#")[0]!;
    let until = "";
    const endFile = o.range === "file" || o.range === "label" ? resolveShotTarget(project, o.endFile) : "";
    if (endFile.includes("#")) throw new Error("終了シナリオを選択してください");
    if (o.range === "label") {
      const label = o.until.trim().replace(/^[*#]/, "");
      if (!label || label.includes("#")) throw new Error("終了ラベルを選択してください");
      until = resolveShotTarget(project, `${endFile}#${label}`);
      const body = projectScripts(project).get(file)!.script.body;
      const startLabel = start.split("#")[1];
      const startLine = startLabel ? body.find((s) => s.kind === "label" && s.name === startLabel)?.line ?? 0 : 0;
      const endLine = body.find((s) => s.kind === "label" && s.name === label)?.line ?? 0;
      if (file === endFile && endLine <= startLine) throw new Error("終了ラベルは開始位置より後に指定してください");
    }
    const { runShot } = await import("@liminalia/cli/src/commands/shot.ts");
    const { DEFAULT_AVOID_ENDINGS } = await import("@liminalia/cli/src/playtest-avoid.ts");
    let lastProgress = -5;
    ok = await runShot(snapshot.root, { target: start, skip: 0, out, waitMs: 0, settle: false, title: false, intro: false,
      video: { out, cancelled: () => cancelled, pages: o.range === "pages" ? o.pages : Infinity, showLine: o.showLine, requireEnd: o.range === "file" || o.range === "label",
        ...(o.range === "file" ? { endFile } : {}),
        onProgress: (p) => { if (p.seconds >= lastProgress + 5) { lastProgress = p.seconds; console.log(`● 録画中: ${p.pages} ページ（${p.file} ${p.line} 行目、${p.seconds} 秒）`); } }, readMs: o.readMs, auto: o.auto, audio: o.audio, split: o.split,
        ...(until ? { until } : {}), resume: o.mode === "resume", ...(o.mode === "redo" ? { redo: o.redo } : {}),
        choose: o.choose.split(",").map((x) => x.trim()).filter(Boolean).map((x) => /^\d+$/.test(x) ? Number(x) : x),
        stuckSeconds: 60, avoidChoices: [], avoidEndings: o.avoidBadEndings ? [...DEFAULT_AVOID_ENDINGS] : [] } });
    if (!ok) message = "録画が途中で止まりました。ログを確認してください";
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
    console.error(`[エラー] ${message}`);
  }
  await snapshot?.cleanup().catch((e: unknown) => console.error(`録画用の一時ファイルを削除できませんでした: ${String(e)}`));
  send({ type: "built", ok, outputs: ok ? [out] : [], ...(message ? { message } : {}) });
  setTimeout(() => process.exit(0), 200);
} else if (job === "patch") {
  const [root = "", base = "", force = ""] = args;
  const outputs: string[] = [];
  let ok = false;
  let message: string | undefined;
  try {
    const { runPatch } = await import("@liminalia/cli/src/commands/patch.ts");
    ok = await runPatch(root, { base, force: force === "force", results: outputs });
    if (!ok) message = "パッチを作れませんでした（理由はログにあります）";
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
    console.error(`[エラー] ${message}`);
  }
  send({ type: "built", ok, outputs, ...(message ? { message } : {}) });
  setTimeout(() => process.exit(0), 200);
} else {
  fail({ code: "unknown", message: `不明な処理が指定されました: ${job ?? "（なし）"}` });
}

/**
 * プロジェクトのプラグインの "./commands" エントリを Node 側で個別にテスト読み込みし、読み込み失敗があれば警告通知を送る
 * （Studio 画面自体は開くが、失敗したプラグインのコマンドは構文チェックや補完に反映されない）。標準コマンドプラグインはスキップする。
 * パッケージやフォルダ自体が見つからないプラグインは開発サーバーと同様にスキップし、Studio ヘッダーバーのエラー表示に委ねる
 * （ここで例外終了させると起動済みの開発サーバーごと停止してしまうため）。
 */
async function checkPlugins(root: string): Promise<void> {
  const { loadProject, pluginEntry, STD_PLUGIN } = await import("@liminalia/project");
  const project = loadProject(root, { skipBrokenPlugins: true });
  for (const dir of project.plugins) {
    if (dir === STD_PLUGIN) continue;
    try {
      const entry = pluginEntry(dir, "commands");
      if (!entry) continue;
      const mod = (await import(pathToFileURL(entry).href)) as { default?: unknown };
      if (!mod.default) {
        const detail = `${entry} にコマンドプラグインの既定エクスポートがありません`;
        console.error(`[プラグイン] ${basename(dir)}: ${detail}`);
        send({ type: "warning", error: { code: "plugin", plugin: basename(dir), message: "コマンド定義の形式が正しくありません" } });
        continue;
      }
    } catch (e) {
      const message = e instanceof Error ? (e.stack ?? e.message) : String(e);
      console.error(`[プラグイン] ${basename(dir)}: ${message}`);
      send({ type: "warning", error: { code: "plugin", plugin: basename(dir), message: e instanceof Error ? e.message : String(e) } });
    }
  }
}
