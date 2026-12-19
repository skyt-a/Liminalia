/**
 * ⌘K（クイックオープン）の検索・絞り込み・履歴（Frecency）ロジック。
 * DOM に依存せず単体テスト可能に保つ。
 */

export type QuickCategory = "file" | "scene" | "bookmark" | "screen" | "cast" | "asset" | "variable" | "action";

export interface ParsedQuickQuery {
  /** 種別プレフィックスで絞られたカテゴリ（null なら全種別）。 */
  category: QuickCategory | null;
  /** `?` プレフィックスによる AI 直接相談モード。 */
  aiOnly: boolean;
  /** プレフィックスを除いた検索語。 */
  text: string;
}

const PREFIX_MAP: Readonly<Record<string, QuickCategory>> = {
  "#": "scene",
  "@": "cast",
  "!": "asset",
  "$": "variable",
  ">": "action",
};

/**
 * 先頭 1 文字の種別プレフィックスを解釈する。
 * `#` シーン、`@` キャラクター、`!` 素材、`$` 変数、`>` 操作、`?` AI 相談。
 * `#ラベル` のようにシーン名自体に `#` が含まれる場合でも、`#` でシーンに絞りつつ後ろの語で探せる。
 */
export function parseQuickQuery(raw: string): ParsedQuickQuery {
  const trimmed = raw.trimStart();
  if (trimmed.length === 0) return { category: null, aiOnly: false, text: "" };
  const head = trimmed[0]!;
  if (head === "?" || head === "？") {
    return { category: null, aiOnly: true, text: trimmed.slice(1).trim() };
  }
  const cat = PREFIX_MAP[head];
  if (cat) {
    return { category: cat, aiOnly: false, text: trimmed.slice(1).trim() };
  }
  return { category: null, aiOnly: false, text: trimmed.trim() };
}

/** 比較用に文字列を正規化する（NFKC 正規化、小文字化、カタカナのひらがな化）。 */
export function foldText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

const ROMAJI_TABLE: Readonly<Record<string, string>> = {
  // 3文字
  kya: "きゃ", kyu: "きゅ", kyo: "きょ",
  sha: "しゃ", shu: "しゅ", sho: "しょ",
  sya: "しゃ", syu: "しゅ", syo: "しょ",
  cha: "ちゃ", chu: "ちゅ", cho: "ちょ",
  tya: "ちゃ", tyu: "ちゅ", tyo: "ちょ",
  cya: "ちゃ", cyu: "ちゅ", cyo: "ちょ",
  nya: "にゃ", nyu: "にゅ", nyo: "にょ",
  hya: "ひゃ", hyu: "ひゅ", hyo: "ひょ",
  mya: "みゃ", myu: "みゅ", myo: "みょ",
  rya: "りゃ", ryu: "りゅ", ryo: "りょ",
  gya: "ぎゃ", gyu: "ぎゅ", gyo: "ぎょ",
  zya: "じゃ", zyu: "じゅ", zyo: "じょ",
  jya: "じゃ", jyu: "じゅ", jyo: "じょ",
  bya: "びゃ", byu: "びゅ", byo: "びょ",
  pya: "ぴゃ", pyu: "ぴゅ", pyo: "ぴょ",
  shi: "し", chi: "ち", tsu: "つ",
  // 2文字
  ka: "か", ki: "き", ku: "く", ke: "け", ko: "こ",
  sa: "さ", si: "し", su: "す", se: "せ", so: "そ",
  ta: "た", ti: "ち", tu: "つ", te: "て", to: "と",
  na: "な", ni: "に", nu: "ぬ", ne: "ね", no: "の",
  ha: "は", hi: "ひ", hu: "ふ", fu: "ふ", he: "へ", ho: "ほ",
  ma: "ま", mi: "み", mu: "む", me: "め", mo: "も",
  ya: "や", yu: "ゆ", yo: "よ",
  ra: "ら", ri: "り", ru: "る", re: "れ", ro: "ろ",
  wa: "わ", wo: "を", nn: "ん",
  ga: "が", gi: "ぎ", gu: "ぐ", ge: "げ", go: "ご",
  za: "ざ", zi: "じ", ji: "じ", zu: "ず", ze: "ぜ", zo: "ぞ",
  da: "だ", di: "ぢ", du: "づ", de: "で", do: "ど",
  ba: "ば", bi: "び", bu: "ぶ", be: "べ", bo: "ぼ",
  pa: "ぱ", pi: "ぴ", pu: "ぷ", pe: "ぺ", po: "ぽ",
  ja: "じゃ", ju: "じゅ", jo: "じょ",
  fa: "ふぁ", fi: "ふぃ", fe: "ふぇ", fo: "ふぉ",
  la: "ぁ", li: "ぃ", lu: "ぅ", le: "ぇ", lo: "ぉ",
  xa: "ぁ", xi: "ぃ", xu: "ぅ", xe: "ぇ", xo: "ぉ",
  // 1文字
  a: "あ", i: "い", u: "う", e: "え", o: "お",
};

const VOWELS = new Set(["a", "i", "u", "e", "o", "y"]);

/**
 * 英字のみの入力をひらがなへ変換する（IME オフのまま日本語の項目を探す用途）。
 * 変換できない文字が含まれる場合や変化しない場合は null を返す。
 */
export function romajiToHiragana(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (s.length < 2 || !/^[a-z\- ]+$/.test(s)) return null;
  let out = "";
  let i = 0;
  let converted = false;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === " ") {
      out += " ";
      i++;
      continue;
    }
    if (ch === "-") {
      out += "ー";
      converted = true;
      i++;
      continue;
    }
    // 促音（同じ子音の連続。n は除く）
    if (i + 1 < s.length && ch === s[i + 1] && ch !== "n" && !VOWELS.has(ch) && ch >= "a" && ch <= "z") {
      out += "っ";
      converted = true;
      i++;
      continue;
    }
    // 3文字一致
    const tri = s.slice(i, i + 3);
    if (tri.length === 3 && ROMAJI_TABLE[tri]) {
      out += ROMAJI_TABLE[tri];
      converted = true;
      i += 3;
      continue;
    }
    // 2文字一致
    const bi = s.slice(i, i + 2);
    if (bi.length === 2 && ROMAJI_TABLE[bi]) {
      out += ROMAJI_TABLE[bi];
      converted = true;
      i += 2;
      continue;
    }
    // 単独の n（次が母音・y でない、または末尾）
    if (ch === "n" && (i + 1 === s.length || !VOWELS.has(s[i + 1]!))) {
      out += "ん";
      converted = true;
      i++;
      continue;
    }
    // 1文字一致（母音）
    if (ROMAJI_TABLE[ch]) {
      out += ROMAJI_TABLE[ch];
      converted = true;
      i++;
      continue;
    }
    // 変換できない子音列（英単語など）
    return null;
  }
  return converted ? out : null;
}

/** クエリ文字が順番に含まれていればマッチとし、文字間隔が詰まっているほど高スコア（小さい値）を返す。大小文字・全半角・かな種別は区別しない。 */
export function fuzzyScore(query: string, text: string): number | null {
  if (query === "") return 0;
  const q = foldText(query);
  const t = foldText(text);
  const direct = t.indexOf(q);
  if (direct >= 0) return direct;
  let at = -1;
  let gaps = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const next = t.indexOf(ch, at + 1);
    if (next < 0) return null;
    if (at >= 0) gaps += next - at - 1;
    at = next;
  }
  return 100 + gaps;
}

/** 項目ごとに正規化済み phrase をキャッシュする WeakMap。 */
const foldedPhrase = new WeakMap<object, string>();

export interface ScoreableItem {
  label: string;
  detail: string;
  words?: string;
  kind?: string;
  phrase?: string;
}

function singleQueryScore(query: string, item: ScoreableItem): number | null {
  const named = fuzzyScore(query, item.label);
  if (named !== null) return named;
  if (item.phrase && query.trim() !== "") {
    let folded = foldedPhrase.get(item);
    if (folded === undefined) foldedPhrase.set(item, (folded = foldText(item.phrase)));
    const at = folded.indexOf(foldText(query.trim()));
    if (at >= 0) return 500 + at;
  }
  const rest = fuzzyScore(query, `${item.label} ${item.detail} ${item.words ?? ""} ${item.kind ?? ""}`);
  return rest === null ? null : 1000 + rest;
}

/**
 * 名前一致を最優先し、次いで本文・タイトル・タグ（phrase）の部分一致、説明・読みのファジー一致の順となるスコアを算出する。
 * 英字入力時はローマ字→ひらがな変換でも照合し、より良いスコアを採用する。不一致なら null。
 */
export function itemScore(query: string, item: ScoreableItem): number | null {
  const base = singleQueryScore(query, item);
  const kana = romajiToHiragana(query);
  if (!kana) return base;
  const viaKana = singleQueryScore(kana, item);
  if (viaKana === null) return base;
  // ローマ字経由は直接一致よりわずかに後ろ（+5）にして英字そのままのファイル名等を優先
  const adjusted = viaKana + 5;
  return base === null ? adjusted : Math.min(base, adjusted);
}

/** Frecency 記録の 1 エントリ。 */
export interface FrecencyEntry {
  count: number;
  lastUsed: number;
}

const STORAGE_PREFIX = "liminalia.quick.history:";
const MAX_HISTORY_ENTRIES = 120;
const HALF_LIFE_MS = 1000 * 60 * 60 * 24 * 7; // 7日で重み半減

/**
 * プロジェクトごとの直近使用・頻度（Frecency）ストア。
 * ブラウザ/デスクトップの localStorage に保存し、利用できない環境ではメモリのみで動く。
 */
export class QuickHistory {
  private entries: Record<string, FrecencyEntry> = {};
  private readonly key: string;

  constructor(projectKey = "default") {
    this.key = `${STORAGE_PREFIX}${projectKey}`;
    this.load();
  }

  private load(): void {
    try {
      if (typeof localStorage === "undefined") return;
      const raw = localStorage.getItem(this.key);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object") {
        this.entries = parsed as Record<string, FrecencyEntry>;
      }
    } catch {
      // 壊れた履歴データやストレージ制限時は空の履歴として開始する
      this.entries = {};
    }
  }

  private save(): void {
    try {
      if (typeof localStorage === "undefined") return;
      const keys = Object.keys(this.entries);
      if (keys.length > MAX_HISTORY_ENTRIES) {
        const sorted = keys.sort((a, b) => (this.entries[b]?.lastUsed ?? 0) - (this.entries[a]?.lastUsed ?? 0));
        const next: Record<string, FrecencyEntry> = {};
        for (const k of sorted.slice(0, MAX_HISTORY_ENTRIES)) next[k] = this.entries[k]!;
        this.entries = next;
      }
      localStorage.setItem(this.key, JSON.stringify(this.entries));
    } catch {
      // 容量不足やプライベートモードは無視
    }
  }

  record(id: string, now = Date.now()): void {
    if (!id) return;
    const prev = this.entries[id];
    this.entries[id] = { count: (prev?.count ?? 0) + 1, lastUsed: now };
    this.save();
  }

  /** 0 以上のスコア（高いほど直近かつ高頻度）。 */
  score(id: string | undefined, now = Date.now()): number {
    if (!id) return 0;
    const e = this.entries[id];
    if (!e) return 0;
    const age = Math.max(0, now - e.lastUsed);
    const decay = Math.pow(0.5, age / HALF_LIFE_MS);
    return (1 + Math.log2(1 + e.count)) * decay * 100;
  }

  has(id: string | undefined): boolean {
    return !!id && id in this.entries;
  }
}
