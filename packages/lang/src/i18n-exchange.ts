import type { Inline, Script } from "./ast.ts";
import { translatableOccurrences, translationKeyKind, type TranslationFile, type UiTranslation } from "./i18n.ts";
import { parseInline, plainText, printInline } from "./inline.ts";
import type { Registry } from "./registry.ts";
import { parseCsv, toCsv } from "./voice-script.ts";

/**
 * 翻訳データのエクスポートとインポート。翻訳ファイル（lang/<言語>.json）を翻訳者が扱いやすい CSV または XLIFF 1.2 形式で書き出し、翻訳済みのデータをインポートする。
 * - CSV 列: key, kind（line / choice / command / setting / speaker / ui）, speaker（コマンドや設定テキストの場合は対象箇所のラベル）, source, translation, previous_source, previous_translation, context。
 * - インポート時はキーで照合し、エクスポート後に原文が変わっていた項目は上書きせず changedKeys として返す。本文行と選択肢の訳文は .lim のインライン構文を検証し、構文エラーがある場合は反映せずエラー位置を返す。
 * - シーン別翻訳（contexts）は元エントリの直後に `キー#シーン名` の行として出力する（訳文が空の場合は共通の訳文にフォールバックする）。
 * - システム UI 文言（ui、日本語と英語以外の言語のみ）は `ui:title.start` のようなキーで出力し、英語を原文（source）とする。
 *
 * XLIFF では CAT ツールがインライン記法を壊さないよう以下の XML 要素へ変換する:
 * - `{br}`, `{click}`, `{noclick}` → `<x/>`
 * - `{r …}`, `{= …}`, `{@…}`, `{img …}` → 内容ごと `<ph>`
 * - 装飾等の囲み記法（`{b …}`, `{c …}` など）→ `<g>`
 * note 要素には話者、シーン名、ファイルと行番号、前後の行、原文文字数の目安を出力する。
 */
export const EXCHANGE_HEADER = ["key", "kind", "speaker", "source", "translation", "previous_source", "previous_translation", "context"] as const;

/** 翻訳対象テキストの出現位置と周辺文脈（CSV の context 列や XLIFF の note に出力する。exchangeContext で収集）。 */
export interface ExchangePlace {
  /** シナリオ名（scenario フォルダからの相対パス、拡張子なし）。 */
  file: string;
  line: number;
  /** シーン名（直前のラベル名。ラベルより前は ""）。 */
  scene: string;
  /** 直前および直後の本文行（話者名付き。長文は省略）。 */
  before?: string;
  after?: string;
}

/** 翻訳キーから出現位置・周辺文脈へのマップ。 */
export type ExchangeContext = ReadonlyMap<string, ExchangePlace>;

/** CSV / XLIFF エクスポート時のオプション。 */
export interface ExchangeOptions {
  /** 各キーの出現位置・周辺文脈マップ（XLIFF の note や CSV の context 列に出力する）。 */
  context?: ExchangeContext;
  /** 未翻訳の項目のみを書き出すか（changed と同時指定時はいずれかに該当する項目）。 */
  untranslated?: boolean;
  /** 翻訳後に原文が変更された項目（previous 付き項目および translatedFrom 付き項目）のみを書き出すか。 */
  changed?: boolean;
  /** XLIFF の note や CSV の context 列に出力するラベル言語（既定値 "ja"）。 */
  noteLanguage?: "ja" | "en";
}

/** 前後の文脈行を切り詰める最大文字数。 */
const NEIGHBOR_MAX = 80;

/** シナリオ AST から各翻訳キーの初出位置と前後の本文行を収集する。 */
export function exchangeContext(scripts: ReadonlyMap<string, Script>, registry?: Registry): Map<string, ExchangePlace> {
  const out = new Map<string, ExchangePlace>();
  const clip = (s: string) => ([...s].length > NEIGHBOR_MAX ? `${[...s].slice(0, NEIGHBOR_MAX).join("")}…` : s);
  for (const name of [...scripts.keys()].sort()) {
    const all = translatableOccurrences(scripts.get(name)!, registry);
    const shown = all.map((o) => (o.kind === "line" ? `${o.speaker ?? ""}${o.source}` : o.kind === "option" ? `- ${o.source}` : null));
    for (let i = 0; i < all.length; i++) {
      const o = all[i]!;
      if (out.has(o.key)) continue;
      let before: string | undefined;
      let after: string | undefined;
      for (let j = i - 1; j >= 0 && before === undefined; j--) before = shown[j] ?? undefined;
      for (let j = i + 1; j < all.length && after === undefined; j++) after = shown[j] ?? undefined;
      out.set(o.key, { file: name, line: o.line, scene: o.context, ...(before !== undefined ? { before: clip(before) } : {}), ...(after !== undefined ? { after: clip(after) } : {}) });
    }
  }
  return out;
}

type RowKind = "line" | "choice" | "command" | "setting" | "speaker" | "ui";

interface Row {
  key: string;
  kind: RowKind;
  speaker: string;
  source: string;
  text: string;
  prevSource: string;
  prevText: string;
  /** シーン別翻訳行（`キー#シーン名`）の対象シーン名。 */
  context?: string;
  /** 翻訳後に原文が変更されているか。 */
  changed: boolean;
  /** 出現位置マップ（ExchangeContext）を引くための基底キー（シーン別翻訳行では `#シーン名` を除いた元キー）。 */
  base: string;
}

/** .lim のインライン構文としてパース・検証する行種別か（本文行と選択肢）。 */
const markup = (kind: RowKind) => kind === "line" || kind === "choice";

/** 翻訳ファイルをエクスポート用のフラットな行配列へ展開する。話者名は `"speaker:名前"`、システム UI 文言は `"ui:キー"`、シーン別翻訳は `"キー#シーン名"` をキーとする。 */
function entries(file: TranslationFile): Row[] {
  const kindOf = (key: string, speaker: string | undefined): RowKind => {
    const kind = translationKeyKind(key);
    return kind === "arg" ? "command" : kind === "text" ? "setting" : kind === "option" || speaker === "choice" ? "choice" : "line";
  };
  const out: Row[] = [];
  for (const [name, text] of Object.entries(file.speakers ?? {})) out.push({ key: `speaker:${name}`, kind: "speaker", speaker: "", source: name, text, prevSource: "", prevText: "", changed: false, base: `speaker:${name}` });
  for (const [key, e] of Object.entries(file.lines ?? {})) {
    const from = typeof e.translatedFrom === "string" && e.text !== "" ? e.translatedFrom : null;
    const row: Row = {
      key,
      kind: kindOf(key, e.speaker),
      speaker: e.speaker === "choice" ? "" : (e.speaker ?? e.note ?? ""),
      source: e.source,
      text: e.text,
      prevSource: from ?? e.previous?.source ?? "",
      prevText: from !== null ? e.text : (e.previous?.text ?? ""),
      changed: from !== null || !!e.previous,
      base: key,
    };
    out.push(row, ...Object.entries(e.contexts ?? {}).map(([context, text]) => ({ ...row, key: `${key}#${context}`, text, prevSource: "", prevText: "", context, changed: false })));
  }
  for (const [key, value] of Object.entries(file.ui ?? {})) {
    // source を持たない文字列直書きの UI 訳（英語プロジェクトでの文言上書きなど）は翻訳元の原文がないためエクスポート対象外とする
    if (!value || typeof value !== "object" || typeof value.source !== "string") continue;
    const from = typeof value.translatedFrom === "string" && value.text !== "" ? value.translatedFrom : null;
    out.push({ key: `ui:${key}`, kind: "ui", speaker: "", source: value.source, text: value.text ?? "", prevSource: from ?? "", prevText: from !== null ? value.text : "", changed: from !== null, base: `ui:${key}` });
  }
  return out;
}

/** エクスポート対象の行をフィルタリングする（untranslated / changed 指定時。シーン別翻訳行は親エントリが出力対象の場合のみ含める）。 */
function selected(file: TranslationFile, o: ExchangeOptions): Row[] {
  const rows = entries(file);
  if (!o.untranslated && !o.changed) return rows;
  const want = (r: Row) => (o.untranslated === true && r.text === "") || (o.changed === true && r.changed);
  const keep = new Set(rows.filter((r) => r.context === undefined && want(r)).map((r) => r.base));
  return rows.filter((r) => keep.has(r.base));
}

const NOTE_WORDS = {
  ja: {
    speaker: "話者",
    kind: "種類",
    kinds: { line: "地の文", choice: "選択肢", command: "コマンドの文字", setting: "プロジェクト設定の文字", speaker: "話者名", ui: "システム画面の文言" },
    scene: "シーン",
    sceneContext: (s: string) => `シーン: ${s}（空ならシーンに分けない訳を使う）`,
    position: (file: string, line: number) => `位置: ${file}.lim ${line} 行目`,
    before: "前の行",
    after: "次の行",
    length: (n: number) => `長さの目安: 原文 ${n} 字`,
    uiLength: (n: number) => `長さの目安: 英語で ${n} 字（ボタンや見出しに収まる長さに）`,
    previous: (s: string, t: string) => `前の原文: ${s} / 前の訳: ${t}`,
    translatedFrom: (s: string) => `訳したときの原文: ${s}（原文が変わりました。訳を確認してください）`,
  },
  en: {
    speaker: "Speaker",
    kind: "Kind",
    kinds: { line: "Narration", choice: "Choice", command: "Command text", setting: "Project setting text", speaker: "Speaker name", ui: "System screen text" },
    scene: "Scene",
    sceneContext: (s: string) => `Scene: ${s} (if empty, the translation without a scene is used)`,
    position: (file: string, line: number) => `Position: ${file}.lim line ${line}`,
    before: "Previous line",
    after: "Next line",
    length: (n: number) => `Length: ${n} ${n === 1 ? "character" : "characters"} in the source`,
    uiLength: (n: number) => `Length: ${n} ${n === 1 ? "character" : "characters"} in English (short enough for buttons and headings)`,
    previous: (s: string, t: string) => `Previous source: ${s} / Previous translation: ${t}`,
    translatedFrom: (s: string) => `Translated from: ${s} (the source changed; check the translation)`,
  },
} as const;

/** 原文の文字数を返す（本文行と選択肢はインライン構文を除いた表示文字数）。 */
function sourceLength(r: Row): number {
  if (!markup(r.kind)) return [...r.source].length;
  const { content, errors } = parseInline(r.source);
  return [...(errors.length > 0 ? r.source : plainText(content))].length;
}

/** 項目に添える補足情報（話者、シーン、位置、前後の行、文字数の目安、変更前の原文と旧訳）を組み立てる。CSV の context 列用（forTable=true）では専用列がある話者と旧原文を省く。 */
function noteLines(r: Row, o: ExchangeOptions, forTable: boolean): string[] {
  const w = NOTE_WORDS[o.noteLanguage ?? "ja"];
  const place = r.kind === "speaker" || r.kind === "ui" ? undefined : o.context?.get(r.base);
  const out: string[] = [];
  if (!forTable) {
    // 台詞は話者名、コマンドや設定テキストは参照元箇所、それ以外は項目種別を出力する
    if (r.speaker && r.kind === "line") out.push(`${w.speaker}: ${r.speaker}`);
    else if (r.speaker && (r.kind === "command" || r.kind === "setting")) out.push(`${w.kinds[r.kind]}: ${r.speaker}`);
    else out.push(`${w.kind}: ${w.kinds[r.kind]}`);
  }
  if (r.context !== undefined) out.push(w.sceneContext(r.context));
  else if (place?.scene) out.push(`${w.scene}: ${place.scene}`);
  if (place) out.push(w.position(place.file, place.line));
  if (place?.before !== undefined) out.push(`${w.before}: ${place.before}`);
  if (place?.after !== undefined) out.push(`${w.after}: ${place.after}`);
  if (r.kind !== "speaker") out.push(r.kind === "ui" ? w.uiLength(sourceLength(r)) : w.length(sourceLength(r)));
  if (!forTable && r.prevSource) out.push(r.changed && r.prevText === r.text && r.text !== "" ? w.translatedFrom(r.prevSource) : w.previous(r.prevSource, r.prevText));
  return out;
}

export function translationToCsv(file: TranslationFile, options: ExchangeOptions = {}): string {
  return toCsv([[...EXCHANGE_HEADER], ...selected(file, options).map((e) => [e.key, e.kind, e.speaker, e.source, e.text, e.prevSource, e.prevText, noteLines(e, options, true).join("\n")])]);
}

// ---- XLIFF インライン要素のエンコード・デコード ----

const escXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unescXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
/** プレーンテキスト中の `{`, `}`, `\` をバックスラッシュでエスケープし .lim インライン表記へ戻す（inline.ts の printInline と同等）。 */
const escLim = (s: string) => s.replace(/[\\{}]/g, (c) => `\\${c}`);

/** 原文のインライン要素情報（要素 ID → XLIFF タグ種別と元の .lim 記法文字列。`g` の場合は開始部分 `{b ` など）。 */
type Code = { kind: "x" | "ph" | "g"; code: string };

const X_TYPES: Partial<Record<Inline["kind"], string>> = { br: "lb", click: "x-click", noclick: "x-noclick" };
const PH_TYPES: Partial<Record<Inline["kind"], string>> = { ruby: "x-ruby", value: "x-value", command: "x-command", image: "image" };
function groupType(node: Inline): string {
  if (node.kind === "style") return node.style;
  if (node.kind === "emphasis") return "x-dot";
  return `x-${node.kind}`;
}

/**
 * .lim のインライン記法を含むテキストを XLIFF 内部 XML に変換する。
 * source（原文の要素マップ）を渡した場合は原文と同一の記法に同じ id を割り当て、原文に存在しない新規の囲み装飾は `<bpt>` / `<ept>` で出力する。
 * インライン構文エラーがある場合はプレーンテキストとしてエスケープのみ行う。
 */
function encodeInline(text: string, source?: ReadonlyMap<string, Code>): { xml: string; codes: Map<string, Code> } {
  const codes = new Map<string, Code>();
  const { content, errors } = parseInline(text);
  if (errors.some((e) => (e.severity ?? "error") === "error")) return { xml: escXml(text), codes };
  const used = new Set<string>();
  let next = Math.max(0, ...[...(source?.keys() ?? [])].map(Number).filter(Number.isFinite)) + 1;
  const idFor = (code: Code): string | null => {
    if (!source) {
      const id = String(codes.size + 1);
      codes.set(id, code);
      return id;
    }
    for (const [id, c] of source) {
      if (!used.has(id) && c.kind === code.kind && c.code === code.code) {
        used.add(id);
        return id;
      }
    }
    return null;
  };
  const fresh = () => String(next++);
  const walk = (nodes: readonly Inline[]): string =>
    nodes
      .map((n) => {
        if (n.kind === "text") return escXml(escLim(n.text));
        const raw = printInline([n]);
        if (X_TYPES[n.kind]) return `<x id="${idFor({ kind: "x", code: raw }) ?? fresh()}" ctype="${X_TYPES[n.kind]}" equiv-text="${escXml(raw)}"/>`;
        if (PH_TYPES[n.kind]) return `<ph id="${idFor({ kind: "ph", code: raw }) ?? fresh()}" ctype="${PH_TYPES[n.kind]}">${escXml(raw)}</ph>`;
        if ("children" in n) {
          const head = printInline([{ ...n, children: [] } as Inline]).slice(0, -1);
          const id = idFor({ kind: "g", code: head });
          if (id !== null) return `<g id="${id}" ctype="${groupType(n)}">${walk(n.children)}</g>`;
          const own = fresh();
          return `<bpt id="${own}">${escXml(head)}</bpt>${walk(n.children)}<ept id="${own}">}</ept>`;
        }
        return escXml(raw);
      })
      .join("");
  return { xml: walk(content), codes };
}

/** XLIFF の `<source>` / `<target>` 内部 XML を .lim のインライン表記に復元する。codes は原文側の要素マップ。復元できないタグは errors に記録する。 */
function decodeInline(xml: string, codes: ReadonlyMap<string, Code>): { text: string; errors: string[] } {
  const errors: string[] = [];
  let out = "";
  const tag = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const attr = (attrs: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)?.slice(1).find((v) => v !== undefined);
  let at = 0;
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    out += unescXml(xml.slice(at, m.index));
    at = tag.lastIndex;
    const [, close, name, attrs = "", self] = m;
    const id = attr(attrs, "id");
    switch (name) {
      case "x": {
        const c = id !== undefined ? codes.get(id) : undefined;
        const equiv = attr(attrs, "equiv-text");
        if (c?.kind === "x") out += c.code;
        else if (equiv !== undefined) out += unescXml(equiv);
        else errors.push(`<x id="${id ?? ""}"/> は原文にない要素です`);
        break;
      }
      case "ph":
      case "bpt":
      case "ept":
      case "it": {
        if (close || self) break;
        const end = xml.indexOf(`</${name}>`, at);
        if (end < 0) {
          errors.push(`<${name}> が閉じていません`);
          at = xml.length;
          tag.lastIndex = xml.length;
          break;
        }
        // 内部の `<sub>` などの補助タグは除去し、元の .lim 記法テキストのみを取り出す
        out += unescXml(xml.slice(at, end).replace(/<[^>]*>/g, ""));
        at = end + name.length + 3;
        tag.lastIndex = at;
        break;
      }
      case "g": {
        if (self) break;
        if (close) {
          out += "}";
          break;
        }
        const c = id !== undefined ? codes.get(id) : undefined;
        if (c?.kind === "g") out += c.code;
        else errors.push(`<g id="${id ?? ""}"> は原文にない要素です`);
        break;
      }
      // CAT ツールが付与するセグメントマーカー `<mrk>` はタグのみ外して内部テキストを残す
      case "mrk":
        break;
      default:
        errors.push(`<${close}${name}> は読めない要素です`);
    }
  }
  out += unescXml(xml.slice(at));
  return { text: out, errors };
}

export function translationToXliff(file: TranslationFile, sourceLanguage: string, options: ExchangeOptions = {}): string {
  const units = selected(file, options).map((e) => {
    const note = noteLines(e, options, false).join("\n");
    const source = markup(e.kind) ? encodeInline(e.source) : { xml: escXml(e.source), codes: new Map<string, Code>() };
    const target = e.text === "" ? "" : markup(e.kind) ? encodeInline(e.text, source.codes).xml : escXml(e.text);
    const state = e.text === "" ? ' state="needs-translation"' : e.changed && e.context === undefined ? ' state="needs-review-translation"' : "";
    return `      <trans-unit id="${escXml(e.key)}" xml:space="preserve">\n        <source>${source.xml}</source>\n        <target${state}>${target}</target>\n        <note>${escXml(note)}</note>\n      </trans-unit>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">\n  <file original="liminalia" source-language="${escXml(sourceLanguage)}" target-language="${escXml(file.language)}" datatype="plaintext">\n    <body>\n${units.join("\n")}\n    </body>\n  </file>\n</xliff>\n`;
}

// ---- 翻訳データのインポート ----

/** インポート元データ内での項目位置。CSV は行番号（row: ヘッダーを1行目とするスプレッドシート行番号）、XLIFF はファイル行番号（line）、配列渡し（applyTranslationEntries）はインデックス（index: 0始まり）。 */
export type ExchangeAt = { row: number } | { line: number } | { index: number };

/** パースしたインポート元の1項目。XLIFF の場合は `<source>` / `<target>` の内部 XML のまま保持し、適用時に原文の要素マップと照合して .lim 記法へ復元する。source が null の場合は原文の一致チェックを行わない。 */
interface TableRow {
  source: string | null;
  text: string;
  at: ExchangeAt;
  xliff: boolean;
}

/** CSV または XLIFF 文字列をパースし、翻訳キーからインポート項目へのマップを返す。 */
function readTable(text: string): Map<string, TableRow> {
  const out = new Map<string, TableRow>();
  if (/^\s*(?:<\?xml|<xliff)/.test(text)) {
    let at = 0;
    let line = 1;
    for (const m of text.matchAll(/<trans-unit\b[^>]*\bid="([^"]*)"[^>]*>([\s\S]*?)<\/trans-unit>/g)) {
      const source = /<source[^>]*>([\s\S]*?)<\/source>/.exec(m[2]!)?.[1] ?? "";
      const target = /<target[^>]*>([\s\S]*?)<\/target>/.exec(m[2]!)?.[1] ?? "";
      for (; at < m.index; at++) if (text[at] === "\n") line++;
      out.set(unescXml(m[1]!), { source, text: target, at: { line }, xliff: true });
    }
    return out;
  }
  const [head, ...rows] = parseCsv(text.replace(/^﻿/, ""));
  const col = (name: string) => head?.indexOf(name) ?? -1;
  const [k, s, t] = [col("key"), col("source"), col("translation")];
  if (k < 0 || s < 0 || t < 0) throw new Error("表の 1 行目に key、source、translation の列がありません");
  rows.forEach((r, i) => {
    if (r[k]) out.set(r[k]!, { source: r[s] ?? "", text: r[t] ?? "", at: { row: i + 2 }, xliff: false });
  });
  return out;
}

/** 構文エラー等で反映を拒否した訳文、または警告付きの訳文。at は入力データ上の位置（row / line / index）、column は訳文内の文字位置を表す。 */
export interface ExchangeRejected {
  key: string;
  at: ExchangeAt;
  column?: number;
  message: string;
}

export interface ExchangeResult {
  file: TranslationFile;
  applied: number;
  /** エクスポート後にシナリオ等の原文が変更されていたため反映をスキップした件数とキー一覧。 */
  changedSource: number;
  changedKeys: string[];
  /** 現在の翻訳ファイルに存在しない未知のキーの件数。 */
  unknown: number;
  /** インライン構文エラー等のため反映しなかった訳文の一覧。 */
  rejected: ExchangeRejected[];
  /** 反映したものの、原文に含まれるインラインコマンド（`{@voice …}` など）が欠落している訳文の警告一覧。 */
  warnings: ExchangeRejected[];
}

/** インライン AST 内に含まれるすべてのコマンド名を収集する。 */
function commandNames(content: readonly Inline[], out: string[] = []): string[] {
  for (const n of content) {
    if (n.kind === "command") out.push(n.name);
    else if ("children" in n) commandNames(n.children, out);
  }
  return out;
}

/**
 * CSV または XLIFF に記入された訳文を翻訳ファイルへインポートする。
 * - キーで照合し、現在の原文と一致しない項目（エクスポート後にシナリオが変更された行）は上書きせず changedSource / changedKeys に記録する。
 * - 訳文が空の項目は無視する（既存の訳文を消去しない）。
 * - 本文行と選択肢の訳文はインライン構文を検証し、エラーがある場合は反映せず rejected に位置と理由を返す。
 * - 更新された項目の translatedFrom および previous はクリアする。
 */
export function applyTranslationTable(file: TranslationFile, text: string): ExchangeResult {
  return applyRows(file, readTable(text));
}

/**
 * キー指定の配列から訳文を一括反映する（lim mcp の write_translation 用）。
 * キー形式は CSV と共通（本文行と選択肢は翻訳キー、シーン別翻訳は `キー#シーン名`、話者名は `speaker:名前`、システム UI 文言は `ui:キー`）。
 * source が指定されている場合は現在の原文と異なるときに上書きをスキップする（changedKeys）。インライン構文の検証や旧原文メタデータのクリアは applyTranslationTable と同じ。
 */
export function applyTranslationEntries(file: TranslationFile, items: readonly { key: string; text: string; source?: string }[]): ExchangeResult {
  const rows = new Map<string, TableRow>();
  items.forEach((x, index) => rows.set(x.key, { source: x.source ?? null, text: x.text, at: { index }, xliff: false }));
  return applyRows(file, rows);
}

function applyRows(file: TranslationFile, table: ReadonlyMap<string, TableRow>): ExchangeResult {
  const next: TranslationFile = structuredClone(file);
  const r: ExchangeResult = { file: next, applied: 0, changedSource: 0, changedKeys: [], unknown: 0, rejected: [], warnings: [] };
  const changed = (key: string) => {
    r.changedSource++;
    r.changedKeys.push(key);
  };
  /** 訳文テキストを復元する（XLIFF の場合はインライン XML をデコードする）。エラー時は rejected に追加して null を返す。 */
  const read = (key: string, row: TableRow, xml: string, codes: ReadonlyMap<string, Code>): string | null => {
    if (!row.xliff) return xml;
    const d = decodeInline(xml, codes);
    if (d.errors.length > 0) {
      r.rejected.push({ key, at: row.at, message: d.errors.join("、") });
      return null;
    }
    return d.text;
  };
  for (const [key, row] of table) {
    if (row.text === "") continue;
    if (key.startsWith("speaker:")) {
      const name = key.slice("speaker:".length);
      if (!next.speakers || !(name in next.speakers)) {
        r.unknown++;
        continue;
      }
      const value = read(key, row, row.text, new Map());
      if (value === null || value === "") continue;
      if (next.speakers[name] !== value) r.applied++;
      next.speakers[name] = value;
      continue;
    }
    if (key.startsWith("ui:")) {
      const name = key.slice("ui:".length);
      const now = next.ui?.[name];
      if (!next.ui || now === undefined) {
        r.unknown++;
        continue;
      }
      const source = row.source === null ? null : read(key, row, row.source, new Map());
      const value = read(key, row, row.text, new Map());
      if ((row.source !== null && source === null) || value === null || value === "") continue;
      if (source !== null && typeof now === "object" && now && now.source !== source) {
        changed(key);
        continue;
      }
      if (typeof now === "string") {
        if (now !== value) r.applied++;
        next.ui[name] = value;
      } else {
        if (now.text !== value || now.translatedFrom !== undefined) r.applied++;
        const entry: UiTranslation = { source: now.source, text: value };
        next.ui[name] = entry;
      }
      continue;
    }
    // シーン別翻訳キー（`キー#シーン名`）を基底キーとシーン名に分離する
    const hash = key.lastIndexOf("#");
    const base = hash >= 0 ? key.slice(0, hash) : key;
    const context = hash >= 0 ? key.slice(hash + 1) : null;
    const entry = next.lines?.[base];
    if (!entry || (context !== null && !(context in (entry.contexts ?? {})))) {
      r.unknown++;
      continue;
    }
    const kind = translationKeyKind(base);
    const isMarkup = kind === "line" || kind === "option";
    const codes = isMarkup && row.xliff ? encodeInline(entry.source).codes : new Map<string, Code>();
    if (row.source !== null) {
      const source = read(key, row, row.source, codes);
      if (source === null) {
        r.rejected.pop();
        changed(key);
        continue;
      }
      if (entry.source !== source) {
        changed(key);
        continue;
      }
    }
    const value = read(key, row, row.text, codes);
    if (value === null || value === "") continue;
    if (isMarkup) {
      // .lim のインライン構文としてパース可能か検証する（構文エラーのある訳文は実行時に原文フォールバックになってしまうため反映しない）
      const { content, errors } = parseInline(value);
      const bad = errors.find((e) => (e.severity ?? "error") === "error");
      if (bad) {
        r.rejected.push({ key, at: row.at, column: [...value.slice(0, bad.offset)].length + 1, message: bad.message });
        continue;
      }
      const have = commandNames(content);
      const lost = [...new Set(commandNames(parseInline(entry.source).content).filter((n) => !have.includes(n)))];
      if (lost.length > 0) r.warnings.push({ key, at: row.at, message: `原文の本文中のコマンド ${lost.map((n) => `@${n}`).join(" ")} がありません` });
    }
    if (context !== null) {
      if (entry.contexts![context] !== value) r.applied++;
      entry.contexts![context] = value;
      continue;
    }
    if (entry.text !== value || entry.translatedFrom !== undefined) r.applied++;
    entry.text = value;
    delete entry.previous;
    delete entry.translatedFrom;
  }
  return r;
}

/** 翻訳見積もり用の原文文字数と項目数を集計する（全体および未翻訳分）。 */
export function translationCount(file: TranslationFile): { lines: number; chars: number; untranslatedLines: number; untranslatedChars: number } {
  let lines = 0;
  let chars = 0;
  let untranslatedLines = 0;
  let untranslatedChars = 0;
  for (const e of entries(file)) {
    // シーン別翻訳（contexts）は任意の上書き枠のため件数・文字数に含めない
    if (e.context !== undefined) continue;
    const n = [...e.source].length;
    lines++;
    chars += n;
    if (e.text === "") {
      untranslatedLines++;
      untranslatedChars += n;
    }
  }
  return { lines, chars, untranslatedLines, untranslatedChars };
}
