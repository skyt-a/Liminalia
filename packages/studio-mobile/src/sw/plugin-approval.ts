import { resolve } from "node:path";
import { inputDigest, pluginInputPath } from "../plugin-inputs.ts";
import type { PluginBundle, PluginEntries, PluginInput, WebExportBundle } from "../protocol.ts";
import { createHash } from "../shims/node-crypto.ts";
import type { FolderWorkspace } from "./folder.ts";
import { ROOT } from "./root.ts";

declare const __BUILD__: string;
/** ブラウザ版のビルドが変われば、SDK やバンドル設定が同じという前提も置かない。 */
const runtime = typeof __BUILD__ === "string" ? __BUILD__ : "test";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export interface PluginScope {
  root: FileSystemDirectoryHandle;
  session: string;
  read(path: string): Promise<Uint8Array | File | null>;
  current(): boolean;
}

export function pluginScope(ws: FolderWorkspace, current: () => boolean = () => ws.isMounted()): PluginScope {
  return { root: ws.handle, session: ws.session, read: (path) => ws.pluginFile(path), current };
}

export interface PluginSources {
  plugins: PluginEntries[];
  outside: string[];
  manifests: PluginInput[];
}

/** 記録には入力名とダイジェストしか残さない。実行する JS・CSS と作業中のセッション ID は保存しない。 */
export interface PluginApproval {
  id: string;
  runtime: string;
  entries: string;
  specs: string;
  game: string;
  inputs: PluginInput[];
  preview: string;
  distribution: string | null;
}

export function entryHash(sources: PluginSources): string {
  return hash([runtime, sources.plugins, sources.manifests]);
}

export function ticket(scope: PluginScope, sources: PluginSources, revision: string): string {
  return hash([scope.session, entryHash(sources), revision]);
}

export function gameHash(plugins: PluginEntries[]): string {
  return hash(plugins.map((p) => [p.spec, p.commands, p.web]));
}

function internal(spec: string): boolean {
  if (!spec.startsWith(".") && !spec.startsWith("/")) return false;
  const path = resolve(ROOT, spec);
  return path === ROOT || path.startsWith(`${ROOT}/`);
}

function validInputs(value: unknown): value is PluginInput[] {
  if (!Array.isArray(value)) return false;
  let previous = "";
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 2) return false;
    const [path, digest] = row;
    if (typeof path !== "string" || path <= previous || !pluginInputPath(path) || (digest !== null && !validHash(digest))) return false;
    previous = path;
  }
  return true;
}

export function validApproval(value: PluginApproval | undefined): value is PluginApproval {
  return !!value && value.runtime === runtime && typeof value.id === "string" && !!value.id &&
    [value.entries, value.specs, value.game, value.preview].every(validHash) &&
    (value.distribution === null || validHash(value.distribution)) && validInputs(value.inputs);
}

export function previewHash(bundle: PluginBundle): string | null {
  if (!bundle || !validInputs(bundle.inputs) || ![bundle.commands, bundle.web, bundle.studio, bundle.css].every((item) => typeof item === "string")) return null;
  return hash([bundle.inputs, bundle.commands, bundle.web, bundle.studio, bundle.css]);
}

export function distributionHash(bundle: WebExportBundle): string | null {
  if (!bundle || !validInputs(bundle.inputs) || ![bundle.commands, bundle.web, bundle.css].every((item) => typeof item === "string")) return null;
  return hash([bundle.inputs, bundle.commands, bundle.web, bundle.css]);
}

export function approvalOf(sources: PluginSources, bundle: PluginBundle, distribution: WebExportBundle | null): PluginApproval | null {
  const preview = previewHash(bundle);
  const web = distribution && distributionHash(distribution);
  if (!preview || (distribution !== null && !web)) return null;
  const inputs = new Map<string, string | null>();
  for (const [path, digest] of [...sources.manifests, ...bundle.inputs, ...(distribution?.inputs ?? [])]) {
    // 確認画面の準備中に同じファイルを二つの異なる版から組み立てていれば、両方とも許可しない。
    if (inputs.has(path) && inputs.get(path) !== digest) return null;
    inputs.set(path, digest);
  }
  if (sources.plugins.some((p) => p.commands || p.studio || p.web) && !bundle.inputs.some(([, sha]) => sha !== null)) return null;
  return {
    id: crypto.randomUUID(), runtime, entries: entryHash(sources),
    specs: hash(sources.plugins.map((p) => p.spec)),
    game: gameHash(sources.plugins.filter((p) => p.commands || p.web)),
    inputs: [...inputs.keys()].sort().map((path) => [path, inputs.get(path)!]),
    preview, distribution: web,
  };
}

async function read(scope: PluginScope, path: string): Promise<Uint8Array | null> {
  const file = await scope.read(path);
  return !file || file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
}

/** 設定は実行に関係するプラグインの並びだけを照合し、台本やタイトルだけの変更では許可を保つ。 */
export async function matchesInputs(scope: PluginScope, approval: PluginApproval): Promise<boolean> {
  if (!validApproval(approval) || !scope.current()) return false;
  try {
    const raw = await read(scope, "liminalia.json");
    if (!raw) return false;
    const config = JSON.parse(new TextDecoder().decode(raw)) as { plugins?: string[] };
    if (hash((config.plugins ?? []).filter(internal)) !== approval.specs) return false;
    // まとめて起動する数を制限しながら、ファイル取得とダイジェスト計算を並行させる。
    for (let i = 0; i < approval.inputs.length; i += 6) {
      if (!scope.current()) return false;
      const matches = await Promise.all(approval.inputs.slice(i, i + 6).map(async ([path, digest]) => {
        const data = await read(scope, path);
        return (data ? await inputDigest(data) : null) === digest;
      }));
      if (!matches.every(Boolean)) return false;
    }
    return scope.current();
  } catch {
    // 読み取りエラーでも以前の許可で実行せず、呼び出し側で再確認へ戻す。
    return false;
  }
}
