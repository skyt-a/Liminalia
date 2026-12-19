import { format } from "node:util";
import { translateDiagnosticText } from "@liminalia/lang/diagnostics-en";
import type { CatalogEntry } from "@liminalia/lang/message-catalog";
import { englishBuildLine } from "@liminalia/project/build-lines-en";
import { LIM_MESSAGES_EN } from "./messages-en.ts";

/**
 * CLI コンソール出力の英語変換レイヤー（出力言語が英語のときに有効化。output-language.ts 参照）。
 * - 各コマンド内の console.log や例外メッセージ自体は日本語のまま維持し、出力直前にメッセージ辞書（messages-en.ts、ビルド進捗行は @liminalia/project の build-lines-en.ts）で 1 行ずつ英語に置換する。
 * - 辞書に一致しない行（プロジェクト固有のシナリオ本文、外部ツールの出力、元から英語の行）はそのまま出力する。
 * - 日本語メッセージと英語辞書の整合性は test/english-output.test.ts で検証している。
 */

interface Compiled {
  re: RegExp;
  /** 英語テンプレート文字列。\u0000n\u0000 は正規表現キャプチャ n 番の展開位置、\u0000n\u0001単数形\u0001複数形\u0000 は数値に応じた単複変化付き展開位置を表す。 */
  en: string;
  /** プレースホルダを除いた固定文字列部分の長さ（より具体的で長いパターンから優先してマッチさせるためのソートキー）。 */
  literal: number;
}

/** 日本語文字および全角括弧・句読点にマッチする正規表現（「dist/game（1 MB）」のようにかな・漢字を含まなくても全角括弧を英語表記へ変換するため）。 */
const JAPANESE = /[぀-ヿ㐀-鿿（）「」『』、。]/;

function compile([ja, en]: CatalogEntry): Compiled {
  const parts = ja.split(/\{\d+\}/);
  const names = [...ja.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let source = escape(parts[0]!);
  const order: number[] = [];
  // プレースホルダ部分は空文字にもマッチさせる（「（3 ページ、5 秒{3}）」の {3} のように補足テキストが省略されるケースに対応）
  names.forEach((n, i) => {
    order[n] = i + 1;
    source += `(.*?)${escape(parts[i + 1]!)}`;
  });
  const mapped = en.replace(/\{(\d+)(?:\|([^|}]+)(?:\|([^}]+))?)?\}/g, (_m, n: string, one?: string, many?: string) =>
    one === undefined ? `\u0000${order[Number(n)] ?? 0}\u0000` : `\u0000${order[Number(n)] ?? 0}\u0001${one}\u0001${many ?? `${one}s`}\u0000`,
  );
  return { re: new RegExp(`^${source}$`, "su"), en: mapped, literal: parts.join("").length };
}

let table: Compiled[] | null = null;

/**
 * 単一テキストを辞書に基づいて英訳する（一致するパターンが無ければ null）。
 * 複数パターンにマッチする場合は、変換後に日本語文字が残らないものを優先する（「{0} がありません」のような短いパターンが長文の一部に部分マッチするのを防ぐため）。
 */
function translate(text: string, depth: number): string | null {
  table ??= LIM_MESSAGES_EN.map(compile).sort((a, b) => b.literal - a.literal);
  let first: string | null = null;
  for (const c of table) {
    const m = c.re.exec(text);
    if (!m) continue;
    const done = c.en.replace(/\u0000(\d+)(?:\u0001([^\u0000\u0001]*)\u0001([^\u0000]*))?\u0000/g, (_s, i: string, one?: string, many?: string) => {
      const value = part(m[Number(i)] ?? "", depth);
      return one === undefined ? value : `${value} ${value.trim() === "1" ? one : many}`;
    });
    if (!JAPANESE.test(done)) return done;
    first ??= done;
  }
  // ビルド進捗およびビルド中の lim check 出力行の変換（Studio のビルド画面と共通の辞書を使用）
  const built = englishBuildLine(text);
  if (built !== text && !JAPANESE.test(built)) return built;
  // メッセージ内に埋め込まれた診断テキスト（「構文エラーがあります（3 行目: …）」の … 部分など）を @liminalia/lang の診断辞書で変換する
  const diagnostic = translateDiagnosticText(text);
  if (diagnostic !== null && !JAPANESE.test(diagnostic)) return diagnostic;
  return first ?? (built !== text ? built : diagnostic);
}

/**
 * プレースホルダにキャプチャされた部分文字列を再帰的に翻訳する。
 * 「、」や「 / 」で区切られたリストは、全要素が翻訳可能（または元から日本語を含まない）な場合に限り要素ごとに翻訳し、作品の本文や固有名詞の日本語はそのまま保持する。
 */
function part(value: string, depth: number): string {
  if (!JAPANESE.test(value) && !value.includes("、")) return value;
  const trimmed = value.trim();
  if (depth < 4) {
    const whole = translate(trimmed, depth + 1);
    if (whole !== null) return value.replace(trimmed, whole);
    // 区切り文字（「、」または「 / 」）で並んだ項目リストを要素単位で翻訳する
    for (const [sep, en] of [["、", ", "], [" / ", " / "]] as const) {
      if (!trimmed.includes(sep)) continue;
      const items = trimmed.split(sep).map((item) => (JAPANESE.test(item) ? translate(item.trim(), depth + 1) : item));
      if (items.every((item) => item !== null)) return value.replace(trimmed, items.join(en));
    }
  }
  return value;
}

/** 行頭の空白・プレフィックス記号（「● 」「- 」「→ 」「lim: 」「lim <cmd>: 」、GitHub Actions アノテーション「::error …::」、キャリッジリターン「\r」）と本文を分離する正規表現。 */
const HEAD = /^(\r?\s*(?:(?:● |- |→ )|lim(?: [A-Za-z][A-Za-z0-9-]*)?: |::(?:error|warning|notice)[^:]*::)?\s*)(.*?)(\s*)$/su;

/** 1 行のテキストを英語に変換する。辞書に一致しなければ元の文字列をそのまま返す。 */
export function englishLine(line: string): string {
  if (!JAPANESE.test(line)) return line;
  const m = HEAD.exec(line);
  const head = m?.[1] ?? "";
  const body = m?.[2] ?? line;
  const tail = m?.[3] ?? "";
  if (body === "") return line;
  const done = translate(body, 0);
  return done === null ? line : `${head}${done}${tail}`;
}

/** 文字列が JSON 出力（--json フラグ時のオブジェクトまたは配列）かどうか判定する。 */
function isJson(text: string): boolean {
  if (!/^\s*[{[]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    // JSON としてパースできない文字列（「[プラグイン] …」など角括弧始まりの通常文）は翻訳対象とする
    return false;
  }
}

/** テキスト（複数行可）を英語に変換する。複数行全体で辞書エントリに一致すればそれを使い、無ければ行単位で変換する。JSON 出力は変換しない。 */
export function englishText(text: string): string {
  if (!JAPANESE.test(text)) return text;
  if (isJson(text)) return text;
  if (!text.includes("\n")) return englishLine(text);
  // 複数行パターンとして全体一致し日本語が残らない場合はそれを返し、それ以外は先頭・末尾の改行や空行を維持したまま 1 行ずつ変換する
  const trimmed = text.trim();
  const whole = translate(trimmed, 0);
  if (whole !== null && !JAPANESE.test(whole)) {
    const start = text.indexOf(trimmed);
    return `${text.slice(0, start)}${whole}${text.slice(start + trimmed.length)}`;
  }
  return text.split("\n").map(englishLine).join("\n");
}

/** グローバルの console に英語出力フック（installEnglishOutput）が適用済みかどうか。 */
let english = false;

/** キャリッジリターン（\r）で同一行を上書き更新する進捗表示を書き出す（console を経由しないためここで直接英語変換を適用する）。 */
export function writeProgress(text: string): void {
  process.stdout.write(`\r${english ? englishLine(text) : text}`);
}

/**
 * target（既定はグローバル console）の log / info / warn / error / debug メソッドをラップし、出力テキストを自動的に英語へ変換する。
 * なお process.stdout.write でシナリオ本文やリファレンスを直接標準出力へ書き出すコマンド（lim prose extract, lim reference など）には影響しない。
 */
export function installEnglishOutput(target: Pick<Console, "log" | "info" | "warn" | "error" | "debug"> = console): void {
  if (target === console) english = true;
  for (const name of ["log", "info", "warn", "error", "debug"] as const) {
    const original = target[name].bind(target);
    target[name] = (...args: unknown[]) => {
      if (args.length === 0) return original();
      // 引数が文字列・数値のみで構成される場合のみ翻訳を適用し、オブジェクト等が渡された場合は標準のインスペクト出力をそのまま維持する
      if (args.every((a) => typeof a === "string" || typeof a === "number")) return original(englishText(format(...args)));
      return original(...args);
    };
  }
}
