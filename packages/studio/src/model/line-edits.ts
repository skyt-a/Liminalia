/** 行単位のテキスト編集指定（プラグイン SDK の `ctx.script.apply` 等で使用。`text: null` は行削除、`to = from - 1` は `from` 行直前への挿入）。 */
export interface LineEdit {
  from: number;
  to: number;
  expect: string;
  text: string | null;
  /** 編集適用前に一致確認するガード行（純粋な行挿入では `expect` で対象行を検証できないため基準行の内容確認に使用し、不一致時は `"changed"` とする）。 */
  guard?: { line: number; text: string };
}

export type LineEditPlan =
  | { ok: true; changes: { from: number; to: number; insert: string }[] }
  | { ok: false; reason: "changed" | "invalid"; index: number };

/**
 * 行単位の編集配列を CodeMirror 互換の文字オフセット変更リスト（すべて編集前ドキュメント基準）へ変換する。
 * 行範囲の境界外・重複・逆転があれば `"invalid"`、`expect` や `guard` のテキスト不一致があれば `"changed"` を返して変更を適用しない。
 */
export function planLineEdits(doc: string, edits: readonly LineEdit[]): LineEditPlan {
  const lines = doc.split("\n");
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) {
    starts.push(pos);
    pos += l.length + 1;
  }
  const n = lines.length;
  const lineEnd = (line: number) => starts[line - 1]! + lines[line - 1]!.length;

  const order = edits.map((e, index) => ({ e, index })).sort((a, b) => a.e.from - b.e.from || a.e.to - b.e.to);
  let last = 0;
  for (const { e, index } of order) {
    const insert = e.to === e.from - 1;
    if (!Number.isInteger(e.from) || !Number.isInteger(e.to) || e.from < 1 || (insert ? e.from > n + 1 : e.to < e.from || e.to > n)) return { ok: false, reason: "invalid", index };
    // 編集範囲が昇順かつ互いに重複していないことを検証する
    if (e.from <= last) return { ok: false, reason: "invalid", index };
    if (insert && e.text === null) return { ok: false, reason: "invalid", index };
    last = insert ? e.from - 1 : e.to;
  }
  for (const { e, index } of order) {
    if (e.guard && lines[e.guard.line - 1] !== e.guard.text) return { ok: false, reason: "changed", index };
    if (e.to === e.from - 1) {
      if (e.expect !== "") return { ok: false, reason: "changed", index };
    } else if (lines.slice(e.from - 1, e.to).join("\n") !== e.expect) return { ok: false, reason: "changed", index };
  }

  const changes = order.map(({ e }) => {
    if (e.to === e.from - 1) {
      // ファイル末尾への挿入は最終行末に改行を前置し、途中行への挿入は対象行頭に改行を後置する
      if (e.from === n + 1) return { from: doc.length, to: doc.length, insert: `\n${e.text}` };
      return { from: starts[e.from - 1]!, to: starts[e.from - 1]!, insert: `${e.text}\n` };
    }
    if (e.text !== null) return { from: starts[e.from - 1]!, to: lineEnd(e.to), insert: e.text };
    // 行全体削除: 後続行があれば次行先頭まで、最終行までの削除なら直前行末の改行から削除する
    if (e.to < n) return { from: starts[e.from - 1]!, to: starts[e.to]!, insert: "" };
    if (e.from > 1) return { from: lineEnd(e.from - 1), to: lineEnd(e.to), insert: "" };
    return { from: 0, to: doc.length, insert: "" };
  });
  return { ok: true, changes };
}
