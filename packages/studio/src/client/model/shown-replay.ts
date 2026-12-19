import { FRAME_POSITIONS, normalizeBooleanArgs, parseArgs, type CommandSpec } from "@liminalia/lang";

/** ステージ上の表示キャラクター集合を変化させる組み込みコマンド名（ランタイムの packages/runtime/src/commands.ts と同一仕様）。 */
export const SPRITE_LINE_COMMANDS: ReadonlySet<string> = new Set(["chara", "chara-hide", "chara-hide-all", "scene-change"]);

/**
 * 単一のコマンド行テキスト（`@name …`）を現在の表示キャラクター配列 shown（登場順）に仮想適用した結果を返す。
 * 静的解析の最新状態が確定する前に追加入力された行を入力補完側（complete.tsx の shownBefore）で先行反映するために使用する。
 * 対象外コマンド、マクロ、条件付き行（if=）、キャラクター名が式指定の行では null を返す。
 * @chara の replace= は表示中のキャラクター名が指定された場合のみ入れ替え、立ち位置名指定時は対象を特定せず新規キャラを追加する。
 */
export function replaySpriteLine(shown: readonly string[], text: string, spec: CommandSpec | undefined): string[] | null {
  const m = /^@(\S+)(?:\s+(.*))?$/.exec(text.trim());
  if (!m || !spec || spec.macro || !SPRITE_LINE_COMMANDS.has(m[1]!) || spec.name !== m[1]) return null;
  const values = new Map<string, string | null>();
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, parseArgs(m[2] ?? "", 1).args)) {
    const key = a.key ?? spec.positional[position++];
    if (key === undefined) continue;
    const v = a.value;
    values.set(key, v.kind === "string" ? v.value : v.kind === "bool" ? String(v.value) : v.kind === "duration" ? v.source : v.kind === "number" ? String(v.value) : null);
  }
  // 行ガード条件（if=、全コマンド共通の GUARD_PARAM）が付いた行は実行有無が静的に確定しないため適用しない
  if (values.has("if") && !("if" in spec.params)) return null;
  /** 指定パラメータの明示値または既定値（commandDefaults 反映済み spec の default）を返す。式指定の場合は null。 */
  const arg = (name: string): string | null | undefined => (values.has(name) ? values.get(name) : spec.params[name]?.default);
  const on = (name: string) => arg(name) === "true";
  const out = [...shown];
  const drop = (who: string) => {
    const i = out.indexOf(who);
    if (i >= 0) out.splice(i, 1);
  };
  switch (spec.name) {
    case "chara-hide": {
      const who = arg("who");
      if (typeof who !== "string") return null;
      drop(who);
      return out;
    }
    case "chara-hide-all":
      return [];
    case "scene-change": {
      if (arg("hide-chara") === "false") return out;
      const who = arg("hide-who");
      if (who === null) return null;
      if (who === undefined) return [];
      drop(who);
      return out;
    }
    case "chara": {
      const who = arg("who");
      if (typeof who !== "string") return null;
      const replace = arg("replace");
      if (replace !== undefined) {
        // 対象キャラクターが既に表示中の場合、ランタイムと同様にエラー扱いとして状態を変更しない
        if (out.includes(who)) return out;
        // replace= が表示中のキャラクター名であればその位置で入れ替える（left / center / right は常に立ち位置名として扱う）
        if (replace !== null && out.includes(replace) && !(FRAME_POSITIONS as readonly string[]).includes(replace)) {
          out[out.indexOf(replace)] = who;
          return out;
        }
        // 立ち位置名（または式）による replace= は入れ替え対象を静的に特定できないため、補完候補漏れを防ぐ側（末尾追加）に倒す
        out.push(who);
        return out;
      }
      if (arg("clear") !== undefined) return [who];
      if (on("solo")) return [who];
      if (!out.includes(who)) out.push(who);
      return out;
    }
    default:
      return null;
  }
}
