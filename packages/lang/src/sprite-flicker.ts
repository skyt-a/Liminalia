import type { Argument, Diagnostic, DiagnosticFix, Script, Statement } from "./ast.ts";
import { normalizeBooleanArgs, printLiteral } from "./args.ts";
import { commandText } from "./cg.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * 立ち絵のちらつき（不要な退場・再登場）の検出と自動修正提案（check.ts から呼び出し）。
 * - chara-reshow（警告）: 立ち絵を退場させた直後（本文を挟まず）に同一キャラクターを再登場させている箇所。退場させず表情差分のみ切り替えればちらつかない。
 *   退場コマンド行を削除（@chara-hide-all の場合は他キャラのみの個別退場に変換）する修正案を付与する。ただし以下の画面結果が変わるケースでは自動修正を付けない:
 *   - 再登場行で立ち位置・差分・反転が省略されており、退場させずに残すと直前の状態を引き継いで見た目が変わる場合
 *   - 退場から再登場までの間に別キャラクターを登場させている場合（退場行を消すと複数人が同時に並んでしまうため）
 * - chara-hide-per-line（警告）: 本文 FLICKER_CHAIN_LINES 行以内ごとに @chara-hide-all で全員を消して出し直すパターンが FLICKER_CHAIN 回以上連続している箇所
 *   （同席しているキャラクターも常に 1 人しか表示されず、話者が替わるたびにちらつく）
 * - chara-solo（情報・記法提案）: ステージ上に誰か表示されている状態で @chara-hide-all の直後行に @chara を記述している箇所。
 *   `@chara … solo=true` の 1 行に統合する修正案（replace-lines）を付与する。全消去に time 以外の指定がある、登場モーションがある、
 *   再登場キャラの省略パラメータで見た目が変わる、または対象キャラの表示状態が不明な場合は提案しない。
 *
 * シナリオを上から順に走査して立ち絵の表示状態を追跡し、ラベル、@if、@choice、@jump 等の分岐・合流箇所および場面転換コマンド（背景変更、暗転、動画、@wait）で状態をリセットする。
 * マクロ（@define）呼び出しの内部は追跡しない。
 */

/** 退場から再登場までに挟める本文（台詞・地の文）の最大行数。0 のため本文を 1 行でも挟めば直後の再登場とはみなさない（退場後に地の文が続く演出は自然なため）。 */
export const FLICKER_RESHOW_LINES = 0;
/** 台詞ごとの全消去ループと判定する、連続する @chara-hide-all 間の最大本文行数。 */
export const FLICKER_CHAIN_LINES = 2;
/** 台詞ごとの全消去ループと判定する、連続する @chara-hide-all の最小回数。 */
export const FLICKER_CHAIN = 3;

/** 場面転換とみなして追跡を区切るコマンド集合（背景変更コマンドは backgrounds アセット型パラメータの有無で別途判定）。 */
const SCENE_BREAKS: ReadonlySet<string> = new Set(["scene-change", "mask", "mask-off", "movie", "wait"]);

type CommandStatement = Extract<Statement, { kind: "command" }>;

/**
 * 立ち絵の表示状態のうち、@chara で省略した際に「表示中なら現状維持、非表示ならデフォルト値」となる属性。
 * at は立ち位置名（x, y 座標指定時は null）、variant は差分名（デフォルト差分は ""）、sized はサイズや重なり順の明示指定があるか。
 */
interface Look {
  at: string | null;
  variant: string;
  flip: boolean;
  sized: boolean;
}

/** 非表示状態のキャラクターを @chara で新規登場させた際のデフォルト表示状態。 */
const FRESH: Look = { at: "center", variant: "", flip: false, sized: false };

/** 1 つの退場コマンドと、その直後に再登場したキャラクター群の記録。 */
interface HideGroup {
  cmd: CommandStatement;
  /** @chara-hide-all 実行時点でステージ上にいたと確定しているキャラクター集合（不明時や単体の @chara-hide 時は null）。 */
  onStage: ReadonlySet<string> | null;
  /** 再登場したキャラクターと行情報。keeps は退場させずに残しても同じ表示結果になるか、between は退場から再登場の間に別キャラが登場したか。 */
  reshown: { who: string; line: number; keeps: boolean; between: boolean; cmd: CommandStatement; before: Look | undefined }[];
}

/** 現在表示中と判明しているキャラクターの立ち絵セット（未指定時は null）と表示属性。 */
interface Shown {
  appearance: string | null;
  look: Look;
}

interface Run {
  shown: Map<string, Shown>;
  /** ステージ上の表示中キャラクターを漏れなく把握できているか（@chara-hide-all または @scene-change 直後から確定状態になる）。 */
  complete: boolean;
  /** 退場したキャラクター名から、退場コマンド・経過本文行数・退場前の立ち絵セットと表示属性（不明時は undefined）・別キャラ登場有無へのマップ。 */
  hidden: Map<string, { group: HideGroup; texts: number; appearance: string | null | undefined; look: Look | undefined; between: boolean }>;
  /** 連続する @chara-hide-all の追跡情報（コマンド配列、直前の全消去からの本文行数、間に誰か登場させたか）。 */
  chain: { cmds: CommandStatement[]; texts: number; showed: boolean } | null;
}

export function checkSpriteFlicker(script: Script, registry: Registry): Diagnostic[] {
  const out: Diagnostic[] = [];
  const groups: HideGroup[] = [];
  /** chara-hide-per-line として警告済みの行範囲（先頭と末尾の @chara-hide-all 行番号）。同範囲内での個別の chara-reshow 重複警告を抑止する。 */
  const chained: [number, number][] = [];

  // 同じ命令の複数の属性を続けて読むため、直前の1件だけ正規化結果を再利用する。
  let previous: { command: CommandStatement; args: Argument[] } | undefined;
  const argsOf = (command: CommandStatement, spec: CommandSpec | undefined): readonly Argument[] => {
    if (previous?.command !== command) previous = { command, args: spec ? normalizeBooleanArgs(spec, command.args) : command.args };
    return previous.args;
  };
  const value = (s: CommandStatement, key: string): string | null => {
    const spec: CommandSpec | undefined = registry.get(s.name);
    let pos = 0;
    for (const a of argsOf(s, spec)) {
      const k = a.key ?? spec?.positional[pos++];
      if (k !== key) continue;
      const v = a.value;
      return v.kind === "string" ? v.value : v.kind === "bool" || v.kind === "number" ? String(v.value) : v.kind === "duration" ? v.source : null;
    }
    return spec?.params[key]?.default ?? null;
  };
  const backgrounds = new Map<CommandSpec, boolean>();
  /** 背景を変更する命令かどうかは、今回の検査中は仕様ごとに一度だけ判定する。 */
  const changesBackground = (name: string): boolean => {
    const spec = registry.get(name);
    if (!spec) return false;
    const cached = backgrounds.get(spec);
    if (cached !== undefined) return cached;
    const changes = Object.values(spec.params).some((p) => p.type.kind === "asset" && p.type.folder === "backgrounds");
    backgrounds.set(spec, changes);
    return changes;
  };
  /** 指定パラメータがその行に明示されているか、またはプロジェクト設定（commandDefaults）でデフォルト値を持つかを判定する。 */
  const written = (s: CommandStatement, key: string): boolean => {
    const spec = registry.get(s.name);
    let pos = 0;
    return argsOf(s, spec).some((a) => (a.key ?? spec?.positional[pos++]) === key) || spec?.params[key]?.default !== undefined;
  };
  /** @chara 行適用後の表示属性を計算する（before には表示中なら現在の属性、非表示なら FRESH を渡す）。 */
  const lookOf = (s: CommandStatement, before: Look): Look => {
    const at = value(s, "at");
    const placed = written(s, "x") || written(s, "y");
    const variant = value(s, "variant");
    const flip = value(s, "flip");
    return {
      at: placed ? null : (at ?? before.at),
      variant: variant ?? before.variant,
      flip: flip === null ? before.flip : flip === "true",
      sized: before.sized || written(s, "width") || written(s, "height") || written(s, "z"),
    };
  };
  const sameLook = (a: Look, b: Look) => a.at !== null && a.at === b.at && a.variant === b.variant && a.flip === b.flip && !a.sized && !b.sized;

  /** 登場・退場に fade 以外のモーションが指定されているかを判定する（意図的な出入り演出の除外用）。 */
  const moves = (s: CommandStatement, key: "enter" | "exit") => {
    const v = value(s, key);
    return v !== null && v !== "fade";
  };

  /**
   * 退場行を削除しても再登場時と同じ見た目になるよう、省略されていた立ち位置と反転を補完した @chara 行を生成する（補完不能なら null）。
   * デフォルト差分は名前で明示指定できないため、退場前が非デフォルト差分で再登場行が差分指定を省略している場合は補完できない。
   */
  const keepLine = (s: CommandStatement, before: Look | undefined): string | null => {
    if (!before || before.at === null || before.sized) return null;
    const after = lookOf(s, FRESH);
    if (after.at === null || after.sized) return null;
    if (after.variant !== before.variant && value(s, "variant") === null) return null;
    let line = commandText(s.name, s.args);
    if (after.at !== before.at && value(s, "at") === null) line += ` at=${after.at}`;
    if (after.flip !== before.flip && value(s, "flip") === null) line += ` flip=${after.flip}`;
    return line;
  };

  const fresh = (): Run => ({ shown: new Map(), complete: false, hidden: new Map(), chain: null });

  const endChain = (run: Run) => {
    const c = run.chain;
    run.chain = null;
    if (!c || c.cmds.length < FLICKER_CHAIN) return;
    const last = c.cmds.at(-1)!.line;
    chained.push([c.cmds[0]!.line, last]);
    out.push({
      severity: "warning",
      code: "chara-hide-per-line",
      message: `台詞の ${FLICKER_CHAIN_LINES} 行以内ごとに @chara-hide-all で全員を消して出し直しています（${c.cmds.length} 回、${last} 行目まで）。立ち絵がちらつき、同じ場にいる人物も一人しか立ちません`,
      file: script.file,
      line: c.cmds[0]!.line,
      hint: "同じ場にいる人物は at=left、at=right などで立たせたまま、@chara 名前 差分 で表情だけ替えます。話している人物は話者強調（liminalia.json の ui.chara.focus）で目立たせられます。一人ずつ出すなら @chara 名前 solo=true と書きます",
    });
  };

  const textLine = (run: Run) => {
    for (const [who, h] of run.hidden) if (++h.texts > FLICKER_RESHOW_LINES) run.hidden.delete(who);
    if (run.chain && ++run.chain.texts > FLICKER_CHAIN_LINES) endChain(run);
  };

  const command = (run: Run, s: CommandStatement) => {
    if (SCENE_BREAKS.has(s.name) || changesBackground(s.name)) {
      run.hidden.clear();
      endChain(run);
      if (s.name === "scene-change") {
        const hide = value(s, "hide-chara");
        if (hide !== "false") {
          if (hide !== "true") {
            run.shown.clear();
            run.complete = false;
          } else if (!written(s, "hide-who")) {
            run.shown.clear();
            run.complete = true;
          } else {
            const who = value(s, "hide-who");
            if (who === null) { run.shown.clear(); run.complete = false; }
            else run.shown.delete(who);
          }
        }
      }
      return;
    }
    if (s.name === "chara-hide-all") {
      const group: HideGroup = { cmd: s, onStage: run.complete ? new Set(run.shown.keys()) : null, reshown: [] };
      groups.push(group);
      if (!moves(s, "exit")) for (const [who, shown] of run.shown) run.hidden.set(who, { group, texts: 0, appearance: shown.appearance, look: shown.look, between: false });
      run.shown.clear();
      run.complete = true;
      // 全消去の連続判定（直前の全消去から本文が FLICKER_CHAIN_LINES 行以内で、かつ間に誰か登場させている場合）
      if (run.chain && run.chain.showed) run.chain = { cmds: [...run.chain.cmds, s], texts: 0, showed: false };
      else {
        endChain(run);
        run.chain = { cmds: [s], texts: 0, showed: false };
      }
      return;
    }
    if (s.name === "chara-hide") {
      const who = value(s, "who");
      if (who === null) return;
      const shown = run.shown.get(who);
      run.shown.delete(who);
      if (moves(s, "exit")) return;
      const group: HideGroup = { cmd: s, onStage: null, reshown: [] };
      groups.push(group);
      run.hidden.set(who, { group, texts: 0, appearance: shown?.appearance, look: shown?.look, between: false });
      return;
    }
    if (s.name !== "chara") return;
    const who = value(s, "who");
    if (who === null) return;
    if (written(s, "clear")) {
      run.shown.clear();
      run.hidden.clear();
      run.complete = true;
    }
    if (run.chain) run.chain.showed = true;
    // 退場中リストにない新規キャラクターが登場した場合、退場中キャラとの間に別キャラが表示されたと記録する（同時退場したキャラの再登場は除外）
    if (!run.hidden.has(who)) for (const h of run.hidden.values()) h.between = true;
    const hidden = run.hidden.get(who);
    const appearance = value(s, "appearance");
    // 立ち絵セット（衣装等）を切り替える再登場やモーション付きの登場は意図的な演出として警告対象外とする
    // 退場前の立ち絵セットが不明な場合は、再登場時も appearance 未指定のときのみ同一セットとみなす
    const same = hidden !== undefined && (hidden.appearance === undefined ? appearance === null : hidden.appearance === appearance);
    if (hidden && same && !moves(s, "enter")) {
      // 新規登場として評価した属性と、表示維持として評価した属性が一致すれば退場行を削除しても画面結果は変わらない
      const keeps = hidden.look !== undefined && sameLook(lookOf(s, FRESH), lookOf(s, hidden.look));
      hidden.group.reshown.push({ who, line: s.line, keeps, between: hidden.between, cmd: s, before: hidden.look });
    }
    run.hidden.delete(who);
    const before = run.shown.get(who);
    if (value(s, "solo") === "true") {
      run.shown.clear();
      run.complete = true;
      run.hidden.clear();
    }
    run.shown.set(who, { appearance: appearance ?? before?.appearance ?? null, look: lookOf(s, before?.look ?? FRESH) });
  };

  /** @chara-hide-all の直後行にある @chara を `solo=true` の 1 行に統合できる場合に chara-solo を報告する（全消去前の表示状態で判定）。 */
  const soloCandidate = (run: Run, hide: CommandStatement, next: Statement | undefined, following: Statement | undefined) => {
    if (run.shown.size === 0 || !registry.get("chara")?.params.solo) return;
    if (next?.kind !== "command" || next.name !== "chara" || next.line !== hide.line + 1) return;
    // 連続して複数人を登場させる箇所は 1 人だけ残す solo=true への置換対象外
    if (following?.kind === "command" && following.name === "chara" && following.line === next.line + 1) return;
    if (moves(next, "enter") || value(next, "solo") === "true") return;
    // @chara-hide-all に time 以外のパラメータがある場合は退場挙動が変わるため対象外
    const spec = registry.get(hide.name);
    let pos = 0;
    if (argsOf(hide, spec).some((a) => (a.key ?? spec?.positional[pos++]) !== "time")) return;
    const who = value(next, "who");
    if (who === null) return;
    const before = run.shown.get(who);
    if (before) {
      // 既にステージ上にいるキャラクターは solo=true だと直前の見た目を引き継ぐため、全消去後の新規登場と同じ見た目になる場合のみ提案する
      if (!sameLook(lookOf(next, FRESH), lookOf(next, before.look))) return;
      if (!sameLook(before.look, lookOf(next, before.look))) return;
      if (value(next, "appearance") === null && before.appearance !== null) return;
    } else if (!run.complete) return;
    const shown = commandText(next.name, next.args);
    const fix: DiagnosticFix = { kind: "replace-lines", lines: [commandText(hide.name, hide.args), shown], with: `${shown} solo=true` };
    out.push({
      severity: "info",
      code: "chara-solo",
      message: `全員を消してすぐ ${who} を出しています。@chara の solo=true で一行にまとめられます（ほかの人物を消してから ${who} を出します）`,
      file: script.file,
      line: hide.line,
      hint: `${shown} solo=true にして、全員を消す行を削除します`,
      fix,
      fixes: [fix],
    });
  };

  const block = (body: readonly Statement[]) => {
    let run = fresh();
    const cut = () => {
      endChain(run);
      run = fresh();
    };
    for (let i = 0; i < body.length; i++) {
      const s = body[i]!;
      switch (s.kind) {
        case "say":
        case "prose":
          textLine(run);
          break;
        case "command":
          if (s.name === "chara-hide-all") soloCandidate(run, s, body[i + 1], body[i + 2]);
          command(run, s);
          break;
        case "if":
          cut();
          for (const b of s.branches) block(b.body);
          break;
        case "define":
          cut();
          block(s.body);
          break;
        case "label":
        case "choice":
        case "jump":
        case "call":
        case "return":
        case "content":
        case "script":
          cut();
          break;
        default:
          break;
      }
    }
    endChain(run);
  };

  block(script.body);

  /** wait=false の @chara-hide-all と直後の @chara を、同じ消去時間を保つ `clear` パラメータ付きの 1 行にまとめる修正案を作る。 */
  const clearFix = (hide: CommandStatement, next: CommandStatement): DiagnosticFix | undefined => {
    if (hide.name !== "chara-hide-all" || next.line !== hide.line + 1 || !registry.get("chara")?.params.clear) return;
    if (written(next, "clear") || value(hide, "wait") !== "false" || value(hide, "exit") !== "fade") return;
    if (value(hide, "skip") === null || value(hide, "skip") !== value(next, "skip")) return;
    const hideSpec = registry.get("chara-hide-all");
    const hideArgs = argsOf(hide, hideSpec);
    if (hideArgs.some((a) => a.key !== "time") || hideArgs.length > 1) return;
    const given = hideArgs.find((a) => a.key === "time");
    const time = given ? printLiteral(given.value) : hideSpec?.params.time?.default;
    if (time === undefined) return;
    const shown = commandText(next.name, next.args);
    return { kind: "replace-lines", lines: [commandText(hide.name, hide.args), shown], with: `${shown} clear=${time}` };
  };

  for (const g of groups) {
    const line = g.cmd.line;
    if (g.reshown.length === 0 || chained.some(([from, to]) => line >= from && line <= to)) continue;
    const names = [...new Set(g.reshown.map((r) => r.who))];
    const who = names.join("、");
    const first = names[0]!;
    let hint: string;
    let fix: DiagnosticFix | undefined;
    const between = g.reshown.find((r) => r.between);
    const changes = g.reshown.find((r) => !r.keeps);
    const repositioned = g.reshown.find((r) => {
      if (!r.before) return true;
      const after = lookOf(r.cmd, FRESH);
      return r.before.at === null || after.at === null || r.before.at !== after.at || r.before.sized || after.sized;
    });
    const adjacent = g.reshown.find((r) => r.line === line + 1);
    const equivalent = adjacent ? clearFix(g.cmd, adjacent.cmd) : undefined;
    if (equivalent) {
      hint = "消去時間を保ったまま、全消しと表示を @chara の clear にまとめます";
      fix = equivalent;
      // 同じ 2 行に対して演出タイミングが異なりうる chara-solo の提案が既にあれば重複を避けて取り除く
      const duplicate = out.findIndex((d) => d.code === "chara-solo" && d.line === line);
      if (duplicate !== -1) out.splice(duplicate, 1);
    } else if (between) {
      // 1 人ずつ順番に表示しているケース（退場行を単純削除すると間に出したキャラクターと同時に並んでしまう）
      hint = `${between.who} を消してから出し直すまでの間に、ほかの人物を出しています。一人ずつ出すなら、出す行に solo=true を書いて、全員を消す行を削除します`;
    } else if (repositioned) {
      hint = `${repositioned.who} の立ち位置や大きさが変わるため、消す行を残します。消さずに残すと移動や切り替えの演出が変わります`;
    } else if (changes) {
      // 再登場行で省略された立ち位置・差分・反転が、退場させずに残すと直前の値を引き継いでしまうケース
      const single = g.reshown.length === 1 && changes.line === line + 1;
      const alone = g.cmd.name === "chara-hide" || (g.onStage !== null && [...g.onStage].every((n) => names.includes(n)));
      const kept = single && alone ? keepLine(changes.cmd, changes.before) : null;
      if (kept !== null) {
        // 退場行と再登場行が隣接している場合は、省略されていた属性を補完した 1 行の @chara に統合する
        hint = `${who} は消さずに残し、${changes.line} 行目に省いていた立ち位置を書き足して、この行を削除します（${kept}）`;
        fix = { kind: "replace-lines", lines: [commandText(g.cmd.name, g.cmd.args), commandText(changes.cmd.name, changes.cmd.args)], with: kept };
      } else {
        hint = `${who} は消さずに残し、表情は @chara ${first} 差分 で替えます。${changes.line} 行目は立ち位置か差分を省いているので、残すと前の見た目のまま替わります。先に at= と差分を書きます`;
      }
    } else if (g.cmd.name === "chara-hide") {
      hint = `消さずに残し、表情は @chara ${first} 差分 で替えます（この行を削除します）`;
      fix = { kind: "delete-line", text: commandText(g.cmd.name, g.cmd.args) };
    } else {
      const rest = g.onStage ? [...g.onStage].filter((n) => !names.includes(n)) : null;
      if (rest && rest.length === 0) {
        hint = `${who} は消さずに残し、表情は @chara ${first} 差分 で替えます（この行を削除します）`;
        fix = { kind: "delete-line", text: commandText(g.cmd.name, g.cmd.args) };
      } else if (rest && rest.length === 1) {
        hint = `${who} は消さずに残し、${rest[0]} だけを @chara-hide ${rest[0]} で消します。表情は @chara ${first} 差分 で替えます`;
        // @chara-hide-all を残りの 1 人だけ退場させる @chara-hide に置換する（@chara-hide は名前なしの時間指定を持たないため 100ms → time=100ms のように名前付きに正規化する）
        const spec = registry.get(g.cmd.name);
        const args = argsOf(g.cmd, spec);
        fix = { kind: "replace-lines", lines: [commandText(g.cmd.name, g.cmd.args)], with: commandText("chara-hide", [{ key: null, value: { kind: "string", value: rest[0]!, quoted: false }, column: 0 }, ...args]) };
      } else {
        hint = `${who} は消さずに残し、退場する人物だけを @chara-hide で消します。表情は @chara ${first} 差分 で替えます`;
      }
    }
    out.push({
      severity: "warning",
      code: "chara-reshow",
      message: `${who} をここで消して、すぐ後（${g.reshown[0]!.line} 行目）で出し直しています。消えてまた出るので立ち絵がちらつきます`,
      file: script.file,
      line,
      hint,
      ...(fix ? { fix, fixes: [fix] } : {}),
    });
  }
  return out;
}
