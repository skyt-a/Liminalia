import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Inline, Literal, Script, Statement } from "./ast.ts";
import { parseArgs, parseLiteral, printLiteral, sameLiteral } from "./args.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * `@mask` 〜 `@mask-off` の連続コマンド群のうち、単一の `@scene-change` で等価に表現できる箇所を情報診断（scene-change-candidate）として検出し、
 * 1 行にまとめる自動修正（replace-lines）を提案する。以下の条件を満たすブロックのみを対象とする:
 * - 間のコマンドが @bg, @chara-hide-all, @stop-bgm, @bgm のみ（空行やコメントを含まず、各コマンド高々 1 回）で、@bg か @chara-hide-all のいずれかを含むこと。
 *   ただし直前に立ち絵が全消去済みであれば、間に @wait のみを挟む暗転・明転も統合対象とする（待機時間は hold に変換）。
 * - @mask の指定パラメータは time / color / hide-window のみ、@mask-off は time のみ（トランジション方式やルール画像の指定がある場合は対象外）。
 *   黒以外のマスク色（ホワイトアウト演出など）は場面転換ではないケースが多いため除外する。
 * - 暗転・明転時間は time（異なる場合は fade-out と fade-in）、暗転中に待機する @bg / @chara-hide-all の所要時間は hold に変換する。
 * - BGM 操作（@stop-bgm, @bgm）は暗転直後（待機を伴うコマンドより前）にある場合のみ対象とし、@bgm の指定パラメータは file / time / volume に限る。
 * - @chara-hide-all を含まないブロックは、同一フローの直前行までに立ち絵が全消去され、その後 @chara で再登場していないと確定できる場合のみ対象とする
 *   （@scene-change は常に全立ち絵を消去するため）。wait=false の @chara-hide-all が明転フェードに重なる場合は、演出タイミングが変わる旨を添えて提案する。
 * プロジェクトのデフォルト値（commandDefaults）を適用したコマンド仕様に基づいてパラメータを解釈し、@scene-change のデフォルト値と一致するパラメータは出力を省略する。
 */

/** 立ち絵を表示しないコマンド群（立ち絵が全消去済みである状態を維持できるコマンド）。 */
const KEEPS_SPRITES = new Set(["bg", "bgm", "stop-bgm", "se", "stop-se", "wait", "mask", "mask-off", "voice", "chara-hide", "chara-hide-all", "scene-change", "window", "quake", "name", "name-off", "camera", "reset-camera", "cg-unlock"]);
const BODY = new Set(["bg", "chara-hide-all", "stop-bgm", "bgm"]);

/** ミリ秒数を期間リテラル表記に整形する（1000 の倍数は秒表記）。 */
function durationText(ms: number): string {
  return ms > 0 && ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

/** 明示されたパラメータのマップを返す（位置指定パラメータは positional の名前で解決。式を含む場合は null）。 */
function written(spec: CommandSpec, args: readonly Argument[]): Map<string, Literal> | null {
  const out = new Map<string, Literal>();
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const key = a.key ?? spec.positional[position++];
    if (key === undefined || a.value.kind === "expr" || out.has(key)) return null;
    out.set(key, a.value);
  }
  return out;
}

/** パラメータのリテラル値を返す（未指定時はコマンド仕様のデフォルト値）。 */
function valueOf(spec: CommandSpec, args: ReadonlyMap<string, Literal>, key: string): Literal | undefined {
  const w = args.get(key);
  if (w) return w;
  const d = spec.params[key]?.default;
  return d === undefined ? undefined : parseLiteral(d);
}

const msOf = (v: Literal | undefined): number | null => (v === undefined ? 0 : v.kind === "duration" ? v.ms : null);
const boolOf = (v: Literal | undefined, fallback: boolean): boolean | null => (v === undefined ? fallback : v.kind === "bool" ? v.value : null);

/** 指定されたすべてのパラメータキーが allowed に含まれるかを判定する。 */
const only = (args: ReadonlyMap<string, Literal>, allowed: readonly string[]) => [...args.keys()].every((k) => allowed.includes(k));

/** allowed 以外の未指定パラメータがプロジェクト設定（commandDefaults）で上書きされているかを判定する。 */
const projectDefaults = (spec: CommandSpec, allowed: readonly string[]) => Object.entries(spec.params).some(([k, p]) => p.projectDefault && !allowed.includes(k));

type Command = Extract<Statement, { kind: "command" }>;

/** @mask 〜 @mask-off の連続コマンドを等価な @scene-change 行に変換する（変換不可なら null）。 */
function convert(mask: Command, body: readonly Command[], off: Command, registry: Registry, spritesClear: boolean, allowOverlap = false): string | null {
  const maskSpec = registry.get("mask");
  const offSpec = registry.get("mask-off");
  const sc = registry.get("scene-change");
  if (!maskSpec || !offSpec || !sc) return null;
  // プロジェクトのデフォルト設定で特定キャラのみ退場させる場合は全消去を再現できないため対象外
  if (sc.params["hide-who"]?.default !== undefined) return null;
  const m = written(maskSpec, mask.args);
  const o = written(offSpec, off.args);
  if (!m || !o || !only(m, ["time", "color", "hide-window"]) || !only(o, ["time"])) return null;
  if (projectDefaults(maskSpec, ["time", "color", "hide-window"]) || projectDefaults(offSpec, ["time"])) return null;
  const fadeOut = msOf(valueOf(maskSpec, m, "time"));
  const fadeIn = msOf(valueOf(offSpec, o, "time"));
  const color = valueOf(maskSpec, m, "color");
  const hideWindow = boolOf(valueOf(maskSpec, m, "hide-window"), true);
  if (fadeOut === null || fadeIn === null || hideWindow === null || (color !== undefined && color.kind !== "color")) return null;
  // 黒以外のマスク色（ホワイトアウト演出など）は場面転換ではないケースが多いため対象外
  if (color && !sameAsDefault(sc, "color", printLiteral(color))) return null;

  const names = body.map((c) => c.name);
  // 事前に立ち絵が全消去済みなら、暗転・待機・明転のみのブロックも背景変更なしで統合可能
  const waitOnly = spritesClear && body.length === 1 && body[0]!.name === "wait";
  if (new Set(names).size !== names.length || !names.every((n) => BODY.has(n) || (waitOnly && n === "wait"))) return null;
  if (!names.includes("bg") && !names.includes("chara-hide-all") && !waitOnly) return null;
  if (waitOnly && (sc.params["bg-color"]?.default !== undefined || sc.params.tone?.default !== undefined)) return null;
  if (names.includes("bgm") && names.includes("stop-bgm")) return null;

  let t = 0;
  let image: string | null = null;
  let bgm: string | null = null;
  let bgmVolume: Literal | undefined;
  let stop = false;
  let bgmFade = 0;
  let spriteEnd = 0;
  let backgroundEnd = 0;
  let hideAll = false;
  for (const c of body) {
    const spec = registry.get(c.name);
    if (!spec) return null;
    const a = written(spec, c.args);
    if (!a) return null;
    if (c.name === "wait") {
      if (!waitOnly || !only(a, ["time"]) || spec.params.skip?.default !== "true") return null;
      const duration = a.get("time");
      if (duration?.kind !== "duration") return null;
      t += duration.ms;
    } else if (c.name === "chara-hide-all") {
      if (!only(a, ["time", "wait"])) return null;
      const y = msOf(valueOf(spec, a, "time"));
      const wait = boolOf(valueOf(spec, a, "wait"), false);
      if (y === null || wait === null) return null;
      hideAll = true;
      if (wait) t += y;
      else spriteEnd = Math.max(spriteEnd, t + y);
    } else if (c.name === "bg") {
      if (!only(a, ["image", "time", "wait"])) return null;
      const img = a.get("image");
      const x = msOf(valueOf(spec, a, "time"));
      const wait = boolOf(valueOf(spec, a, "wait"), true);
      if (img?.kind !== "string" || x === null || wait === null) return null;
      image = img.value;
      if (wait) t += x;
      else backgroundEnd = Math.max(backgroundEnd, t + x);
    } else if (c.name === "stop-bgm") {
      if (!only(a, ["time"]) || t > 0) return null;
      const f = msOf(valueOf(spec, a, "time"));
      if (f === null) return null;
      stop = true;
      bgmFade = f;
    } else if (c.name === "bgm") {
      if (!only(a, ["file", "time", "volume"]) || t > 0) return null;
      // @scene-change の bgm はループ再生固定のため、プロジェクトのデフォルト設定で非ループやクロスフェード等に変更されている場合は対象外
      if (projectDefaults(spec, ["time", "volume"])) return null;
      const file = a.get("file");
      const f = msOf(valueOf(spec, a, "time"));
      if (file?.kind !== "string" || f === null) return null;
      bgm = file.value;
      bgmVolume = a.get("volume");
      bgmFade = f;
    }
  }
  if (!hideAll && !spritesClear) return null;
  const overlaps = hideAll && spriteEnd > t && !spritesClear;
  if (overlaps && !allowOverlap) return null;
  if (allowOverlap && !overlaps) return null;
  // 背景のフェード時間まで明転に重なる場合は、立ち絵だけでなく背景の見え方も変わるため提案しない
  if (allowOverlap && backgroundEnd > t) return null;

  // 出力パラメータの組み立て（デフォルト値と一致するパラメータは省略）
  const out: string[] = [];
  const put = (key: string, text: string) => {
    if (!sameAsDefault(sc, key, text)) out.push(`${key}=${text}`);
  };
  if (image !== null) out.push(/[\s"=(){}]/.test(image) || image.startsWith("//") ? JSON.stringify(image) : image);
  else if (sc.params.image?.default !== undefined) return null;
  const separate = fadeOut !== fadeIn || sc.params["fade-out"]?.default !== undefined || sc.params["fade-in"]?.default !== undefined;
  if (separate) {
    out.push(`fade-out=${durationText(fadeOut)}`, `fade-in=${durationText(fadeIn)}`);
  } else put("time", durationText(fadeOut));
  put("hold", durationText(t));
  if (sc.params["hide-chara"]) put("hide-chara", "true");
  if (sc.params["hide-at"]?.default !== undefined) out.push("hide-at=covered");
  else put("hide-chara-at", "covered");
  put("hide-fade", "0ms");
  put("color", color ? printLiteral(color) : "#000000");
  if (bgm !== null) {
    out.push(`bgm=${bgm}`);
    if (bgmVolume) put("bgm-volume", printLiteral(bgmVolume));
  } else if (sc.params.bgm?.default !== undefined) return null;
  put("stop-bgm", String(stop));
  if (stop || bgm !== null) put("bgm-fade", durationText(bgmFade));
  put("hide-window", String(hideWindow));
  if (hideWindow && sc.params["hide-window-at"]) put("hide-window-at", "covered");
  put("keep-mask", "false");
  return `@scene-change${out.length > 0 ? ` ${out.join(" ")}` : ""}`;
}

/** 指定したパラメータ値が @scene-change のデフォルト値（commandDefaults 適用後）と一致するかを判定する。 */
function sameAsDefault(spec: CommandSpec, key: string, text: string): boolean {
  return sameLiteral(parseLiteral(text), spec.params[key]?.default);
}

/** 本文内のインラインコマンド（{@chara …} など）が立ち絵を表示する可能性があるかを判定する。 */
function showsSprite(content: readonly Inline[]): boolean {
  return content.some((n) => (n.kind === "command" && !KEEPS_SPRITES.has(n.name)) || ("children" in n && showsSprite(n.children)));
}

/** コマンド行の正規化文字列を返す（fix.ts の commandShape と同じ形式で、自動修正適用時の行内容照合に使う）。 */
function shapeOf(c: Command): string {
  return [`@${c.name}`, ...c.args.map((a) => `${a.key === null ? "" : `${a.key}=`}${printLiteral(a.value)}`)].join(" ");
}

/** 暗転直前の退場コマンドと直後の @scene-change を、暗転開始と同時に退場する単一の @scene-change に統合する。 */
function mergeHideAndScene(hide: Command, scene: Command, registry: Registry): string | null {
  const hideSpec = registry.get(hide.name);
  const sceneSpec = registry.get("scene-change");
  if (!hideSpec || !sceneSpec || !sceneSpec.params["hide-chara-at"] || !sceneSpec.params["hide-fade"]) return null;
  const h = written(hideSpec, hide.args);
  const s = written(sceneSpec, scene.args);
  if (!h || !s || !only(h, hide.name === "chara-hide" ? ["who", "time"] : ["time"]) || s.has("hide-at") || s.has("hide-chara-at") || s.has("hide-fade")) return null;
  if (boolOf(valueOf(sceneSpec, s, "hide-chara"), true) !== true) return null;
  const sceneWho = valueOf(sceneSpec, s, "hide-who");
  if (hide.name === "chara-hide") {
    const who = h.get("who");
    if (who?.kind !== "string" || sceneWho?.kind !== "string" || who.value !== sceneWho.value) return null;
  } else if (sceneWho !== undefined) return null;
  if (boolOf(valueOf(hideSpec, h, "wait"), false) !== false || boolOf(valueOf(hideSpec, h, "skip"), true) !== true) return null;
  const exit = valueOf(hideSpec, h, "exit");
  if (exit?.kind !== "string" || exit.value !== "fade") return null;
  const fade = msOf(valueOf(hideSpec, h, "time"));
  if (fade === null || fade < 0) return null;
  // 単体退場（@chara-hide）は自動配置の詰め直しも伴うため、退場完了前に暗転完了後の処理が重なる場合は統合しない
  if (hide.name === "chara-hide") {
    const out = msOf(valueOf(sceneSpec, s, "fade-out") ?? valueOf(sceneSpec, s, "time"));
    if (out === null || fade > out) return null;
  }
  const timing = sceneSpec.params["hide-at"]?.default !== undefined ? "hide-at=start" : "hide-chara-at=start";
  return `${shapeOf(scene)} ${timing} hide-fade=${durationText(fade)}`;
}

export function sceneChangeCandidates(script: Script, registry: Registry): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (!registry.get("scene-change")) return out;
  const visit = (body: readonly Statement[]) => {
    /** 直前までに立ち絵が全消去され、その後再登場していないことが確定しているか。 */
    let clear = false;
    for (let i = 0; i < body.length; i++) {
      const s = body[i]!;
      if (s.kind === "if") {
        for (const b of s.branches) visit(b.body);
        clear = false;
        continue;
      }
      if (s.kind === "define") {
        visit(s.body);
        continue;
      }
      if (s.kind === "label" || s.kind === "choice" || s.kind === "jump" || s.kind === "call" || s.kind === "return") {
        clear = false;
        continue;
      }
      if (s.kind === "say" || s.kind === "prose") {
        if (showsSprite(s.content)) clear = false;
        continue;
      }
      if (s.kind !== "command") continue;
      const next = body[i + 1];
      const wait = body[i + 2];
      const off = body[i + 3];
      if (s.name === "chara-hide-all" && next?.kind === "command" && next.name === "mask" && wait?.kind === "command" && wait.name === "wait" && off?.kind === "command" && off.name === "mask-off" && next.line === s.line + 1 && wait.line === next.line + 1 && off.line === wait.line + 1) {
        const scene = convert(next, [wait], off, registry, true);
        const synthetic = scene === null ? null : { ...next, name: "scene-change", args: parseArgs(scene.slice("@scene-change".length).trim(), 1).args };
        const replacement = synthetic ? mergeHideAndScene(s, synthetic, registry) : null;
        if (replacement) {
          const lines = [s, next, wait, off].map(shapeOf);
          const fix = { kind: "replace-lines" as const, lines, with: replacement };
          out.push({ severity: "info", code: "scene-change-candidate", message: "全消しと暗転、待機、明転は、暗転と同時に消す @scene-change 一つにまとめられます", file: script.file, line: s.line, hint: `${replacement} にします`, fix, fixes: [fix] });
          i += 3;
          clear = true;
          continue;
        }
      }
      if ((s.name === "chara-hide-all" || s.name === "chara-hide") && next?.kind === "command" && next.name === "scene-change" && next.line === s.line + 1) {
        const replacement = mergeHideAndScene(s, next, registry);
        if (replacement) {
          const fix = { kind: "replace-lines" as const, lines: [shapeOf(s), shapeOf(next)], with: replacement };
          out.push({ severity: "info", code: "scene-change-candidate", message: "立ち絵の退場とシーン切り替えの2行は、暗転と同時に消す @scene-change 一つにまとめられます", file: script.file, line: s.line, hint: `${replacement} にします`, fix, fixes: [fix] });
        }
      }
      if (s.name === "mask") {
        // @mask-off まで空行やコメントを挟まず連続するコマンド行のみを収集する
        const block: Command[] = [];
        let j = i + 1;
        let line = s.line;
        for (; j < body.length && j - i <= 10; j++) {
          const n = body[j]!;
          if (n.kind !== "command" || n.line !== line + 1 || n.name === "mask-off") break;
          line = n.line;
          block.push(n);
        }
        const off = body[j];
        if (off?.kind === "command" && off.name === "mask-off" && off.line === line + 1 && block.length > 0) {
          const replacement = convert(s, block, off, registry, clear);
          if (replacement) {
            const lines = [s, ...block, off].map(shapeOf);
            const fix = { kind: "replace-lines" as const, lines, with: replacement };
            out.push({
              severity: "info",
              code: "scene-change-candidate",
              message: `@mask から @mask-off までの ${lines.length} 行は、@scene-change 一つで同じ動きになります`,
              file: script.file,
              line: s.line,
              hint: `${replacement} にします`,
              fix,
              fixes: [fix],
            });
            // ブロック内を処理済みとしてスキップ（@scene-change と同様に立ち絵は全消去状態になる）
            i = j;
            clear = true;
            continue;
          }
          const safer = convert(s, block, off, registry, clear, true);
          if (safer) {
            const lines = [s, ...block, off].map(shapeOf);
            const fix = { kind: "replace-lines" as const, lines, with: safer };
            out.push({
              severity: "warning",
              code: "scene-change-sprite-overlap",
              message: "明転が始まっても前の立ち絵の消去が終わっていないため、立ち絵が薄く見えることがあります",
              file: script.file,
              line: s.line,
              hint: `${safer} にすると、暗転中に立ち絵を消してから明転します（元の消え方は変わります）`,
              fix,
              fixes: [fix],
            });
            i = j;
            clear = true;
            continue;
          }
        }
      }
      if (s.name === "chara-hide-all") clear = true;
      else if (s.name === "scene-change") {
        const spec = registry.get(s.name);
        const args = spec ? written(spec, s.args) : null;
        if (!spec || !args) clear = false;
        else if (boolOf(valueOf(spec, args, "hide-chara"), true) === true && valueOf(spec, args, "hide-who") === undefined) clear = true;
      }
      else if (!KEEPS_SPRITES.has(s.name)) clear = false;
    }
  };
  visit(script.body);
  return out;
}
