import type { Script, Statement } from "./ast.ts";
import { printInline } from "./inline.ts";
import { hash } from "./text-hash.ts";

/**
 * シナリオ内の本文ページ（台詞および地の文）ごとの既読識別キーを算出する（プレイヤー側の既読データはファイルごとにこのキー集合で保持する）。
 *
 * 行番号で既読を記録すると、シナリオ編集で行がずれた際に新規追加行まで既読扱いになり既読スキップで飛ばされてしまう。
 * そのため各ページのキーは「そのページの話者 + 原文」に「直前ページの話者 + 原文」を組み合わせてハッシュ化する。空行・コマンド行の増減やラベル名変更ではキーが変わらない。
 * - 新規追加ページは、同一文面が他所にあっても直前ページとの組が異なるため新しいキーになり未読扱いとなる
 * - ページを追加・編集した直後の1ページも、直前ページが変わるため未読に戻る
 * - 直前ページまで含めて同一の組が同一ファイル内に複数回出現する場合は、2回目以降に連番サフィックス（`-2`, `-3`, …）を付与して区別する
 *
 * 走査順はファイル内の記述順（`@if` の各分岐や `@define` 内も記述位置順）とし、`行番号（1始まり） → ページキー` の Map を返す。
 */
export function pageKeys(script: Script): Map<number, string> {
  const out = new Map<number, string>();
  const seen = new Map<string, number>();
  let previous = "";
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "say" || s.kind === "prose") {
        const own = `${s.kind === "say" ? s.speaker : ""}\u0000${printInline(s.content)}`;
        const base = `p${hash(`${own}\u0000${previous}`)}`;
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        out.set(s.line, count === 1 ? base : `${base}-${count}`);
        previous = own;
      } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  return out;
}
