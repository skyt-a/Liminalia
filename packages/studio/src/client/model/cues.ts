import { normalizeBooleanArgs, parseArgs, type Argument, type CommandSpec, type Literal } from "@liminalia/lang";
import { S } from "../strings.ts";
import { commandKind, commandSource, type CommandKind, type LineInfo } from "./lines.ts";

/**
 * 演出コマンドの日本語要約チップと、折りたたみ時に要約チップを寄せるコマンド行グルーピングモデル。
 */

export interface CueGroup {
  /** グループに含まれる演出コマンド行番号リスト（1始まり）。 */
  lines: number[];
  /** 要約チップを表示する直後の本文行番号（途中にラベルや `@if` / `@jump` 等のフロー境界があり本文行に到達しない場合は `null` で折りたたまない）。 */
  host: number | null;
}

/** 演出コマンドと本文行の間に挟まってもグループを分断しない変数操作コマンド集合。 */
const PASS_THROUGH = new Set(["set", "let"]);

/** 連続する演出コマンド行を直後の本文行ごとにグルーピングする（`@define` マクロ定義内部の行は対象外）。 */
export function cueGroups(table: readonly LineInfo[]): CueGroup[] {
  const groups: CueGroup[] = [];
  let pending: number[] = [];
  const close = (host: number | null) => {
    if (pending.length > 0) groups.push({ lines: pending, host });
    pending = [];
  };
  for (let i = 0; i < table.length; i++) {
    const info = table[i]!;
    const line = i + 1;
    if (info.inDefine) {
      close(null);
      continue;
    }
    switch (info.kind) {
      case "command":
        pending.push(line);
        break;
      case "blank":
      case "comment":
        break;
      case "flow":
        if (!PASS_THROUGH.has(info.name ?? "")) close(null);
        break;
      case "say":
      case "prose":
        close(line);
        break;
      default:
        close(null);
    }
  }
  close(null);
  return groups;
}

export interface ParsedCommand {
  name: string;
  args: Argument[];
}

/** コマンド行テキスト（例: `show アカリ smile at=left`、先頭の `@` は任意）をパースする。 */
export function parseCommandText(source: string): ParsedCommand | null {
  const m = /^@?([a-z][a-z0-9-]*)(?:\s+(.*))?$/s.exec(source.trim());
  if (!m) return null;
  return { name: m[1]!, args: parseArgs(m[2] ?? "", 1).args };
}

export function parseCommandLine(line: string): ParsedCommand | null {
  return parseCommandText(commandSource(line));
}

/** 選択肢行（`- テキスト -> ジャンプ先 if=(式) …`）に付与された表示条件式を抽出する（条件なしは `null`）。 */
export function optionCondition(line: string): string | null {
  const text = line.trim();
  const arrow = text.lastIndexOf(" -> ");
  if (!text.startsWith("- ") || arrow < 0) return null;
  const after = text.slice(arrow + 4).trim();
  const space = after.indexOf(" ");
  if (space < 0) return null;
  const cond = parseArgs(after.slice(space + 1), 1).args.find((a) => a.key === "if");
  return cond?.value.kind === "expr" ? cond.value.source : null;
}

/** 位置引数をコマンド仕様のパラメータ名へ対応付けた `引数名 → リテラル値` マップを返す（仕様未定義時は `"0"`, `"1"`… をキーにする）。 */
export function namedArgs(cmd: ParsedCommand, spec: CommandSpec | undefined): Map<string, Literal> {
  const out = new Map<string, Literal>();
  let position = 0;
  for (const a of spec ? normalizeBooleanArgs(spec, cmd.args) : cmd.args) {
    const name = a.key ?? spec?.positional[position] ?? String(position);
    if (a.key === null) position++;
    if (!out.has(name)) out.set(name, a.value);
  }
  return out;
}

/** 要約チップの色分けカテゴリ（持続演出の4カテゴリ＋単発演出 `"cue"`）。 */
export type CueKind = "bg" | "bgm" | "se" | "ch" | "cue";

export interface Cue {
  kind: CueKind;
  text: string;
}

const str = (v: Literal | undefined): string | null => (v && v.kind === "string" ? v.value : v && v.kind === "expr" ? `(${v.source})` : null);
const ms = (v: Literal | undefined): number | null => (v && v.kind === "duration" ? v.ms : null);
const num = (v: Literal | undefined): number | null => (v && v.kind === "number" ? v.value : null);

/** 素材パスからフォルダと拡張子を除いた短いベース名を取り出す。 */
export function assetName(path: string): string {
  return path.replace(/^.*\//, "").replace(/\.[a-z0-9]+$/i, "");
}

function withTime(text: string, time: number | null): string {
  return time !== null && time > 0 ? `${text} ${S.seconds(time)}` : text;
}

/** コマンドを短い日本語要約に変換する（例: 「背景 hill_night 1秒」「アカリ smile・左」「カメラ 寄り 1.5秒」）。 */
export function summarize(cmd: ParsedCommand, spec: CommandSpec | undefined): Cue {
  const a = namedArgs(cmd, spec);
  const c = S.cue;
  switch (cmd.name) {
    case "bg":
      // 単色背景（color= 指定）はカラーコードを表示する
      return { kind: "bg", text: withTime(`${c.bg} ${a.get("color")?.kind === "color" ? (a.get("color") as { value: string }).value : assetName(str(a.get("image")) ?? "?")}`, ms(a.get("time"))) };
    case "scene-change": {
      // 場面転換（暗転・明転時間は time または fade-out / fade-in、背景省略時は立ち絵クリアのみ）
      const image = str(a.get("image"));
      return { kind: "bg", text: withTime(image ? `${c.scene} ${assetName(image)}` : c.scene, ms(a.get("fade-out")) ?? ms(a.get("time")) ?? defaultMs(spec, "time")) };
    }
    case "chara": {
      // 省略された差分・立ち位置は表示中の現在値を維持するためチップ文字列には含めない
      const at = str(a.get("at"));
      const where = at !== undefined && at !== null ? (S.positions[at] ?? at) : a.has("x") || a.has("y") ? `${num(a.get("x")) ?? "?"},${num(a.get("y")) ?? "?"}` : "";
      let text = c.show(str(a.get("who")) ?? "?", str(a.get("variant")) ?? "", where).replace(/\s+/g, " ").trim();
      if (a.get("flip")?.kind === "bool" && (a.get("flip") as { value: boolean }).value) text += ` ${c.flip}`;
      return { kind: "ch", text };
    }
    case "chara-hide":
      return { kind: "ch", text: withTime(c.hide(str(a.get("who")) ?? "?"), ms(a.get("time"))) };
    case "chara-hide-all":
      return { kind: "ch", text: withTime(c.hideAll, ms(a.get("time"))) };
    case "bgm":
      return { kind: "bgm", text: withTime(`${c.bgm} ${assetName(str(a.get("file")) ?? "?")}`, ms(a.get("time"))) };
    case "stop-bgm":
      return { kind: "bgm", text: withTime(c.stopBgm, ms(a.get("time"))) };
    case "se": {
      const loop = a.get("loop")?.kind === "bool" && (a.get("loop") as { value: boolean }).value;
      return { kind: "se", text: `${c.se} ${assetName(str(a.get("file")) ?? "?")}${loop ? ` ${c.seLoop}` : ""}` };
    }
    case "stop-se":
      return { kind: "se", text: withTime(c.stopSe, ms(a.get("time"))) };
    case "voice":
      return { kind: "se", text: `${c.voice} ${assetName(str(a.get("file")) ?? "?")}` };
    case "voice-auto":
      return { kind: "se", text: c.voiceAuto(str(a.get("who")) ?? "?") };
    case "voice-auto-off":
      return { kind: "se", text: str(a.get("who")) ? `${c.voiceAutoOff} ${str(a.get("who"))}` : c.voiceAutoOff };
    case "stop-voice":
      return { kind: "se", text: withTime(c.stopVoice, ms(a.get("time"))) };
    case "camera": {
      const zoom = num(a.get("zoom"));
      const how = zoom === null || zoom === 1 ? c.cameraMove : zoom > 1 ? c.cameraIn : c.cameraOut;
      return { kind: "cue", text: withTime(`${c.camera} ${how}`, ms(a.get("time")) ?? defaultMs(spec, "time")) };
    }
    case "reset-camera":
      return { kind: "cue", text: withTime(c.resetCamera, ms(a.get("time")) ?? defaultMs(spec, "time")) };
    case "mask": {
      const color = a.get("color");
      const dark = !color || (color.kind === "color" && /^#(000|000000)(ff)?$/.test(color.value));
      return { kind: "cue", text: withTime(dark ? c.mask : `${c.maskColor} ${color.kind === "color" ? color.value : "?"}`, ms(a.get("time"))) };
    }
    case "mask-off":
      return { kind: "cue", text: withTime(c.maskOff, ms(a.get("time"))) };
    case "window":
      return { kind: "cue", text: withTime(str(a.get("mode")) === "hide" ? c.windowHide : c.windowShow, ms(a.get("time"))) };
    case "wait":
      return { kind: "cue", text: withTime(c.wait, ms(a.get("time"))) };
    case "quake":
      return { kind: "cue", text: withTime(c.quake, ms(a.get("time")) ?? defaultMs(spec, "time")) };
    case "text-speed":
      return { kind: "cue", text: `${c.textSpeed} ${ms(a.get("per-char")) ?? "?"}ms` };
    default: {
      // マクロ（@define）やプラグインコマンド、および個別分岐のない標準コマンドは表示名＋第1引数を要約にする
      const first = cmd.args[0];
      const value = first ? (first.value.kind === "string" ? assetName(first.value.value) : first.value.kind === "duration" ? S.seconds(first.value.ms) : null) : null;
      const name = S.blocks.names[cmd.name] ?? S.blocks.tile[cmd.name] ?? cmd.name;
      return { kind: "cue", text: value ? `${name} ${value}` : name };
    }
  }
}

function defaultMs(spec: CommandSpec | undefined, param: string): number | null {
  const d = spec?.params[param]?.default;
  const m = d ? /^(-?\d+(?:\.\d+)?)(ms|s)$/.exec(d) : null;
  return m ? Number(m[1]) * (m[2] === "s" ? 1000 : 1) : null;
}

/** エディタ行末に表示する要約チップデータ（立ち絵チップは顔アイコン表示用の `who`・`appearance`・`variant` を持つ）。 */
export interface Chip {
  kind: CommandKind;
  label: string;
  detail: string;
  who: string | null;
  appearance: string;
  variant: string;
}

/**
 * コマンド行からエディタ表示用の要約チップを生成する。種別名（「背景」「変数」「暗転」など）の後ろに、`fade` / `time` / `volume` 等の
 * 詳細パラメータを除いた主要引数を並べる（立ち絵は「[顔] アカリ normal 中央」形式）。
 */
export function chipOf(cmd: ParsedCommand, source: string, spec: CommandSpec | undefined): Chip {
  const a = namedArgs(cmd, spec);
  const kind = commandKind(cmd.name);
  const base = { kind, who: null, appearance: "", variant: "" };
  if (cmd.name === "chara" || cmd.name === "chara-hide") {
    const who = str(a.get("who")) ?? "?";
    if (cmd.name === "chara-hide") return { ...base, who, label: who, detail: S.blocks.chipHide };
    const at = str(a.get("at"));
    const variant = str(a.get("variant")) ?? "";
    const appearance = str(a.get("appearance")) ?? "";
    const detail = [variant, at ? (S.positions[at] ?? at) : ""].filter(Boolean).join(" ");
    return { ...base, who, appearance, variant, label: who, detail };
  }
  // 専用短縮名がないコマンドはパーツ名またはコマンド名そのものを見出しに使う
  const label = S.blocks.chip[cmd.name] ?? S.blocks.short[cmd.name] ?? S.blocks.names[cmd.name] ?? S.blocks.tile[cmd.name] ?? cmd.name;
  const rest = source.trim().replace(/^@?\S+\s*/, "");
  const detail = cmd.name === "set" || cmd.name === "let" ? rest : rest.replace(/\b(fade|time|volume)=\S+/g, "").replace(/\bimage=/g, "").replace(/(^|\s)show(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
  return { ...base, label, detail };
}
