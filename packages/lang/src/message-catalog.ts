/**
 * 日本語の診断・エラーメッセージを英語へ変換する軽量メッセージカタログ（gettext と同様に原文パターンをキーとする）。
 * `{0}` や `{1}` は識別子やパスなどのプレースホルダを表し、英語側で語順を入れ替えられる。
 * メッセージ生成側（数百か所）を変更せず、英語 UI を表示する側（Studio やデスクトップ版の書き出し処理）のみが参照する（ゲーム本体にはバンドルされない）。
 * 原文変更時のカタログ更新漏れは `test/diagnostics-en.test.ts` で自動検証する。
 */

/**
 * `[日本語パターン, 英語パターン]` のペア。
 * 英語側で `{0|file}` のように記述すると数値と名詞を展開し、値が `"1"` ちょうどのとき単数形、それ以外（`"2"` や `"1 or more"` など）では複数形にする
 * （例: `"1 file"`, `"2 files"`。不規則変化は `{0|entry|entries}` のように指定する）。
 */
export type CatalogEntry = readonly [ja: string, en: string];

interface Compiled {
  re: RegExp;
  en: string;
  /** プレースホルダを除いた固定文字列部分の長さ（より具体的な長いパターンから順に試行するために使う）。 */
  literal: number;
}

const JAPANESE = /[぀-ヿ㐀-鿿]/;

/** 文字列に日本語の文字（かな、漢字など）が含まれるか判定する。 */
export const hasJapanese = (text: string): boolean => JAPANESE.test(text);

function compile([ja, en]: CatalogEntry): Compiled {
  const parts = ja.split(/\{\d+\}/);
  const names = [...ja.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let source = escape(parts[0]!);
  // 英語パターン側の {n} は、原文での出現順インデックスではなく原文に記述された番号 n に対応するキャプチャを参照する
  const order: number[] = [];
  names.forEach((n, i) => {
    order[n] = i + 1;
    source += `(.+?)${escape(parts[i + 1]!)}`;
  });
  const mapped = en.replace(/\{(\d+)(?:\|([^|}]+)(?:\|([^}]+))?)?\}/g, (_m, n: string, one?: string, many?: string) =>
    one === undefined ? `\u0000${order[Number(n)] ?? 0}\u0000` : `\u0000${order[Number(n)] ?? 0}\u0001${one}\u0001${many ?? `${one}s`}\u0000`,
  );
  return { re: new RegExp(`^${source}$`, "su"), en: mapped, literal: parts.join("").length };
}

/** カタログ定義配列から翻訳関数を生成する（一致するパターンがない場合は null を返す。正規表現テーブルは初回呼び出し時に遅延構築する）。 */
export function createTranslator(entries: readonly CatalogEntry[]): (text: string) => string | null {
  let table: Compiled[] | null = null;
  const translate = (text: string, depth: number): string | null => {
    table ??= entries.map(compile).sort((a, b) => b.literal - a.literal);
    for (const c of table) {
      const m = c.re.exec(text);
      if (!m) continue;
      return c.en.replace(/\u0000(\d+)(?:\u0001([^\u0000\u0001]*)\u0001([^\u0000]*))?\u0000/g, (_s, i: string, one?: string, many?: string) => {
        const value = part(m[Number(i)] ?? "", depth);
        return one === undefined ? value : `${value} ${value.trim() === "1" ? one : many}`;
      });
    }
    // 改行を含む複数行テキストは行単位で翻訳を試みる（「〜できませんでした\n詳細理由」の2行目などは未一致ならそのまま残す）
    if (text.includes("\n")) {
      const lines = text.split("\n");
      const done = lines.map((l) => translate(l, depth));
      return done.some((l) => l !== null) ? done.map((l, i) => l ?? lines[i]!).join("\n") : null;
    }
    return null;
  };
  /** プレースホルダへ差し込む引数値の変換。内部に日本語の語句（「数値」など）があれば再帰翻訳し、識別子はそのまま残し、日本語の読点・中点区切りは英語のカンマ区切りに変換する。 */
  const part = (value: string, depth: number): string => {
    const trimmed = value.trim();
    if (!hasJapanese(trimmed) && !/[、・]/.test(trimmed)) return value;
    const done = depth < 4 ? translate(trimmed, depth + 1) : null;
    return (done ?? trimmed).replace(/[、・]/g, ", ");
  };
  return (text) => translate(text, 0);
}
