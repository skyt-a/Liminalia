import { parseInline, plainInline, type InlineToken } from "./inline.ts";
import { speechLine, textContent, type LineInfo } from "./lines.ts";

/**
 * シーン範囲から校正・AI 共有用のプレーン本文テキストを抽出する。コマンド・コメント・ラベル・空行・マクロ定義内を除外し、
 * 台詞は `話者名「台詞」`（その行の {name …} 指定があればその表示名）、地の文はそのまま、選択肢は option プレフィックス付きで 1 行ずつ出力する。
 * インライン記法はルビを `親文字《よみ》`（収録用の台本と同じ形式）、改行を実改行、式埋め込みを `［式］` に変換し、クリック待ちやインラインコマンドは除去する。
 */
export function sceneText(lines: readonly string[], table: readonly LineInfo[], from: number, to: number, option: string): string {
  const out: string[] = [];
  for (let l = Math.max(1, from); l <= Math.min(to, lines.length); l++) {
    const info = table[l - 1];
    if (!info || info.inDefine) continue;
    const line = lines[l - 1] ?? "";
    if (info.kind === "say" || info.kind === "prose") {
      const body = render(parseInline(textContent(line, info).text));
      if (info.kind === "prose") out.push(body);
      else out.push(speechLine(info.display !== undefined ? plainInline(parseInline(info.display)) : (info.name ?? ""), body));
    } else if (info.kind === "option") {
      const t = line.trim();
      const arrow = t.lastIndexOf(" -> ");
      const text = t.startsWith("- ") ? t.slice(2, arrow < 0 ? undefined : arrow).trim() : "";
      if (text) out.push(`${option}${render(parseInline(text))}`);
    }
  }
  return out.join("\n");
}

function render(tokens: readonly InlineToken[]): string {
  return tokens
    .map((t) => {
      switch (t.kind) {
        case "text":
          return t.text;
        case "ruby":
          return `${t.base}《${t.ruby}》`;
        case "br":
          return "\n";
        case "value":
          return `［${t.expr}］`;
        case "styled":
          return render(t.children);
        default:
          return "";
      }
    })
    .join("");
}

/** 指定ラベル（空文字ならファイル先頭から最初のラベル直前まで）のシーン行範囲 `[from, to]`（1 始まり）を返す。該当ラベルが無ければ null。 */
export function sceneRange(table: readonly LineInfo[], label: string): { from: number; to: number } | null {
  const labels = table.flatMap((info, i) => (info.kind === "label" && !info.inDefine ? [{ name: info.name, line: i + 1 }] : []));
  if (label === "") return { from: 1, to: (labels[0]?.line ?? table.length + 1) - 1 };
  const at = labels.findIndex((l) => l.name === label);
  if (at < 0) return null;
  return { from: labels[at]!.line, to: (labels[at + 1]?.line ?? table.length + 1) - 1 };
}
