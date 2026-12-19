import { loadProject } from "@liminalia/project";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { announceStudio } from "@liminalia/studio/running";
import { StartupTimes, startPlayerServer } from "../web.ts";

/**
 * lim studio [プロジェクト] [--port 5180] — lim dev と共通の開発サーバーを起動し、Studio 画面の URL を表示する。
 * 起動中はプロジェクトの .liminalia/studio-server.json に接続情報を書き出し（終了時に削除）、MCP サーバーがこの開発サーバーと連携できるようにする。
 */
export async function runStudio(dir: string, port: number): Promise<void> {
  const times = new StartupTimes();
  // 読み込みに失敗したプラグインはスキップして起動を継続する（エラー内容は Studio 上部バーおよびチェック画面の「プラグイン」欄に表示する）
  const project = loadProject(dir, { skipBrokenPlugins: true });
  times.mark("設定の読み込み");
  const { url, gameUrl } = await startPlayerServer(project, port, false, {}, times);
  announceStudio(project.root, url, "cli");
  // Ctrl+C（SIGINT）終了時も exit ハンドラ経由で studio-server.json を確実に削除させる
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(130));
  // テストハーネス等から起動された場合、親プロセスが強制終了して孤児プロセス化・ポート占有するのを防ぐため親の消滅を検知して終了する
  if (process.env.LIMINALIA_EXIT_WITH_PARENT === "1") {
    const parent = process.ppid;
    setInterval(() => {
      try {
        process.kill(parent, 0);
        if (process.ppid === parent) return;
      } catch {
        // 親プロセスが既に終了している場合は自身のプロセスも終了する
      }
      process.exit(0);
    }, 1000).unref();
  }
  const { studioHtmlPath } = await import("@liminalia/studio/server");
  if (studioHtmlPath()) {
    console.log(`Studio: ${new URL(STUDIO_PAGE.slice(1), url).href}`);
    console.log(`プレイヤー: ${gameUrl}`);
    if (project.config.import?.tyrano) console.log("  このプロジェクトの .lim は lim import で作られるため、Studio で編集しても次のインポートで上書きされます");
    console.log("  Studio で保存した .lim の変更履歴は .liminalia/history/ に残ります");
  } else {
    console.log("この lim には制作画面（Liminalia Studio）が入っていません。画面で編集するには Liminalia Studio アプリでこのプロジェクトのフォルダを開いてください（https://liminalia.skyta.dev/download/）");
    console.log(`プレイヤー: ${gameUrl}`);
  }
}
