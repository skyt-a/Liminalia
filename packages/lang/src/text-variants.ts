import type { TextUnit } from "./text-stats.ts";

/**
 * シナリオ本文・話者名の表記ゆれ検出（lim stats および Studio のチェック画面で使用）。
 *
 * 同一の語や記号の異表記をグループ化し、1 つのプロジェクト内で 2 種類以上の表記が混在している場合に候補として抽出する。
 * 組み込みルールとして、漢字／かな表記（出来る／できる、下さい／ください 等）、送り仮名（終わる／終る 等）、約物・記号（…／・・・／..., ！？／!? 等）、
 * 全角／半角（！／!、英数字、半角カナ）、長音・波ダッシュ（ー／－, 〜／～）を検査する。あわせて、話者名どうしの揺れ
 * （ひらがな／カタカナ、全角／半角、中点・空白の有無のみが異なる名前）および本文中に登場する話者名の中点・空白の揺れも検出する。
 * プロジェクト辞書（liminalia.json の stats.variants および .liminalia/variants.json）でカスタムグループの追加や特定グループ・種別の除外が可能。
 */
export type VariantKind = "kana" | "okurigana" | "symbol" | "width" | "name" | "glossary" | "custom";

export const VARIANT_KINDS: readonly VariantKind[] = ["kana", "okurigana", "symbol", "width", "name", "glossary", "custom"];

export interface VariantDictionary {
  /** 追加する表記ゆれグループ一覧（各要素に同一語の異表記を並べる。例: `["出来る", "できる"]`）。 */
  add?: string[][];
  /** 検出から除外するグループ（グループ ID またはグループ内のいずれかの表記文字列）。 */
  ignore?: string[];
  /** 無効化する検出種別一覧（kana, okurigana, symbol, width, name, glossary）。 */
  off?: string[];
}

interface Form {
  /** 一覧に表示する代表表記。 */
  label: string;
  /** マッチ対象の文字列配列または正規表現（`g` フラグなし）。 */
  match: readonly string[] | RegExp;
}

interface Group {
  id: string;
  kind: VariantKind;
  forms: Form[];
}

export interface VariantOccurrence {
  file: string;
  line: number;
  /** マッチした実際の文字列。 */
  text: string;
  /** 前後の文脈を含めた抜粋テキスト。 */
  excerpt: string;
}

export interface VariantForm {
  label: string;
  count: number;
  occurrences: VariantOccurrence[];
  /**
   * この表記を最多表記に統一するための置換ルール（最多表記自身や機械的に一意な置換を作れない場合は未設定）。
   * query にマッチする箇所を text に置換する（regex が true の場合は JavaScript 正規表現として扱う）。
   */
  replace?: VariantReplace;
}

export interface VariantReplace {
  query: string;
  regex: boolean;
  text: string;
}

export interface VariantGroup {
  id: string;
  kind: VariantKind;
  /** 各表記を `／` で連結したグループ表示名。 */
  label: string;
  /** プロジェクト内で実際に出現した表記一覧（出現回数の降順。先頭が最多表記）。 */
  forms: VariantForm[];
}

const words = (id: string, kind: VariantKind, ...forms: (string | string[])[]): Group => ({
  id,
  kind,
  forms: forms.map((f) => (Array.isArray(f) ? { label: f[0]!, match: f } : { label: f, match: [f] })),
});
const sym = (id: string, kind: VariantKind, ...forms: [string, RegExp | string[]][]): Group => ({ id, kind, forms: forms.map(([label, match]) => ({ label, match })) });

/** 組み込みの表記ゆれグループ一覧。誤検出の少ない語のみを収録する（「事／こと」のように他語の部分文字列になりやすいものは除外）。 */
export const BUILTIN_VARIANTS: readonly Group[] = [
  words("kana:できる", "kana", ["出来る", "出来ない", "出来た", "出来ます", "出来て", "出来れ", "出来な"], ["できる", "できない", "できた", "できます", "できて", "できれ", "できな"]),
  words("kana:ください", "kana", "下さい", "ください"),
  words("kana:いただく", "kana", ["頂きます", "頂いた", "頂け", "頂く"], ["いただきます", "いただいた", "いただけ", "いただく"]),
  words("kana:いたします", "kana", ["致します", "致しま"], ["いたします", "いたしま"]),
  words("kana:ありがとう", "kana", ["有難う", "有り難う"], "ありがとう"),
  words("kana:よろしく", "kana", "宜しく", "よろしく"),
  words("kana:なぜ", "kana", "何故", "なぜ"),
  words("kana:たくさん", "kana", "沢山", "たくさん"),
  words("kana:ちょっと", "kana", "一寸", "ちょっと"),
  words("kana:すでに", "kana", "既に", "すでに"),
  words("kana:すべて", "kana", "全て", "すべて"),
  words("kana:さらに", "kana", "更に", "さらに"),
  words("kana:ほとんど", "kana", "殆ど", "ほとんど"),
  words("kana:きれい", "kana", ["綺麗", "奇麗"], "きれい"),
  words("kana:すごい", "kana", ["凄い", "凄く"], ["すごい", "すごく"]),
  words("kana:わかる", "kana", ["分かる", "分から", "分かっ", "分かり"], ["わかる", "わから", "わかっ", "わかり"], ["解る", "解ら", "解っ"], ["判る", "判ら", "判っ"]),
  words("kana:あなた", "kana", ["貴方", "貴女"], "あなた"),
  words("kana:たち", "kana", ["私達", "僕達", "俺達", "君達", "彼女達"], ["私たち", "僕たち", "俺たち", "君たち", "彼女たち"]),
  words("kana:はず", "kana", ["筈だ", "筈が", "筈の", "筈は"], ["はずだ", "はずが", "はずの", "はずは"]),
  words("kana:ため", "kana", "の為", "のため"),
  words("okurigana:終わる", "okurigana", ["終わる", "終わり", "終わっ", "終わら"], ["終る", "終り", "終っ", "終ら"]),
  words("okurigana:変わる", "okurigana", ["変わる", "変わり", "変わっ", "変わら"], ["変る", "変り", "変っ", "変ら"]),
  words("okurigana:行う", "okurigana", ["行う", "行い", "行っている"], ["行なう", "行ない", "行なっている"]),
  words("okurigana:表す", "okurigana", ["表す", "表し"], ["表わす", "表わし"]),
  words("okurigana:当たる", "okurigana", ["当たる", "当たり", "当たっ"], ["当る", "当り", "当っ"]),
  words("okurigana:起こる", "okurigana", ["起こる", "起こり", "起こっ"], ["起る", "起り", "起っ"]),
  words("okurigana:少ない", "okurigana", "少ない", "少い"),
  words("okurigana:引っ越し", "okurigana", "引っ越し", "引越し"),
  sym("symbol:三点リーダー", "symbol", ["…", ["…"]], ["・・・", /[・･]{3,}/], ["...", /\.{3,}/]),
  sym("symbol:ダッシュ", "symbol", ["――", /―{2,}/], ["——", /—{2,}/], ["──", /─{2,}/], ["ーー（長音）", /(?<![ァ-ヶー])ー{2,}(?![ァ-ヶ])/], ["－－", /－{2,}/]),
  sym("symbol:感嘆疑問", "symbol", ["！？", ["！？"]], ["!?", ["!?"]], ["？！", ["？！"]], ["?!", ["?!"]], ["⁉", ["⁉"]]),
  sym("width:！", "width", ["！", /！(?![？?])/], ["!", /(?<![!?？！])!(?![?？])/]),
  sym("width:？", "width", ["？", /(?<![！!])？/], ["?", /(?<![!！?])\?(?![!！])/]),
  sym("width:数字", "width", ["全角の数字", /[０-９]/], ["半角の数字", /[0-9]/]),
  sym("width:英字", "width", ["全角の英字", /[Ａ-Ｚａ-ｚ]/], ["半角の英字", /[A-Za-z]/]),
  sym("width:カタカナ", "width", ["全角のカタカナ", /[ァ-ヶ]/], ["半角のカタカナ", /[ｦ-ﾟ]/]),
  sym("width:長音", "width", ["ー", /[ァ-ヶ]ー/], ["－（全角のマイナス）", /[ァ-ヶ]－(?!－)/], ["-（半角のハイフン）", /[ァ-ヶ]-/]),
  sym("width:波ダッシュ", "width", ["〜", ["〜"]], ["～", ["～"]]),
];

/** 話者名の正規化比較キーを生成する（NFKC 正規化、ひらがな→カタカナ変換、中点・空白の除去、長音類似記号の統一）。 */
export function normalizeName(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[・･·\s　]/g, "")
    .replace(/[－-ｰ—―]/g, "ー")
    .toLowerCase();
}

/** 正規化後に同一となる話者名どうしのグループ、および本文中の話者名における中点・空白有無の揺れグループを生成する。 */
function nameGroups(speakers: readonly string[], units: readonly TextUnit[]): Group[] {
  const out: Group[] = [];
  const byNorm = new Map<string, string[]>();
  for (const s of speakers) {
    const n = normalizeName(s);
    if (n.length === 0) continue;
    byNorm.set(n, [...(byNorm.get(n) ?? []), s]);
  }
  // 全本文を \0 区切りで単一文字列に結合し、名前ごとに 1 回だけ検索する（ページ単位で話者数×ページ数の検索を繰り返すのを避ける）
  // 区切りの \0 は \s にマッチしないため、ページ境界をまたいだ誤マッチは発生しない
  let all: string | null = null;
  for (const [norm, names] of byNorm) {
    // 本文中で中点や空白が挿入・省略された表記（「アン・ナ」と「アンナ」など）も収集する
    const spaced = new Set(names);
    if (norm.length >= 2) {
      const chars = [...names[0]!.replace(/[・･·\s　]/g, "")];
      if (chars.length >= 2) {
        const re = new RegExp(chars.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[・･·\\s　]?"), "g");
        all ??= units.map((u) => u.text).join("\0");
        for (const m of all.matchAll(re)) spaced.add(m[0]);
      }
    }
    if (spaced.size < 2) continue;
    out.push({ id: `name:${names[0]}`, kind: "name", forms: [...spaced].map((n) => ({ label: n, match: [n] })) });
  }
  return out;
}

/** 用語集（liminalia.json の extra.glossary）の見出し語（term）と別表記（aliases）から表記ゆれグループを生成する（aliases のない用語は対象外）。 */
function glossaryGroups(glossary: readonly { term?: unknown; aliases?: unknown }[]): Group[] {
  const out: Group[] = [];
  for (const g of glossary) {
    if (typeof g?.term !== "string" || g.term === "" || !Array.isArray(g.aliases)) continue;
    const aliases = [...new Set(g.aliases.filter((a): a is string => typeof a === "string" && a !== "" && a !== g.term))];
    if (aliases.length === 0) continue;
    out.push(words(`glossary:${g.term}`, "glossary", g.term, ...aliases));
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 表記定義が単一の固定文字列に決まる場合はその文字列を返し、決まらない場合は null を返す。 */
function literalOf(f: Form): string | null {
  if (!(f.match instanceof RegExp)) return f.match.includes(f.label) ? f.label : null;
  return new RegExp(`^(?:${f.match.source})$`, f.match.flags.replace("g", "")).test(f.label) ? f.label : null;
}

/** 2 つの文字列から共通の接頭辞・接尾辞を除いた差分を `[共通接頭辞, from の差分, to の差分, 共通接尾辞]` として返す。 */
function core(from: string, to: string): [string, string, string, string] {
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) head++;
  let tail = 0;
  while (tail < from.length - head && tail < to.length - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  return [from.slice(0, head), from.slice(head, from.length - tail), to.slice(head, to.length - tail), from.slice(from.length - tail)];
}

/**
 * from の表記を最多表記 to に統一する置換ルールを生成する。
 * from と to が同じ要素数の活用形リスト（出来る／できる 等）であれば、前後の文脈を先読み・後読みで確認して語幹の差分のみを置換する正規表現を作る。
 * それ以外は to が単一の固定文字列に定まる場合のみ単純置換または正規表現置換を返し、自動置換できない場合は null を返す。
 */
function variantReplace(from: Form, to: Form): VariantReplace | null {
  const target = literalOf(to);
  if (from.match instanceof RegExp) return target !== null ? { query: from.match.source, regex: true, text: target } : null;
  if (Array.isArray(to.match) && to.match.length === from.match.length && from.match.length > 1) {
    const parts = from.match.map((m, i) => core(m, (to.match as readonly string[])[i]!));
    const [, a, b] = parts[0]!;
    if (a !== "" && parts.every(([, x, y]) => x === a && y === b)) {
      const heads = [...new Set(parts.map(([h]) => h))];
      const tails = [...new Set(parts.map(([, , , t]) => t))];
      const behind = heads.every((x) => x !== "") ? `(?<=${heads.map(escapeRe).join("|")})` : "";
      const ahead = tails.every((x) => x !== "") ? `(?=${tails.map(escapeRe).join("|")})` : "";
      return behind || ahead ? { query: `${behind}${escapeRe(a)}${ahead}`, regex: true, text: b } : { query: a, regex: false, text: b };
    }
  }
  if (target === null) return null;
  if (from.match.length === 1) return { query: from.match[0]!, regex: false, text: target };
  return { query: [...from.match].sort((x, y) => y.length - x.length).map(escapeRe).join("|"), regex: true, text: target };
}

/** 複数の表記ゆれ辞書を順番にマージする。 */
export function mergeVariantDictionaries(...dicts: (VariantDictionary | undefined | null)[]): VariantDictionary {
  const out: Required<VariantDictionary> = { add: [], ignore: [], off: [] };
  for (const d of dicts) {
    if (!d) continue;
    if (Array.isArray(d.add))
      for (const g of d.add) {
        if (!Array.isArray(g) || !g.every((x) => typeof x === "string")) continue;
        // 空文字列はあらゆる位置にマッチして検索位置が進まなくなるため除外する
        const forms = g.filter((x) => x !== "");
        if (forms.length >= 2) out.add.push(forms);
      }
    if (Array.isArray(d.ignore)) out.ignore.push(...d.ignore.filter((x) => typeof x === "string"));
    if (Array.isArray(d.off)) out.off.push(...d.off.filter((x) => typeof x === "string"));
  }
  return out;
}

const EXCERPT = 12;

/** 本文リストから表記ゆれ候補を検出する。speakers は話者名一覧（cast.json の speakers）、glossary は用語集（extra.glossary）。 */
export function findVariants(units: readonly TextUnit[], o: { speakers?: readonly string[]; dictionary?: VariantDictionary; glossary?: readonly { term?: unknown; aliases?: unknown }[] } = {}): VariantGroup[] {
  const dict = mergeVariantDictionaries(o.dictionary);
  const off = new Set(dict.off);
  const ignore = new Set(dict.ignore);
  const custom: Group[] = (dict.add ?? []).map((forms) => words(`custom:${forms[0]}`, "custom", ...forms));
  // カスタム辞書（add）に含まれる表記と重複する組み込みグループは除外し、ユーザー定義のグループを優先する
  const customForms = new Set(custom.flatMap((g) => g.forms.flatMap((f) => (Array.isArray(f.match) ? f.match : []))));
  const groups = [...BUILTIN_VARIANTS.filter((g) => !g.forms.some((f) => Array.isArray(f.match) && f.match.some((m) => customForms.has(m)))), ...custom, ...glossaryGroups(o.glossary ?? []), ...(off.has("name") ? [] : nameGroups(o.speakers ?? [], units))].filter(
    (g) => !off.has(g.kind) && !ignore.has(g.id) && !ignore.has(g.id.slice(g.id.indexOf(":") + 1)) && !g.forms.some((f) => ignore.has(f.label) || (Array.isArray(f.match) && f.match.some((m) => ignore.has(m)))),
  );
  const out: VariantGroup[] = [];
  for (const g of groups) {
    const forms: (VariantForm & { def: Form })[] = g.forms.map((f) => ({ label: f.label, count: 0, occurrences: [], def: f }));
    // 各表記のマッチャー（長い文字列順の配列、または g フラグ付き正規表現）は本文ループの外で 1 回だけ生成する
    const finders = g.forms.map((f) => (f.match instanceof RegExp ? new RegExp(f.match.source, `${f.match.flags.replace("g", "")}g`) : [...f.match].filter((x) => x !== "").sort((a, b) => b.length - a.length)));
    for (const u of units) {
      g.forms.forEach((f, i) => {
        const found: { at: number; text: string }[] = [];
        const finder = finders[i]!;
        if (Array.isArray(finder)) {
          // 長い表記から順に検索し、既にマッチした範囲と重なる短い表記は重複カウントしない
          const taken: [number, number][] = [];
          for (const m of finder) {
            for (let at = u.text.indexOf(m); at >= 0; at = u.text.indexOf(m, at + m.length)) {
              if (taken.some(([s, e]) => at < e && at + m.length > s)) continue;
              taken.push([at, at + m.length]);
              found.push({ at, text: m });
            }
          }
        } else {
          for (const m of u.text.matchAll(finder)) found.push({ at: m.index, text: m[0] });
        }
        // 話者名グループでは台詞の話者欄として使用された回数も加算する
        if (g.kind === "name" && u.speaker === f.label) found.push({ at: -1, text: f.label });
        for (const x of found) {
          forms[i]!.count++;
          if (forms[i]!.occurrences.length < 50 && x.at < 0) forms[i]!.occurrences.push({ file: u.file, line: u.line, text: x.text, excerpt: `${x.text}「${u.text.slice(0, EXCERPT * 2)}${u.text.length > EXCERPT * 2 ? "…" : ""}」` });
          else if (forms[i]!.occurrences.length < 50) {
            const from = Math.max(0, x.at - EXCERPT);
            const excerpt = `${from > 0 ? "…" : ""}${u.text.slice(from, x.at + x.text.length + EXCERPT).replace(/\n/g, " ")}${x.at + x.text.length + EXCERPT < u.text.length ? "…" : ""}`;
            forms[i]!.occurrences.push({ file: u.file, line: u.line, text: x.text, excerpt });
          }
        }
      });
    }
    const used = forms.filter((f) => f.count > 0);
    if (used.length < 2) continue;
    used.sort((a, b) => b.count - a.count);
    const major = used[0]!.def;
    out.push({
      id: g.id,
      kind: g.kind,
      label: g.forms.map((f) => f.label).join("／"),
      forms: used.map(({ def, ...f }, i) => {
        const replace = i === 0 ? null : variantReplace(def, major);
        return replace ? { ...f, replace } : f;
      }),
    });
  }
  return out.sort((a, b) => VARIANT_KINDS.indexOf(a.kind) - VARIANT_KINDS.indexOf(b.kind) || b.forms[1]!.count - a.forms[1]!.count);
}
