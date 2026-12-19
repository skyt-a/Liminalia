import { FORBIDDEN_PROPERTIES, VARIABLE_PATH } from "@liminalia/lang";
import type { SaveData, Value } from "@liminalia/runtime";

/**
 * Studio プレビュー（`?studio=1`）で実行中ランタイムの変数値を動的に書き換える機能（`stage-set-var`）。
 * `main.ts` の `connectStudio` からのみ利用され、ビルド成果物には含まれない。
 * ディスク上の設定や初期値は変更せず、シナリオ上の代入行としても記録しない（`Runtime.setVariable` を経由せず `onAssign` も発火させない）。
 * 変数状態は現在のプレビュー用 `Runtime` インスタンスにのみ属し、別スナップショットのロード時にはインスタンスごと破棄される。
 */

/** `Runtime` のうち変数書き換えに必要なスコープ参照。 */
export interface VariableScopes {
  state: { game: Record<string, Value>; temp: Record<string, Value> };
  system: Record<string, Value>;
}

function scopeOf(rt: VariableScopes, name: string): Record<string, Value> | null {
  return name === "game" ? rt.state.game : name === "temp" ? rt.state.temp : name === "system" ? rt.system : null;
}

function read(root: Record<string, Value>, keys: readonly string[]): Value | undefined {
  let at: Value | undefined = root;
  for (const key of keys) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, Value>)[key];
  }
  return at;
}

function write(root: Record<string, Value>, keys: readonly string[], value: Value | undefined): void {
  let at = root;
  for (const key of keys.slice(0, -1)) {
    const next = at[key];
    at = (next !== null && typeof next === "object" ? next : (at[key] = {})) as Record<string, Value>;
  }
  const last = keys.at(-1)!;
  if (value === undefined) delete at[last];
  else at[last] = value;
}

export class StageVariables {
  /** ページ表示途中に書き換えられた変数パス集合（ページ先頭スナップショットからの再実行時にも反映を維持するため記録）。 */
  private readonly edited = new Set<string>();

  /** 指定パスの変数に値を設定する。不正なパスやスコープの場合はエラー理由の文字列を返し、成功時は `null` を返す。 */
  set(rt: VariableScopes, path: string, value: Value): string | null {
    if (!VARIABLE_PATH.test(path)) return `bad-path: ${path}`;
    const [scope = "", ...keys] = path.split(".");
    if (keys.some((k) => FORBIDDEN_PROPERTIES.has(k))) return `bad-path: ${path}`;
    const root = scopeOf(rt, scope);
    if (!root) return `bad-path: ${path}`;
    this.edited.add(path);
    write(root, keys, value);
    return null;
  }

  patch(rt: VariableScopes, save: SaveData): SaveData {
    if (this.edited.size === 0) return save;
    const out = structuredClone(save);
    for (const path of this.edited) {
      const [scope, ...keys] = path.split(".") as ["game" | "system" | "temp", ...string[]];
      write(out[scope] ??= {}, keys, structuredClone(read(scopeOf(rt, scope)!, keys)));
    }
    return out;
  }
}
