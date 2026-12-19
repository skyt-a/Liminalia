import { parseExpr, type DataDeclaration, type Expr } from "@liminalia/lang";
import { truthy, type CommandContext, type Value } from "@liminalia/runtime";
import { d, t, type CommandDefinition } from "@liminalia/plugin-host";

/**
 * 図鑑機能（記録・用語集・所持品解説など。データ定義は data/archive.json）。
 * - 各項目は条件式（if）が真になるか @archive-unlock で解放される。所持品連動項目（item）は対象アイテムの所持中に解放される。
 * - 本文はセクション（sections）に分割でき、セクション単位の条件式（if）または @archive-unlock id section=… で段階的に開示できる。
 * - 解放状態はプレイ中のゲーム変数（式からは直接書き換えられない @archive）と全セーブ共通のシステム変数（system.archive_unlocked）の双方に記録する。
 *   タイトルのおまけ画面から開く図鑑ではシステム変数側の解放状態を表示する。
 * - 新規解放された項目・セクションには図鑑で閲覧するまで未読バッジを付け、解放時にトースト通知を出す（notify: false で無効化可能）。
 * UI 描画は @liminalia/std/web の archive.ts が担当し、メニューやおまけ画面、@archive / @open-screen archive から開ける。
 */

export interface ArchiveSection {
  /** セクション ID（@archive-unlock id section=ID で指定する場合に使用。省略時は配列インデックス）。 */
  id?: string;
  title?: string;
  titleEn?: string;
  text: string;
  textEn?: string;
  /** 解放条件の式。省略時は locked が true でない限り親項目と同時に解放される。 */
  if?: string;
  /** true の場合、if 条件がなくても @archive-unlock で明示的に解放するまで非表示にする。 */
  locked?: boolean;
}

/** 相関図のエッジ定義（自項目から to 項目への関係線）。 */
export interface ArchiveLink {
  /** 接続先項目の ID。 */
  to: string;
  label?: string;
  labelEn?: string;
  /** 関係線の種別（positive: 良好、negative: 対立、neutral: 中立。既定値は neutral）。 */
  tone?: "positive" | "negative" | "neutral";
  /** 表示条件の式（省略時は両端の項目が解放されていれば表示する）。 */
  if?: string;
}

export interface ArchiveEntry {
  id: string;
  /** 所属カテゴリの ID（categories の id）。 */
  category: string;
  title: string;
  titleEn?: string;
  /** 読み仮名（読み順ソートのカテゴリおよび用語集の並びに使用）。 */
  reading?: string;
  /** 画像パス（images フォルダ基準）。 */
  image?: string;
  /** 一覧に表示する短い要約文。 */
  summary?: string;
  summaryEn?: string;
  /** 解放条件の式。 */
  if?: string;
  /** 連動する所持品 ID（liminalia.json の items）。所持している間は解放状態になる。 */
  item?: string;
  /** 用語集で紐付ける別名リスト。 */
  terms?: string[];
  sections?: ArchiveSection[];
  /** 関連項目の ID リスト。 */
  related?: string[];
  /** 年表表示用の日付見出し（「1923年9月」など）。 */
  date?: string;
  dateEn?: string;
  /** 年表での表示順（小さい値ほど上。省略時は定義順）。 */
  order?: number;
  /** 相関図・マップ上での配置座標（表示領域左上からの割合 0〜100）。 */
  x?: number;
  y?: number;
  /** 相関図でこの項目から出る関係線リスト。 */
  links?: ArchiveLink[];
}

/** カテゴリの表示形式（list: 一覧、timeline: 年表、relations: 相関図、map: マップ）。 */
export const ARCHIVE_TYPES = ["list", "timeline", "relations", "map"] as const;
export type ArchiveType = (typeof ARCHIVE_TYPES)[number];

export interface ArchiveCategory {
  id: string;
  label: string;
  labelEn?: string;
  /** 一覧表示時のソート順（order: 定義順、reading: 読み順）。 */
  sort?: "order" | "reading";
  /** 表示形式（既定値は list）。timeline は date / order で年表表示、relations は x / y と links で相関図表示、map は背景マップ上の x / y に配置する。 */
  type?: ArchiveType;
  /** マップ背景画像のパス（type が map の場合に使用。backgrounds フォルダ基準、未検出時は旧配置の images フォルダを参照。相関図の背景にも利用可能）。 */
  map?: string;
}

export interface ArchiveData {
  title?: string;
  titleEn?: string;
  /** 項目解放時に通知を表示するか（既定値は true）。 */
  notify?: boolean;
  categories: ArchiveCategory[];
  entries: ArchiveEntry[];
}

export const ARCHIVE_FILE = "archive.json";
/** 現在のプレイスルーにおける図鑑記録を格納する内部ゲーム変数キー（式からは直接参照・変更不可）。 */
export const ARCHIVE_KEY = "@archive";
/** 全セーブ共通の図鑑解放記録を格納するシステム変数キー。 */
export const ARCHIVE_SYSTEM_KEY = "archive_unlocked";

const L = (label: string, labelEn: string, doc?: string, docEn?: string) => ({ label, labelEn, ...(doc ? { doc } : {}), ...(docEn ? { docEn } : {}) });

/** data/archive.json のスキーマ宣言。 */
export const ARCHIVE_DATA: DataDeclaration = {
  file: ARCHIVE_FILE,
  title: "図鑑",
  titleEn: "Archive",
  root: d.record({
    title: d.string(L("画面の見出し", "Screen title"), { translate: true }),
    titleEn: d.string(L("画面の見出し（英語）", "Screen title (English)")),
    notify: d.bool(L("開いたら知らせる", "Notify on unlock")),
    categories: d.list(
      d.record(
        {
          id: d.required(d.string(L("ID", "Id"))),
          label: d.required(d.string(L("見出し", "Label"), { translate: true })),
          labelEn: d.string(L("見出し（英語）", "Label (English)")),
          type: d.enum([...ARCHIVE_TYPES], L("見せ方", "Layout", "list 一覧、timeline 年表、relations 相関図、map 地図", "list, timeline, relations (relationship chart) or map")),
          sort: d.enum(["order", "reading"], L("並べ方", "Sort", "一覧のときだけ", "Only for list")),
          map: d.asset("backgrounds", L("地図の絵", "Map image", "地図のときの絵（相関図の背景にもなる）。地図の選択と同じく backgrounds から探し、無ければ前の置き場所の image から探す", "The image for a map (also a background for relations). Looked up in backgrounds like map choices, then in image, where it used to go"), { also: ["images"] }),
        },
        L("区分", "Category"),
        { title: "label" },
      ),
      L("区分", "Categories"),
      { sortable: true, key: "id" },
    ),
    entries: d.list(
      d.record(
        {
          id: d.required(d.string(L("ID", "Id"))),
          category: d.required(d.ref("/categories", L("区分", "Category"))),
          title: d.required(d.string(L("名前", "Title"), { translate: true })),
          titleEn: d.string(L("名前（英語）", "Title (English)")),
          reading: d.string(L("読み", "Reading")),
          image: d.asset("images", L("絵", "Image")),
          summary: d.text(L("短い説明", "Summary"), { translate: true }),
          summaryEn: d.text(L("短い説明（英語）", "Summary (English)")),
          if: d.expr(L("開く条件", "Unlock if", "真になったら開く。@archive-unlock でも開く", "Opens when true. @archive-unlock also opens it")),
          item: d.string(L("持ち物", "Item", "liminalia.json の items の名前。持っている間は開く", "A name in items of liminalia.json; open while held")),
          terms: d.list(d.string(), L("別名", "Aliases")),
          sections: d.list(
            d.record(
              {
                id: d.string(L("ID", "Id")),
                title: d.string(L("見出し", "Heading"), { translate: true }),
                titleEn: d.string(L("見出し（英語）", "Heading (English)")),
                text: d.required(d.text(L("本文", "Text"), { translate: true })),
                textEn: d.text(L("本文（英語）", "Text (English)")),
                if: d.expr(L("開く条件", "Unlock if")),
                locked: d.bool(L("@archive-unlock で開くまで伏せる", "Hidden until @archive-unlock")),
              },
              L("段", "Section"),
              { title: "title" },
            ),
            L("本文の段", "Sections"),
            { sortable: true },
          ),
          related: d.list(d.ref("/entries", L("項目", "Entry")), L("関連する項目", "Related")),
          date: d.string(L("年表の日付", "Timeline date", "年表のときの見出し（1923年9月 など）", "Shown in a timeline (September 1923 and so on)"), { translate: true }),
          dateEn: d.string(L("年表の日付（英語）", "Timeline date (English)")),
          order: d.number(L("年表の順", "Timeline order", "小さいほど上（無ければ書いた順）", "Smaller comes first (written order if missing)")),
          at: d.point(L("位置", "Position", "相関図と地図の上の位置。押した所に置き、x と y に書く", "Position in a relations chart or map. Click to place it; written to x and y"), { image: "category>map", keys: ["x", "y"] }),
          x: d.number(L("横の位置", "X", "相関図と地図の位置。図の左からの割合（0〜100）", "Position in a relations chart or map, from the left (0 to 100)"), { min: 0, max: 100 }),
          y: d.number(L("縦の位置", "Y", "相関図と地図の位置。図の上からの割合（0〜100）", "Position in a relations chart or map, from the top (0 to 100)"), { min: 0, max: 100 }),
          links: d.list(
            d.record(
              {
                to: d.required(d.ref("/entries", L("線の先", "To"))),
                label: d.string(L("関係", "Relation"), { translate: true }),
                labelEn: d.string(L("関係（英語）", "Relation (English)")),
                tone: d.enum(["positive", "negative", "neutral"], L("線の種類", "Tone", "positive 良好、negative 対立、neutral 中立", "positive, negative or neutral")),
                if: d.expr(L("出す条件", "Show if")),
              },
              L("線", "Link"),
              { title: "label" },
            ),
            L("相関図の線", "Relations"),
            { sortable: true },
          ),
        },
        L("項目", "Entry"),
        { title: "title" },
      ),
      L("項目", "Entries"),
      { sortable: true, key: "id" },
    ),
  }),
};

type Scope = Record<string, Value>;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 図鑑データを検証して読み込む（スキーマ不一致時は null）。 */
export function readArchive(data: unknown): ArchiveData | null {
  if (!isRecord(data) || !Array.isArray(data.entries)) return null;
  return { ...(data as unknown as ArchiveData), categories: Array.isArray(data.categories) ? (data.categories as ArchiveCategory[]) : [] };
}

/** セクションの識別キー（`項目ID#セクションID` または `項目ID#インデックス`）。 */
export const sectionKey = (entry: ArchiveEntry, s: ArchiveSection, i: number) => `${entry.id}#${s.id ?? i}`;

/** 現在のプレイスルーの図鑑記録を取得・初期化する（unlocked: 明示解放済み、seen: 既読、known: 解放通知済み）。 */
export function archiveRecord(game: Scope): { unlocked: Scope; seen: Scope; known: Scope | null } {
  const r = isRecord(game[ARCHIVE_KEY]) ? (game[ARCHIVE_KEY] as Scope) : (game[ARCHIVE_KEY] = {});
  const part = (k: string) => (isRecord(r[k]) ? (r[k] as Scope) : (r[k] = {}));
  return { unlocked: part("unlocked"), seen: part("seen"), known: isRecord(r.known) ? (r.known as Scope) : null };
}

/** 解放通知済みマップを取得・初期化する。 */
export function archiveKnown(game: Scope): Scope {
  const r = isRecord(game[ARCHIVE_KEY]) ? (game[ARCHIVE_KEY] as Scope) : (game[ARCHIVE_KEY] = {});
  return isRecord(r.known) ? (r.known as Scope) : (r.known = {});
}

/** 現在解放されている項目・セクション・相関図リンクの解決結果。 */
export interface ArchiveShown {
  entry: ArchiveEntry;
  sections: { section: ArchiveSection; key: string }[];
  /** 表示対象の相関図リンク（両端の項目が解放済みで、かつ条件式が真またはシステム変数に解放記録があるもの）。key は `元項目ID>先項目ID`。 */
  links: { link: ArchiveLink; key: string }[];
}

/** 相関図リンクの識別キー（`元項目ID>先項目ID`）。 */
export const linkKey = (entry: ArchiveEntry, link: ArchiveLink) => `${entry.id}>${link.to}`;

const exprs = new Map<string, Expr | null>();
/** 条件式をパースしてキャッシュする（構文エラー時は null を返し、静的チェック側で診断を報告する）。 */
export function archiveExpr(src: string): Expr | null {
  let e = exprs.get(src);
  if (e === undefined) {
    try {
      e = parseExpr(src);
    } catch {
      e = null;
    }
    exprs.set(src, e);
  }
  return e;
}

/**
 * 現在解放されている図鑑項目・セクション・リンクを解決する。
 * evaluate は条件式の評価関数（おまけ画面など非プレイ中は null を渡し、unlocked のみで判定する）。items は所持品マップ（ゲーム変数の @items）。
 */
export function archiveShown(data: ArchiveData, o: { evaluate: ((e: Expr) => Value) | null; unlocked: Scope; items?: Scope }): ArchiveShown[] {
  const cond = (src: string | undefined) => {
    if (!src || !o.evaluate) return false;
    const e = archiveExpr(src);
    try {
      return e ? truthy(o.evaluate(e)) : false;
    } catch {
      return false;
    }
  };
  const out: ArchiveShown[] = [];
  for (const entry of data.entries) {
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    const held = !!entry.item && o.evaluate !== null && typeof o.items?.[entry.item] === "number" && (o.items[entry.item] as number) > 0;
    if (!(o.unlocked[entry.id] === true || cond(entry.if) || held)) continue;
    const sections = (entry.sections ?? []).flatMap((section, i) => {
      const key = sectionKey(entry, section, i);
      // 非プレイ中（おまけ画面）は、システム変数に解放記録があるセクションのみ表示する
      const open = o.unlocked[key] === true || (o.evaluate !== null && (section.if ? cond(section.if) : section.locked !== true));
      return open ? [{ section, key }] : [];
    });
    out.push({ entry, sections, links: [] });
  }
  // 両端の項目が解放されている相関図リンクを抽出する
  const open = new Set(out.map((s) => s.entry.id));
  for (const s of out) {
    for (const link of Array.isArray(s.entry.links) ? s.entry.links : []) {
      if (!isRecord(link) || typeof link.to !== "string" || !open.has(link.to)) continue;
      const key = linkKey(s.entry, link);
      if (o.unlocked[key] === true || (o.evaluate !== null && (link.if ? cond(link.if) : true)) || (o.evaluate === null && !link.if)) s.links.push({ link, key });
    }
  }
  return out;
}

const SCOPES = new Set(["game", "system", "temp"]);
/** ページ遷移ごとに値が変化しうる組み込み関数（既読状態・言語・プラットフォーム・時刻・乱数など）。これらを参照する条件式はページ表示のたびに再評価する。 */
const PAGE_FUNCTIONS = new Set(["read", "lang", "platform", "app", "replaying", "chapter", "year", "month", "day", "hour", "minute", "weekday", "now", "random", "rand"]);

/**
 * 条件式が参照する依存キー集合を抽出する。
 * game.x / system.x / temp.x は先頭 2 階層（動的インデックス参照時はスコープ名全体）、所持品関数は game.@items、
 * visits() / chosen() はその関数名、ページ依存関数（read() など）は "page"、ローカル変数など静的に特定できない参照は "*" とする。
 */
export function exprReads(e: Expr, out = new Set<string>()): Set<string> {
  switch (e.kind) {
    case "literal":
      break;
    case "name":
      out.add(SCOPES.has(e.name) ? e.name : "*");
      break;
    case "member":
    case "index": {
      if (e.kind === "index") exprReads(e.index, out);
      // 変数参照のルート（game.x など先頭 2 階層）まで辿る
      let o: Expr = e;
      while ((o.kind === "member" || o.kind === "index") && (o.object.kind === "member" || o.object.kind === "index")) {
        if (o.object.kind === "index") exprReads(o.object.index, out);
        o = o.object;
      }
      if ((o.kind === "member" || o.kind === "index") && o.object.kind === "name" && SCOPES.has(o.object.name)) {
        const key = o.kind === "member" ? o.property : o.index.kind === "literal" && (typeof o.index.value === "string" || typeof o.index.value === "number") ? String(o.index.value) : null;
        out.add(key === null ? o.object.name : `${o.object.name}.${key}`);
      } else if (o.kind === "member" || o.kind === "index") exprReads(o.object, out);
      break;
    }
    case "call":
      if (e.callee === "item") out.add("game.@items");
      else if (e.callee === "visits" || e.callee === "chosen") out.add(e.callee);
      else if (PAGE_FUNCTIONS.has(e.callee)) out.add("page");
      for (const a of e.args) exprReads(a, out);
      break;
    case "array":
      for (const x of e.items) exprReads(x, out);
      break;
    case "object":
      for (const x of e.entries) exprReads(x.value, out);
      break;
    case "unary":
      exprReads(e.operand, out);
      break;
    case "binary":
      exprReads(e.left, out);
      exprReads(e.right, out);
      break;
    case "conditional":
      exprReads(e.test, out);
      exprReads(e.then, out);
      exprReads(e.otherwise, out);
      break;
  }
  return out;
}

/** 図鑑内の全条件式（項目・セクションの if および所持品連動）が参照する依存キー集合を返す（パース不能な式は "*" 扱い）。 */
export function archiveReads(data: ArchiveData): Set<string> {
  const out = new Set<string>();
  const add = (src: string | undefined) => {
    if (!src) return;
    const e = archiveExpr(src);
    if (e) exprReads(e, out);
    else out.add("*");
  };
  for (const entry of data.entries) {
    if (!isRecord(entry)) continue;
    add(entry.if);
    if (entry.item) out.add("game.@items");
    for (const s of entry.sections ?? []) add(s.if);
    for (const l of Array.isArray(entry.links) ? entry.links : []) if (isRecord(l)) add(l.if);
  }
  return out;
}

/** 変更された変数パス（Runtime.onVariableChange の path）が依存キー集合（exprReads の結果）に影響するか判定する。 */
export function readsTouched(reads: ReadonlySet<string>, path: string): boolean {
  if (reads.has("*")) return true;
  const [root = "", first] = path.split(".");
  if (!SCOPES.has(root)) return reads.has(path);
  if (reads.has(root)) return true;
  // スコープ全体（@clear-vars による game リセットなど）が変更された場合は、配下のプロパティ参照すべてに影響する
  if (first === undefined) return [...reads].some((r) => r.startsWith(`${root}.`));
  return reads.has(`${root}.${first}`);
}

/** 解放済み要素の識別キー一覧（項目 ID、セクションキー、リンクキー）をフラットに返す。 */
export function shownKeys(shown: readonly ArchiveShown[]): string[] {
  return shown.flatMap((s) => [s.entry.id, ...s.sections.map((x) => x.key), ...(s.links ?? []).map((x) => x.key)]);
}

/** 年表用のソート（order 昇順、未指定時は定義順）。 */
export function timelineOrder(items: readonly ArchiveShown[], all: readonly ArchiveEntry[]): ArchiveShown[] {
  const index = new Map(all.map((e, i) => [e.id, i]));
  const key = (s: ArchiveShown) => (typeof s.entry.order === "number" ? s.entry.order : (index.get(s.entry.id) ?? 0));
  return [...items].sort((a, b) => key(a) - key(b) || (index.get(a.entry.id) ?? 0) - (index.get(b.entry.id) ?? 0));
}

/** 解放キーを全セーブ共通のシステム変数に反映する。 */
export function mirrorToSystem(system: Scope, keys: readonly string[]): void {
  const all = isRecord(system[ARCHIVE_SYSTEM_KEY]) ? (system[ARCHIVE_SYSTEM_KEY] as Scope) : (system[ARCHIVE_SYSTEM_KEY] = {});
  for (const k of keys) all[k] = true;
}

const archiveUnlock: CommandDefinition = {
  name: "archive-unlock",
  summary: "図鑑の項目か、その段を開く。条件の式（if）で開く項目なら書かなくてよい",
  positional: ["id"],
  params: {
    id: t.required(t.string("項目の名前（data/archive.json の entries の id）")),
    section: t.string("段の名前（sections の id か番号）。省くと項目だけを開く"),
    notify: t.bool("開いたことを画面の端に知らせる", true),
  },
  example: "@archive-unlock red_eye section=lens",
  category: "system",
  keywords: ["図鑑", "記録", "用語", "解放", "手帳", "archive"],
  async run(args, ctx: CommandContext) {
    const id = String(args.id ?? "");
    const data = readArchive(await ctx.data(ARCHIVE_FILE));
    const entry = data?.entries.find((e) => e.id === id);
    if (!data || !entry) {
      ctx.runtime.report("warning", "unknown-archive-entry", `図鑑の項目 ${id} が data/${ARCHIVE_FILE} にありません`);
      return;
    }
    const record = archiveRecord(ctx.state.game);
    const keys = [id];
    if (args.section !== undefined) {
      const i = (entry.sections ?? []).findIndex((s, n) => (s.id ?? String(n)) === String(args.section));
      if (i < 0) {
        ctx.runtime.report("warning", "unknown-archive-entry", `図鑑の項目 ${id} に段 ${String(args.section)} がありません`);
        return;
      }
      keys.push(sectionKey(entry, entry.sections![i]!, i));
    }
    const fresh = keys.filter((k) => record.unlocked[k] !== true);
    for (const k of keys) record.unlocked[k] = true;
    // 解放通知済みとして記録し、ページ単位の差分チェックでの二重通知を防ぐ（親項目と同時に開いたセクションやリンクも含める）
    const known = archiveKnown(ctx.state.game);
    const game = ctx.state.game;
    const items = isRecord(game["@items"]) ? (game["@items"] as Scope) : {};
    const now = archiveShown(data, { evaluate: (e) => ctx.runtime.eval(e), unlocked: record.unlocked, items }).filter((s) => s.entry.id === id);
    for (const k of [...keys, ...shownKeys(now)]) known[k] = true;
    mirrorToSystem(ctx.runtime.system, keys);
    await ctx.present({ ...args, id, fresh: fresh.length > 0 ? (fresh.includes(id) ? "entry" : "section") : "" }, false);
  },
};

const archiveOpen: CommandDefinition = {
  name: "archive",
  summary: "図鑑の画面を開き、閉じるまで待つ。項目の名前を書くと、その項目を開いて出す",
  positional: ["id"],
  params: {
    id: t.string("最初に出す項目の名前（省くと一覧）"),
  },
  example: "@archive red_eye",
  waits: true,
  category: "system",
  keywords: ["図鑑", "記録", "用語集", "手帳", "開く", "archive"],
  async run(args, ctx) {
    ctx.resumeHere();
    await ctx.present(args, true);
  },
  // 自動再生・プレイテスト時は図鑑画面を開かずに通過する
  autoplay: () => undefined,
};

export const COMMANDS: CommandDefinition[] = [archiveUnlock, archiveOpen];
