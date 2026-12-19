/**
 * AI ドラフトが変更した CSS がどのゲーム画面に影響するかを判定するモデル（UI 非依存、「画面パーツと CSS」の「ほかに影響する画面」表示用）。
 * CSS ルール（`セレクタ { … }`）単位で変更前後を比較して差分のあるセレクタを抽出し（@media 等のネストルールは内側を展開）、各画面のパーツセレクタと照合する。
 */

/** CSS 文字列からコメントを除去し、`セレクタ → 宣言ブロック連結文字列` のマップを抽出する。 */
function rules(css: string): Map<string, string> {
  const out = new Map<string, string>();
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1]!.trim().replace(/\s+/g, " ");
    if (!selector || selector.startsWith("@")) continue;
    out.set(selector, `${out.get(selector) ?? ""}${m[2]!.replace(/\s+/g, " ").trim()};`);
  }
  return out;
}

/** 変更前後で追加・削除・内容変更があった CSS ルールのセレクタ一覧を返す。 */
export function changedSelectors(before: string, after: string): string[] {
  const a = rules(before);
  const b = rules(after);
  return [...new Set([...a.keys(), ...b.keys()])].filter((selector) => a.get(selector) !== b.get(selector));
}

/** ルールのセレクタ文字列内に指定パーツのセレクタが独立トークンとして含まれるか判定する（例: `.name` が `.name-box` に誤マッチしないよう境界を確認）。 */
function mentions(rule: string, part: string): boolean {
  for (let at = rule.indexOf(part); at >= 0; at = rule.indexOf(part, at + 1)) {
    const next = rule[at + part.length];
    if (next === undefined || !/[\w-]/.test(next)) return true;
  }
  return false;
}

/** 変更されたセレクタ群がいずれかのパーツセレクタに該当する画面 ID の一覧を返す。 */
export function affectedScreens(changed: readonly string[], screens: readonly { id: string; parts: readonly { selector: string }[] }[]): string[] {
  return screens.filter((s) => s.parts.some((p) => p.selector !== "" && changed.some((selector) => mentions(selector, p.selector)))).map((s) => s.id);
}
