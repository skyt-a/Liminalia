import type { Diagnostic, Script, Statement } from "./ast.ts";
import type { ParamType } from "./registry.ts";

/** `liminalia.json` の `ui` 設定からオブジェクト形式マップ（`ui.tones` または `ui.nvlStyles`）のキー一覧を取り出す（不正形式なら空配列）。 */
function uiNames(ui: unknown, key: "tones" | "nvlStyles"): string[] {
  const raw = ui && typeof ui === "object" ? (ui as Record<string, unknown>)[key] : undefined;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? Object.keys(raw) : [];
}

/**
 * プロジェクト設定（`liminalia.json` の `ui`）で定義されたパラメータ値候補を返す（入力補完および Studio のコマンド編集パネル用）。
 * 色調名（`tone`）は `ui.tones`、NVL スタイル名（`nvlStyle`）は `ui.nvlStyles` のキーを返す。コマンド仕様自体の `suggest`（組み込みプリセット名）とは呼び出し側でマージする。
 */
export function uiParamNames(type: ParamType, ui: unknown): string[] {
  if (type.kind !== "string") return [];
  return [...(type.tone ? uiNames(ui, "tones") : []), ...(type.nvlStyle ? uiNames(ui, "nvlStyles") : [])];
}

/**
 * シナリオ内の `@nvl` で指定されたスタイル名（例: `@nvl on style=letter`）が `liminalia.json` の `ui.nvlStyles` に定義されているか検証する（`unknown-nvl-style`）。
 * 式で動的に指定されたスタイル名は静的検証の対象外とする。
 */
export function checkNvlStyles(scripts: ReadonlyMap<string, Script>, ui: unknown): Diagnostic[] {
  const out: Diagnostic[] = [];
  const known = uiNames(ui, "nvlStyles");
  const visit = (file: string, body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "command" && s.name === "nvl") {
        const a = s.args.find((x) => x.key === "style");
        if (a?.value.kind === "string" && a.value.value !== "" && !known.includes(a.value.value)) {
          out.push({
            severity: "error",
            code: "unknown-nvl-style",
            message: `NVL の見た目 ${a.value.value} は liminalia.json の ui.nvlStyles にありません`,
            file,
            line: s.line,
            column: a.column,
            hint: known.length > 0 ? known.join(" / ") : "ui.nvlStyles に名前と見た目を書きます",
          });
        }
      }
      if (s.kind === "if") for (const b of s.branches) visit(file, b.body);
      if (s.kind === "define") visit(file, s.body);
    }
  };
  for (const [file, script] of scripts) visit(file, script.body);
  return out;
}
