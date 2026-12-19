import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AdoptState } from "@liminalia/agents";
import { storeDir } from "./store-dir.ts";
import { writeAtomic } from "./versions.ts";
import { StudioError } from "./workspace.ts";

/**
 * AI 提案反映の「元に戻す（Undo）」用スナップショット管理（docs/design/ai-mode.md 第 9 章）。
 * 反映時に書き換えた各ファイルの反映直前・直後の内容、反映した素材、反映直前のタスク記録状態を `.liminalia/adopt-undo/` に保存する（ローカル専用、ゲーム本体には含めない）。
 *
 * - 保存先: `.liminalia/adopt-undo/<タスクID>.<UndoID>.json`（1 回の反映につき 1 ファイル）
 * - 元に戻せるのは当該タスクの最新スナップショットのみ（LIFO 順）。ロールバック実行後はそのスナップショットを削除する
 * - 反映後にユーザーが対象ファイルを編集していた場合（現在の内容が反映直後の内容と異なる場合）は無断上書きせず 409 で全体を拒否する。
 *   1 ファイルでも不一致があればどのファイルも巻き戻さない（シナリオ単位の履歴からは個別に復元可能）
 * - クリーンアップ: 追加依頼・再チェック・案の破棄・履歴削除が行われたら当該タスクのスナップショットを全削除する（案の内容が変わり整合しなくなるため）。
 *   全体で最大 ADOPT_UNDO_KEEP 件・ADOPT_UNDO_DAYS 日まで保持し、新規保存時および開発サーバーの初回アクセス時に古いものを削除する
 * エラーメッセージは src/server 直下の規約に従い日本語で記述する（英訳テーブルは errors-en.ts）。
 */

/** スナップショット保存ディレクトリ（プロジェクトルートからの相対パス）。 */
export const ADOPT_UNDO_DIR = join(".liminalia", "adopt-undo");
/** スナップショットの最大保持件数と保持日数。 */
export const ADOPT_UNDO_KEEP = 20;
export const ADOPT_UNDO_DAYS = 7;
/** 1 スナップショットあたりの最大保存文字数（これを超える大規模な反映ではスナップショットを保存せず、「元に戻す」を表示しない）。 */
export const ADOPT_UNDO_MAX_CHARS = 8_000_000;

/** 反映で書き換えたファイル（プロジェクト相対パス）の反映直前・直後の内容（未存在時は null）。 */
export interface AdoptUndoFile {
  path: string;
  before: string | null;
  after: string | null;
}

/** 反映した素材の情報。from は作業コピー内のパス、to は反映先パス（いずれも素材ディレクトリ相対）。size と stamp は反映直後のバイト数と更新時刻。 */
export interface AdoptUndoAsset {
  from: string;
  to: string;
  /** 同名素材を上書きしたか（元素材はゴミ箱へ移動される。ゴミ箱から消えている場合はロールバック不可）。 */
  overwrote: boolean;
  size: number;
  stamp: number;
}

/** 反映 1 回分の Undo スナップショット。 */
export interface AdoptUndoEntry {
  id: string;
  /** 対象タスク（TaskRecord）の ID。 */
  task: string;
  /** 反映実行時刻（ISO 8601）。 */
  at: string;
  files: AdoptUndoFile[];
  assets: AdoptUndoAsset[];
  /** 反映直前のタスク状態（素材のみの反映でタスク状態を変えない場合は null）。 */
  before: AdoptState | null;
  /** 反映直後のタスク状態と反映結果（以降にタスクが進行していないか検証する用。before が null なら null）。 */
  after: { status: string; adopted: string } | null;
}

const ID = /^[\w-]{1,64}$/;

/**
 * プロジェクト内を指す安全な相対パスか検証する（/ 区切り・親ディレクトリ遡りなし・絶対パス不可）。
 * `.liminalia` を含む配布プロジェクトに外部由来のスナップショットファイルが混入していても、プロジェクト外への書き込み・削除が起きないよう読み取り時に除外する。
 */
export const insideProject = (p: unknown): p is string => typeof p === "string" && p !== "" && p.length <= 1024 && !p.includes("\0") && !/^[\\/]|^[A-Za-z]:|\\/.test(p) && p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");

const isFile = (v: unknown): v is AdoptUndoFile => {
  const f = v as Partial<AdoptUndoFile> | null;
  return !!f && typeof f === "object" && insideProject(f.path) && (f.before === null || typeof f.before === "string") && (f.after === null || typeof f.after === "string");
};
const isAsset = (v: unknown): v is AdoptUndoAsset => {
  const a = v as Partial<AdoptUndoAsset> | null;
  return !!a && typeof a === "object" && insideProject(a.from) && insideProject(a.to) && typeof a.overwrote === "boolean" && typeof a.size === "number" && typeof a.stamp === "number";
};

/** Undo スナップショットの読み書きと古いエントリのクリーンアップを行うストア。 */
export class AdoptUndoStore {
  private swept = false;

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** 保存ディレクトリの絶対パス。`.liminalia` や保存先がシンボリックリンクの場合は null を返す（リンク先の列挙・削除・書き込みを防ぐ。./store-dir.ts 参照）。 */
  private get dir(): string | null {
    return storeDir(this.root, ADOPT_UNDO_DIR);
  }

  private fileOf(task: string, id: string): string | null {
    const dir = this.dir;
    return dir === null ? null : join(dir, `${task}.${id}.json`);
  }

  /** 保存ディレクトリ内のスナップショットファイル一覧（タスク ID・Undo ID・パス）を返す。シンボリックリンクは除外する。 */
  private names(): { task: string; id: string; file: string }[] {
    const dir = this.dir;
    if (dir === null || !existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const m = e.isFile() ? /^([\w-]{1,64})\.([\w-]{1,64})\.json$/.exec(e.name) : null;
      return m ? [{ task: m[1]!, id: m[2]!, file: join(dir, e.name) }] : [];
    });
  }

  private read(file: string): AdoptUndoEntry | null {
    try {
      const v = JSON.parse(readFileSync(file, "utf8")) as Partial<AdoptUndoEntry> | null;
      // スキーマ不一致またはプロジェクト外を指すパスを含むスナップショットは無視する（sweep 時に削除される）
      if (!v || typeof v.id !== "string" || !ID.test(v.id) || typeof v.task !== "string" || !ID.test(v.task) || typeof v.at !== "string" || !Array.isArray(v.files) || !v.files.every(isFile) || !Array.isArray(v.assets) || !v.assets.every(isAsset)) return null;
      return { id: v.id, task: v.task, at: v.at, files: v.files, assets: v.assets, before: v.before ?? null, after: v.after ?? null };
    } catch {
      // 破損・読み取り不能なスナップショットは存在しないものとして扱う（sweep 時に削除される）
      return null;
    }
  }

  /** 指定タスクのスナップショット一覧を新しい順で返す。 */
  list(task: string): AdoptUndoEntry[] {
    if (!ID.test(task)) return [];
    this.sweep();
    return this.names()
      .filter((n) => n.task === task)
      .flatMap((n) => this.read(n.file) ?? [])
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }

  /** スナップショットを保存する。変更対象がない場合やサイズ上限を超える場合は保存せず null を返す。 */
  save(entry: Omit<AdoptUndoEntry, "id" | "at">): string | null {
    if (!ID.test(entry.task) || (entry.files.length === 0 && entry.assets.length === 0)) return null;
    const size = entry.files.reduce((n, f) => n + (f.before?.length ?? 0) + (f.after?.length ?? 0), 0);
    if (size > ADOPT_UNDO_MAX_CHARS) return null;
    const at = new Date(this.now());
    // 同一ミリ秒内の連続反映でも新旧順序が確定するよう、直前のスナップショットより後のタイムスタンプを保証する
    const last = this.list(entry.task)[0];
    const stamp = last && last.at >= at.toISOString() ? new Date(Date.parse(last.at) + 1) : at;
    const id = `${stamp.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const dir = this.dir;
    const file = this.fileOf(entry.task, id);
    if (dir === null || file === null) return null;
    mkdirSync(dir, { recursive: true });
    writeAtomic(file, JSON.stringify({ ...entry, id, at: stamp.toISOString() }));
    this.sweep(true);
    return id;
  }

  /** 指定スナップショットを 1 件削除する。 */
  remove(task: string, id: string): void {
    const file = ID.test(task) && ID.test(id) ? this.fileOf(task, id) : null;
    if (file !== null) rmSync(file, { force: true });
  }

  /** 指定タスクのスナップショットをすべて削除する（追加依頼・再チェック・破棄・履歴削除時）。 */
  forget(task: string): void {
    for (const n of this.names()) if (n.task === task) rmSync(n.file, { force: true });
  }

  /** 再チェック完了後に、開始時点の控えだけを削除する。失敗時や新しい反映の控えは残す。 */
  async recheck<T extends { status: string }>(task: string, run: () => Promise<T>): Promise<T> {
    const prior = this.names().filter((n) => n.task === task);
    const result = await run();
    if (result.status === "ready") for (const item of prior) this.remove(task, item.id);
    return result;
  }

  /** 件数・保持日数を超過したスナップショットおよび破損ファイルを削除する。force 未指定時はサーバー起動につき初回のみ実行する。 */
  sweep(force = false): void {
    if (this.swept && !force) return;
    this.swept = true;
    const limit = this.now() - ADOPT_UNDO_DAYS * 24 * 3600_000;
    const kept: { at: number; file: string }[] = [];
    for (const n of this.names()) {
      const e = this.read(n.file);
      const at = e ? Date.parse(e.at) : Number.NaN;
      if (!e || !Number.isFinite(at) || at < limit) rmSync(n.file, { force: true });
      else kept.push({ at, file: n.file });
    }
    kept.sort((a, b) => b.at - a.at);
    for (const old of kept.slice(ADOPT_UNDO_KEEP)) rmSync(old.file, { force: true });
  }
}

/** 素材ファイルの現在のサイズと更新時刻を取得する（存在しなければ null）。 */
export function assetStamp(file: string): { size: number; stamp: number } | null {
  try {
    const st = statSync(file);
    return st.isFile() ? { size: st.size, stamp: Math.floor(st.mtimeMs) } : null;
  } catch {
    // ファイルが存在しない場合
    return null;
  }
}

/** ロールバック実行時に使用するプロジェクトファイル操作インターフェース（開発サーバー側から注入）。 */
export interface AdoptUndoHost {
  /** ファイルの現在内容を読み取る（存在しなければ null）。 */
  read(path: string): string | null;
  /** ファイル内容を書き込む（シナリオは Studio の書き込み経路を通して変更履歴にも記録する）。 */
  write(path: string, text: string): void;
  /** 反映で新規追加されたファイルを削除する（シナリオはゴミ箱へ移動）。 */
  remove(path: string): void;
  /** 素材ディレクトリ相対パスから実ファイルパスを解決する。 */
  assetFile(path: string): string;
  /** 上書きされた元素材をゴミ箱から復元可能か判定する（from は作業コピー内のパス）。 */
  canRestoreAsset(from: string): boolean;
  /** 上書きされた素材を復元する（反映後の素材をゴミ箱へ移し、ゴミ箱から元素材を戻す）。 */
  restoreAsset(from: string): void;
  /** 反映で新規追加された素材をゴミ箱へ移し、反映済み記録から除外する。 */
  trashAsset(from: string, to: string): void;
}

/**
 * スナップショットを用いて反映をロールバックする。事前検証（1 件でも競合があれば何も変更せず 409）ののち、ファイル → 素材の順に巻き戻す。
 * タスク記録状態の復元は呼び出し側（TaskManager.restoreAdopt）で行う。巻き戻したファイルと素材のパス一覧を返す。
 */
export function applyAdoptUndo(entry: AdoptUndoEntry, host: AdoptUndoHost): { files: string[]; assets: string[] } {
  // 反映後にユーザー編集されたファイル（現在内容が反映直後と不一致）があれば、無断上書きせず全体を 409 で拒否する
  const edited = entry.files.filter((f) => host.read(f.path) !== f.after).map((f) => f.path);
  if (edited.length > 0) throw new StudioError(409, `反映のあとで編集されたファイルがあるので、元に戻せません: ${edited.join("、")}`);
  const changed = entry.assets.filter((a) => {
    const now = assetStamp(host.assetFile(a.to));
    return !now || now.size !== a.size || now.stamp !== a.stamp;
  });
  if (changed.length > 0) throw new StudioError(409, `反映のあとで変わった素材があるので、元に戻せません: ${changed.map((a) => a.to).join("、")}`);
  const lost = entry.assets.filter((a) => a.overwrote && !host.canRestoreAsset(a.from));
  if (lost.length > 0) throw new StudioError(409, `上書きする前の素材がごみ箱に無いので、元に戻せません: ${lost.map((a) => a.to).join("、")}`);
  // ファイルは書き込み時と逆順に戻す。途中で書き込みエラーが発生した場合は、既に巻き戻した分を反映直後の状態へ戻してからエラーを投げる
  const done: AdoptUndoFile[] = [];
  try {
    for (const f of [...entry.files].reverse()) {
      if (f.before === null) host.remove(f.path);
      else host.write(f.path, f.before);
      done.push(f);
    }
  } catch (e) {
    console.error(e);
    for (const f of done.reverse()) {
      try {
        if (f.after === null) host.remove(f.path);
        else host.write(f.path, f.after);
      } catch (back) {
        console.error(`Studio: 反映を元に戻す途中で書き戻せませんでした: ${f.path}`, back);
      }
    }
    throw new StudioError(409, "反映を元に戻せませんでした。.liminalia やシナリオのフォルダに書き込めるか確認してください");
  }
  for (const a of [...entry.assets].reverse()) {
    if (a.overwrote) host.restoreAsset(a.from);
    else host.trashAsset(a.from, a.to);
  }
  return { files: entry.files.map((f) => f.path), assets: entry.assets.map((a) => a.to) };
}
