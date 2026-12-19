import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { containedFile } from "@liminalia/project/contained-path";
import { hunks } from "@liminalia/editor/line-diff";
import { filePair, PICKABLE_FILE, readTaken, type AdoptRewrite, type AdoptWriter } from "./adopt.ts";
import { diffAssets, workcopyAssets } from "./assets.ts";
import { changedFiles, type Workcopy } from "./workcopy.ts";

/** 照合印は作業コピーの外にあるタスク記録にのみ保存し、スマホやイベントへ送らない。 */
export interface ProposalReview {
  source: string;
  shown: Record<string, string>;
  taken: string;
  assets: Record<string, string>;
  /** 完全に反映した三者マージの提案と書き込み結果の照合印。 */
  mergeResults?: Record<string, string>;
}

export function staleProposal(): never {
  throw Object.assign(new Error("案が変わりました。PC で再チェックし、差分を確認してから反映してください"), { status: 409 });
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function takenDigest(taken: ReadonlyMap<string, string>): string {
  return digest([...taken]);
}

/** 表示・反映の両方で、元の本文と素材名を反映した後の本文を結び付ける。 */
function render(path: string, base: string | null, raw: string | null, rewrite?: AdoptRewrite) {
  const text = raw !== null && rewrite ? rewrite(path, raw, base) : raw;
  const source = digest([path, base, raw]);
  return { text, source, shown: text === raw ? source : digest([source, text]) };
}

export function reviewPair(w: Workcopy, path: string, writer: AdoptWriter, review: ProposalReview | undefined, rewrite?: AdoptRewrite) {
  const taken = readTaken(w);
  const pair = filePair(w, path, writer, taken);
  if (review && !Object.hasOwn(review.shown, path)) {
    if (review.taken !== takenDigest(taken) || pair.base !== pair.theirs) staleProposal();
    return pair;
  }
  const file = render(path, pair.base, pair.theirs, rewrite);
  if (review && (review.taken !== takenDigest(taken) || review.shown[path] !== file.shown)) staleProposal();
  return { ...pair, theirs: file.text };
}

/** 一度だけ読み、差分・照合印・書き込み用の内容を同じ入力から作る。削除の null と空文字は別。 */
export function proposal(w: Workcopy, assets: string | undefined, rewrite?: AdoptRewrite) {
  const drafts = new Map<string, string>();
  const changes = changedFiles(w, assets, drafts);
  const source: string[] = [];
  const shown: Record<string, string> = Object.create(null);
  for (const { path, kind } of changes) {
    const file = render(path, w.base.get(path) ?? null, kind === "deleted" ? null : drafts.get(path)!, rewrite);
    source.push(file.source);
    shown[path] = file.shown;
    if (file.text !== null) drafts.set(path, file.text);
  }
  const taken = readTaken(w);
  return { changes, drafts, taken, source: digest(source.sort()), shown };
}

export function checkProposal(w: Workcopy, current: ReturnType<typeof proposal>, review: ProposalReview | undefined, paths?: readonly string[], picks?: Readonly<Record<string, readonly number[]>>) {
  if (!review || review.source !== current.source || review.taken !== takenDigest(current.taken)) staleProposal();
  for (const { path } of current.changes) if (review.shown?.[path] !== current.shown[path]) staleProposal();
  const selected = new Set(paths ?? Object.keys(current.shown));
  if (paths && (!paths.length || selected.size !== paths.length || paths.some((p) => !Object.hasOwn(current.shown, p)))) staleProposal();
  for (const [path, ids] of Object.entries(picks ?? {})) {
    if (!selected.has(path) || !PICKABLE_FILE.test(path)) staleProposal();
    const base = current.taken.get(path) ?? w.base.get(path);
    const draft = current.drafts.get(path);
    const n = base === undefined || draft === undefined ? 1 : hunks(base.split("\n"), draft.split("\n")).length;
    if (ids.some((id) => !Number.isInteger(id) || id < 0 || id >= n)) staleProposal();
  }
}

/** 変更素材だけを固定サイズのバッファで照合する。元の全素材をメモリに展開しない。 */
function assetDigest(path: string, buffer: Buffer, limit: number): string {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) staleProposal();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) staleProposal();
    const hash = createHash("sha256");
    for (let left = opened.size; left > 0;) {
      const n = readSync(fd, buffer, 0, Math.min(buffer.length, left), null);
      if (!n) staleProposal();
      hash.update(buffer.subarray(0, n));
      left -= n;
    }
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

export function reviewAssets(w: Workcopy, root: string, assets = "assets", limit = Number.MAX_SAFE_INTEGER, paths?: readonly string[]): Record<string, string> {
  // Studio がそもそも取り込めない巨大な素材は読み込まない。
  const selected = paths ?? diffAssets(w, root, assets).changes.filter((c) => c.size > 0 && c.size <= limit).map((c) => c.path);
  if (!selected.length) return {};
  const buffer = Buffer.allocUnsafe(64 * 1024);
  try {
    return Object.fromEntries(selected.map((path) => {
      const file = containedFile(w.path, join(workcopyAssets(assets), path));
      return [path, assetDigest(file, buffer, limit)];
    }));
  } catch {
    // 確認後の移動や削除は、保存先の絶対パスを含む I/O エラーでなく再確認として扱う。
    staleProposal();
  }
}

export function checkAsset(review: ProposalReview | undefined, path: string, bytes: Buffer) {
  if (review?.assets?.[path] !== createHash("sha256").update(bytes).digest("hex")) staleProposal();
}
