/**
 * 立ち絵の登場順による自動配置（`commandDefaults.chara` の `auto-layout`）。
 * 配置ルールは `liminalia.json` の `autoLayout` と `cast.json` のキャラクターごとの `side` で決まる。
 * 未指定時の既定配置は、1 人が中央、2 人が左右、3 人が左・中央・右、4 人以上が左右間の等分配置となる。
 *
 * ランタイム（`@chara`）は新規登場キャラクターを配置列へ追加する際に `assignAutoSlots` でスロットを割り当てて状態に保持し、
 * 描画側と Studio は `autoLayoutSlots` で現在のスロットを参照する。状態とルールのみから決定されるため、セーブ・ロード後も同じ並びが復元される。
 *
 * `autoLayout.byCount` は、位置名（`at=left` など）を明示した立ち絵の人数別マッピングである。
 * 表示中の立ち絵数が指定人数と一致するときのみ、指定位置名を別の位置名へ読み替える（`byCountPosition`）。
 */
import { AUTO_POSITION, FRAME_POSITIONS, resolveVariant, type Cast } from "./cast.ts";
import type { Diagnostic } from "./ast.ts";

/** 新規登場キャラクターの挿入位置（`end`: 右端、`start`: 左端、`middle`: 中央）。 */
export type AutoLayoutEnter = "end" | "start" | "middle";
/** 退場時の挙動（`reflow`: 残ったキャラクターを再配置する、`keep`: 位置を動かさず空きスロットを残す）。 */
export type AutoLayoutExit = "reflow" | "keep";
/** キャラクターごとの優先配置側（`cast.json` の `side`）。`left` は左寄せ、`right` は右寄せにする。 */
export type AutoLayoutSide = "left" | "right";

/** パース済みの `liminalia.json` の `autoLayout` 設定。 */
export interface AutoLayoutRules {
  /** 人数別の立ち位置リスト（人数文字列 → 左からの立ち位置配列。立ち絵枠の位置名または画面幅に対する割合 `"30%"`）。 */
  positions?: Readonly<Record<string, readonly string[]>>;
  enter?: AutoLayoutEnter;
  exit?: AutoLayoutExit;
  /**
   * 人数別の立ち位置読み替えマップ（人数文字列 → 指定された立ち位置名 → 実際に配置する立ち位置名）。
   * 画面上の立ち絵がちょうどその人数のとき、位置名を明示した立ち絵（自動配置および `x=` 指定のキャラクターを除く）を読み替え先へ配置する。
   */
  byCount?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * 一度退場したキャラクターが再登場した際、以前の並び順の位置に戻すかどうか（既定値 `true`）。
   * 画面上の立ち絵が全員消えるまで、自動配置キャラクターの左からの順序を記憶する（`at=` 等で位置を明示したキャラクターは対象外）。
   * `false` の場合は再登場時も新規登場と同じく `enter` の位置へ挿入する。
   */
  remember?: boolean;
}

/** 自動配置の計算コンテキスト（配置ルールとキャラクターごとの `side` 取得関数）。省略時は既定の配置ルールを使用する。 */
export interface AutoLayoutContext {
  rules?: AutoLayoutRules | undefined;
  side?: ((who: string) => AutoLayoutSide | undefined) | undefined;
}

/** 自動配置のスロット（`count` 人並んだうちの左から `index` 番目。0 始まり）。 */
export interface AutoSlot {
  index: number;
  count: number;
}

/** 自動配置の計算に必要な立ち絵の状態。 */
export interface AutoLayoutSprite {
  at: string;
  autoLayout?: boolean;
  autoSlot?: AutoSlot;
}

/** `cast.json` からキャラクターごとの `side` 設定を参照する関数を返す。 */
export function castSides(cast: Readonly<Cast> | undefined): (who: string) => AutoLayoutSide | undefined {
  return (who) => {
    const side = cast?.[who]?.side;
    return side === "left" || side === "right" ? side : undefined;
  };
}

/**
 * `cast.json` の `side` プロパティの不正値を検証する（`left` / `right` 以外は無効となるため、`bad-cast` として報告し他項目の検証も継続する）。
 */
export function castSideProblems(cast: Readonly<Record<string, unknown>>): { who: string; message: string; hint: string }[] {
  const out: { who: string; message: string; hint: string }[] = [];
  for (const [who, entry] of Object.entries(cast)) {
    if (!entry || typeof entry !== "object" || !("side" in entry)) continue;
    const side = (entry as { side?: unknown }).side;
    if (side === "left" || side === "right") continue;
    out.push({ who, message: `キャラクター ${who} の side は left か right で書きます（${JSON.stringify(side)}）`, hint: "定位置が無ければ side を削除します（登場順に並べます）" });
  }
  return out;
}

/** `liminalia.json` の `autoLayout` 設定をパースして正規化する（不正な形式の項目は無視し、エラー報告は `checkAutoLayout` で行う）。 */
export function autoLayoutRules(raw: unknown): AutoLayoutRules | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: { positions?: Record<string, string[]>; enter?: AutoLayoutEnter; exit?: AutoLayoutExit; byCount?: Record<string, Record<string, string>>; remember?: boolean } = {};
  if (r.positions && typeof r.positions === "object" && !Array.isArray(r.positions)) {
    const positions: Record<string, string[]> = {};
    for (const [count, list] of Object.entries(r.positions)) {
      if (!/^[1-9]\d*$/.test(count) || !Array.isArray(list) || list.length !== Number(count) || list.some((p) => typeof p !== "string" || p === "")) continue;
      positions[count] = [...(list as string[])];
    }
    if (Object.keys(positions).length > 0) out.positions = positions;
  }
  if (r.enter === "end" || r.enter === "start" || r.enter === "middle") out.enter = r.enter;
  if (r.exit === "reflow" || r.exit === "keep") out.exit = r.exit;
  if (r.remember === false) out.remember = false;
  if (r.byCount && typeof r.byCount === "object" && !Array.isArray(r.byCount)) {
    const byCount: Record<string, Record<string, string>> = {};
    for (const [count, map] of Object.entries(r.byCount)) {
      if (!/^[1-9]\d*$/.test(count) || !map || typeof map !== "object" || Array.isArray(map)) continue;
      const renames = Object.fromEntries(Object.entries(map).filter(([from, to]) => from !== "" && typeof to === "string" && to !== ""));
      if (Object.keys(renames).length > 0) byCount[count] = renames as Record<string, string>;
    }
    if (Object.keys(byCount).length > 0) out.byCount = byCount;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 立ち位置指定が画面幅に対するパーセント表記（`"30%"` など）であれば 0〜1 の比率に変換し、それ以外は `null` を返す。 */
export function layoutPercent(position: string): number | null {
  const m = /^(\d+(?:\.\d+)?)%$/.exec(position);
  return m ? Number(m[1]) / 100 : null;
}

/**
 * 位置名を明示した立ち絵に対し、人数別の位置読み替え（`autoLayout.byCount`）を適用する。
 * 表示人数が `count` と一致し、`at` に対応する読み替え先が対象立ち絵の枠に存在する（`has` が `true`、省略時は存在扱い）場合は読み替え先を返し、それ以外は元の `at` を返す。
 * 自動配置キャラクター、`x=` 指定、旧 `at=auto` は対象外（呼び出し側で `byCountTarget` を使って除外する）。
 */
export function byCountPosition(at: string, count: number, rules: AutoLayoutRules | undefined, has?: (name: string) => boolean): string {
  const to = rules?.byCount?.[String(count)]?.[at];
  return to !== undefined && to !== at && (has?.(to) ?? true) ? to : at;
}

/** 人数別の位置読み替え（`byCountPosition`）の対象となる立ち絵か判定する（位置名が明示されており、自動配置でも `x=` 指定でもないもの）。 */
export function byCountTarget(sprite: AutoLayoutSprite & { x?: number | undefined }): boolean {
  return sprite.autoLayout !== true && sprite.at !== AUTO_POSITION && sprite.at !== "" && sprite.x === undefined;
}

/**
 * 表示中の各立ち絵の実効的な立ち位置名を返す（自動配置キャラクターはスロットの位置、明示指定キャラクターは `byCount` 読み替え後の位置名）。
 * Studio のシーン情報表示などで、実際の描画と同じ立ち位置名を得るために使用する。`has` は対象キャラクターの枠にその位置名が定義されているかの判定関数（省略時は定義ありとみなす）。
 */
export function shownPositions<T extends AutoLayoutSprite & { x?: number | undefined }>(items: ReadonlyArray<readonly [string, T]>, ctx?: AutoLayoutContext, has?: (who: string, name: string) => boolean): Map<string, string> {
  const slots = autoLayoutSlots(items, ctx);
  const out = new Map<string, string>();
  for (const [who, sprite] of items) {
    const slot = slots.get(who);
    if (slot) out.set(who, autoLayoutPosition(slot, ctx?.rules));
    else out.set(who, byCountTarget(sprite) ? byCountPosition(sprite.at, items.length, ctx?.rules, has ? (name) => has(who, name) : undefined) : sprite.at);
  }
  return out;
}

/**
 * 表示中の各立ち絵の差分枠に指定の立ち位置名が存在するかを判定する関数を生成する（`shownPositions` の `has` 引数用）。
 * Web プレイヤーの描画（`layoutSprites`）と同じ基準で、`cast` から差分を解決できない立ち絵や枠（`frame`）を持たない差分はどの位置名も持たないものとして扱う。
 * `cast` 未指定時は `undefined` を返す（ヘッドレス実行時など、すべての位置名が存在するものとして扱う）。
 */
export function castPositionCheck(sprites: Readonly<Record<string, { appearance: string; variant: string }>>, cast: Readonly<Cast> | undefined): ((who: string, name: string) => boolean) | undefined {
  if (!cast) return undefined;
  const positions = new Map<string, Record<string, unknown> | undefined>();
  for (const [who, sprite] of Object.entries(sprites)) {
    const entry = cast[who];
    positions.set(who, entry ? resolveVariant(entry, sprite.appearance, sprite.variant).variant?.frame?.positions : undefined);
  }
  return (who, name) => !!positions.get(who)?.[name];
}

/** `rules.positions` 内で使用されている立ち位置名の一覧を返す（パーセント指定を除く）。 */
export function autoLayoutPositionNames(rules: AutoLayoutRules | undefined): string[] {
  return [...new Set(Object.values(rules?.positions ?? {}).flat().filter((p) => layoutPercent(p) === null))];
}

/**
 * スロットに対応する立ち位置を返す。`rules.positions` に該当人数の定義があればその値（位置名または `"30%"`）を返し、
 * 未定義の場合は既定配置（1 人: `center`、2 人: `left` / `right`、3 人: `left` / `center` / `right`、4 人以上: 描画側で左右間を等分する `AUTO_POSITION`）を返す。
 */
export function autoLayoutPosition(slot: AutoSlot, rules?: AutoLayoutRules): string {
  const listed = rules?.positions?.[String(slot.count)]?.[slot.index];
  if (listed !== undefined) return listed;
  if (slot.count === 1) return "center";
  if (slot.count === 2) return slot.index === 0 ? "left" : "right";
  if (slot.count === 3) return ["left", "center", "right"][slot.index]!;
  return AUTO_POSITION;
}

/**
 * スロットを立ち位置名で参照する際（`@chara` の `replace=left` など）の名前を返す。
 * 4 人以上の等分配置時は、両端を `left` / `right`、奇数人の中央を `center` とし、それ以外のスロットは空文字を返す。
 */
export function autoLayoutName(slot: AutoSlot, rules?: AutoLayoutRules): string {
  const position = autoLayoutPosition(slot, rules);
  if (position !== AUTO_POSITION) return position;
  return slot.index === 0 ? "left" : slot.index === slot.count - 1 ? "right" : slot.index === (slot.count - 1) / 2 ? "center" : "";
}

/** 現在の設定でスロット割り当て状態の保持が必要か判定する。人数別の位置指定のみであれば登場順だけで一意に決まるため保持しない。 */
export function autoLayoutKeepsSlots(ctx: AutoLayoutContext | undefined, cast?: Readonly<Cast>): boolean {
  const rules = ctx?.rules;
  if ((rules?.enter !== undefined && rules.enter !== "end") || rules?.exit === "keep" || rules?.remember !== false) return true;
  return Object.values(cast ?? {}).some((entry) => entry.side === "left" || entry.side === "right");
}

/** 位置名を明示したキャラクターが `count` 人配置時に占有するスロット番号を返す（該当なしは `-1`）。 */
function occupiedIndex(at: string, count: number, rules: AutoLayoutRules | undefined): number {
  const listed = rules?.positions?.[String(count)]?.indexOf(at) ?? -1;
  if (listed >= 0) return listed;
  return at === "left" ? 0 : at === "right" ? count - 1 : Math.floor((count - 1) / 2);
}

/** 自動配置対象キャラクターの並び順（既存スロット順、未割り当ては登場順で末尾）を、`side` 設定に従って左右へ寄せた順序に整列する。 */
function orderManaged<T extends AutoLayoutSprite>(managed: ReadonlyArray<readonly [string, T]>, side: AutoLayoutContext["side"]): string[] {
  const order = managed
    .map(([who, sprite], i) => ({ who, key: sprite.autoSlot?.index ?? Number.POSITIVE_INFINITY, i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((m) => m.who);
  return bySide(order, side);
}

function bySide(order: readonly string[], side: AutoLayoutContext["side"]): string[] {
  if (!side) return [...order];
  const left = order.filter((who) => side(who) === "left");
  const right = order.filter((who) => side(who) === "right");
  return [...left, ...order.filter((who) => !left.includes(who) && !right.includes(who)), ...right];
}

/** 占有されていない空きスロットへ、整列済みのキャラクターを先頭から順に割り当てる。 */
function fill(order: readonly string[], count: number, used: ReadonlySet<number>): Map<string, AutoSlot> {
  const free = Array.from({ length: count }, (_, i) => i).filter((i) => !used.has(i));
  return new Map(order.map((who, i) => [who, { index: free[i] ?? Math.min(i, count - 1), count }]));
}

/** `exit: "keep"` 指定時に、既存のスロット割り当てを崩さず維持できるか判定し、維持できる場合はその基準人数を返す。 */
function keptCount<T extends AutoLayoutSprite>(participants: ReadonlyArray<readonly [string, T]>, rules: AutoLayoutRules | undefined): number | null {
  if (rules?.exit !== "keep") return null;
  const managed = participants.filter(([, s]) => s.autoLayout === true);
  const count = managed[0]?.[1].autoSlot?.count;
  if (count === undefined || participants.length > count) return null;
  const used = new Set<number>();
  for (const [, s] of managed) {
    const slot = s.autoSlot;
    if (!slot || slot.count !== count || slot.index < 0 || slot.index >= count || used.has(slot.index)) return null;
    used.add(slot.index);
  }
  for (const [, s] of participants) {
    if (s.autoLayout) continue;
    const index = occupiedIndex(s.at, count, rules);
    if (used.has(index)) return null;
    used.add(index);
  }
  return count;
}

/**
 * 現在表示中の自動配置キャラクターに対するスロット割り当てを計算する。
 * 位置を明示したキャラクターが該当スロットを占有し、残りの空きスロットへ自動配置キャラクターが順番に入る（旧 `at=auto` は対象外）。
 * `exit: "keep"` が有効で既存スロットを維持できる場合はそのスロット位置を保つ。
 */
export function autoLayoutSlots<T extends AutoLayoutSprite>(items: ReadonlyArray<readonly [string, T]>, ctx?: AutoLayoutContext): Map<string, AutoSlot> {
  const participants = items.filter(([, sprite]) => sprite.at !== AUTO_POSITION || sprite.autoLayout === true);
  const managed = participants.filter(([, sprite]) => sprite.autoLayout === true);
  if (managed.length === 0) return new Map();
  const rules = ctx?.rules;
  const kept = keptCount(participants, rules);
  if (kept !== null) return new Map(managed.map(([who, s]) => [who, { ...s.autoSlot! }]));
  const count = participants.length;
  const used = new Set(participants.filter(([, s]) => !s.autoLayout).map(([, s]) => occupiedIndex(s.at, count, rules)));
  return fill(orderManaged(managed, ctx?.side), count, used);
}

/**
 * 新たに自動配置へ加わったキャラクター（`newcomer`、`items` 内で未割り当て）を配置列へ挿入し、全自動配置キャラクターのスロットを確定する。
 * - `exit: "keep"` で空きスロットがある場合は他キャラクターを動かさず空きスロットへ入れる（`side` が `left` なら最左、`right` なら最右、未指定なら `enter` 側に近い空き）。
 * - 空きがない場合は `enter` の位置へ挿入し、`side` に従って全体を再配置する。
 * - `remembered`（`autoLayout.remember` で記憶した左からの並び順）に `newcomer` が存在する場合は、`enter` の代わりに記憶順で自分より右にいた最初のキャラクターの直前（いなければ右端）へ挿入する。
 */
export function assignAutoSlots<T extends AutoLayoutSprite>(items: ReadonlyArray<readonly [string, T]>, newcomer: string, ctx?: AutoLayoutContext, remembered?: readonly string[]): Map<string, AutoSlot> {
  const rules = ctx?.rules;
  const participants = items.filter(([, sprite]) => sprite.at !== AUTO_POSITION || sprite.autoLayout === true);
  const others = participants.filter(([who]) => who !== newcomer);
  const kept = keptCount(others, rules);
  if (kept !== null && participants.length <= kept) {
    const used = new Set<number>();
    for (const [, s] of others) used.add(s.autoLayout ? s.autoSlot!.index : occupiedIndex(s.at, kept, rules));
    const free = Array.from({ length: kept }, (_, i) => i).filter((i) => !used.has(i));
    if (free.length > 0) {
      const side = ctx?.side?.(newcomer);
      const enter = rules?.enter ?? "end";
      const pick = side === "left" || (!side && enter === "start")
        ? free[0]!
        : side === "right" || enter === "end"
          ? free[free.length - 1]!
          : free.reduce((best, i) => (Math.abs(i - (kept - 1) / 2) < Math.abs(best - (kept - 1) / 2) ? i : best));
      const out = new Map<string, AutoSlot>(others.filter(([, s]) => s.autoLayout).map(([who, s]) => [who, { ...s.autoSlot! }]));
      out.set(newcomer, { index: pick, count: kept });
      return out;
    }
  }
  const managed = others.filter(([, s]) => s.autoLayout === true);
  const order = orderManaged(managed, undefined);
  const enter = rules?.enter ?? "end";
  const rank = remembered?.indexOf(newcomer) ?? -1;
  if (rank >= 0) {
    const right = order.findIndex((who) => (remembered!.indexOf(who)) > rank);
    if (right >= 0) order.splice(right, 0, newcomer);
    else order.push(newcomer);
  } else if (enter === "start") order.unshift(newcomer);
  else if (enter === "middle") order.splice(Math.ceil(order.length / 2), 0, newcomer);
  else order.push(newcomer);
  const count = participants.length;
  const used = new Set(others.filter(([, s]) => !s.autoLayout).map(([, s]) => occupiedIndex(s.at, count, rules)));
  return fill(bySide(order, ctx?.side), count, used);
}

/**
 * 記憶している並び順（`autoLayout.remember`）を現在の自動配置順（`current`、左からの順）で更新する。
 * 未記憶のキャラクターは現在の並びで左隣の直後（左隣がいなければ右隣の直前）へ挿入し、現在退場中のキャラクターの記憶位置は維持する。
 */
export function rememberAutoOrder(remembered: readonly string[], current: readonly string[]): string[] {
  const out = [...remembered];
  current.forEach((who, i) => {
    if (out.includes(who)) return;
    if (i > 0) {
      out.splice(out.indexOf(current[i - 1]!) + 1, 0, who);
      return;
    }
    const right = current.find((other) => out.includes(other));
    if (right !== undefined) out.splice(out.indexOf(right), 0, who);
    else out.push(who);
  });
  return out;
}

/**
 * `liminalia.json` の `autoLayout` 設定を検証し、不正箇所を `bad-auto-layout` 診断として返す。
 * スキーマ上の不整合（人数と位置配列長の不一致、未知の `enter` / `exit`、`byCount` の不正な人数キーや空の位置名）および、
 * どの立ち絵枠の `positions` にも定義されていない立ち位置名（未定義だと中央に重なるほか、`byCount` の変換元は `at=` に指定できず無効になる）を検出する。
 */
export function checkAutoLayout(raw: unknown, cast: Readonly<Record<string, unknown>>): Diagnostic[] {
  if (raw === undefined) return [];
  const out: Diagnostic[] = [];
  const error = (message: string, hint?: string) => out.push({ severity: "error", code: "bad-auto-layout", message, file: "liminalia.json", line: 1, ...(hint ? { hint } : {}) });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    error("autoLayout は { positions, enter, exit, remember, byCount } の形で書きます", '"autoLayout": { "positions": { "2": ["left", "right"] }, "enter": "end", "exit": "reflow" }');
    return out;
  }
  const r = raw as Record<string, unknown>;
  const names = framePositionNames(cast);
  checkByCount(r.byCount, names, error);
  if (r.enter !== undefined && !["end", "start", "middle"].includes(r.enter as string)) error(`autoLayout の enter は end、start、middle のどれかで書きます（${JSON.stringify(r.enter)}）`);
  if (r.exit !== undefined && !["reflow", "keep"].includes(r.exit as string)) error(`autoLayout の exit は reflow か keep で書きます（${JSON.stringify(r.exit)}）`);
  if (r.remember !== undefined && typeof r.remember !== "boolean") error(`autoLayout の remember は true か false で書きます（${JSON.stringify(r.remember)}）`);
  if (r.positions === undefined) return out;
  if (!r.positions || typeof r.positions !== "object" || Array.isArray(r.positions)) {
    error("autoLayout の positions は、人数から立ち位置の並びへの辞書で書きます", '"positions": { "2": ["left", "right"] }');
    return out;
  }
  for (const [count, list] of Object.entries(r.positions)) {
    if (!/^[1-9]\d*$/.test(count)) {
      error(`autoLayout の positions のキー ${count} は人数（1 からの整数）で書きます`);
      continue;
    }
    if (!Array.isArray(list) || list.some((p) => typeof p !== "string" || p === "")) {
      error(`autoLayout の positions の ${count} 人は、立ち位置の名前か "30%" の並びで書きます`);
      continue;
    }
    if (list.length !== Number(count)) {
      error(`autoLayout の positions の ${count} 人に、立ち位置が ${list.length} 個あります（人数と同じ数を書きます）`);
      continue;
    }
    for (const p of list as string[]) {
      const percent = layoutPercent(p);
      if (percent !== null ? percent > 1 : !names.has(p)) {
        error(
          percent !== null ? `autoLayout の positions の ${count} 人の ${p} は 0% から 100% で書きます` : `autoLayout の positions の ${count} 人の立ち位置 ${p} は、どの立ち絵の枠の positions にもありません`,
          percent !== null ? undefined : `cast.json の差分の frame.positions に ${p} を追加するか、"30%" のように画面の幅の割合で書きます`,
        );
      }
    }
  }
  return out;
}

/** 全キャラクターの立ち絵枠で利用可能な立ち位置名の集合を返す（既定の `left`、`center`、`right` と各差分の `frame.positions` のキー）。 */
function framePositionNames(cast: Readonly<Record<string, unknown>>): Set<string> {
  const names = new Set<string>(FRAME_POSITIONS);
  for (const entry of Object.values(cast)) {
    const appearances = (entry as { appearances?: Record<string, { variants?: Record<string, { frame?: { positions?: Record<string, unknown> } }> }> } | null)?.appearances;
    for (const appearance of Object.values(appearances ?? {})) {
      for (const variant of Object.values(appearance?.variants ?? {})) for (const name of Object.keys(variant?.frame?.positions ?? {})) names.add(name);
    }
  }
  return names;
}

/** `autoLayout.byCount` の設定値を検証する（人数でないキー、オブジェクトでない値、空の位置名、立ち絵枠に存在しない立ち位置名を検出）。 */
function checkByCount(raw: unknown, names: ReadonlySet<string>, error: (message: string, hint?: string) => void): void {
  if (raw === undefined) return;
  const example = '"byCount": { "3": { "left": "left-wide", "right": "right-wide" } }';
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    error("autoLayout の byCount は、人数から { 書いた立ち位置: 置く立ち位置 } への辞書で書きます", example);
    return;
  }
  for (const [count, map] of Object.entries(raw)) {
    if (!/^[1-9]\d*$/.test(count)) {
      error(`autoLayout の byCount のキー ${count} は人数（1 からの整数）で書きます`, example);
      continue;
    }
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      error(`autoLayout の byCount の ${count} 人は、{ 書いた立ち位置: 置く立ち位置 } の辞書で書きます`, example);
      continue;
    }
    for (const [from, to] of Object.entries(map)) {
      if (from === "") {
        error(`autoLayout の byCount の ${count} 人に空の名前があります（立ち位置の名前から立ち位置の名前へ書きます）`, example);
        continue;
      }
      if (typeof to !== "string" || to === "") {
        error(`autoLayout の byCount の ${count} 人の ${from} は、立ち位置の名前から立ち位置の名前へ書きます`, example);
        continue;
      }
      // 変換元はシナリオの at= に指定される位置名のため、どの立ち絵枠にも存在しない名前は一度も適用されない
      if (!names.has(from)) error(`autoLayout の byCount の ${count} 人の書いた立ち位置 ${from} は、どの立ち絵の枠の positions にもありません（この読み替えは効きません）`, `シナリオの at= に書く立ち位置の名前（${[...names].join(" / ")}）で書きます`);
      if (!names.has(to)) error(`autoLayout の byCount の ${count} 人の読み替え先 ${to} は、どの立ち絵の枠の positions にもありません`, `cast.json の差分の frame.positions に ${to} を追加します`);
    }
  }
}
