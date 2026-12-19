import { spawn } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { TaskRecord } from "@liminalia/editor/agent-types";
import type { RoutinesState } from "@liminalia/editor/routine-types";
import { STD_PLUGIN, type Project } from "@liminalia/project";
import type { ViteDevServer } from "vite";
import { GAME_BASE_HEADER, type StudioEvent, type Sweep } from "../../protocol.ts";
import type { agentsApi } from "../agents.ts";
import type { DataStore } from "../data-store.ts";
import type { DraftCache } from "../draft-cache.ts";
import { localizedError } from "../errors-en.ts";
import type { phoneEvents } from "../phone-events.ts";
import type { PlayFromStore } from "../play-from.ts";
import { readBody } from "../request-body.ts";
import { revealFileCommand } from "../reveal-file.ts";
import { StudioError, type StudioWorkspace } from "../workspace.ts";

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  route: string;
  remote: boolean;
  windowId: string | string[] | undefined;
  project: Project;
  officialPlugins: boolean;
  server: ViteDevServer;
  ws: StudioWorkspace;
  as: <T>(fn: () => T) => T;
  file: () => string;
  data: DataStore;
  playFrom: PlayFromStore;
  drafts: DraftCache;
  packedRanges: WeakMap<Sweep, { range: string; json: string; gzip: () => Promise<Buffer> }>;
  checkReplies: WeakMap<ReturnType<StudioWorkspace["check"]>, { json: string; gzip: () => Promise<Buffer> }>;
  phones: ReturnType<typeof phoneEvents>;
  agents: ReturnType<typeof agentsApi>;
  routinesState: () => RoutinesState;
  runIdempotent: (scope: string, rawId: unknown, work: () => Promise<TaskRecord[]>) => Promise<TaskRecord[]>;
  announce: (e: StudioEvent) => void;
  note: (text: string) => void;
  remember: (p: Promise<StudioWorkspace>) => Promise<StudioWorkspace>;
  plugins: string | null;
  profiling: { active: boolean };
}

/** ルートに一致しない場合だけ次のハンドラへ渡す。応答済みの場合は void またはレスポンスを返す。 */
export const UNHANDLED = Symbol("unhandled");
export type RouteResult = void | ServerResponse | typeof UNHANDLED;

const CODE = /\.(?:[cm]?[jt]sx?)$/;

/**
 * プロジェクトのカスタムコマンドプラグイン群（組み込み標準コマンドを除く）のファイル数と最新 mtime から更新判定用スタンプを算出する。
 * プロジェクトルート直下をプラグインとする構成でも誤検知しないよう、`node_modules`・ドット始まり・シナリオ/素材/データディレクトリは走査から除外する。
 */
export function pluginStamp(project: Project): string {
  const skip = new Set([project.paths.scenario, project.paths.assets, project.paths.data, project.paths.out].filter(Boolean).map((p) => p.replace(/[\\/]$/, "")));
  let count = 0;
  let newest = 0;
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // 読み取れないディレクトリはスキップする
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!skip.has(p)) walk(p);
      } else if (CODE.test(e.name)) {
        count++;
        newest = Math.max(newest, statSync(p).mtimeMs);
      }
    }
  };
  for (const dir of project.plugins) if (dir !== STD_PLUGIN && !dir.split(sep).includes("node_modules")) walk(dir);
  return `${count}:${newest}`;
}

/** ヘッドレスブラウザからプレイヤーを開く際のベース URL を解決する。 */
export function serverBase(req: IncomingMessage): string {
  // Studio とゲームプレビューでポート（オリジン）を分離している場合（packages/cli の origin-split.ts）はヘッダで渡されたゲーム側 URL を使用する
  const game = req.headers[GAME_BASE_HEADER];
  if (typeof game === "string" && /^http:\/\/[^/]+$/.test(game)) return game;
  return `http://${req.headers.host ?? "localhost"}`;
}

/** ブラウザからの変更系リクエストが同一オリジンからのものか検証する（ブラウザ外の CLI 等からのヘッダなしリクエストは許可）。 */
export function sameOrigin(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site === "cross-site" || site === "same-site") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    // 不正な Origin ヘッダは拒否する
    return false;
  }
}

export async function readJson<T>(req: IncomingMessage, optional = false): Promise<T> {
  const body = await readBody(req);
  if (body.length === 0 && optional) return {} as T;
  if (!optional && !(req.headers["content-type"] ?? "").includes("application/json")) throw new StudioError(415, "application/json で送ってください");
  try {
    return JSON.parse(body.toString("utf8")) as T;
  } catch {
    throw new StudioError(400, "JSON として読み込めません");
  }
}

export function send(res: ServerResponse, status: number, body: string | Buffer, type: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "no-cache");
  res.end(body);
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  // エラーレスポンスでクライアントの表示言語が英語の場合はエラーメッセージを英訳する
  const error = body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string" ? { ...(body as object), error: localizedError(res, (body as { error: string }).error) } : body;
  send(res, status, JSON.stringify(error), "application/json; charset=utf-8");
}

const gzipAsync = promisify(gzip);

/** gzip 圧縮を適用する最小レスポンスサイズ（バイト）。 */
const GZIP_MIN = 16 * 1024;

/** クライアントが gzip 対応かつボディが閾値以上であれば gzip 圧縮して JSON を返す（`gz` は呼び出し側キャッシュ用の圧縮プロバイダ）。 */
export async function jsonGzip(req: IncomingMessage, res: ServerResponse, body: string, gz?: () => Promise<Buffer>, status = 200): Promise<void> {
  const type = "application/json; charset=utf-8";
  res.setHeader("Vary", "Accept-Encoding");
  if (body.length < GZIP_MIN || !/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) return send(res, status, body, type);
  res.setHeader("Content-Encoding", "gzip");
  return send(res, status, gz ? await gz() : await gzipAsync(body, { level: 6 }), type);
}

/** 指定ディレクトリを OS のファイルマネージャ（Finder / エクスプローラー等）で開く。 */
export function revealFolder(dir: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [dir]] : process.platform === "win32" ? ["explorer", [dir]] : ["xdg-open", [dir]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

/** 指定ファイルを選択した状態で OS のファイルマネージャ（Finder / エクスプローラー等）を開く。 */
export function revealFile(file: string): void {
  const { cmd, args } = revealFileCommand(process.platform, file);
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}
