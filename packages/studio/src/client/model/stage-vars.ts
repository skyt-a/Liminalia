import type { Value } from "@liminalia/runtime";
import type { StagePlayed } from "../../protocol.ts";

/**
 * プレビュー実行中に変数の値を一時変更して試す機能の状態管理（クライアント側モデル）。
 * 変更はプレビュー内のランタイムにのみ適用され、シナリオファイルや liminalia.json の初期値は書き換えない。
 * どの変数を元の値から上書きしたかをステージ再構築まで保持し、UI 上にオーバーライド表示を出す。
 */

/**
 * 入力文字列を変数値（Value）にパースする。数値、真偽値、null、引用符付き文字列、配列、オブジェクトは JSON として解釈し、それ以外は文字列とする。
 * ただし現在値（current）が文字列型の場合は、数字のみの入力でも文字列型を維持する（"12" → "13" の編集で意図せず数値型へ変わるのを防ぐ）。
 */
export function parseVarInput(text: string, current: Value): Value {
  const t = text.trim();
  let parsed: Value;
  try {
    parsed = JSON.parse(t) as Value;
  } catch {
    return t;
  }
  if (typeof current === "string" && (typeof parsed === "number" || typeof parsed === "boolean")) return t;
  return parsed;
}

/** 編集欄に表示する現在値の JSON 文字列表現を返す。 */
export function formatVarValue(value: Value): string {
  return JSON.stringify(value) ?? "null";
}

/** 2 つの Value が等しいか判定する（配列・オブジェクトの深い比較にも対応）。 */
export function sameVarValue(a: Value | undefined, b: Value | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

/** プレイヤーから返された実行状態（StagePlayed）から指定パスの変数値を取得する。 */
export function playedValue(played: StagePlayed, path: string): Value | undefined {
  const [scope, ...rest] = path.split(".");
  let at: unknown = scope === "game" ? played.save.game : scope === "temp" ? played.temp : scope === "system" ? played.system : undefined;
  for (const key of rest) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at as Value | undefined;
}

/** 一時上書きした変数と元の値のマップ。ステージ再構築時にクリアし、リセットされた旨の通知フラグ（reverted）を立てる。 */
export class StageOverrides {
  private readonly was = new Map<string, Value>();
  /** 直前のステージ再構築によって一時変更値が元の状態へリセットされたか。 */
  reverted = false;

  get active(): boolean {
    return this.was.size > 0;
  }

  /** 上書き前の元の値を返す（上書きされていない変数は undefined）。 */
  original(path: string): Value | undefined {
    return this.was.get(path);
  }

  has(path: string): boolean {
    return this.was.has(path);
  }

  /** 変数の一時変更を記録する（current は変更前の値）。元の値と同じ値に戻された場合は上書き記録を解除する。 */
  set(path: string, value: Value, current: Value): void {
    const was = this.was.has(path) ? this.was.get(path)! : current;
    if (sameVarValue(value, was)) this.was.delete(path);
    else this.was.set(path, was);
    this.reverted = false;
  }

  /**
   * プレビュー進行後のランタイム状態と同期する。シナリオ側の実行によって変数が再代入され、一時変更した値と異なる値になった場合は
   * シナリオ側の正式な値に置き換わったとみなして上書きマーカーを解除する。
   */
  sync(played: StagePlayed, values: ReadonlyMap<string, Value>): void {
    for (const [path, value] of values) if (!sameVarValue(playedValue(played, path), value)) this.was.delete(path);
  }

  /** ステージが再構築された際に呼ばれ、全一時変更をクリアする（ランタイム再生成により上書き値も消滅するため）。 */
  rebuilt(): void {
    this.reverted = this.was.size > 0;
    this.was.clear();
  }
}
