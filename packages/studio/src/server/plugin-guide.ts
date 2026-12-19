import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CORE_COMMANDS, type CommandSpec } from "@liminalia/lang";
import { OPTIONAL_STD_COMMANDS, pluginEntry, resolvePackageDir, STD_PLUGIN } from "@liminalia/project";
import { containedPath } from "@liminalia/project/contained-path";
import { guideCommandName, guideImageFiles, parseGuide, RESTART_STEP, type GuideStep, type GuideStepState, type PluginGuide, type PluginGuideResult, type PluginGuideSummary, type ShownCommand, type ShownGuide } from "../plugin-guide.ts";
import { fetchBytes, readCatalog, RELEASES, type CatalogItem } from "./catalog.ts";
import { writeAtomic } from "./versions.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * プラグイン導入ガイド（`guide/guide.json`）の読み込みとステップ達成状態の判定。
 * - 読み込み元: 導入済みプラグインはフォルダ内の `guide/`、未導入の公式プラグインはローカルカタログまたは公開リリースの `<id>.guide.json`
 * - 手動完了記録: `.liminalia/plugin-guides.json`（プラグイン指定子 → 完了ステップ ID 配列。個人のローカル環境専用で Git 共有対象外）
 * - 自動完了判定: サーバー再起動後の読み込み状態、シナリオ内でのコマンド使用有無、指定パスへのファイル配置有無
 */

export const GUIDE_DIR = "guide";
const GUIDE_FILE = "guide.json";
/** 手動完了ステップの保存ファイルパス（プロジェクト相対パス、`.liminalia/` 配下のためゲームビルドには含まれない）。 */
export const GUIDE_STATE_FILE = join(".liminalia", "plugin-guides.json");
const IMAGE_MAX = 1536 * 1024;
const GUIDE_BUNDLE_MAX = 8 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
/** ファイル配置ステップのワイルドカード（`*`）展開時に走査するエントリ数の上限。 */
const GLOB_VISIT_MAX = 4000;

/** プラグインディレクトリ内の `guide/guide.json` を読み込んでパースする（存在しなければ null、スキーマ不正は例外）。 */
export function readGuideDir(dir: string): PluginGuide | null {
  const file = join(dir, GUIDE_DIR, GUIDE_FILE);
  if (!existsSync(file)) return null;
  return parseGuide(JSON.parse(readFileSync(file, "utf8")));
}

/** コマンド仕様から抽出する説明文と使用例の型。 */
type CommandDoc = Pick<CommandSpec, "summary" | "summaryEn" | "example" | "exampleEn">;

let stdDocs: Promise<Map<string, CommandDoc>> | undefined;

/** 標準コマンド群（オプショナル機能で無効化されているものを含む）のドキュメント定義を遅延読み込みする。 */
function stdCommandDocs(): Promise<Map<string, CommandDoc>> {
  stdDocs ??= (async () => {
    const entry = pluginEntry(STD_PLUGIN, "commands");
    if (!entry) return new Map<string, CommandDoc>();
    const mod = (await import(pathToFileURL(entry).href)) as { default?: { commands?: readonly (CommandDoc & { name: string })[] } };
    return new Map((mod.default?.commands ?? []).map((c) => [c.name, c] as const));
  })();
  // 読み込み失敗時はキャッシュをクリアして次回リクエスト時に再試行できるようにする
  stdDocs.catch(() => (stdDocs = undefined));
  return stdDocs;
}

function shownCommand(name: string, doc: CommandDoc): ShownCommand {
  return {
    name,
    summary: { ja: doc.summary, en: doc.summaryEn ?? doc.summary },
    ...(doc.example ? { example: doc.example } : {}),
    ...(doc.exampleEn ? { exampleEn: doc.exampleEn } : {}),
  };
}

/**
 * ガイドに表示するコマンド一覧表を構築する。`guide.json` に `commands` が明示されていればその順で（`@` コマンドの未記入説明・例は本体定義から補完）、
 * 未指定なら `names`（`@` なしのコマンド名配列）から自動構築する（解除用の `-off` コマンドや定義不明の `@` コマンドは除外）。`own` はプラグイン自身が追加したコマンド定義。
 */
export async function commandTable(guide: PluginGuide, names: readonly string[], own: ReadonlyMap<string, CommandDoc> = new Map()): Promise<ShownCommand[]> {
  // 標準コマンド定義の読み込みに失敗した場合でも `guide.json` 内の記述だけで表を構築する
  const std = await stdCommandDocs().catch(() => new Map<string, CommandDoc>());
  const doc = (name: string) => own.get(name) ?? std.get(name) ?? coreDocs.get(name);
  if (guide.commands) {
    return guide.commands.flatMap((c) => {
      const found = c.name.startsWith("@") ? doc(c.name.slice(1)) : undefined;
      if (c.summary) return [{ name: c.name, summary: c.summary, ...(c.example ?? found?.example ? { example: c.example ?? found!.example } : {}), ...(c.exampleEn ?? found?.exampleEn ? { exampleEn: c.exampleEn ?? found!.exampleEn! } : {}) }];
      if (!found) return [];
      const shown = shownCommand(c.name, found);
      return [{ ...shown, ...(c.example ? { example: c.example } : {}), ...(c.exampleEn ? { exampleEn: c.exampleEn } : {}) }];
    });
  }
  return [...new Set(names)].filter((n) => !n.endsWith("-off")).flatMap((n) => {
    const found = doc(n);
    return found ? [shownCommand(`@${n}`, found)] : [];
  });
}

/** コア組み込みコマンド（`@achieve` など）のドキュメントマップ。 */
const coreDocs = new Map<string, CommandDoc>(CORE_COMMANDS.map((c) => [c.name, c]));

/** プラグインの `package.json` の `liminalia.enables` で有効化される標準コマンド名一覧を返す。 */
export function enabledStdCommands(dir: string): string[] {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { liminalia?: { enables?: unknown } };
    const enables = Array.isArray(pkg.liminalia?.enables) ? pkg.liminalia.enables.filter((x): x is string => typeof x === "string") : [];
    return enables.flatMap((f) => OPTIONAL_STD_COMMANDS[f] ?? []);
  } catch {
    // package.json を読み取れない場合は有効化コマンドなしとして扱う
    return [];
  }
}

/** 当該プラグイン自身が登録したカスタムコマンド（現在の開発サーバーが読み込み済みのもの）のドキュメントマップを返す。 */
function ownCommands(ws: StudioWorkspace, dir: string): Map<string, CommandDoc> {
  let name: string | undefined;
  try {
    name = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string }).name;
  } catch {
    // package.json を読み取れない場合は独自コマンドなしとして扱う
    return new Map();
  }
  const out = new Map<string, CommandDoc>();
  for (const [command, source] of Object.entries(ws.commandSources)) {
    const spec = ws.commands.get(command);
    if (source === name && spec) out.set(command, spec);
  }
  return out;
}

/** ガイド内の画像を `data:` URL に変換してクライアント表示用の `ShownGuide` を構築する（読み取れない画像は除外）。 */
export function shownGuide(guide: PluginGuide, read: (file: string) => Buffer | null, commands: ShownCommand[]): ShownGuide {
  const urls = new Map<string, string>();
  for (const file of guideImageFiles(guide)) {
    const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
    const type = IMAGE_TYPES[ext];
    const bytes = type ? read(file) : null;
    if (bytes && bytes.length <= IMAGE_MAX) urls.set(file, `data:${type};base64,${bytes.toString("base64")}`);
  }
  const { images, features, commands: _, ...rest } = guide;
  return {
    ...rest,
    commands,
    images: (images ?? []).flatMap((im) => {
      const src = urls.get(im.file);
      return src ? [{ src, caption: im.caption }] : [];
    }),
    features: (features ?? []).map((f) => {
      const src = f.image ? urls.get(f.image) : undefined;
      return { title: f.title, body: f.body, ...(src ? { image: src } : {}) };
    }),
  };
}

/** プラグインの `guide/` ディレクトリ配下のファイルを安全に読み取るリーダー関数を返す（ディレクトリ外・シンボリックリンク・未存在は null）。 */
function guideFileReader(dir: string): (file: string) => Buffer | null {
  const base = join(dir, GUIDE_DIR);
  return (file) => {
    const path = join(base, file);
    if (!containedPath(base, path)) return null;
    try {
      const st = lstatSync(path);
      return st.isFile() ? readFileSync(path) : null;
    } catch {
      // 未存在または読み取りエラーの画像は null を返して除外させる
      return null;
    }
  };
}

/** プロジェクトに登録済みのプラグイン指定子から実ディレクトリパスを解決する（`liminalia.json` の `plugins` 未登録なら拒否）。 */
function pluginDir(ws: StudioWorkspace, spec: string): string {
  if (!(ws.readConfig().plugins ?? []).includes(spec)) throw new StudioError(404, `プラグイン ${spec} はこのプロジェクトにありません`);
  try {
    return resolvePackageDir(ws.project.root, spec);
  } catch {
    throw new StudioError(404, `プラグイン ${spec} が見つかりません`);
  }
}

// ---- 手動完了ステップの読み書き ----

function readMarks(root: string): Record<string, string[]> {
  const file = join(root, GUIDE_STATE_FILE);
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, string[]> = {};
    for (const [spec, ids] of Object.entries(raw)) {
      if (Array.isArray(ids)) out[spec] = ids.filter((id): id is string => typeof id === "string").slice(0, 40);
    }
    return out;
  } catch {
    // 状態ファイルが破損していても Studio を止めず未完了状態として扱う
    return {};
  }
}

/** ガイドステップの手動完了フラグを更新する（再起動・コマンド使用・ファイル配置の自動判定ステップは手動変更しない）。 */
export async function setGuideStep(ws: StudioWorkspace, spec: string, step: string, done: boolean): Promise<PluginGuideResult> {
  const dir = pluginDir(ws, spec);
  const guide = readGuideDir(dir);
  if (!guide) throw new StudioError(404, `プラグイン ${spec} にははじめにがありません`);
  const target = guide.steps.find((s) => s.id === step);
  if (!target) throw new StudioError(404, `はじめにの段 ${step} はありません`);
  if (target.kind === "command" || target.kind === "file") throw new StudioError(400, "この段は自動で確認します");
  const root = ws.project.root;
  const file = join(root, GUIDE_STATE_FILE);
  if (!containedPath(root, file)) throw new StudioError(409, "完了の印の保存先がプロジェクトの外を指しています");
  const marks = readMarks(root);
  const now = new Set(marks[spec] ?? []);
  if (done) now.add(step);
  else now.delete(step);
  if (now.size > 0) marks[spec] = [...now];
  else delete marks[spec];
  writeAtomic(file, `${JSON.stringify(marks, null, 2)}\n`);
  return guideResult(ws, spec, dir, guide);
}

// ---- ステップ達成状態の自動判定 ----

/** 配置先パターン（`*` ワイルドカード可）に一致するプロジェクト内の実ファイル一覧を返す（プロジェクト外およびシンボリックリンクは除外）。 */
export function matchFiles(root: string, path: string): string[] {
  const segments = path.split("/");
  let dirs = [root];
  let visits = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const last = i === segments.length - 1;
    const next: string[] = [];
    for (const dir of dirs) {
      if (!seg.includes("*")) {
        next.push(join(dir, seg));
        continue;
      }
      const re = new RegExp(`^${seg.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        // 読み取れないディレクトリはスキップして未検出扱いとする
        continue;
      }
      for (const name of names) {
        if (++visits > GLOB_VISIT_MAX) break;
        if (!name.startsWith(".") && re.test(name)) next.push(join(dir, name));
      }
    }
    dirs = next.filter((p) => {
      if (!containedPath(root, p)) return false;
      try {
        const st = statSync(p);
        return last ? st.isFile() : st.isDirectory();
      } catch {
        // 走査中に削除されたファイル等は除外する
        return false;
      }
    });
    if (dirs.length === 0) return [];
  }
  return dirs;
}

/** 全シナリオ内で使用されているコマンド名セット（行頭の `@コマンド名`）を収集する。 */
function usedCommands(ws: StudioWorkspace): Set<string> {
  const used = new Set<string>();
  for (const file of ws.files()) {
    let text: string;
    try {
      text = readFileSync(ws.path(file), "utf8");
    } catch {
      // 読み取れないシナリオファイルはスキップする
      continue;
    }
    for (const m of text.matchAll(/^[ \t]*@([A-Za-z][\w-]*)/gm)) used.add(m[1]!);
  }
  return used;
}

/** 現在の開発サーバープロセスで当該プラグインが正常にロード済みか判定する（追加直後の未再起動状態やロード失敗時は false）。 */
function pluginLoaded(ws: StudioWorkspace, spec: string): boolean {
  if ((ws.project.pluginErrors ?? []).some((e) => e.spec === spec)) return false;
  return ws.project.config.plugins?.includes(spec) ?? false;
}

/** 先頭の「再起動して読み込む」ステップを含む全ステップの現在状態を算出する。 */
export function guideSteps(ws: StudioWorkspace, spec: string, guide: PluginGuide, used: () => Set<string>): GuideStepState[] {
  const marks = new Set(readMarks(ws.project.root)[spec] ?? []);
  const loaded = pluginLoaded(ws, spec);
  const state = (step: GuideStep): GuideStepState => {
    if (step.kind === "command") {
      const name = guideCommandName(step);
      const ok = !!name && used().has(name);
      return { id: step.id, done: ok, auto: true, status: { kind: "used", ok } };
    }
    if (step.kind === "file") {
      const count = matchFiles(ws.project.root, step.path!).length;
      return { id: step.id, done: count > 0, auto: true, status: { kind: "file", count, glob: step.path!.includes("*") } };
    }
    return { id: step.id, done: marks.has(step.id) };
  };
  return [{ id: RESTART_STEP, done: loaded, auto: true, status: { kind: "loaded", ok: loaded } }, ...guide.steps.map(state)];
}

async function guideResult(ws: StudioWorkspace, spec: string, dir: string, guide: PluginGuide): Promise<PluginGuideResult> {
  let used: Set<string> | undefined;
  const commands = await commandTable(guide, enabledStdCommands(dir), ownCommands(ws, dir));
  return { spec, guide: shownGuide(guide, guideFileReader(dir), commands), steps: guideSteps(ws, spec, guide, () => (used ??= usedCommands(ws))) };
}

/** 導入済みプラグインのガイド詳細（画像およびステップ状態を含む）を返す（ガイドを持たないプラグインは null）。 */
export async function pluginGuide(ws: StudioWorkspace, spec: string): Promise<PluginGuideResult | null> {
  const dir = pluginDir(ws, spec);
  const guide = readGuideDir(dir);
  return guide ? guideResult(ws, spec, dir, guide) : null;
}

/** プロジェクト内のガイド付きプラグインすべての進捗サマリー一覧を返す（画像は読み込まず、破損ガイドはスキップする）。 */
export function guideSummaries(ws: StudioWorkspace): PluginGuideSummary[] {
  let used: Set<string> | undefined;
  const out: PluginGuideSummary[] = [];
  for (const spec of ws.readConfig().plugins ?? []) {
    try {
      const dir = resolvePackageDir(ws.project.root, spec);
      const guide = readGuideDir(dir);
      if (!guide) continue;
      let name = spec;
      let version = "";
      try {
        const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
        name = pkg.name ?? spec;
        version = pkg.version ?? "";
      } catch {
        // package.json の名前が読めない場合はプラグイン指定子をそのまま表示名に使う
      }
      const steps = guideSteps(ws, spec, guide, () => (used ??= usedCommands(ws)));
      const missing = guide.steps.flatMap((step) => (step.kind === "file" && step.label && !steps.find((s) => s.id === step.id)?.done ? [step.label] : []));
      out.push({ spec, ...(guide.title ? { title: guide.title } : {}), name, version, done: steps.filter((s) => s.done).length, total: steps.length, missing });
    } catch {
      // ガイドが破損しているプラグインはガイド一覧から除外する（プラグイン一覧自体には影響しない）
    }
  }
  return out;
}

/** `file` ステップの「フォルダを開く」対象ディレクトリを解決し、未作成なら作成して絶対パスを返す（プロジェクト外パスは拒否）。 */
export function guideFolder(ws: StudioWorkspace, spec: string, step: string): string {
  const guide = readGuideDir(pluginDir(ws, spec));
  const target = guide?.steps.find((s) => s.id === step);
  if (!target || target.kind !== "file") throw new StudioError(404, `はじめにの段 ${step} はありません`);
  const rel = target.folder ?? target.path!.split("/").slice(0, -1).join("/");
  const parts: string[] = [];
  for (const seg of rel.split("/")) {
    if (seg.includes("*")) break;
    if (seg) parts.push(seg);
  }
  const root = ws.project.root;
  const dir = join(root, ...parts);
  if (!containedPath(root, dir)) throw new StudioError(409, "フォルダがプロジェクトの外を指しています");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ---- 公式プラグインカタログの詳細ガイド取得 ----

let releaseGuides = new Map<string, Promise<ShownGuide | null>>();

/** カタログ項目に記載された提供コマンドのうち `@` で始まるコマンド名（`@` 除去済み）を抽出する。 */
function catalogCommands(item: CatalogItem): string[] {
  return (item.entry.commands ?? []).flatMap((c) => (/^@[A-Za-z][\w-]*$/.test(c) ? [c.slice(1)] : []));
}

/** 公開リリース配布用の `<id>.guide.json` バンドル（`{ schemaVersion: 1, guide, files: [{ path, base64 }] }`）を検証・展開する。 */
export function parseGuideBundle(bytes: Buffer): { guide: PluginGuide; read: (file: string) => Buffer | null } {
  const raw = JSON.parse(bytes.toString("utf8")) as { schemaVersion?: unknown; guide?: unknown; files?: unknown };
  if (raw?.schemaVersion !== 1 || !Array.isArray(raw.files)) throw new Error("Invalid plugin guide");
  const guide = parseGuide(raw.guide);
  const files = new Map<string, Buffer>();
  for (const f of raw.files as { path?: unknown; base64?: unknown }[]) {
    if (!f || typeof f.path !== "string" || typeof f.base64 !== "string") throw new Error("Invalid plugin guide file");
    const content = Buffer.from(f.base64, "base64");
    if (content.toString("base64") !== f.base64) throw new Error("Invalid plugin guide file content");
    files.set(f.path, content);
  }
  return { guide, read: (file) => files.get(file) ?? null };
}

async function releaseGuide(item: CatalogItem): Promise<ShownGuide | null> {
  const sha = item.download?.guideSha256;
  if (!item.download || !sha) return null;
  const key = `${item.entry.id}@${item.download.release}`;
  const known = releaseGuides.get(key);
  if (known) return known;
  const loading = fetchBytes(`${RELEASES}/download/${item.download.release}/${item.entry.id}.guide.json`, GUIDE_BUNDLE_MAX).then(async (bytes) => {
    if (createHash("sha256").update(bytes).digest("hex") !== sha) throw new Error("Plugin guide checksum mismatch");
    const { guide, read } = parseGuideBundle(bytes);
    return shownGuide(guide, read, await commandTable(guide, catalogCommands(item)));
  });
  releaseGuides.set(key, loading);
  // 取得失敗時はキャッシュに残さず次回アクセス時に再取得できるようにする
  loading.catch(() => releaseGuides.delete(key));
  return loading;
}

/** リリースガイドのメモリキャッシュをクリアする（テスト用）。 */
export function forgetReleaseGuides(): void {
  releaseGuides = new Map();
}

/**
 * 公式プラグインの詳細ガイド（本文と画像）を取得する。プロジェクトに同一パッケージが導入済みであればそのローカルフォルダから読み、
 * 未導入であればローカルカタログまたは公開リリースから取得する（ガイドが存在しなければ null）。
 */
export async function catalogGuide(ws: StudioWorkspace, id: string, catalog?: string): Promise<ShownGuide | null> {
  const item = (await readCatalog(catalog)).find((i) => i.entry.id === id);
  if (!item) throw new StudioError(404, `公式のプラグイン ${id} はありません`);
  const installed = join(ws.project.root, "plugins", id);
  try {
    const pkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as { name?: string };
    if (pkg.name === item.packageName && containedPath(ws.project.root, join(installed, GUIDE_DIR))) {
      const guide = readGuideDir(installed);
      if (guide) return shownGuide(guide, guideFileReader(installed), await commandTable(guide, catalogCommands(item)));
    }
  } catch {
    // ローカル導入分が存在しない、または読み取れない場合はカタログ側のガイドへフォールバックする
  }
  if (item.dir) {
    const guide = readGuideDir(item.dir);
    return guide ? shownGuide(guide, guideFileReader(item.dir), await commandTable(guide, catalogCommands(item))) : null;
  }
  try {
    return await releaseGuide(item);
  } catch (error) {
    throw new Error(`公式のプラグイン ${id} の詳細を取得できませんでした`, { cause: error });
  }
}
