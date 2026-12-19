import * as lang from "@liminalia/lang";
import { pluginEntry, type Project } from "@liminalia/project";
import * as runtime from "@liminalia/runtime";
import * as sdk from "@liminalia/sdk";
import * as sdkStd from "@liminalia/sdk/std";
import * as stdCommands from "@liminalia/std/commands";
import { createHash } from "../shims/node-crypto.ts";
import { vfsGet } from "../shims/vfs.ts";
import {
  approvalOf, distributionHash, entryHash, gameHash, matchesInputs, previewHash, ticket, validApproval,
  type PluginApproval, type PluginScope, type PluginSources,
} from "./plugin-approval.ts";
import type { PluginBundle, PluginDecision, PluginEntries, PluginInput, PluginsInfo, WebExportBundle } from "../protocol.ts";
import { kvDelete, kvGet, kvKeys, kvSet } from "./db.ts";
import { ROOT } from "./root.ts";

/**
 * プロジェクトのプラグイン（リポジトリ内の TypeScript）の同意管理とランタイム保持。
 * 同意前にページ側の esbuild-wasm で実行せずに組み立て、入力と出力の両方に対する同意を確認する。
 * コマンドは Service Worker、描画はプレイヤー、拡張 UI は Studio 画面で実行する（@liminalia/* はバンドルせず globalThis.__LIM_MODULES__ から供給）。
 *
 * バンドル済みコードは IndexedDB に永続化せず、この Service Worker インスタンスのメモリ上にのみ保持する（監査 W-5:
 * 同意済みプラグインは同一オリジンで動作するため、IndexedDB に保存すると他プロジェクトのバンドルを書き換えて実行させられるリスクがあるため）。
 * Service Worker が停止・再起動された際は Studio 画面へ再バンドルを要求する（PLUGINS_NEEDED_EVENT / waitForBundle）。
 */
(globalThis as unknown as { __LIM_MODULES__: unknown }).__LIM_MODULES__ = {
  "@liminalia/lang": lang,
  "@liminalia/runtime": runtime,
  "@liminalia/sdk": sdk,
  "@liminalia/sdk/std": sdkStd,
  "@liminalia/std/commands": stdCommands,
};


interface ConsentRecord {
  root: FileSystemDirectoryHandle;
  consent: boolean | null;
  revision?: string;
  approval?: PluginApproval;
}

const RECORDS = "plugin-consents";
export const PLUGIN_CONSENT_LIMIT = 16;
const OLD_PREFIX = "plugins:folder:";
const records = async (): Promise<ConsentRecord[]> => (await kvGet<ConsentRecord[]>(RECORDS)) ?? [];

async function indexOf(list: ConsentRecord[], root: FileSystemDirectoryHandle): Promise<number> {
  for (let i = 0; i < list.length; i++) {
    if (await list[i]!.root.isSameEntry(root).catch(() => { /* 読めないフォルダや記録は実行許可として使わない。 */ return false; })) return i;
  }
  return -1;
}

function strip({ root, consent, approval, revision }: ConsentRecord): ConsentRecord {
  const saved = { root, ...(typeof revision === "string" ? { revision } : {}) };
  if (consent === true && validApproval(approval)) return { ...saved, consent, approval };
  // フォルダだけで許可した旧記録は許可に昇格させない。明示的な「実行しない」はそのまま残す。
  return { ...saved, consent: consent === false ? false : null };
}

export async function forgetOldPluginConsent(): Promise<void> {
  for (const key of await kvKeys(OLD_PREFIX)) await kvDelete(key);
  const list = await records();
  if (list.length) await kvSet(RECORDS, list.slice(0, PLUGIN_CONSENT_LIMIT).map(strip));
}

/** 古いタブの失敗報告や確認操作が後発の許可を書き換えないよう、記録の更新を直列化し版も比較する。 */
let changed: ((folderSession: string) => void) | undefined;
export function onPluginDecisionChange(notify: (folderSession: string) => void): void {
  changed = notify;
}

let writing: Promise<unknown> = Promise.resolve();
function writeConsent(scope: PluginScope, expected: string, consent: boolean | null, approval?: PluginApproval): Promise<boolean> {
  const update = writing.then(async () => {
    const list = await records();
    const i = await indexOf(list, scope.root);
    if ((list[i]?.revision ?? "") !== expected || !scope.current()) return false;
    if (i >= 0) list.splice(i, 1);
    list.unshift({ root: scope.root, consent, revision: approval?.id ?? crypto.randomUUID(), ...(approval ? { approval } : {}) });
    await kvSet(RECORDS, list.slice(0, PLUGIN_CONSENT_LIMIT).map(strip));
    changed?.(scope.session);
    return true;
  });
  writing = update.catch(() => { /* 読めないフォルダや記録は実行許可として使わない。 */ return false; });
  return update;
}

let fresh: { root: FileSystemDirectoryHandle; bundle: PluginBundle } | null = null;
let gaveUp: { root: FileSystemDirectoryHandle; stamp: string } | null = null;
let waiters: (() => void)[] = [];

function rel(path: string | null): string | null {
  if (!path) return null;
  if (!path.startsWith(`${ROOT}/`)) throw new Error("プロジェクト外のプラグインは実行できません");
  return path.slice(ROOT.length + 1);
}

export function repoPlugins(project: Project): PluginSources {
  const plugins: PluginEntries[] = [];
  const outside: string[] = [];
  const manifests: PluginInput[] = [];
  const specs = project.config.plugins ?? [];
  project.plugins.slice(1).forEach((dir, i) => {
    const spec = specs[i]!;
    if (dir !== ROOT && !dir.startsWith(`${ROOT}/`)) return void outside.push(spec);
    const file = `${dir}/package.json`;
    const manifest = vfsGet(file);
    const bytes = manifest?.origin ? manifest.data : null;
    manifests.push([rel(file)!, bytes ? createHash("sha256").update(bytes).digest("hex") : null]);
    plugins.push({ spec, commands: rel(pluginEntry(dir, "commands")), web: rel(pluginEntry(dir, "web")), studio: rel(pluginEntry(dir, "studio")) });
  });
  return { plugins, outside, manifests };
}

async function readRecord(scope: PluginScope): Promise<ConsentRecord> {
  await writing;
  const list = await records();
  const found = list[await indexOf(list, scope.root)];
  return found ? strip(found) : { root: scope.root, consent: null };
}

async function invalidate(scope: PluginScope, record: ConsentRecord): Promise<ConsentRecord> {
  if (scope.current() && await writeConsent(scope, record.revision ?? "", null)) {
    if (scope.current()) fresh = null;
    releaseBundleWaiters();
  }
  return { ...(await readRecord(scope)), consent: null };
}

async function checked(scope: PluginScope, sources?: PluginSources): Promise<ConsentRecord> {
  const record = await readRecord(scope);
  const approval = record.approval;
  if (!approval) return record;
  if ((sources && entryHash(sources) !== approval.entries) || !await matchesInputs(scope, approval)) return invalidate(scope, record);
  return record;
}

async function state(scope: PluginScope, project: Project) {
  let sources: PluginSources;
  try {
    sources = repoPlugins(project);
  } catch (error) {
    // 不完全なマニフェストが戻っても、読み取り前の許可を自動では復活させない。
    const before = await readRecord(scope);
    if (before.approval) await invalidate(scope, before);
    throw error;
  }
  const record = await checked(scope, sources);
  const revision = record.revision ?? "";
  const stamp = ticket(scope, sources, revision);
  const saved = fresh;
  const consent = scope.current() ? record.consent : null;
  const bundle = consent === true && saved?.bundle.stamp === stamp &&
    await saved.root.isSameEntry(scope.root).catch(() => { /* 読めないフォルダや記録は実行許可として使わない。 */ return false; }) && saved === fresh && scope.current() ? saved.bundle : null;
  const info: PluginsInfo = { plugins: sources.plugins, outside: sources.outside, folderSession: scope.session, consent, stamp, built: !!bundle };
  return { info, sources, record, revision, bundle };
}

export async function pluginsInfo(scope: PluginScope, project: Project): Promise<PluginsInfo> {
  return (await state(scope, project)).info;
}

export async function hasPluginConsent(scope: PluginScope, project: Project): Promise<boolean> {
  return (await pluginsInfo(scope, project)).consent === true;
}

export async function setConsent(scope: PluginScope, project: Project, decision: PluginDecision): Promise<boolean> {
  const { info, sources, revision } = await state(scope, project);
  if (!scope.current() || decision?.stamp !== info.stamp || typeof decision.allow !== "boolean") return false;
  if (!decision.allow) {
    if (!await writeConsent(scope, revision, false)) return false;
    if (scope.current()) fresh = null;
    releaseBundleWaiters();
    return true;
  }
  const { bundle, distribution } = decision;
  if (!info.plugins.length || bundle?.stamp !== info.stamp || (distribution !== null && distribution?.stamp !== info.stamp)) return false;
  const approval = approvalOf(sources, bundle, distribution);
  if (!approval || !await matchesInputs(scope, approval) || !await writeConsent(scope, revision, true, approval) || !scope.current()) return false;
  fresh = { root: scope.root, bundle: { ...bundle, stamp: ticket(scope, sources, approval.id) } };
  gaveUp = null;
  return true;
}

/** 再起動後は同じ入力から作った同じ生成物だけを受け取る。古いセッションの応答は現在の許可に影響させない。 */
export async function saveBundle(scope: PluginScope, project: Project, bundle: PluginBundle): Promise<boolean> {
  const { info, record } = await state(scope, project);
  if (!scope.current() || info.consent !== true || bundle?.stamp !== info.stamp) return false;
  if (previewHash(bundle) !== record.approval?.preview) {
    await invalidate(scope, record);
    return false;
  }
  fresh = { root: scope.root, bundle: { ...bundle } };
  gaveUp = null;
  return true;
}

export async function bundleFailed(scope: PluginScope, project: Project, stamp: string): Promise<boolean> {
  const { info, record } = await state(scope, project);
  if (!scope.current() || info.consent !== true || info.built || stamp !== info.stamp) return false;
  gaveUp = { root: scope.root, stamp };
  await invalidate(scope, record);
  return true;
}

async function gaveUpOn(scope: PluginScope, stamp: string): Promise<boolean> {
  const failed = gaveUp;
  return !!failed && failed.stamp === stamp && (await failed.root.isSameEntry(scope.root).catch(() => { /* 読めないフォルダや記録は実行許可として使わない。 */ return false; }));
}

/** 制限モードで作成した配布用のエントリと、確認時に組み立てた配布用 JS・CSS の両方を検証する。 */
export async function exportApproval(scope: PluginScope, plugins: PluginEntries[], bundle?: WebExportBundle): Promise<string | null> {
  const record = await checked(scope);
  const approval = record.approval;
  if (!scope.current() || record.consent !== true || !approval || approval.game !== gameHash(plugins)) return null;
  if (bundle && (!approval.distribution || distributionHash(bundle) !== approval.distribution)) {
    await invalidate(scope, record);
    return null;
  }
  return approval.id;
}

/** 実行同意済みかつメモリ上に有効なバンドルがなく、失敗済みスタンプでもない（Studio 画面へ再バンドルを要求すべき）状態かを判定する。 */
export async function needsBundle(spec: PluginScope, project: Project): Promise<boolean> {
  const info = await pluginsInfo(spec, project);
  return info.consent === true && info.plugins.length > 0 && !info.built && !(await gaveUpOn(spec, info.stamp));
}

/** 再バンドル完了を待っていたすべての待機処理を解除する（開発サーバーへのコマンド登録完了後に呼び出す）。 */
export function releaseBundleWaiters(): void {
  const ready = waiters;
  waiters = [];
  for (const resolve of ready) resolve();
}

/** 現在のプロジェクトで有効なプラグインバンドルを返す（実行同意済みかつ現インスタンスでビルド済みで、ソーススタンプが一致する場合のみ）。 */
export async function activeBundle(spec: PluginScope, project: Project): Promise<PluginBundle | null> {
  return (await state(spec, project)).bundle;
}

/** 再バンドル要求後の最大待機時間（Studio 画面が開いていない場合などはタイムアウト後にプラグインなしで続行する）。 */
export const BUNDLE_WAIT_MS = 20_000;

/**
 * プラグイン実行に同意済みでありながらメモリ上に最新バンドルがない場合（Service Worker 再起動後やコード変更後）、
 * ask コールバックで開いているページへ再バンドルを要求し、到着するまで（最大 ms ミリ秒）待機する。バンドルが揃えば true を返す。
 */
export async function waitForBundle(spec: PluginScope, project: Project, ask: () => void, ms = BUNDLE_WAIT_MS): Promise<boolean> {
  const info = await pluginsInfo(spec, project);
  if (info.consent !== true || info.plugins.length === 0) return false;
  if (info.built) return true;
  if (await gaveUpOn(spec, info.stamp)) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done!: () => void;
  const arrived = new Promise<boolean>((resolve) => { done = () => resolve(true); waiters.push(done); });
  ask();
  const result = await Promise.race([arrived, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); })]);
  clearTimeout(timer);
  waiters = waiters.filter((resume) => resume !== done);
  // タイムアウトまたはビルド失敗でバンドルが届かなかった場合、同一スタンプでの再待機を抑止する
  if (!result && spec.current() && !(await gaveUpOn(spec, info.stamp))) gaveUp = { root: spec.root, stamp: info.stamp };
  return result && (await pluginsInfo(spec, project)).built;
}

/** コマンドプラグインのバンドルを評価し、エントリパス → エクスポートオブジェクトの Map を返す（失敗時は空 Map とエラー文字列）。 */
export function evaluateCommands(bundle: Pick<PluginBundle, "commands"> | null): { commands: Map<string, unknown>; error: string | null } {
  if (!bundle?.commands) return { commands: new Map(), error: null };
  try {
    const entries = new Function(`${bundle.commands};return __LIM_PLUGINS__.default;`)() as [string, unknown][];
    return { commands: new Map(entries), error: null };
  } catch (e) {
    return { commands: new Map(), error: e instanceof Error ? e.message : String(e) };
  }
}
