/**
 * スタッフロール（@staff-roll）の本文フォーマットとパーサー。
 * @staff-roll 行と @end 行の間のインラインブロック、または data/ 配下の JSON（文字列配列）で同じ記法を使用する。
 *
 * - `# 見出し`: セクション見出し（役職名やグループ名）
 * - 空行: 縦方向の余白（gap）
 * - `{img パス}` または `{img パス 高さ}` のみの行: 画像表示（image ディレクトリ基準、高さは px）
 * - それ以外の行: 担当者名などの通常テキスト（先頭の `\#` はリテラルの `#` として表示）
 */
export type CreditLine = { kind: "heading"; text: string } | { kind: "text"; text: string } | { kind: "gap" } | { kind: "image"; path: string; height?: number };

/** スタッフロールの行配列をパースして CreditLine の配列に変換する。 */
export function parseCredits(lines: readonly string[]): CreditLine[] {
  const out: CreditLine[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") {
      out.push({ kind: "gap" });
      continue;
    }
    const heading = /^# (.+)$/.exec(line);
    if (heading) {
      out.push({ kind: "heading", text: heading[1]!.trim() });
      continue;
    }
    const image = /^\{img ([^\s{}]+)(?: (\d+(?:\.\d+)?))?\}$/.exec(line);
    if (image) {
      out.push({ kind: "image", path: image[1]!, ...(image[2] !== undefined ? { height: Number(image[2]) } : {}) });
      continue;
    }
    out.push({ kind: "text", text: line.startsWith("\\#") ? line.slice(1) : line });
  }
  return out;
}

/**
 * 対応する @end までの後続行を生テキストブロックとして持つコマンドか判定する（@html、および file= パラメータを持たない @staff-roll）。
 * rest にはコマンド名より後ろのパラメータ文字列を渡す。構文解析、フォーマッタ、シンタックスハイライト、ブロック表示で共通の判定ルールとして使用する。
 */
export function opensBody(name: string, rest: string): boolean {
  if (name === "html") return true;
  if (name !== "staff-roll") return false;
  // トップレベルのパラメータとして file= が指定されている場合のみインライン本文を持たない。文字列リテラルや (式) の内部に " file=" が含まれていてもパラメータとはみなさない
  // （例: `@staff-roll title="私の file=1"` のような記述で後続のスタッフロール本文を通常シナリオ行と誤認しないようにするため）
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quoted && c === "\\") {
      i++;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (i === 0 || /\s/.test(rest[i - 1]!)) && rest.startsWith("file=", i)) return false;
  }
  return true;
}
