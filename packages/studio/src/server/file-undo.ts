import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { removeStoreEntry, requireStoreDir, storeDir } from "./store-dir.ts";
import { writeAtomic } from "./versions.ts";

/**
 * ファイルの移動・書き換えを伴う操作（テーマ適用、素材の追加・改名・ゴミ箱移動、キャスト改名など）を
 * Studio の ⌘Z・⇧⌘Z で Undo / Redo するための操作ジャーナル（1 操作 = 1 エントリ、開発サーバー起動中のみメモリ保持）。
 *
 * クライアントは操作レスポンスに含まれる `undo`（ジャーナル ID）を記録し、Undo 実行前に現在のディスク状態が操作直後のままかを確認したうえで（`state === "applied"`）、
 * `POST /undo/apply` でロールバックする。設定（`liminalia.json`）・`cast.json`・シナリオだけでなく、実体の素材ファイルも元のパスと内容へ復元する
 * （以前はテーマ適用の Undo で `liminalia.json` のみが戻り、ゴミ箱へ退避された旧テーマ素材が戻らない問題があった）。
 *
 * 1 つのジャーナルエントリは複数の変更ステップ（`Step`）で構成され、Undo 時は逆順、Redo 時は順方向に適用する。
 * Undo 可能かは同一対象（`key`）に対する最終ステップが `isAfter()` を満たすか、Redo 可能かは最初のステップが `isBefore()` を満たすかで判定する。
 *
 * 削除・上書きされた元ファイルはサーバープロセス専用の退避ディレクトリ（`.liminalia/undo/<サーバーID>/`）へ移動しておき、Undo 時にそこから戻す。
 * 退避ディレクトリはサーバー再起動後には不要になるため次回起動時に掃除する。
 * `.liminalia` や `.liminalia/undo` がシンボリックリンクの場合は掃除も退避も行わず、ファイル移動操作自体を拒否する（./store-dir.ts）。
 */

export interface Step {
  /** ロールバック失敗時にユーザー向けのエラー表示へ使う対象名。 */
  name: string;
  /** 同一リソースへの複数ステップをグループ化する識別キー（ファイルの絶対パスなど）。 */
  key: string;
  undo(): void;
  redo(): void;
  /** 現在のディスク状態がこのステップ適用直後の状態と一致するか判定する。 */
  isAfter(): boolean;
  /** 現在のディスク状態がこのステップ適用前の状態と一致するか判定する。 */
  isBefore(): boolean;
}

/** ジャーナルエントリの現在状態。`applied` は操作直後のまま、`undone` は Undo 済み、`changed` は外部変更等で不整合、`gone` は履歴上限超過または未存在。 */
export type JournalState = "applied" | "undone" | "changed" | "gone";

/** メモリ上に保持するジャーナルエントリの最大件数（超過時は古いものから破棄）。 */
const KEEP = 200;
/** Undo 退避ファイルのルートディレクトリ（プロジェクト相対パス）。 */
export const UNDO_DIR = join(".liminalia", "undo");

export class Journals {
  private readonly items = new Map<string, { steps: Step[]; applied: boolean; after?: () => void }>();
  private seq = 0;
  private stashSeq = 0;
  /** 現サーバープロセス専用の退避ディレクトリ（`.liminalia/undo/<id>`）。 */
  readonly stashDir: string;
  private readonly stashName: string;

  constructor(private readonly root: string) {
    const pid = typeof process !== "undefined" && typeof process.pid === "number" ? process.pid : 0;
    this.stashName = `${Date.now().toString(36)}-${pid}`;
    this.stashDir = join(root, UNDO_DIR, this.stashName);
    // 退避ディレクトリがシンボリックリンク（プロジェクト外や素材フォルダを指すもの）ならリンク先を誤削除しないよう掃除をスキップする
    const dir = storeDir(root, UNDO_DIR);
    if (dir !== null) sweepStashes(dir);
  }

  /** 退避ディレクトリが安全に利用可能か検証する（`.liminalia/undo` 等がシンボリックリンクなら例外を投げる）。ファイル操作の前に必ず呼ぶ。 */
  checkStash(): void {
    requireStoreDir(this.root, UNDO_DIR, this.stashName);
  }

  /** 変更ステップ列を 1 つの Undo エントリとして登録し ID を返す（ステップが空なら null）。`after` は Undo/Redo 完了後に呼ばれるコールバック（素材キャッシュ破棄など）。 */
  add(steps: readonly Step[], after?: () => void): string | null {
    if (steps.length === 0) return null;
    const id = `u${++this.seq}`;
    this.items.set(id, { steps: [...steps], applied: true, ...(after ? { after } : {}) });
    while (this.items.size > KEEP) this.items.delete(this.items.keys().next().value!);
    return id;
  }

  state(id: string): JournalState {
    const item = this.items.get(id);
    if (!item) return "gone";
    // 別経路で手動復元された場合（素材画面からゴミ箱を復元した場合など）も undone 状態として認識できるようにする
    const after = lastOfEach(item.steps).every((s) => s.isAfter());
    const before = firstOfEach(item.steps).every((s) => s.isBefore());
    if (after && before) return item.applied ? "applied" : "undone";
    return after ? "applied" : before ? "undone" : "changed";
  }

  /** 指定エントリを `to` の状態へ遷移させる（`"undone"` で Undo、`"applied"` で Redo）。既に `to` の状態なら何もしない。適用不可なら現在の state を返す。 */
  apply(id: string, to: "undone" | "applied"): { ok: true } | { ok: false; state: JournalState } {
    const item = this.items.get(id);
    const now = this.state(id);
    if (now === to) return { ok: true };
    if (!item || now === "changed" || now === "gone") return { ok: false, state: now };
    const steps = to === "undone" ? [...item.steps].reverse() : item.steps;
    const done: Step[] = [];
    try {
      for (const s of steps) {
        if (to === "undone") s.undo();
        else s.redo();
        done.push(s);
      }
    } catch (e) {
      // 適用途中で書き込みエラーが発生した場合は、既に実行したステップを逆順にロールバックして整合性を保つ
      for (const s of done.reverse()) {
        try {
          if (to === "undone") s.redo();
          else s.undo();
        } catch (back) {
          console.error(`Studio: 元に戻す途中で書き戻せませんでした: ${s.name}`, back);
        }
      }
      item.after?.();
      throw e;
    }
    item.applied = to === "applied";
    item.after?.();
    return { ok: true };
  }

  /** 削除・上書きされるファイルを退避するための新しい一時ファイルパスを払い出す。 */
  stashPath(): string {
    this.checkStash();
    return join(this.stashDir, String(++this.stashSeq));
  }
}

function lastOfEach(steps: readonly Step[]): Step[] {
  const by = new Map<string, Step>();
  for (const s of steps) by.set(s.key, s);
  return [...by.values()];
}

function firstOfEach(steps: readonly Step[]): Step[] {
  const by = new Map<string, Step>();
  for (const s of steps) if (!by.has(s.key)) by.set(s.key, s);
  return [...by.values()];
}

/**
 * 終了済み旧サーバープロセスの退避ディレクトリを削除する（並行稼働中の他サーバープロセスのものは残す）。`dir` は非シンボリックリンク検証済みのパス。
 * 内部にシンボリックリンクが含まれていた場合はリンク自体のみを削除しリンク先は辿らない。
 */
function sweepStashes(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const pid = Number(/-(\d+)$/.exec(name)?.[1] ?? Number.NaN);
    if (Number.isInteger(pid) && pid > 0 && running(pid)) continue;
    try {
      removeStoreEntry(join(dir, name));
    } catch (e) {
      // 掃除に失敗してもサーバー起動自体は継続する（次回起動時に再試行される）
      console.warn(`Studio: 前の元に戻すの控えを消せませんでした: ${name}`, e);
    }
  }
}

function running(pid: number): boolean {
  if (typeof process === "undefined" || typeof process.kill !== "function") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // プロセスが存在しない（または確認不能な）場合は停止済みとみなして削除を許可する
    return false;
  }
}

// ---- 個別ファイル操作ステップのビルダー ----

const readText = (path: string): string | null => (existsSync(path) ? readFileSync(path, "utf8") : null);

/**
 * テキストファイルを `before` から `after` へ変更した記録ステップを生成する（未存在は null）。
 * `write` を省略すると直接ファイルへ書き込む（シナリオ・設定・cast.json では履歴保存や通知を伴う専用ライターを渡す）。
 */
export function textStep(name: string, path: string, before: string | null, after: string | null, write: (text: string | null) => void = writeOrRemove(path)): Step {
  return {
    name,
    key: path,
    undo: () => write(before),
    redo: () => write(after),
    isAfter: () => readText(path) === after,
    isBefore: () => readText(path) === before,
  };
}

/** 文字列を直接ファイルへ書き込む（null の場合はファイルを削除する）ライター関数を返す。 */
export function writeOrRemove(path: string): (text: string | null) => void {
  return (text) => {
    if (text === null) rmSync(path, { force: true });
    else writeAtomic(path, text);
  };
}

/**
 * ファイルまたはディレクトリを `from` から `to` へ移動し、対応する Undo ステップを返す。
 * `top` は Undo 後に空ディレクトリを遡って削除する上限パス（素材カテゴリフォルダなど。移動時に新規作成したディレクトリのみ削除）。`move` は移動実装（別ボリューム間対応など）。
 */
export function moveFile(name: string, from: string, to: string, top: string | null, move: (a: string, b: string) => void = renameSync): Step {
  const made = mkdirSync(dirname(to), { recursive: true }) ?? null;
  move(from, to);
  return moveStep(name, from, to, top !== null ? made : null, move);
}

/** 既に実行済みの `from` → `to` 移動に対する Undo ステップを生成する。`made` は移動時に新規作成された最上位ディレクトリ（Undo 後に空なら削除）。 */
export function moveStep(name: string, from: string, to: string, made: string | null, move: (a: string, b: string) => void = renameSync): Step {
  return {
    name,
    key: `move:${from}\n${to}`,
    undo: () => {
      mkdirSync(dirname(from), { recursive: true });
      move(to, from);
      if (made) removeEmptyUpTo(dirname(to), made);
    },
    // Redo 時は移動元の親ディレクトリは元々存在していたため削除せずそのまま残す
    redo: () => {
      mkdirSync(dirname(to), { recursive: true });
      move(from, to);
    },
    isAfter: () => existsSync(to) && !existsSync(from),
    isBefore: () => existsSync(from) && !existsSync(to),
  };
}

/**
 * ファイルを新規配置または上書き保存し（素材追加・テーマ素材コピーなど）、その Undo ステップ配列を返す。
 * 既存の同名ファイルがある場合は先に退避ディレクトリへ移動してから書き込み、Undo 時は新規ファイルを退避して旧ファイルを戻す。内容が既存と同一なら何もしない。
 * `top` は Undo 後に空ディレクトリを削除する上限パス。
 */
export function putFile(journals: Journals, name: string, path: string, data: string | Uint8Array, top: string | null): Step[] {
  const before = existsSync(path) ? readFileSync(path) : null;
  if (before !== null && Buffer.from(data).equals(before)) return [];
  // 書き込み後に退避不能になるとロールバック不能な変更が残るため、書き込み前に退避ディレクトリを検証する
  journals.checkStash();
  const steps: Step[] = [];
  const old = before === null ? null : journals.stashPath();
  if (old) {
    mkdirSync(dirname(old), { recursive: true });
    renameSync(path, old);
    steps.push({
      name,
      key: `old:${path}`,
      // Undo 時は（逆順実行で先に新規ファイルが退避された後の）元のパスへ旧ファイルを戻す
      undo: () => renameSync(old, path),
      redo: () => {
        mkdirSync(dirname(old), { recursive: true });
        renameSync(path, old);
      },
      isAfter: () => existsSync(old),
      isBefore: () => !existsSync(old) && existsSync(path),
    });
  }
  const made = before === null && top !== null ? (mkdirSync(dirname(path), { recursive: true }) ?? null) : null;
  writeAtomic(path, typeof data === "string" ? data : Buffer.from(data));
  const stash = journals.stashPath();
  steps.push({
    name,
    key: path,
    undo: () => {
      mkdirSync(dirname(stash), { recursive: true });
      renameSync(path, stash);
      if (made) removeEmptyUpTo(dirname(path), made);
    },
    redo: () => {
      mkdirSync(dirname(path), { recursive: true });
      renameSync(stash, path);
    },
    isAfter: () => existsSync(path) && !existsSync(stash),
    // 上書きケースでは Undo 済み状態のとき退避ファイルが存在し、かつ元のパスに旧ファイルが戻っている
    isBefore: () => existsSync(stash) && (old !== null || !existsSync(path)),
  });
  return steps;
}

/** 空ディレクトリであれば削除して Undo ステップを返す（空でなければ削除せず null）。Undo で再作成し、Redo で空なら再削除する。 */
export function removeEmptyDir(name: string, dir: string): Step | null {
  if (!existsSync(dir) || !statSync(dir).isDirectory() || readdirSync(dir).length > 0) return null;
  rmdirSync(dir);
  return {
    name,
    key: `dir:${dir}`,
    undo: () => void mkdirSync(dir, { recursive: true }),
    redo: () => {
      if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
    },
    isAfter: () => !existsSync(dir),
    isBefore: () => existsSync(dir) && statSync(dir).isDirectory(),
  };
}

/** `dir` から `made` まで遡りながら空になったディレクトリを順次削除する。 */
function removeEmptyUpTo(dir: string, made: string): void {
  for (let d = dir; d.length >= made.length && relative(made, d).split(sep)[0] !== ".."; d = dirname(d)) {
    try {
      if (!existsSync(d) || readdirSync(d).length > 0) return;
      rmdirSync(d);
    } catch {
      // 削除できないディレクトリ（後から別ファイルが置かれた場合など）に到達したら打ち切る
      return;
    }
    if (d === made) return;
  }
}
