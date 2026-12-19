import { parseArgs, splitLineId } from "@liminalia/lang";

/**
 * 指定行の直前時点におけるステージ状態（背景、表示中のキャラクターと立ち位置・ポーズ・ループ動作、カメラ、再生中 BGM、ループ効果音）を
 * シナリオ先頭から順に畳み込んで要約する。演出相談やト書きメモ展開で、その時点の配置や音響と矛盾しないコマンド案を生成するために使用する。
 */

const CHARA_POSES: ReadonlySet<string> = new Set(["step-in", "step-back", "slide-left", "slide-right", "crouch"]);
const CHARA_LOOPS: ReadonlySet<string> = new Set(["shiver", "breathe"]);

export interface CharacterStageState {
  who: string;
  appearance?: string;
  variant?: string;
  at: string;
  pose?: string;
  loop?: string;
}

export interface StageSnapshot {
  bg: { image?: string; color?: string; grade?: string; tone?: string } | null;
  characters: CharacterStageState[];
  camera: { zoom?: string; x?: string; y?: string; rotate?: string } | null;
  bgm: string | null;
  loopSe: { channel: string; file: string }[];
  atmosphere: string | null;
  tone: string | null;
  dof: string | null;
  masked: boolean;
}

interface ParsedCmd {
  name: string;
  positional: string[];
  named: Map<string, string>;
}

function parseCmdCall(name: string, rawArgs: string | undefined): ParsedCmd {
  const positional: string[] = [];
  const named = new Map<string, string>();
  const src = (rawArgs ?? "").trim();
  if (!src) return { name, positional, named };
  const parsed = parseArgs(src, 1);
  for (const a of parsed.args) {
    const val =
      a.value.kind === "duration" || a.value.kind === "expr"
        ? a.value.source
        : "value" in a.value
          ? String(a.value.value)
          : "";
    if (a.key === null) positional.push(val);
    else named.set(a.key, val);
  }
  return { name, positional, named };
}

function extractLineCommands(rawLine: string): ParsedCmd[] {
  const { body } = splitLineId(rawLine.replace(/\r$/, ""));
  const trimmed = body.replace(/^[ \t]+/, "");
  if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("#")) return [];
  if (trimmed.startsWith("@")) {
    const m = /^@([a-z][a-z0-9-]*)(?:[ \t]+(.*))?$/.exec(trimmed);
    return m ? [parseCmdCall(m[1]!, m[2])] : [];
  }
  const out: ParsedCmd[] = [];
  for (const m of body.matchAll(/(?<!\\)\{@([a-z][a-z0-9-]*)(?:[ \t]+([^}]*))?\}/g)) {
    out.push(parseCmdCall(m[1]!, m[2]));
  }
  return out;
}

/**
 * シナリオ 1 行目から `beforeLine`（1 始まり、当該行を含む）までのコマンドを順次畳み込み、直前のステージ状態を返す。
 * `beforeLine` が 0 以下の場合は初期状態を返す。
 */
export function computeStageSnapshot(lines: readonly string[], beforeLine: number, initial?: StageSnapshot): StageSnapshot {
  let bg: StageSnapshot["bg"] = initial?.bg ?? null;
  const chars = new Map<string, CharacterStageState>(initial?.characters.map((c) => [c.who, { ...c }]));
  let camera: StageSnapshot["camera"] = initial?.camera ?? null;
  let bgm = initial?.bgm ?? null;
  const loopSe = new Map<string, string>(initial?.loopSe.map((s) => [s.channel, s.file]));
  let atmosphere = initial?.atmosphere ?? null;
  let tone = initial?.tone ?? null;
  let dof = initial?.dof ?? null;
  let masked = initial?.masked ?? false;
  let inScript = false;

  const limit = Math.min(Math.max(0, beforeLine), lines.length);
  for (let i = 0; i < limit; i++) {
    const raw = lines[i]!.replace(/\r$/, "");
    if (/^\s*@script(?:\s|$)/.test(raw)) {
      inScript = true;
      continue;
    }
    if (inScript) {
      if (/^\s*@end\s*$/.test(raw)) inScript = false;
      continue;
    }
    for (const cmd of extractLineCommands(raw)) {
      const get = (key: string, pos?: number): string | undefined =>
        cmd.named.get(key) ?? (pos !== undefined ? cmd.positional[pos] : undefined);

      switch (cmd.name) {
        case "bg": {
          const image = get("image", 0);
          const color = get("color");
          const grade = get("grade");
          const bgTone = get("tone");
          if (image || color) {
            bg = {
              ...(image ? { image } : {}),
              ...(color ? { color } : {}),
              ...(grade && grade !== "none" ? { grade } : {}),
              ...(bgTone && bgTone !== "none" ? { tone: bgTone } : {}),
            };
          }
          break;
        }
        case "scene-change": {
          const image = get("image", 0);
          const bgColor = get("bg-color");
          const bgTone = get("tone");
          if (image || bgColor) {
            bg = {
              ...(image ? { image } : {}),
              ...(bgColor ? { color: bgColor } : {}),
              ...(bgTone && bgTone !== "none" ? { tone: bgTone } : {}),
            };
          }
          if (get("hide-chara") !== "false") {
            const hideWho = get("hide-who");
            if (hideWho) chars.delete(hideWho);
            else chars.clear();
          }
          if (get("stop-bgm") === "true") bgm = null;
          const nextBgm = get("bgm");
          if (nextBgm) bgm = nextBgm;
          masked = get("keep-mask") === "true";
          break;
        }
        case "chara": {
          const who = get("who", 0);
          if (!who) break;
          if (cmd.named.has("clear")) chars.clear();
          if (get("solo") === "true") {
            for (const k of [...chars.keys()]) if (k !== who) chars.delete(k);
          }
          let inheritedAt: string | undefined;
          const rep = get("replace");
          if (rep) {
            if (chars.has(rep)) {
              inheritedAt = chars.get(rep)?.at;
              chars.delete(rep);
            } else {
              for (const [k, v] of chars) {
                if (v.at === rep) {
                  inheritedAt = v.at;
                  chars.delete(k);
                  break;
                }
              }
            }
          }
          const prev = chars.get(who);
          if (get("if-hidden") === "true" && prev) break;
          const variant = get("variant", 1) ?? prev?.variant;
          const appearance = get("appearance") ?? prev?.appearance;
          const x = get("x");
          const y = get("y");
          const coord = x !== undefined || y !== undefined ? [x !== undefined ? `x=${x}` : "", y !== undefined ? `y=${y}` : ""].filter(Boolean).join(" ") : undefined;
          const at = coord ?? get("at") ?? inheritedAt ?? prev?.at ?? "center";
          chars.set(who, {
            who,
            ...(appearance ? { appearance } : {}),
            ...(variant ? { variant } : {}),
            at,
            ...(prev?.pose ? { pose: prev.pose } : {}),
            ...(prev?.loop ? { loop: prev.loop } : {}),
          });
          break;
        }
        case "chara-act": {
          const who = get("who", 0);
          const act = get("act", 1);
          const cur = who ? chars.get(who) : undefined;
          if (!cur || !act) break;
          if (CHARA_POSES.has(act)) cur.pose = act;
          else if (CHARA_LOOPS.has(act)) cur.loop = act;
          break;
        }
        case "chara-act-off": {
          const who = get("who", 0);
          const only = get("only") ?? "all";
          for (const [k, cur] of chars) {
            if (who && k !== who) continue;
            if (only !== "loop") delete cur.pose;
            if (only !== "pose") delete cur.loop;
          }
          break;
        }
        case "chara-hide": {
          const who = get("who", 0);
          if (who) chars.delete(who);
          break;
        }
        case "chara-hide-all": {
          chars.clear();
          break;
        }
        case "camera": {
          if (get("yoyo") === "true") break;
          const next: { zoom?: string; x?: string; y?: string; rotate?: string } = {
            ...(camera ?? {}),
            ...(get("zoom") !== undefined ? { zoom: get("zoom")! } : {}),
            ...(get("x") !== undefined ? { x: get("x")! } : {}),
            ...(get("y") !== undefined ? { y: get("y")! } : {}),
            ...(get("rotate") !== undefined ? { rotate: get("rotate")! } : {}),
          };
          const isDefault: boolean =
            (next.zoom === undefined || next.zoom === "1") &&
            (next.x === undefined || next.x === "0") &&
            (next.y === undefined || next.y === "0") &&
            (next.rotate === undefined || next.rotate === "0");
          camera = isDefault ? null : next;
          break;
        }
        case "reset-camera": {
          camera = null;
          break;
        }
        case "bgm": {
          const file = get("file", 0);
          if (file) bgm = file;
          break;
        }
        case "stop-bgm": {
          bgm = null;
          break;
        }
        case "se": {
          const file = get("file", 0);
          const ch = get("channel") ?? "0";
          if (get("loop") === "true" && file) loopSe.set(ch, file);
          else loopSe.delete(ch);
          break;
        }
        case "stop-se": {
          const ch = get("channel") ?? "0";
          loopSe.delete(ch);
          break;
        }
        case "atmosphere": {
          const val = get("preset", 0);
          if (val) atmosphere = val === "none" ? null : val;
          break;
        }
        case "tone": {
          const val = get("tone", 0);
          if (!get("who") && val) tone = val === "none" ? null : val;
          break;
        }
        case "dof": {
          const who = get("who");
          const on = get("on", 0);
          if (who) dof = who;
          else if (on) dof = on === "none" ? null : on;
          break;
        }
        case "mask": {
          masked = true;
          break;
        }
        case "mask-off": {
          masked = false;
          break;
        }
      }
    }
  }

  return {
    bg,
    characters: [...chars.values()],
    camera,
    bgm,
    loopSe: [...loopSe.entries()].map(([channel, file]) => ({ channel, file })),
    atmosphere,
    tone,
    dof,
    masked,
  };
}

/** ステージ状態スナップショットを AI プロンプト用の箇条書きテキストに整形する（すべて初期状態なら空文字 `""`）。 */
export function formatStageSnapshot(snap: StageSnapshot): string {
  const hasAny =
    snap.bg !== null ||
    snap.characters.length > 0 ||
    snap.camera !== null ||
    snap.bgm !== null ||
    snap.loopSe.length > 0 ||
    snap.atmosphere !== null ||
    snap.tone !== null ||
    snap.dof !== null ||
    snap.masked;
  if (!hasAny) return "";

  const rows: string[] = [];
  if (snap.bg) {
    const main = snap.bg.image ?? (snap.bg.color ? `単色 ${snap.bg.color}` : "設定あり");
    const extra = [snap.bg.grade ? `grade=${snap.bg.grade}` : "", snap.bg.tone ? `tone=${snap.bg.tone}` : ""].filter(Boolean).join(" ");
    rows.push(`- 背景: ${main}${extra ? `（${extra}）` : ""}`);
  } else {
    rows.push("- 背景: なし");
  }

  if (snap.characters.length > 0) {
    const list = snap.characters
      .map((c) => {
        const parts = [
          c.appearance ? `セット=${c.appearance}` : "",
          c.variant ? `差分=${c.variant}` : "",
          `位置=${c.at}`,
          c.pose ? `姿勢=${c.pose}` : "",
          c.loop ? `所作=${c.loop}` : "",
        ].filter(Boolean).join("、");
        return `${c.who}（${parts}）`;
      })
      .join("、");
    rows.push(`- 表示中のキャラクター: ${list}`);
  } else {
    rows.push("- 表示中のキャラクター: なし");
  }

  if (snap.camera) {
    const parts = [
      snap.camera.zoom !== undefined ? `zoom=${snap.camera.zoom}` : "",
      snap.camera.x !== undefined ? `x=${snap.camera.x}` : "",
      snap.camera.y !== undefined ? `y=${snap.camera.y}` : "",
      snap.camera.rotate !== undefined ? `rotate=${snap.camera.rotate}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    rows.push(`- カメラ: ${parts}`);
  }

  rows.push(`- 再生中の BGM: ${snap.bgm ?? "なし"}`);

  if (snap.loopSe.length > 0) {
    rows.push(`- ループ再生中の効果音: ${snap.loopSe.map((s) => `channel=${s.channel} ${s.file}`).join("、")}`);
  }

  const effects = [
    snap.masked ? "暗転中（@mask）" : "",
    snap.atmosphere ? `空気感=${snap.atmosphere}` : "",
    snap.tone ? `色調=${snap.tone}` : "",
    snap.dof ? `被写界深度=${snap.dof}` : "",
  ].filter(Boolean);
  if (effects.length > 0) rows.push(`- 画面効果: ${effects.join("、")}`);

  return rows.join("\n");
}
