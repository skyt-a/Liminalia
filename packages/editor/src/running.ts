import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { STUDIO_API, STUDIO_PAGE } from "./protocol.ts";

/**
 * 対象プロジェクトの Studio が起動中の開発サーバー情報を .liminalia/studio-server.json に記録・検出するモジュール。
 * デスクトップ版 Studio（packages/studio-desktop の engine/run.ts）および CLI の lim studio（packages/cli の commands/studio.ts）が書き込み、
 * MCP サーバー（lim mcp）がこれを参照して既存の Studio を再利用する（open_studio や screenshot で別サーバーを重複起動しないため）。
 *
 * 記録ファイルはプロセス終了時に削除する。異常終了等でファイルが残っていた場合も、プロセスの生存確認・サーバー応答・プロジェクトルートの一致を検証し、無効なら無視する。
 * ゲームデータや共有メタデータではなく、Git 管理対象外（.liminalia/ 配下）の一時ファイルとして扱う。
 */

/** プロジェクトルートからの記録ファイルの相対パス。 */
export const RUNNING_FILE = ".liminalia/studio-server.json";

/** 開発サーバーのプロセス・ルート情報を返す軽量エンドポイント（GET。他の API と異なりプロジェクトの読み込み完了を待たずに即座に応答する）。 */
export const SERVER_INFO_ROUTE = "/server";

export interface RunningStudio {
  /** 開発サーバーのベース URL（例: "http://127.0.0.1:20431"、末尾スラッシュなし）。 */
  url: string;
  /** 開発サーバーを実行しているプロセスの PID。 */
  pid: number;
  /** 起動元アプリケーション（"desktop": デスクトップ版 Studio / "cli": lim studio）。 */
  app: "desktop" | "cli";
  root: string;
  started: string;
}

/** GET STUDIO_API/server のレスポンス。 */
export interface ServerInfo {
  root: string;
  pid: number;
}

const fileOf = (root: string) => join(root, RUNNING_FILE);
const trimUrl = (url: string) => url.replace(/\/+$/, "");

/**
 * URL がローカルマシンの開発サーバー（http スキームかつホストが 127.0.0.1 / localhost / [::1] でパス・認証情報・クエリなし）かを検証し、
 * 条件を満たせば末尾の "/" を除いた URL を、満たさなければ null を返す。
 * .liminalia/studio-server.json は外部から受け取ったプロジェクトや AI の作業コピー内でも書き換え可能なため、
 * MCP の screenshot 等が外部ホストへリクエストを送出しないようループバックアドレスのみに制限する（SSRF 防止）。
 */
export function localServerUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    // URL としてパースできない文字列は無効値として null を返す
    return null;
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== "/" || !/^\d+$/.test(u.port)) return null;
  return trimUrl(u.origin);
}

/** 開発サーバーのベース URL から Studio 画面の URL を組み立てる。 */
export const studioPageUrl = (url: string) => `${trimUrl(url)}${STUDIO_PAGE}`;

/**
 * 起動中の開発サーバー情報をファイルに記録し、クリーンアップ用の削除関数を返す。
 * 削除時は自身のプロセス・URL が記録されている場合のみファイルを削除する（後から別プロセスが上書きした場合は残す）。プロセス終了時にも自動実行される。
 */
export function announceStudio(root: string, url: string, app: RunningStudio["app"]): () => void {
  const file = fileOf(root);
  const info: RunningStudio = { url: trimUrl(url), pid: process.pid, app, root: resolve(root), started: new Date().toISOString() };
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(info, null, 2)}\n`);
    renameSync(tmp, file);
  } catch {
    // 読み取り専用ディレクトリ等で書き込みに失敗しても Studio 自体は継続起動させる（MCP から既存サーバーとして検出されないのみ）
  }
  let done = false;
  const remove = () => {
    if (done) return;
    done = true;
    process.off("exit", remove);
    try {
      const now = JSON.parse(readFileSync(file, "utf8")) as Partial<RunningStudio>;
      if (now.pid === info.pid && now.url === info.url) rmSync(file, { force: true });
    } catch {
      // 既に削除されている場合や読み取り失敗時は無視する
    }
  };
  process.on("exit", remove);
  return remove;
}

/** 指定した PID のプロセスが生存しているかを確認する。 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM（シグナル送信権限なし）の場合はプロセス自体は存在している
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * 指定プロジェクトを開いている稼働中の Studio 開発サーバーを検索する。
 * 記録ファイルの URL がローカルループバックであり、対象 PID が生存し、かつサーバーが同じプロジェクトルートを返した場合のみ RunningStudio を返す（それ以外は null）。
 */
export async function findRunningStudio(root: string, timeoutMs = 2000): Promise<RunningStudio | null> {
  const file = fileOf(root);
  if (!existsSync(file)) return null;
  let info: RunningStudio;
  try {
    info = JSON.parse(readFileSync(file, "utf8")) as RunningStudio;
  } catch {
    return null;
  }
  const url = localServerUrl(info.url);
  if (url === null || !Number.isInteger(info.pid) || !alive(info.pid)) return null;
  info = { ...info, url };
  try {
    // リダイレクトは追跡しない（ローカルサーバーから外部 URL への転送を防止）
    const res = await fetch(`${url}${STUDIO_API}${SERVER_INFO_ROUTE}`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    if (!res.ok) return null;
    const me = (await res.json()) as Partial<ServerInfo>;
    return typeof me.root === "string" && resolve(me.root) === resolve(root) ? info : null;
  } catch {
    return null;
  }
}
