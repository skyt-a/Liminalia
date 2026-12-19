import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { constants, open, type FileHandle } from "node:fs/promises";
import { containedPath } from "@liminalia/project/contained-path";
import { extname, join, relative, sep } from "node:path";
import { assetsTouched, diffAssets, openWorkcopy, readAdopted, textFiles, workcopyAssets, writeAdopted, type AdoptResult, type AdoptRewrite, type Workcopy } from "@liminalia/agents";
import type { AssetAdoptItem, AssetAdoptRequest, AssetAdoptResult, AssetChange, AssetChangeList, AssetMedia, AssetSkipReason } from "@liminalia/editor/asset-change-types";
import { matchLines } from "@liminalia/editor/line-diff";
import { rewriteAssetInScript } from "@liminalia/editor/name-rename";
import { assetReferences, MEDIA_EXTENSIONS, MEDIA_TYPES, projectMacros } from "@liminalia/lang";
import type { AssetUse } from "../protocol.ts";
import type { AgentsApi } from "./agents.ts";
import { assetProblem, type DataStore } from "./data-store.ts";
import { imageHeadSize } from "./image-head.ts";
import { assetUsage, listTrash, restoreTrash, trashAssets } from "./manage.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * AI の提案（作業コピー）で追加・変更された素材の一覧取得とプロジェクトへの反映（docs/design/ai-mode.md 第 10 章 3）。
 * 追加・変更の検出自体は `@liminalia/agents` の assets.ts（作業コピー作成時点のスナップショットとの比較）で行い、ここでは UI 表示用データの整形と
 * 選択された素材のプロジェクト側への書き込みを担当する。
 *
 * - 作業コピー内の素材はエージェントが配置した非信頼ファイルとして扱う。ファイル名・拡張子は upload と同じ基準（./data-store.ts の assetProblem）で検証し、
 *   作業コピーの素材ディレクトリ内にある通常ファイルのみを読み取る（シンボリックリンクやディレクトリ外への脱出は拒否）。スクリプト（.js/.ts）や隠しフォルダ（.liminalia 等）は一覧にも出さず書き込みもしない。反映先は同一素材カテゴリのフォルダ内に限定する。
 * - 素材ファイルにはテキスト履歴がないため、上書き時は既存の素材を Studio のゴミ箱（.liminalia/trash）へ退避してから書き込む（1 素材ごとに個別 ID、退避なし指定も可）。
 *   書き込み失敗時は退避した素材を元の場所へ戻す。通常のゴミ箱復元は復元先に同名ファイルがあると拒否するため、上書きのロールバック（restoreOverwritten）では新しい素材を先にゴミ箱へ移してから元素材を復元する。
 * - 別名または別フォルダを指定して反映した素材は、シナリオ反映時に提案側で変更された行の素材参照のみを新しいパスへ書き換える（未変更行は既存プロジェクトの素材参照を維持）。作業コピー自体は書き換えない。
 * - 反映結果は作業コピー内に記録し、反映済みバッジ表示および「元に戻す」で使用する。
 */

/** 作業コピーの素材検査・反映に必要なコンテキスト情報（タスク記録・作業コピー・対象プロジェクト）。 */
export interface AssetContext {
  ws: StudioWorkspace;
  data: DataStore;
  workcopy: Workcopy;
  /** プロジェクトルートディレクトリ。 */
  root: string;
  /** 素材ディレクトリのパス（プロジェクトルートからの相対、/ 区切り）。 */
  assets: string;
  /** シナリオディレクトリのパス（プロジェクトルートからの相対、/ 区切り）。 */
  scenario: string;
  /** タスクが実行中かどうか（実行中は反映不可）。 */
  busy?: boolean;
  /** Studio からの反映では書き込むバイト列を確認待ち時点の内容と照合する。 */
  matchesReview?(path: string, bytes: Buffer): boolean;
}

/** プレビュー配信する素材ファイルの最大サイズ（画像・音声をそのままクライアントへ返す上限）。 */
const PREVIEW_LIMIT = 64 * 1024 * 1024;
/** 反映先フォルダ候補として列挙するフォルダ数と階層の深さ上限。 */
const FOLDER_LIMIT = 60;
const FOLDER_DEPTH = 4;

const hiddenPath = (p: string) => p.split("/").some((s) => s === "" || s.startsWith("."));
const nfc = (s: string) => s.normalize("NFC");

const mediaOf = (path: string): AssetMedia => {
  const ext = extname(path).toLowerCase();
  return MEDIA_EXTENSIONS.image.includes(ext) ? "image" : MEDIA_EXTENSIONS.audio.includes(ext) ? "audio" : "other";
};

/** プロジェクト本体の素材ディレクトリ（外部ドライブ上にある場合も含む）。 */
const projectAssets = (c: AssetContext) => c.ws.project.paths.assets;
const draftAssets = (c: AssetContext) => join(c.workcopy.path, workcopyAssets(c.assets));

/** 作業コピー内の素材ファイル情報を取得する。作業コピーの素材ディレクトリ内にある通常ファイルのみを許可し、それ以外は null を返す。 */
function draftFile(c: AssetContext, path: string): { file: string; size: number; mtimeMs: number; ino: number; dev: number } | null {
  if (!containedPath(c.workcopy.path, draftAssets(c))) return null;
  if (hiddenPath(path) || path.includes("\\") || path.includes("\0")) return null;
  const file = join(draftAssets(c), ...path.split("/"));
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return null;
    // 途中経路にシンボリックリンクが含まれていても実体パスが作業コピーの素材ディレクトリ内に収まっているか検証する
    const real = realpathSync(file);
    const top = realpathSync(draftAssets(c));
    if (!real.startsWith(top + sep)) return null;
    return { file, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, dev: st.dev };
  } catch {
    // ファイルが存在しない、または読み取れない場合
    return null;
  }
}

/**
 * 同一ディレクトリ内で別名追加する際の空きファイル名を採番する（`cape_dusk.png` → `cape_dusk_2.png`、使用中なら `_3`、既に末尾番号があれば続きから採番）。
 * taken は同一一覧・同一反映バッチ内で予約済みのパス集合（reserve が true のとき採番結果を追加する）。
 */
function freeName(c: AssetContext, path: string, taken: Set<string>, reserve = true): string {
  const at = path.lastIndexOf("/");
  const dir = at < 0 ? "" : path.slice(0, at + 1);
  const file = path.slice(at + 1);
  const ext = extname(file);
  const stem = file.slice(0, file.length - ext.length);
  const m = /^(.*)_(\d+)$/.exec(stem);
  const name = m ? m[1]! : stem;
  for (let n = m ? Number(m[2]) + 1 : 2; ; n++) {
    const candidate = `${dir}${name}_${n}${ext}`;
    if (taken.has(candidate) || existsSync(join(projectAssets(c), ...candidate.split("/"))) || existsSync(join(draftAssets(c), ...candidate.split("/")))) continue;
    if (reserve) taken.add(candidate);
    return candidate.slice(dir.length);
  }
}

/** 反映先として選択可能なフォルダ一覧（当該カテゴリのルートおよびサブフォルダ。プロジェクト本体と作業コピーの双方から収集）。 */
function folderChoices(c: AssetContext, kind: string, current: string): string[] {
  const out = new Set<string>([kind, current]);
  for (const root of [projectAssets(c), draftAssets(c)]) {
    const walk = (rel: string, depth: number): void => {
      if (depth > FOLDER_DEPTH || out.size >= FOLDER_LIMIT) return;
      let entries;
      try {
        entries = readdirSync(join(root, ...rel.split("/")), { withFileTypes: true });
      } catch {
        // まだ作成されていない素材カテゴリフォルダの場合
        return;
      }
      for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".")) continue;
        out.add(`${rel}/${e.name}`);
        walk(`${rel}/${e.name}`, depth + 1);
      }
    };
    walk(kind, 0);
  }
  return [...out];
}

/** 作業コピー内のシナリオ（scenario/*.lim）における素材参照箇所を集計する（`"カテゴリ/パス"` → 初出位置と使用回数）。 */
function draftUses(c: AssetContext): Map<string, { first: AssetUse; count: number }> {
  const names = textFiles(c.workcopy.path, workcopyAssets(c.assets), c.scenario)
    .filter((f) => f.startsWith(`${c.scenario}/`) && f.endsWith(".lim"))
    .map((f) => f.slice(c.scenario.length + 1, -4));
  const scripts = names.map((name) => [name, c.ws.parseText(name, readFileSync(join(c.workcopy.path, c.scenario, `${name}.lim`), "utf8"))] as const);
  const macros = projectMacros(scripts, (n) => c.ws.commands.get(n));
  const out = new Map<string, { first: AssetUse; count: number }>();
  for (const [file, script] of scripts) {
    for (const r of assetReferences(script, c.ws.commands, macros)) {
      const key = nfc(`${r.folder}/${r.path}`);
      const hit = out.get(key);
      if (hit) hit.count++;
      else out.set(key, { first: { in: "script", file, line: r.line }, count: 1 });
    }
  }
  return out;
}

/** 監視中の作業コピーに対する読み取りキャッシュ（実際の反映実行時の検証には使用しない）。 */
export interface DraftAssetReads {
  diff?: { revision: number; value: ReturnType<typeof diffAssets> };
  uses?: { cast: StudioWorkspace["castFile"]; commands: StudioWorkspace["commands"]; value: ReturnType<typeof draftUses> };
  count?: { revision: number; value: number };
}

function readDiff(c: AssetContext, cache?: DraftAssetReads) {
  if (cache?.diff?.revision === c.ws.assetRevision) return cache.diff.value;
  const value = diffAssets(c.workcopy, c.root, c.assets);
  if (cache) cache.diff = { revision: c.ws.assetRevision, value };
  return value;
}

export function assetChangeCount(c: AssetContext, cache?: DraftAssetReads): number {
  if (cache?.count?.revision === c.ws.assetRevision) return cache.count.value;
  const value = readDiff(c, cache).changes.filter(ch => ch.path.indexOf("/") > 0 && draftFile(c, ch.path)).length;
  if (cache) cache.count = { revision: c.ws.assetRevision, value };
  return value;
}

function readDraftUses(c: AssetContext, cache?: DraftAssetReads) {
  if (cache?.uses?.cast === c.ws.castFile && cache.uses.commands === c.ws.commands) return cache.uses.value;
  const value = draftUses(c);
  if (cache) cache.uses = { cast: c.ws.castFile, commands: c.ws.commands, value };
  return value;
}

/** 作業コピーで追加・変更された素材一覧を返す（uses を false にするとシナリオ内の使用箇所集計を省略する。反映前の検証用）。 */
export function listAssetChanges(c: AssetContext, uses = true, cache?: DraftAssetReads): AssetChangeList {
  const diff = readDiff(c, cache);
  if (diff.linked) return { linked: true, touched: assetsTouched(c.workcopy, c.root, c.assets), removed: 0, items: [] };
  const adopted = readAdopted(c.workcopy.path);
  const wanted = uses ? diff.changes.filter(x => x.existing !== null || adopted[x.path]).map(x => adopted[x.path]?.to ?? x.path) : [];
  const current = wanted.length ? assetUsage(c.ws, wanted) : {};
  const draft = uses ? readDraftUses(c, cache) : new Map<string, { first: AssetUse; count: number }>();
  const taken = new Set<string>();
  const items: AssetChange[] = [];
  for (const ch of diff.changes) {
    const slash = ch.path.indexOf("/");
    // カテゴリフォルダ直下以外のファイルや隠しフォルダ内のファイルは素材として扱わない
    if (slash <= 0 || hiddenPath(ch.path)) continue;
    const kind = ch.path.slice(0, slash);
    const rest = ch.path.slice(slash + 1);
    const file = draftFile(c, ch.path);
    if (!file) continue;
    const size = imageHeadSize(file.file, file.mtimeMs, file.size);
    const problem = assetProblem(projectAssets(c), kind, rest, file.size);
    const saved = adopted[ch.path];
    const found = saved || ch.existing !== null ? current[saved?.to ?? ch.path] : null;
    const dd = draft.get(nfc(ch.path));
    const at = ch.path.lastIndexOf("/");
    const item: AssetChange = {
      path: ch.path,
      kind,
      name: ch.path.slice(at + 1),
      status: ch.status,
      media: mediaOf(ch.path),
      size: file.size,
      stamp: Math.floor(file.mtimeMs),
      ...(size ?? {}),
      existing: ch.existing === null ? null : { size: ch.existing },
      authorChanged: ch.authorChanged,
      ...(ch.unsure ? { unsure: true as const } : {}),
      uses: found && found.length > 0 ? { first: found[0]!, more: found.length - 1 } : !saved && dd && ch.existing === null ? { first: dd.first, more: dd.count - 1 } : null,
      ...(uses ? { draft: dd ? { first: dd.first, more: dd.count - 1 } : null } : {}),
      alt: freeName(c, ch.path, taken, ch.existing !== null),
      folders: folderChoices(c, kind, ch.path.slice(0, at)),
      ...(problem ? { refused: problem.code } : {}),
      ...(adopted[ch.path] ? { adopted: { to: adopted[ch.path]!.to, ...(adopted[ch.path]!.overwrote ? { overwrote: adopted[ch.path]!.overwrote! } : {}) } } : {}),
    };
    items.push(item);
  }
  // 新規追加素材 → 同名既存あり素材の順（それぞれパス昇順）に並べる
  items.sort((a, b) => Number(a.existing !== null) - Number(b.existing !== null) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { linked: false, touched: [], removed: diff.removed, items, ...(uses ? { draftUses: Object.fromEntries([...draft].map(([key, v]) => [key, v.count])) } : {}) };
}

/**
 * 確認カードの「すべて反映」実行時にシナリオと同時に自動反映する素材項目を選出する。
 * 競合のない新規追加素材はそのまま追加し、作業コピー作成時点から存在していた素材の変更はユーザー側で後から変更されていなければ同じパスへ上書きする
 * （素材画面のデフォルト動作と同じく元素材はゴミ箱へ退避される）。同名の別規追加・双方で変更された競合素材・ベース一覧がなく変更か判別できない素材は、
 * ユーザーに選択を委ねるため自動反映の対象外とする。
 */
export function automaticAssetAdoptItems(c: AssetContext): AssetAdoptItem[] {
  const list = listAssetChanges(c, false);
  if (list.linked) return [];
  return list.items.flatMap((i) => {
    if (i.adopted || i.refused) return [];
    if (i.status === "added" && i.existing === null && !i.unsure) return [{ path: i.path }];
    if (i.status === "modified" && i.existing !== null && !i.authorChanged && !i.unsure) return [{ path: i.path, conflict: "replace-original" as const }];
    return [];
  });
}

/** プレビュー用の作業コピー内素材ファイル（画像・音声のみ）を取得する。未存在・範囲外・シンボリックリンク・非対応形式はエラーにする。 */
export function assetChangeFile(c: AssetContext, path: string): { file: string; type: string; size: number } {
  const file = draftFile(c, path);
  if (!file) throw new StudioError(404, "案の素材がありません");
  const ext = extname(path).toLowerCase();
  if (!MEDIA_EXTENSIONS.image.includes(ext) && !MEDIA_EXTENSIONS.audio.includes(ext)) throw new StudioError(415, "見本を出せない種類の素材です");
  if (file.size > PREVIEW_LIMIT) throw new StudioError(413, "見本にするには大きすぎる素材です");
  return { file: file.file, type: MEDIA_TYPES[ext] ?? "application/octet-stream", size: file.size };
}

/** 提案のテストプレイ用に配信する画像ファイルを開く。旧式のリンク型作業コピーのみプロジェクト本体の素材 URL へフォールバックする。 */
export async function openDraftPlayImage(c: AssetContext, path: string): Promise<{ handle: FileHandle; type: string } | { location: string }> {
  const ext = extname(path).toLowerCase();
  if (!MEDIA_EXTENSIONS.image.includes(ext)) throw new StudioError(415, "画像を指定してください");
  if (!path.includes("/") || hiddenPath(path) || /[\\\p{Cc}]/u.test(path)) throw new StudioError(400, "画像のパスが不正です");
  if (c.workcopy.assetsLinked) return { location: `/assets/${path.split("/").map(encodeURIComponent).join("/")}` };
  const image = draftFile(c, path);
  if (!image) throw new StudioError(404, "案の画像がありません");
  // オープン直前に削除された画像やシンボリックリンクはいずれも後続で 404 として扱う
  const handle = await open(image.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!handle) throw new StudioError(404, "案の画像がありません");
  try {
    const st = await handle.stat();
    // 検証後に差し替えられたファイルを配信しないよう inode/device と格納パスを再確認し、検証済みのファイルハンドルをそのまま配信に使う
    if (!st.isFile() || st.ino !== image.ino || st.dev !== image.dev || !containedPath(c.workcopy.path, image.file) || !containedPath(draftAssets(c), image.file)) throw new StudioError(404, "案の画像がありません");
    return { handle, type: MEDIA_TYPES[ext]! };
  } catch (e) {
    await handle.close();
    throw e;
  }
}

/** 反映済み記録のうち別名・別フォルダで反映された素材から、カテゴリ別の「作業コピー内パス → 反映先パス」対応表を構築する。 */
function recordedMoves(record: ReturnType<typeof readAdopted>): Map<string, Map<string, string>> {
  const moves = new Map<string, Map<string, string>>();
  for (const [from, done] of Object.entries(record)) {
    const kind = from.slice(0, from.indexOf("/"));
    if (done.to === from || !done.to.startsWith(`${kind}/`)) continue;
    const map = moves.get(kind) ?? new Map<string, string>();
    map.set(from.slice(kind.length + 1), done.to.slice(kind.length + 1));
    moves.set(kind, map);
  }
  return moves;
}

/**
 * これまでに別名・別フォルダで反映された素材の記録に基づき、提案シナリオ内の素材参照パスを書き換えるリライタを返す（該当素材がなければ undefined）。
 * 素材を先に反映し、後から確認カード等でシナリオを反映する場合でも参照先が整合するようにする。
 */
export function adoptedAssetRewrite(c: Pick<AssetContext, "ws" | "workcopy" | "scenario">): AdoptRewrite | undefined {
  const moves = recordedMoves(readAdopted(c.workcopy.path));
  return moves.size > 0 ? scenarioRewrite(c, moves) : undefined;
}

/** 別名・別フォルダで反映された素材に合わせて提案シナリオ内の変更行の素材参照を書き換えるリライタを生成する。 */
function scenarioRewrite(c: Pick<AssetContext, "ws" | "workcopy" | "scenario">, moves: ReadonlyMap<string, ReadonlyMap<string, string>>): AdoptRewrite {
  return (path, theirs, base) => {
    if (!path.startsWith(`${c.scenario}/`) || !path.endsWith(".lim")) return theirs;
    const name = path.slice(c.scenario.length + 1, -4);
    const lines = theirs.split("\n");
    // 提案側で変更されていない行（作業コピー作成時点と同一の行）は、現在のプロジェクト側の素材参照をそのまま維持する
    const kept = new Set(matchLines((base ?? "").split("\n"), lines).map(([, j]) => j));
    let text = theirs;
    for (const [kind, map] of moves) {
      const script = c.ws.parseText(name, text);
      const others = c.ws.files().filter((f) => f !== name).map((f) => [f, c.ws.script(f).script] as const);
      const macros = projectMacros([[name, script] as const, ...others], (n) => c.ws.commands.get(n));
      const r = rewriteAssetInScript(text, script, c.ws.commands, kind, map, macros);
      if (r.changed.length === 0) continue;
      const before = text.split("\n");
      const after = r.text.split("\n");
      // シナリオの参照書き換えで行数は変化しない前提。万一行数が変わった場合は安全のため書き換えをスキップする
      if (after.length !== before.length) continue;
      text = before.map((l, i) => (kept.has(i) ? l : after[i]!)).join("\n");
    }
    return text;
  };
}

/**
 * 選択された素材をプロジェクト本体へ反映する。scenario コールバックが渡され req.scenario が true の場合は、続けて提案シナリオ等の反映も実行する
 * （別名反映された素材のパス書き換え関数を引数に渡して呼び出す）。
 */
export function adoptAssetChanges(c: AssetContext, req: AssetAdoptRequest, scenario?: (rewrite: AdoptRewrite | undefined) => AdoptResult, samePathOnly = false): AssetAdoptResult {
  if (c.busy) throw new StudioError(409, "仕事の途中です。終わってから反映してください");
  const list = listAssetChanges(c, false);
  if (list.linked) throw new StudioError(409, "この案の素材は作者の素材へのリンクなので、選んで反映できません");
  const byPath = new Map(list.items.map((i) => [i.path, i] as const));
  const record = readAdopted(c.workcopy.path);
  const result: AssetAdoptResult = { written: [], renamed: [], overwritten: [], skipped: [] };
  const taken = new Set<string>();
  const keep = req.keepOriginals !== false;
  const skip = (path: string, reason: AssetSkipReason) => result.skipped.push({ path, reason });
  for (const item of req.items) {
    const change = byPath.get(item.path);
    if (!change) {
      skip(item.path, "unchanged");
      continue;
    }
    if (change.adopted) {
      skip(item.path, "adopted");
      continue;
    }
    if (change.refused) {
      skip(item.path, change.refused);
      continue;
    }
    const at = change.path.lastIndexOf("/");
    const dir = item.dest ?? change.path.slice(0, at);
    // 反映先は同一素材カテゴリのフォルダ内に限定する（別カテゴリへ移すとシナリオコマンドの参照解決と整合しなくなるため）
    if (dir !== change.kind && !dir.startsWith(`${change.kind}/`)) {
      skip(item.path, "dest");
      continue;
    }
    const wanted = `${dir}/${change.name}`;
    const problem = assetProblem(projectAssets(c), change.kind, wanted.slice(change.kind.length + 1), change.size);
    if (problem) {
      skip(item.path, problem.code === "name" ? "dest" : problem.code);
      continue;
    }
    const target = join(projectAssets(c), ...wanted.split("/"));
    let isFile = false;
    try {
      const st = lstatSync(target);
      if (!st.isFile()) {
        skip(item.path, "dest");
        continue;
      }
      isFile = true;
    } catch {
      // 反映先に同名ファイルが存在しない場合
    }
    const draft = draftFile(c, change.path);
    const bytes = draft ? readFileSync(draft.file) : null;
    if (!bytes) {
      skip(item.path, "read");
      continue;
    }
    if (c.matchesReview && !c.matchesReview(change.path, bytes)) {
      skip(item.path, "changed");
      continue;
    }
    let to = wanted;
    let trash: string | null = null;
    if (item.conflict === "replace-original" && (wanted !== change.path || change.status !== "modified" || !isFile || change.authorChanged || change.unsure)) {
      skip(item.path, "changed");
      continue;
    }
    const overwrite = isFile && (item.conflict === "overwrite" || item.conflict === "replace-original");
    if (samePathOnly && (wanted !== change.path || (isFile && !overwrite))) {
      skip(item.path, "changed");
      continue;
    }
    if (isFile && !overwrite) to = `${dir}/${freeName(c, wanted, taken)}`;
    try {
      // 上書き時は元素材をゴミ箱へ退避する（書き込み失敗時は復元する）。退避なし指定時は直接上書きする
      if (overwrite && keep) trash = trashAssets(c.ws, [{ kind: change.kind, path: wanted.slice(change.kind.length + 1) }]).id;
      try {
        c.data.upload(change.kind, to.slice(change.kind.length + 1), bytes, overwrite && !keep, { journals: c.ws.journals, after: () => c.ws.forgetAssets() });
      } catch (e) {
        if (trash) restoreTrash(c.ws, trash);
        throw e;
      }
    } catch {
      // 書き込みに失敗した場合（退避した元素材は元の場所へ復元済み）
      skip(item.path, "write");
      continue;
    }
    result.written.push(to);
    if (to !== change.path) result.renamed.push({ from: change.path, to });
    if (overwrite) result.overwritten.push({ path: to, trash });
    record[change.path] = { to, at: new Date().toISOString(), ...(overwrite ? { overwrote: { trash } } : {}) };
  }
  writeAdopted(c.workcopy.path, record);
  c.ws.forgetAssets();
  // シナリオ参照の書き換えには過去の反映で別名・別フォルダにした素材も含める
  if (req.scenario && scenario) result.scenario = scenario(adoptedAssetRewrite(c));
  return result;
}

/**
 * 上書き反映した素材を元に戻す。ゴミ箱の復元処理は復元先に同名ファイルがあると拒否するため、新しい素材を先にゴミ箱へ移してから元素材を復元する。
 * 元素材がゴミ箱に残っていない場合（古い履歴の自動削除後など）は新しい素材に触れずエラーを返す。
 */
export function restoreOverwritten(c: AssetContext, path: string): { restored: string } {
  const record = readAdopted(c.workcopy.path);
  const done = record[path];
  if (!done?.overwrote) throw new StudioError(404, "上書きした記録がありません");
  const id = done.overwrote.trash;
  if (id === null) throw new StudioError(409, "元の素材をごみ箱に残さずに上書きしたので、戻せません");
  const slash = done.to.indexOf("/");
  const kind = done.to.slice(0, slash);
  const rest = done.to.slice(slash + 1);
  if (!listTrash(c.ws).find((e) => e.id === id)?.items.some((i) => i.kind === kind && i.path === rest)) throw new StudioError(404, "ごみ箱に元の素材がありません（古いものから消えました）");
  if (existsSync(join(projectAssets(c), ...done.to.split("/")))) trashAssets(c.ws, [{ kind, path: rest }]);
  restoreTrash(c.ws, id);
  delete record[path];
  writeAdopted(c.workcopy.path, record);
  return { restored: done.to };
}

const ITEMS_MAX = 500;
const PATH_MAX = 512;

/** 素材反映リクエストのボディを検証・正規化する（不正な形式は 400）。 */
export function parseAssetAdopt(raw: unknown): AssetAdoptRequest {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!body || typeof body.id !== "string" || !/^[\w-]{1,64}$/.test(body.id)) throw new StudioError(400, "id を送ってください");
  if (!Array.isArray(body.items) || body.items.length > ITEMS_MAX) throw new StudioError(400, "items を { path, dest, conflict } の並びで送ってください");
  const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= PATH_MAX && !v.includes("\0");
  const items: AssetAdoptRequest["items"] = body.items.map((i: unknown) => {
    const x = i && typeof i === "object" ? (i as Record<string, unknown>) : null;
    if (!x || !text(x.path) || (x.dest !== undefined && !text(x.dest)) || (x.conflict !== undefined && x.conflict !== "rename" && x.conflict !== "overwrite" && x.conflict !== "replace-original")) {
      throw new StudioError(400, "items を { path, dest, conflict } の並びで送ってください");
    }
    return { path: x.path, ...(x.dest !== undefined ? { dest: x.dest as string } : {}), ...(x.conflict !== undefined ? { conflict: x.conflict as "rename" | "overwrite" | "replace-original" } : {}) };
  });
  if ((body.scenario !== undefined && typeof body.scenario !== "boolean") || (body.keepOriginals !== undefined && typeof body.keepOriginals !== "boolean")) throw new StudioError(400, "scenario と keepOriginals は true か false で送ってください");
  return { id: body.id, items, ...(typeof body.stamp === "string" ? { stamp: body.stamp } : {}), ...(body.scenario !== undefined ? { scenario: body.scenario } : {}), ...(body.keepOriginals !== undefined ? { keepOriginals: body.keepOriginals } : {}) };
}

/** タスク ID から作業コピーとプロジェクトの素材操作コンテキストを構築する（AI 無効・タスク未存在・作業コピーなしはエラー）。 */
export function assetContext(agents: AgentsApi, ws: StudioWorkspace, data: DataStore, id: unknown): AssetContext {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) throw new StudioError(400, "id を送ってください");
  const manager = agents.manager();
  const task = manager.get(id);
  if (!task) throw new StudioError(404, "その仕事はありません");
  const workcopy = manager.workcopyForTask(id);
  if (!workcopy) throw new StudioError(404, "作業コピーがありません");
  const assets = relativeSlash(ws.project.root, ws.project.paths.assets);
  return {
    ws, data, workcopy, root: ws.project.root, assets, scenario: agents.scenario, busy: ["preparing", "running", "waiting", "checking"].includes(task.status),
    matchesReview(path, bytes) {
      try {
        manager.checkAssetBytes(id, path, bytes);
        return true;
      } catch {
        // 照合できない素材は保存せず、呼び出し側で確認し直すよう伝える。
        return false;
      }
    },
  };
}

/** タスク ID から反映済み素材に対応するシナリオ参照リライタを取得する（作業コピーなし・別名反映なしの場合は undefined。確認カードの「反映」で使用）。 */
export function adoptedRewriteOf(agents: AgentsApi, ws: StudioWorkspace, _data: DataStore, id: unknown): AdoptRewrite | undefined {
  if (!agents.enabled || typeof id !== "string") return undefined;
  const path = agents.manager().workcopyPath(id);
  const workcopy = path ? openWorkcopy(path) : null;
  if (!workcopy) return undefined;
  return adoptedAssetRewrite({ ws, workcopy, scenario: agents.scenario });
}

/**
 * 差分表示用のテキストペア（agents.pair）の提案側（theirs）にも、反映時と同じ素材パス書き換えを適用する。
 * 素材を別名・別フォルダで反映した後にシナリオをハンク単位で部分反映する場合、実際の取り込み処理はパス書き換え後のテキストでハンク番号を数えるため、
 * 差分表示も書き換え後に揃えないと既に取り込んだハンクが再度差分として現れ、ハンク番号がずれてしまう。書き換えがない場合はそのまま返す。
 */
export function rewrittenPair<T extends { base: string | null; theirs: string | null }>(pair: T, path: string, rewrite: AdoptRewrite | undefined): T {
  return rewrite && pair.theirs !== null ? { ...pair, theirs: rewrite(path, pair.theirs, pair.base) } : pair;
}

function relativeSlash(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}
