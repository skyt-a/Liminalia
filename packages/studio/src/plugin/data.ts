import type { StudioContext } from "../plugin.ts";
import { PS } from "./strings.ts";

/**
 * プロジェクトの JSON データ（data/*.json）を単一ドキュメントとして編集するヘルパー（プラグイン画面用）。
 * - 変更後デバウンスして自動保存する（flush で即時書き込み。画面の flush フックから呼ぶ）
 * - 外部（別エディタ・AI・Git）で書き換えられていた場合は、読み取り時のベース内容を基に 3-way マージして再保存する
 *   （同一プロパティが双方で変更された場合はローカル変更を優先）。未保存の変更がない状態で外部変更された場合は自動で再読み込みする
 * - ⌘Z・⇧⌘Z（Ctrl+Z・Ctrl+Y）による Undo/Redo に対応（bindKeys で対象要素にバインドする）
 */
export interface DataDocumentOptions<T> {
  /** ファイルが存在しない場合やパース不能時の初期値。 */
  fallback: T;
  /** 変更から自動保存までのデバウンス時間（ミリ秒、デフォルト 800）。 */
  delay?: number;
  /** 保存時の JSON インデント幅（デフォルト 2）。 */
  indent?: number;
  /** Undo 履歴の最大保持件数（デフォルト 100）。 */
  history?: number;
}

/** 値の変更要因。local は update/set、remote は外部変更の再読み込み・マージ、undo/redo は履歴操作、load は初回読み込み。 */
export type DataChangeSource = "local" | "remote" | "undo" | "redo" | "load";

export interface DataDocument<T> {
  /** 現在の値（読み取り専用。変更には update または set を使用する）。 */
  readonly value: T;
  /** 初回読み込み完了時に解決する Promise。 */
  readonly ready: Promise<void>;
  /** 未保存の変更があるか。 */
  readonly dirty: boolean;
  /** 直近の保存エラーメッセージ（正常保存時は null）。 */
  readonly error: string | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** 値を更新する（fn はクローンされたドラフトを受け取り、直接変更するか新しい値を返す）。Undo 履歴に積み自動保存を予約する。 */
  update(fn: (draft: T) => T | void): void;
  set(value: T): void;
  undo(): boolean;
  redo(): boolean;
  /** 未保存の変更を即時書き込む。失敗時はエラー文字列で reject する（画面の flush からそのまま返せる）。 */
  flush(): Promise<void>;
  /** ファイルから強制再読み込みする（未保存のローカル変更は破棄される）。 */
  reload(): Promise<void>;
  /** 値の変更リスナーを登録する。戻り値の関数で解除する。 */
  onChange(listener: (value: T, source: DataChangeSource) => void): () => void;
  /** el 内にフォーカスがある間の ⌘Z・⇧⌘Z・⌘Y に Undo/Redo をバインドする（input/textarea 内のテキスト編集 Undo は妨げない）。戻り値の関数で解除する。 */
  bindKeys(el: HTMLElement): () => void;
  /** 変更監視と自動保存タイマーを停止する（未保存分は書き込まないため、必要に応じて先に flush を呼ぶこと）。 */
  dispose(): void;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * JSON 値の 3-way マージを行う。base は読み取り時の値、mine はローカル変更後の値、theirs は外部で書き込まれた値。
 * 片方のみ変更されたプロパティはその変更を採用し、双方で変更されたプレーンオブジェクトはキー単位で再帰マージ、それ以外の競合は mine を優先する。
 */
export function mergeJson(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (same(mine, base)) return clone(theirs);
  if (same(theirs, base) || same(mine, theirs)) return clone(mine);
  if (isObject(base) && isObject(mine) && isObject(theirs)) {
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const inMine = key in mine;
      const inTheirs = key in theirs;
      const inBase = key in base;
      if (inMine && inTheirs) out[key] = mergeJson(base[key], mine[key], theirs[key]);
      else if (inMine) {
        // 外部で削除されたキー: ローカルで変更していなければ削除を反映し、変更していればローカル値を残す
        if (!(inBase && same(mine[key], base[key]))) out[key] = clone(mine[key]);
      } else if (inTheirs) {
        // ローカルで削除されたキー: 外部で変更されていなければ削除を維持し、変更されていれば外部値を残す
        if (!(inBase && same(theirs[key], base[key]))) out[key] = clone(theirs[key]);
      }
    }
    return out;
  }
  return clone(mine);
}

export function dataDocument<T>(ctx: Pick<StudioContext, "readData" | "writeData" | "onDataChanged">, name: string, options: DataDocumentOptions<T>): DataDocument<T> {
  const delay = options.delay ?? 800;
  const indent = options.indent ?? 2;
  const limit = options.history ?? 100;
  let value = clone(options.fallback);
  /** 直近に読み書きしたベース値とそのハッシュ。 */
  let base: T = clone(options.fallback);
  let hash: string | null = null;
  let dirty = false;
  let error: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | null = null;
  let disposed = false;
  const past: T[] = [];
  const future: T[] = [];
  const listeners = new Set<(value: T, source: DataChangeSource) => void>();
  const emit = (source: DataChangeSource) => {
    for (const l of [...listeners]) {
      try {
        l(value, source);
      } catch (e) {
        console.warn(e);
      }
    }
  };
  const parse = (text: string): T => {
    try {
      return JSON.parse(text) as T;
    } catch {
      return clone(options.fallback);
    }
  };

  const load = async (source: DataChangeSource) => {
    const read = await ctx.readData(name);
    if (disposed) return;
    hash = read?.hash ?? null;
    base = read ? parse(read.text) : clone(options.fallback);
    value = clone(base);
    dirty = false;
    error = null;
    emit(source);
  };
  const ready = load("load");

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void save().catch(() => undefined), delay);
  };

  /** ファイルへ保存する。外部変更と競合した場合は 3-way マージして再書き込みする。 */
  const save = async (): Promise<void> => {
    clearTimeout(timer);
    if (saving) await saving.catch(() => undefined);
    if (!dirty || disposed) return;
    const job = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const mine = clone(value);
        const r = await ctx.writeData(name, `${JSON.stringify(mine, null, indent)}\n`, hash);
        if (r.ok) {
          hash = r.hash;
          base = mine;
          // 書き込み中にさらなるローカル変更が発生していなければ dirty を解除する
          dirty = !same(value, mine);
          error = null;
          if (dirty) schedule();
          return;
        }
        // 外部で書き換えられていた場合: 読み取り時のベース値を基に 3-way マージする
        const theirs = parse(r.current.text);
        const merged = mergeJson(base, value, theirs) as T;
        base = theirs;
        hash = r.current.hash;
        if (!same(merged, value)) {
          value = merged;
          emit("remote");
        }
      }
      error = PS.dataConflict(name);
      throw new Error(error);
    })();
    saving = job;
    try {
      await job;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      throw error;
    } finally {
      if (saving === job) saving = null;
    }
  };

  const change = (next: T, source: DataChangeSource) => {
    if (same(next, value)) return;
    value = next;
    dirty = true;
    emit(source);
    schedule();
  };

  const off = ctx.onDataChanged((changed) => {
    if (disposed || (changed !== name && changed !== `${name}.json` && `${changed}.json` !== name)) return;
    void (async () => {
      await ready;
      if (saving) await saving.catch(() => undefined);
      const read = await ctx.readData(name);
      if (!read || read.hash === hash || disposed) return;
      const theirs = parse(read.text);
      if (!dirty) {
        hash = read.hash;
        base = theirs;
        value = clone(theirs);
        emit("remote");
        return;
      }
      const merged = mergeJson(base, value, theirs) as T;
      base = theirs;
      hash = read.hash;
      value = merged;
      emit("remote");
      schedule();
    })();
  });

  return {
    get value() {
      return value;
    },
    ready,
    get dirty() {
      return dirty;
    },
    get error() {
      return error;
    },
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    update(fn) {
      const draft = clone(value);
      const next = fn(draft);
      const result = next === undefined ? draft : next;
      if (same(result, value)) return;
      past.push(clone(value));
      while (past.length > limit) past.shift();
      future.length = 0;
      change(result, "local");
    },
    set(next) {
      this.update(() => clone(next));
    },
    undo() {
      const prev = past.pop();
      if (prev === undefined) return false;
      future.push(clone(value));
      change(prev, "undo");
      return true;
    },
    redo() {
      const next = future.pop();
      if (next === undefined) return false;
      past.push(clone(value));
      change(next, "redo");
      return true;
    },
    flush: () => save(),
    async reload() {
      clearTimeout(timer);
      past.length = 0;
      future.length = 0;
      await load("remote");
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    bindKeys(el) {
      const onKey = (e: KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
        const target = e.target as HTMLElement | null;
        // テキスト入力欄内の Undo/Redo はブラウザ標準の動作に委ねる
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
        const key = e.key.toLowerCase();
        const done = key === "z" ? (e.shiftKey ? this.redo() : this.undo()) : key === "y" ? this.redo() : null;
        if (done === null) return;
        e.preventDefault();
        e.stopPropagation();
      };
      el.addEventListener("keydown", onKey);
      return () => el.removeEventListener("keydown", onKey);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      off();
      listeners.clear();
    },
  };
}
