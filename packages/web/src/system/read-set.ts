/**
 * 既読ページ集合の管理クラス。全セーブスロット共通のデータとして Storage の "read" キーに永続化する。
 *
 * 各ページはシナリオファイル名とページキー（@liminalia/lang の pageKeys。話者・原文テキスト・直前ページから算出）で識別する。
 * 行番号だけで記録すると、シナリオ編集で行番号がずれた際に既読位置がずれ、追記された未読行まで既読スキップされる問題が起きるため。
 *
 * 旧バージョンで { ファイル名: [行番号, ...] } 形式で保存されていたデータはファイルごとの未移行リスト（legacy）として保持し、
 * 対象シナリオを読み込んだタイミング（adopt）で現行のページキーへ変換する（変換完了までは行番号照合も併用する）。
 */
export interface ReadSetJson {
  version: 2;
  /** シナリオファイル名 → 既読ページキー配列のマップ。 */
  pages: Record<string, string[]>;
  /** 旧バージョンで行番号として保存され、まだページキーへ移行していない既読行マップ（ファイル名 → 行番号配列）。 */
  lines?: Record<string, number[]>;
}

/** 既読判定対象のページ参照。key が未指定の場合は行番号（legacy）のみで照合する。 */
export interface PageRef {
  file: string;
  line: number;
  key?: string | undefined;
}

export class ReadSet {
  private readonly files = new Map<string, Set<string>>();
  /** ページキーへ未移行の旧形式（行番号ベース）の既読マップ。 */
  private readonly legacy = new Map<string, Set<number>>();
  /** 旧形式から移行した行。保存時にディスクの古い行番号を読み戻さないために使う。 */
  private readonly adopted = new Map<string, Set<number>>();
  /** 前回の永続化以降に未保存の変更があるかどうか。 */
  dirty = false;

  /** 保存済み JSON（現行の v2 形式または旧バージョンの { ファイル名: [行番号, ...] } 形式）からインスタンスを復元する。不正な要素は無視する。 */
  static from(json: unknown): ReadSet {
    const set = new ReadSet();
    if (!json || typeof json !== "object" || Array.isArray(json)) return set;
    const o = json as Record<string, unknown>;
    if (o.version === 2) {
      for (const [file, keys] of entries(o.pages)) for (const k of keys) if (typeof k === "string" && k !== "") set.keysOf(file).add(k);
      for (const [file, lines] of entries(o.lines)) set.addLines(file, lines);
    } else {
      for (const [file, lines] of entries(o)) set.addLines(file, lines);
    }
    return set;
  }

  has(page: PageRef): boolean {
    if (page.key && this.files.get(page.file)?.has(page.key)) return true;
    return this.legacy.get(page.file)?.has(page.line) ?? false;
  }

  /** 指定ページを既読として追加する。新規に既読となった場合は true を返す（ページキーを持たない参照は記録しない）。 */
  add(page: PageRef): boolean {
    if (!page.key) return false;
    const s = this.keysOf(page.file);
    if (s.has(page.key)) return false;
    s.add(page.key);
    this.dirty = true;
    return true;
  }

  /** インポートされた既読配列（文字列はページキー、数値は旧形式の行番号）をマージする。 */
  merge(file: string, values: readonly unknown[]): void {
    for (const v of values) {
      if (typeof v === "string" && v !== "") {
        if (!this.keysOf(file).has(v)) this.dirty = true;
        this.keysOf(file).add(v);
      } else if (typeof v === "number" && Number.isInteger(v) && !this.legacy.get(file)?.has(v)) {
        this.addLines(file, [v]);
        this.dirty = true;
      }
    }
  }

  /** 別の ReadSet の既読をすべて和集合で足す（複数端末・複数タブ同期のマージ保護用）。新しく増えたら true。 */
  union(other: ReadSet, fromStorage = false): boolean {
    let added = false;
    for (const [file, keys] of other.files) {
      const dest = this.keysOf(file);
      for (const k of keys) {
        if (!dest.has(k)) {
          dest.add(k);
          added = true;
        }
      }
    }
    for (const [file, lines] of other.legacy) {
      const before = this.legacy.get(file)?.size ?? 0;
      this.addLines(file, lines, fromStorage ? this.adopted.get(file) : undefined);
      if ((this.legacy.get(file)?.size ?? 0) > before) added = true;
    }
    if (added) this.dirty = true;
    return added;
  }

  /** other に記録されている既読をすべて含んでいるか。 */
  containsAll(other: ReadSet): boolean {
    for (const [file, keys] of other.files) {
      const own = this.files.get(file);
      for (const k of keys) if (!own?.has(k)) return false;
    }
    for (const [file, lines] of other.legacy) {
      const own = this.legacy.get(file);
      for (const l of lines) if (!own?.has(l)) return false;
    }
    return true;
  }

  /** 指定ファイルにページキーへ未移行の旧既読行データが残っているか判定する。 */
  hasLegacy(file: string): boolean {
    return this.legacy.has(file);
  }

  /** 未移行の旧既読行データを持つファイル名の一覧。 */
  get legacyFiles(): string[] {
    return [...this.legacy.keys()];
  }

  /**
   * 指定ファイルの旧既読行データを現行シナリオのページキーへ移行する（keys は行番号 → ページキーのマップ、@liminalia/lang の pageKeys）。
   * 現行シナリオで該当行が本文ページでなくなっている場合は破棄する。
   */
  adopt(file: string, keys: ReadonlyMap<number, string>): void {
    const lines = this.legacy.get(file);
    if (!lines) return;
    this.legacy.delete(file);
    const done = this.adopted.get(file);
    if (done) for (const line of lines) done.add(line);
    else this.adopted.set(file, lines);
    const s = this.keysOf(file);
    for (const line of lines) {
      const key = keys.get(line);
      if (key) s.add(key);
    }
    this.dirty = true;
  }

  get size(): number {
    let n = 0;
    for (const s of this.files.values()) n += s.size;
    for (const s of this.legacy.values()) n += s.size;
    return n;
  }

  toJSON(): ReadSetJson {
    const pages: Record<string, string[]> = {};
    // 新規ページ通過のたびに書き出すためソートは行わず挿入順のまま出力する（毎回全体をソートすると既読数に比例して負荷が増えるため）
    for (const [file, s] of this.files) if (s.size > 0) pages[file] = [...s];
    const out: ReadSetJson = { version: 2, pages };
    if (this.legacy.size > 0) out.lines = Object.fromEntries([...this.legacy].map(([file, s]) => [file, [...s].sort((a, b) => a - b)]));
    return out;
  }

  private keysOf(file: string): Set<string> {
    let s = this.files.get(file);
    if (!s) this.files.set(file, (s = new Set()));
    return s;
  }

  private addLines(file: string, lines: Iterable<unknown>, skip?: ReadonlySet<number>): void {
    const s = this.legacy.get(file) ?? new Set<number>();
    for (const l of lines) if (typeof l === "number" && Number.isInteger(l) && !skip?.has(l)) s.add(l);
    if (s.size > 0) this.legacy.set(file, s);
  }
}

/** オブジェクトから値が配列である [キー, 配列] エントリのみを抽出する。 */
function entries(value: unknown): [string, unknown[]][] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).filter((e): e is [string, unknown[]] => Array.isArray(e[1]));
}
