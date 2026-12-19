import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { castProblems, type Cast } from "@liminalia/lang";
import { pluginEntry, resolvePackageDir, type Project } from "@liminalia/project";
import { TATIE_SETTINGS, writeTatieSettings, type TyranoImportProfile } from "@liminalia/ks-import/node";
import type { Plugin, ViteDevServer } from "vite";

/**
 * 立ち絵位置調整ツールの開発サーバー側ミドルウェア（lim dev 専用、本番ビルドには含まれない）。
 *
 *   GET  /__liminalia/cast          ツール画面 HTML（packages/web/caster.html）
 *   GET  /__liminalia/api/cast      cast.json 本体、画面解像度、背景画像一覧、インポート元への書き戻し先情報を返す
 *   POST /__liminalia/api/cast      { cast, speakers?, version, force? } で cast.json を更新する（他フィールドは維持）
 *   POST /__liminalia/api/characters?path=...&overwrite=1  アップロード画像を assets/characters/ 配下に保存する
 *
 * cast.json の保存時は事前に castProblems でバリデーションし、更新前の内容を .liminalia/backups/ にタイムスタンプ付きで退避（最新 BACKUP_KEEP 件保持）した上で
 * 一時ファイルからのアトミック rename で書き込む。読み込み時点のハッシュ（version）と不一致なら競合として拒否する（force 指定時を除く）。
 * TyranoScript インポート設定（liminalia.json の import.tyrano）がある場合は、プロファイルの writeCast またはインポート元の Tatie 設定へも書き戻し、
 * 保存完了後に Vite WebSocket で接続中のプレイヤーへカスタムイベント CAST_EVENT を通知する。
 */

export const CAST_EVENT = "liminalia:cast";
export const BACKUP_KEEP = 20;
const IMAGE_LIMIT = 64 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

/** インポート元プロジェクトへの書き戻し先種別（profile: インポート設定の writeCast、tatie: インポート元の settings.js、none: 書き戻し不可）。 */
export type WriteBack = { kind: "profile"; target: string } | { kind: "tatie"; target: string } | { kind: "none"; target: string };

export interface CasterState {
  /** cast.json の内容（未作成時は空の speakers / cast を持つ初期構造）。 */
  file: { speakers: string[]; cast: Cast; [key: string]: unknown };
  /** cast.json の現在のコンテンツハッシュ（未作成時は空文字）。 */
  version: string;
  project: { title: string; screen: { width: number; height: number } };
  /** assets/backgrounds/ 配下の背景画像パス一覧。 */
  backgrounds: string[];
  /** TyranoScript インポート連携プロジェクトでない場合は null。 */
  writeBack: WriteBack | null;
}

export interface SaveResult {
  version: string;
  /** 保存前に作成したバックアップファイルのパス（新規作成時は null）。 */
  backup: string | null;
  /** インポート元プロジェクト側で更新したファイルパス一覧。 */
  wroteBack: string[];
  /** クライアントへ返す補足メッセージ（書き戻し非対応の差分や書き戻し失敗の警告など）。 */
  notes: string[];
}

export interface CasterServerOptions {
  /** インポート元への書き戻しを無効化するか（インポート元ディレクトリや動的コード実行環境がないモバイル版 Studio 用）。 */
  noWriteBack?: boolean;
}

export function casterServer(project: Project, webRoot: string, options: CasterServerOptions = {}): Plugin {
  return {
    name: "liminalia-caster",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const route = `${req.method ?? "GET"} ${url.pathname.replace(/\/$/, "")}`;
        const handle = async () => {
          if (route === "GET /__liminalia/cast") {
            const html = readFileSync(join(webRoot, "caster.html"), "utf8");
            return send(res, 200, await server.transformIndexHtml(url.pathname, html), "text/html; charset=utf-8");
          }
          if (!url.pathname.startsWith("/__liminalia/api/")) return next();
          if (!sameOrigin(req)) return json(res, 403, { error: "別のオリジンからは使えません" });
          if (route === "GET /__liminalia/api/cast") {
            const state = url.searchParams.get("compact") === "1" ? readCastFile(project) : await readState(project, server, options);
            return json(res, 200, state);
          }
          if (route === "POST /__liminalia/api/cast") {
            if (!(req.headers["content-type"] ?? "").includes("application/json")) return json(res, 415, { error: "application/json で送ってください" });
            const body = JSON.parse((await readBody(req, IMAGE_LIMIT)).toString("utf8")) as { cast?: unknown; speakers?: unknown; version?: string; force?: boolean };
            if (!body.cast || typeof body.cast !== "object" || Array.isArray(body.cast)) return json(res, 400, { error: "cast がありません" });
            if (body.speakers !== undefined && (!Array.isArray(body.speakers) || body.speakers.some((s) => typeof s !== "string" || s.trim() === ""))) {
              return json(res, 400, { error: "speakers は話者の名前の配列で送ってください" });
            }
            const problems = castProblems(body.cast as Record<string, unknown>);
            if (problems.length > 0) return json(res, 400, { error: "キャラクターの設定に誤りがあります", problems });
            const current = currentVersion(project);
            if (!body.force && body.version !== current) return json(res, 409, { error: "cast.json がほかで変更されています", conflict: true });
            const result = await saveCast(project, body.cast as Cast, (entry) => server.ssrLoadModule(entry), body.speakers as string[] | undefined, options);
            server.ws.send({ type: "custom", event: CAST_EVENT, data: { version: result.version } });
            return json(res, 200, result);
          }
          if (route === "POST /__liminalia/api/characters") {
            if (req.headers["x-liminalia"] !== "1") return json(res, 400, { error: "X-Liminalia ヘッダーがありません" });
            const rel = url.searchParams.get("path") ?? "";
            const file = fgimagePath(project, rel);
            if (!file) return json(res, 400, { error: `画像のパスとして使えません: ${rel}` });
            if (existsSync(file) && url.searchParams.get("overwrite") !== "1") return json(res, 409, { error: `${rel} はすでにあります`, exists: true });
            writeAtomic(file, await readBody(req, IMAGE_LIMIT));
            return json(res, 200, { path: rel.split(sep).join("/") });
          }
          return json(res, 404, { error: `${route} はありません` });
        };
        handle().catch((e: Error) => json(res, 500, { error: e.message }));
      });
    },
  };
}

/** キャラクター画面では背景の全列挙や書き戻し用プロファイルの読み込みは不要。 */
function readCastFile(project: Project): Pick<CasterState, "file" | "version" | "project"> {
  const text = existsSync(project.paths.cast) ? readFileSync(project.paths.cast, "utf8") : "";
  const parsed = (text ? JSON.parse(text) : {}) as Partial<CasterState["file"]>;
  return {
    file: { ...parsed, speakers: parsed.speakers ?? [], cast: parsed.cast ?? {} },
    version: text ? hash(text) : "",
    project: { title: project.config.title, screen: project.screen },
  };
}

async function readState(project: Project, server: ViteDevServer, options: CasterServerOptions): Promise<CasterState> {
  const bgDir = join(project.paths.assets, "backgrounds");
  return {
    ...readCastFile(project),
    backgrounds: existsSync(bgDir)
      ? readdirSync(bgDir, { recursive: true, encoding: "utf8" })
          .filter((f) => IMAGE_EXTENSIONS.has(extname(f).toLowerCase()))
          .map((f) => f.split(sep).join("/"))
          .sort()
      : [],
    writeBack: options.noWriteBack ? noWriteBackTarget(project) : await writeBackTarget(project, (entry) => server.ssrLoadModule(entry)),
  };
}

/** TyranoScript インポート元ディレクトリの絶対パスを返す（インポート設定がない場合は null）。 */
function importSource(project: Project): string | null {
  const tyrano = project.config.import?.tyrano;
  return tyrano ? resolve(project.root, tyrano.source) : null;
}

/** インポートプロファイルモジュールを読み込むローダー関数型（開発サーバーでは ssrLoadModule、MCP サーバーでは動的 import を使用）。 */
export type ModuleLoader = (entry: string) => Promise<unknown>;

/** liminalia.json の import.tyrano.profile から "./import" エントリポイントを読み込む（packages/cli/src/context.ts の loadPluginImports と同仕様）。 */
async function loadImportProfile(project: Project, load: ModuleLoader): Promise<TyranoImportProfile | null> {
  const spec = project.config.import?.tyrano?.profile;
  // 制限モード（restricted）で開いているプロジェクトではローカルプロファイルコードを実行しない
  if (!spec || project.restricted) return null;
  const entry = pluginEntry(resolvePackageDir(project.root, spec), "import");
  if (!entry) throw new Error(`${spec} に "./import" のエントリーポイントがありません`);
  const mod = (await load(entry)) as { default?: TyranoImportProfile };
  if (!mod.default) throw new Error(`${entry} がインポート設定を default export していません`);
  return mod.default;
}

async function writeBackTarget(project: Project, load: ModuleLoader): Promise<WriteBack | null> {
  const source = importSource(project);
  if (!source) return null;
  const profile = await loadImportProfile(project, load);
  if (profile?.writeCast) return { kind: "profile", target: project.config.import!.tyrano!.profile! };
  const tatie = join(source, TATIE_SETTINGS);
  if (existsSync(tatie)) return { kind: "tatie", target: tatie };
  return { kind: "none", target: source };
}

/** 書き戻し無効環境向けの WriteBack 情報を返す（次回インポート時に上書きされる旨を UI で警告表示するため）。 */
function noWriteBackTarget(project: Project): WriteBack | null {
  const source = importSource(project);
  return source ? { kind: "none", target: source } : null;
}

/**
 * cast.json の cast / speakers を更新し、必要に応じてインポート元へも書き戻す（事前バリデーションと競合チェックは呼び出し側で行い、MCP の register_character からも共用する）。
 */
export async function saveCast(project: Project, cast: Cast, load: ModuleLoader, speakers: string[] | undefined, options: CasterServerOptions): Promise<SaveResult> {
  const file = project.paths.cast;
  const backupDir = join(project.root, ".liminalia", "backups");
  const previous = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : { speakers: [] };
  const backup = existsSync(file) ? backupFile(file, backupDir, "cast") : null;
  const text = JSON.stringify({ ...previous, ...(speakers ? { speakers: [...new Set(speakers)] } : {}), cast }, null, 2) + "\n";
  writeAtomic(file, text);

  const wroteBack: string[] = [];
  const notes: string[] = [];
  const source = importSource(project);
  if (source && options.noWriteBack) {
    notes.push("インポート元に書き戻す先がありません。次の lim import で cast.json は上書きされます");
  } else if (source) {
    try {
      const profile = await loadImportProfile(project, load);
      if (profile?.writeCast) {
        wroteBack.push(...((await profile.writeCast({ source, cast, backupDir })) ?? []));
      } else {
        const r = writeTatieSettings(source, cast, { backupDir, keep: BACKUP_KEEP });
        if (r) {
          wroteBack.push(r.file);
          if (r.skipped.length > 0) notes.push(`位置とサイズが未設定の差分は Tyrano Tatie の設定に書き込めないため、書き戻していません: ${r.skipped.join("、")}`);
        } else {
          notes.push("インポート元に書き戻す先がありません。次の lim import で cast.json は上書きされます");
        }
      }
    } catch (e) {
      notes.push(`インポート元への書き戻しに失敗しました: ${(e as Error).message}`);
    }
  }
  return { version: hash(text), backup, wroteBack, notes };
}

/** 現在の cast.json のコンテンツハッシュを返す（未作成時は空文字。保存前の楽観的ロック比較に使用）。 */
export function currentVersion(project: Project): string {
  return existsSync(project.paths.cast) ? hash(readFileSync(project.paths.cast, "utf8")) : "";
}

/** assets/characters/ 配下の保存先絶対パスを検証して返す（ディレクトリ外へのトラバーサルや非対応拡張子は null）。 */
function fgimagePath(project: Project, rel: string): string | null {
  if (rel === "" || isAbsolute(rel) || !IMAGE_EXTENSIONS.has(extname(rel).toLowerCase())) return null;
  const dir = join(project.paths.assets, "characters");
  const file = normalize(join(dir, rel));
  const r = relative(dir, file);
  return r === "" || r.startsWith("..") || isAbsolute(r) ? null : file;
}

/** 同一オリジンからのリクエストか検証する（Origin ヘッダがない直接リクエストは許可）。 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function hash(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/** file を dir 配下に「prefix-日時.拡張子」でバックアップコピーし、同一 prefix の古いバックアップを最新 BACKUP_KEEP 件までに整理する。 */
function backupFile(file: string, dir: string, prefix: string): string {
  mkdirSync(dir, { recursive: true });
  const ext = extname(file);
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
  const out = join(dir, `${prefix}-${stamp}${ext}`);
  copyFileSync(file, out);
  const old = readdirSync(dir)
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith(ext))
    .sort()
    .reverse()
    .slice(BACKUP_KEEP);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return out;
}

function writeAtomic(file: string, data: string | Buffer): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("データが大きすぎます"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: string, type: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "no-cache");
  res.end(body);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, JSON.stringify(body), "application/json; charset=utf-8");
}
