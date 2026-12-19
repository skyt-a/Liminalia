import type { Inline } from "@liminalia/lang";
import { escapeKsText } from "./ks-line.ts";
import { jsExpression } from "./inverse.ts";

/**
 * .lim の本文（インライン AST ノード列）を .ks の地の文文字列へ逆変換するモジュール。
 *
 * - ルビはベースの .ks の記法に合わせる: `auto`（`auto_ruby` プラグインの `｜親《ルビ》`）、`srb`（`[srb text=ルビ]親[erb]`）、`ruby`（`[ruby text=ルビ]字`）
 * - `{click}` は `[l]`、`{br}` は `[r]`、`{noclick}` は出力なし（行末の `[p]` 省略は呼び出し側で制御）、`{= 式}` は `[emb exp=…]`、`{speed 0ms …}` は `[nowait]…[endnowait]`、`{speed …}` は `[delay speed=…]…[resetdelay]`
 * - `{b}` / `{i}` / `{c}` / `{size}` は `[font …]…[resetfont]`、`{mark}` は `[mark color=…]…[endmark]`
 * - インラインコマンド `{@コマンド}` は `inlineCommand` コールバックに委譲する
 */
export interface RubyStyle {
  kind: "auto" | "srb" | "ruby";
  /** `auto` 記法で使用するルビ開始記号（全角 `｜` または半角 `|`）。 */
  bar: string;
}

export interface TextOptions {
  ruby: RubyStyle;
  /** インラインコマンド `{@…}` を .ks のタグ文字列へ逆変換するコールバック。変換できなければ null を返す。 */
  inlineCommand(node: Extract<Inline, { kind: "command" }>): string | null;
  /** .ks へ逆変換できない要素があった場合に問題を通知するコールバック。 */
  problem(message: string): void;
}

interface Font {
  bold?: boolean;
  italic?: boolean;
  color?: string;
  size?: number;
}

export function inlineToKs(content: readonly Inline[], o: TextOptions): string {
  let out = "";
  const fonts: Font[] = [{}];
  /** 現在出力済みの `[font]` 装飾状態。文字出力前に目標の装飾状態と同期する（`[font]` は属性の追加・上書きのみ可能なため、解除時は `[resetfont]` で一旦リセットする）。 */
  let written: Font = {};
  const fontTag = (f: Font) => {
    const attrs: string[] = [];
    if (f.size !== undefined) attrs.push(`size="${f.size}"`);
    if (f.color !== undefined) attrs.push(`color="${ksColor(f.color)}"`);
    if (f.bold) attrs.push(`bold="true"`);
    if (f.italic) attrs.push(`italic="true"`);
    return attrs.length > 0 ? `[font ${attrs.join(" ")}]` : "";
  };
  const setFont = (f: Font) => {
    if (fontTag(f) === fontTag(written)) return;
    if (fontTag(written) !== "") out += "[resetfont]";
    out += fontTag(f);
    written = f;
  };
  const visit = (nodes: readonly Inline[]) => {
    for (const n of nodes) {
      if (n.kind === "text" || n.kind === "ruby" || n.kind === "value") setFont(fonts.at(-1)!);
      switch (n.kind) {
        case "text":
          out += escapeRuby(escapeKsText(n.text));
          break;
        case "ruby":
          out += ruby(n.base, n.reading, o.ruby);
          break;
        case "click":
          out += "[l]";
          break;
        case "noclick":
          break;
        case "br":
          out += "[r]";
          break;
        case "value":
          out += `[emb exp="${jsExpression(n.source)}"]`;
          break;
        case "speed":
          if (n.perChar === 0) {
            out += "[nowait]";
            visit(n.children);
            out += "[endnowait]";
          } else {
            out += `[delay speed="${n.perChar}"]`;
            visit(n.children);
            out += "[resetdelay]";
          }
          break;
        case "command": {
          const tag = o.inlineCommand(n);
          if (tag === null) o.problem(`本文の中の命令 {@${n.name} …} を .ks のタグに戻せません`);
          else out += tag;
          break;
        }
        case "fx":
          // TyranoScript にはインライン文字エフェクトがないため、エフェクトを外して内部テキストのみ出力する
          o.problem(`本文の文字の動き {fx ${n.effect} …} は .ks に戻せないため、動きを外します`);
          visit(n.children);
          break;
        case "variants":
          // TyranoScript にはインラインのバリエーション出し分け構文がないため、先頭の候補のみ出力する
          o.problem(`本文の出し分け {${n.mode} …} は .ks に戻せないため、一つ目だけを戻します`);
          visit(n.items[0] ?? []);
          break;
        case "mark":
          setFont(fonts.at(-1)!);
          out += `[mark color="${ksColor(n.color)}"]`;
          visit(n.children);
          out += "[endmark]";
          break;
        case "style":
        case "color":
        case "size": {
          const inner: Font = { ...fonts.at(-1)! };
          if (n.kind === "style") inner[n.style] = true;
          else if (n.kind === "color") inner.color = n.color;
          else inner.size = n.size;
          fonts.push(inner);
          visit(n.children);
          fonts.pop();
          break;
        }
      }
    }
  };
  visit(content);
  setFont({});
  return out;
}

/** 本文の末尾ノードが `{noclick}`（クリック待ちなしで次へ進む指定）かどうかを判定する。 */
export function endsWithNoclick(content: readonly Inline[]): boolean {
  return content.at(-1)?.kind === "noclick";
}

function ksColor(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? `0x${color.slice(1).toLowerCase()}` : color;
}

function ruby(base: string, reading: string, style: RubyStyle): string {
  const b = escapeKsText(base);
  if (style.kind === "auto" && !/[《》｜|]/.test(base + reading)) return `${style.bar}${b}《${escapeKsText(reading)}》`;
  if (style.kind === "ruby" && [...base].length === 1) return `[ruby text="${attr(reading)}"]${b}`;
  return `[srb text="${attr(reading)}"]${b}[erb]`;
}

function attr(value: string): string {
  return value.replace(/"/g, "&quot;");
}

/**
 * 地の文に含まれる `｜` / `|` / `《` / `》` が `auto_ruby` プラグインのルビ記法と誤認されないようエスケープする。
 * TyranoScript の字句解析が `\x` を `x` に剥がすため、記法文字の前に `\\` を出力して地の文段階に `\` を1つ残し、`auto_ruby` 側のエスケープ解除に渡す。
 */
function escapeRuby(text: string): string {
  if (!((text.includes("｜") || text.includes("|")) && text.includes("《") && text.includes("》"))) return text;
  return text.replace(/[｜|《》]/g, (c) => `\\\\${c}`);
}
