import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Inline, Literal, Script, Statement } from "./ast.ts";
import { parseLiteral } from "./args.ts";
import { hintFrom } from "./check.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * 標準コマンドのパラメータ不整合や安全上の警告を静的に検出するチェック群（`checkProject` から呼ばれ、すべて警告を返す）。
 * - `hide-name-unknown`: `@cutin-hide`、`@hud-text-off`、`@hud-button-off` で指定された名前が、対応する `@cutin stay=true`、`@hud-text`、`@hud-button` のどこでも表示されていない（式で名前を指定している箇所がある種別は検査対象外）。
 * - `effect-mask-ignored`: 部分マスク非対応の `@effect`（`wave`、`glitch`、`chromatic`）に `mask=` が指定されている（無視されて画面全体に適用される）。
 * - `flash-rate`: 1 秒あたり 3 回を超えて点滅する `@flash`（光感受性発作を防ぐ WCAG「3 回の閃光」基準に基づく警告）。
 * プロジェクトのマクロ（`@define`）で同名が上書き定義されているコマンドや、対象パラメータが式で指定されている箇所は除外する。
 */

/** `mask=` による範囲指定に対応せず画面全体へ適用される `@effect` 種別（`@liminalia/std` の `FILTER_EFFECTS` と同一であることをテストで検証）。 */
export const FILTER_ONLY_EFFECTS: readonly string[] = ["wave", "glitch", "chromatic"];

/** 1 秒あたりの点滅回数の許容上限（これを超えると `flash-rate` 警告を出す）。 */
export const FLASH_LIMIT = 3;

/** 非表示コマンド名から、対応する表示コマンド名および診断メッセージ用ラベルへのマップ。 */
const HIDES: Readonly<Record<string, { show: string; label: string }>> = {
  "cutin-hide": { show: "cutin", label: "@cutin stay=true" },
  "hud-text-off": { show: "hud-text", label: "@hud-text" },
  "hud-button-off": { show: "hud-button", label: "@hud-button" },
};

interface CommandUse {
  file: string;
  name: string;
  args: readonly Argument[];
  line: number;
}

/** 全シナリオからコマンド呼び出しを収集する（`@if` の分岐、`@define` 内部、本文内のインラインコマンド `{@…}` も含む）。 */
function commandsOf(scripts: ReadonlyMap<string, Script>): CommandUse[] {
  const out: CommandUse[] = [];
  for (const [file, script] of scripts) {
    const inline = (content: readonly Inline[], line: number) => {
      for (const n of content) {
        if (n.kind === "command") out.push({ file, name: n.name, args: n.args, line });
        else if ("children" in n) inline(n.children, line);
      }
    };
    const visit = (body: readonly Statement[]) => {
      for (const s of body) {
        if (s.kind === "command") out.push({ file, name: s.name, args: s.args, line: s.line });
        else if (s.kind === "say" || s.kind === "prose") inline(s.content, s.line);
        else if (s.kind === "if") for (const b of s.branches) visit(b.body);
        else if (s.kind === "define") visit(s.body);
      }
    };
    visit(script.body);
  }
  return out;
}

/** パラメータ名から指定値（`Literal`）へのマップを返す（名前なしパラメータは仕様の位置順で名前に対応付ける）。 */
function argsOf(spec: CommandSpec, args: readonly Argument[]): Map<string, Literal> {
  return new Map([...argumentsOf(spec, args)].map(([k, a]) => [k, a.value]));
}

/** パラメータ名から `Argument`（列番号や元表記を含む。自動修正案の対象位置特定に使用）へのマップを返す。 */
function argumentsOf(spec: CommandSpec, args: readonly Argument[]): Map<string, Argument> {
  const out = new Map<string, Argument>();
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const key = a.key ?? spec.positional[position++];
    if (key !== undefined && !out.has(key)) out.set(key, a);
  }
  return out;
}

/** 明示されたパラメータ値、または未指定時はコマンド仕様の既定値（`commandDefaults` 反映済み）を返す。どちらも無ければ `undefined`。 */
function valueOf(spec: CommandSpec, given: ReadonlyMap<string, Literal>, name: string): Literal | undefined {
  const v = given.get(name);
  if (v !== undefined) return v;
  const def = spec.params[name]?.default;
  return def === undefined ? undefined : parseLiteral(def);
}

/** 時間リテラル（または数値）をミリ秒に変換する。式や時間以外の型は `null` を返す。 */
function msOf(v: Literal | undefined): number | null {
  if (v?.kind === "duration") return v.ms;
  if (v?.kind === "number") return v.value;
  return null;
}

export function checkCommandLints(scripts: ReadonlyMap<string, Script>, registry: Registry, macros: ReadonlySet<string> = new Set()): Diagnostic[] {
  const out: Diagnostic[] = [];
  const specOf = (name: string) => (macros.has(name) ? undefined : registry.get(name));
  const uses = commandsOf(scripts);

  // ---- 未表示名に対する非表示コマンドの検証 ----
  /** 表示コマンド名 → シナリオ内で表示された名前の集合（式による動的指定がある場合は `null` とし検査対象外にする）。 */
  const shown = new Map<string, Set<string> | null>();
  for (const u of uses) {
    const kind = Object.values(HIDES).find((h) => h.show === u.name);
    const spec = kind ? specOf(u.name) : undefined;
    if (!kind || !spec) continue;
    const given = argsOf(spec, u.args);
    // @cutin は stay=true（または式指定）の呼び出しのみが画面に残り @cutin-hide の対象になる
    if (u.name === "cutin") {
      const stay = valueOf(spec, given, "stay");
      if (stay?.kind === "bool" && !stay.value) continue;
    }
    if (shown.get(u.name) === null) continue;
    const name = given.get("name");
    if (name?.kind === "expr") shown.set(u.name, null);
    else {
      const set = shown.get(u.name) ?? new Set<string>();
      set.add(name?.kind === "string" ? name.value : "");
      shown.set(u.name, set);
    }
  }
  for (const u of uses) {
    const hide = HIDES[u.name];
    const spec = hide ? specOf(u.name) : undefined;
    if (!hide || !spec || !specOf(hide.show)) continue;
    const names = shown.get(hide.show);
    if (names === null) continue;
    const arg = argumentsOf(spec, u.args).get("name");
    const name = arg?.value;
    if (name?.kind !== "string" || names?.has(name.value)) continue;
    out.push({
      severity: "warning",
      code: "hide-name-unknown",
      message: `@${u.name} の ${name.value} を、どの ${hide.label} も名前に書いていません`,
      file: u.file,
      line: u.line,
      column: arg!.column,
      ...hintFrom(name.value, [...(names ?? [])].filter((n) => n !== ""), (n) => n),
    });
  }

  for (const u of uses) {
    const spec = u.name === "effect" || u.name === "flash" ? specOf(u.name) : undefined;
    if (!spec) continue;
    const given = argsOf(spec, u.args);
    // ---- マスク非対応 @effect への mask= 指定 ----
    if (u.name === "effect") {
      const type = given.get("type");
      if (type?.kind === "string" && FILTER_ONLY_EFFECTS.includes(type.value) && given.has("mask")) {
        out.push({
          severity: "warning",
          code: "effect-mask-ignored",
          message: `@effect ${type.value} は範囲（mask=）を決められず、画面全体にかかります`,
          file: u.file,
          line: u.line,
          hint: "mask= を外し、かける場所は layer= で決めます。範囲を決められるのは noise、vignette、scanlines、radial-blur、zoom-blur、mosaic、ripple、shader です",
        });
      }
      continue;
    }
    // ---- 高頻度点滅する @flash の検証 ----
    const count = valueOf(spec, given, "count");
    const time = msOf(valueOf(spec, given, "time"));
    const gap = msOf(valueOf(spec, given, "gap"));
    if (count?.kind !== "number" || time === null || gap === null) continue;
    // ランタイム描画と同様に回数を 1〜20 にクランプし、1 回の点滅周期を time + gap として秒間回数を算出する
    const n = Math.max(1, Math.min(20, Math.floor(count.value)));
    const period = time + gap;
    const perSecond = period > 0 ? Math.min(n, Math.ceil(1000 / period)) : n;
    if (perSecond <= FLASH_LIMIT) continue;
    out.push({
      severity: "warning",
      code: "flash-rate",
      message: `@flash が 1 秒に ${perSecond} 回点滅します（光の点滅で発作を起こすおそれがあるため、1 秒に ${FLASH_LIMIT} 回までにします）`,
      file: u.file,
      line: u.line,
      hint: `gap=${Math.max(0, Math.floor(1000 / FLASH_LIMIT) + 1 - time)}ms 以上にするか、count=${FLASH_LIMIT} にします`,
    });
  }
  return out;
}
