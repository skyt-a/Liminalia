import { FORBIDDEN_PROPERTIES, READ_KEY } from "@liminalia/lang";
import { assertJson, stepInteraction, type Effect as PluginEffect, type PendingInteraction, type PluginContract, type UserInput as PluginInput } from "./interaction.ts";
import type { CallFrame, Position, PresentedChoice, PresentedDialogue, RuntimeSnapshot, StageState } from "./state.ts";
import { checkedDivision, display, EvalError, nextRandom, type Scope, type Value } from "./value.ts";

type ScopeName = "game" | "system" | "temp" | "locals";
type Operator = "=" | "+=" | "-=" | "*=" | "/=";

export type StageInput =
  | { type: "background"; image: string | null; color?: string; tone?: string; grade?: string; clearText: boolean }
  | { type: "camera"; camera: StageState["camera"] }
  | { type: "stage-extra"; extra: StageState["extra"] }
  | { type: "bgm"; track: StageState["bgm"] }
  | { type: "audio-mix"; name: string | null }
  | { type: "looping-se"; channel: string; track: StageState["loopingSe"][string] | null };

export type UserInput =
  | PluginInput
  | StageInput
  | { type: "open-plugin"; interaction: PendingInteraction }
  | { type: "show-choice"; choice: PresentedChoice }
  | { type: "show-dialogue"; dialogue: PresentedDialogue }
  | { type: "advance-dialogue"; keep: "nvl" | "window" | "none" }
  | { type: "choose"; selected: number | null; timedOut: boolean }
  | { type: "assign"; scope: ScopeName; keys: readonly (string | number)[]; operator: Operator; value: Value }
  | { type: "advance-to"; index: number }
  | { type: "position"; position: Position; resetLocals: boolean }
  | { type: "call"; frame: CallFrame; locals?: Scope; position?: Position }
  | { type: "return" }
  | { type: "leave-scene" }
  | { type: "visit"; key: string }
  | { type: "random" }
  | { type: "clock"; ms: number; offsetMinutes: number };

export type Effect =
  | PluginEffect
  | { type: "assigned"; path: string; value: Value }
  | { type: "random-value"; value: number }
  | { type: "choice-result"; selected: number | null; stop: boolean };

export function createStep(plugins: readonly PluginContract[] = []) {
  const contracts = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  return (snapshot: RuntimeSnapshot, input: UserInput): { next: RuntimeSnapshot; effects: readonly Effect[] } => {
    switch (input.type) {
      case "open-plugin": {
        const { interaction } = input;
        const plugin = contracts.get(interaction.pluginId);
        if (!plugin) throw new EvalError(`Unknown plugin ${interaction.pluginId}`);
        if (snapshot.interaction) throw new EvalError("A plugin interaction is already open");
        assertJson(interaction.args);
        const previous = snapshot.plugins[plugin.id];
        if (previous && previous.version !== plugin.version) throw new EvalError(`Incompatible plugin state: ${plugin.id}`);
        const state = plugin.initial(
          structuredClone(interaction.args),
          previous ? structuredClone(previous.state) as Parameters<PluginContract["validate"]>[0] : undefined,
        );
        plugin.validate(state);
        const next = {
          ...snapshot,
          interaction: structuredClone(interaction),
          plugins: { ...snapshot.plugins, [plugin.id]: { version: plugin.version, state } },
        };
        return { next, effects: [] };
      }
      case "plugin": {
        const plugin = contracts.get(input.pluginId);
        if (!plugin) throw new EvalError(`Unknown plugin ${input.pluginId}`);
        return stepInteraction(plugin, snapshot, input);
      }
      case "show-dialogue":
        assertJson(input.dialogue);
        return { next: { ...snapshot, dialogue: structuredClone(input.dialogue) }, effects: [] };
      case "advance-dialogue": {
        const { dialogue } = snapshot;
        if (!dialogue) throw new EvalError("No dialogue is waiting for input");
        const stage = { ...snapshot.stage };
        if (input.keep === "nvl") stage.nvlPages = [...(stage.nvlPages ?? []), dialogue.page];
        else if (input.keep === "window") stage.noclickPage = dialogue.page;
        return { next: { ...snapshot, dialogue: null, stage }, effects: [] };
      }
      case "show-choice":
        assertJson(input.choice);
        return { next: { ...snapshot, choice: structuredClone(input.choice) }, effects: [] };
      case "choose": {
        const choice = snapshot.choice;
        if (!choice) throw new EvalError("No choice is waiting for input");
        const selected = input.selected ?? (input.timedOut ? choice.fallback : null);
        const next = { ...snapshot, choice: null };
        if (selected !== null) {
          const option = choice.options[selected];
          if (!option) throw new EvalError(`選択肢 ${selected} はありません`);
          const prior = snapshot.chosen;
          const old = prior && Object.hasOwn(prior, option.original) ? prior[option.original] ?? 0 : 0;
          next.chosen = { ...prior, [option.original]: old + 1 };
          if (choice.inline) {
            const page = {
              speaker: null,
              parts: [],
              choice: { options: choice.options.map(({ text, origin }) => ({ text, origin })), picked: selected },
            };
            next.stage = { ...snapshot.stage, nvlPages: [...(snapshot.stage.nvlPages ?? []), page] };
          }
        }
        return { next, effects: [{ type: "choice-result", selected, stop: selected === null && !input.timedOut }] };
      }
      case "advance-to":
        return { next: { ...snapshot, position: { ...snapshot.position, index: input.index } }, effects: [] };
      case "background": {
        const stage = { ...snapshot.stage, background: input.image };
        if (input.color !== undefined) stage.backgroundColor = input.color;
        else delete stage.backgroundColor;
        if (input.image && input.tone !== undefined) stage.backgroundTone = { image: input.image, tone: input.tone };
        else delete stage.backgroundTone;
        if (input.image && input.grade !== undefined) stage.backgroundGrade = input.grade;
        else delete stage.backgroundGrade;
        delete stage.planes;
        if (input.clearText) {
          delete stage.nvlPages;
          delete stage.noclickPage;
          stage.windowSuppressed = true;
        }
        return { next: { ...snapshot, stage }, effects: [] };
      }
      case "stage-extra":
        assertJson(input.extra);
        return { next: { ...snapshot, stage: { ...snapshot.stage, extra: structuredClone(input.extra) } }, effects: [] };
      case "camera":
        return { next: { ...snapshot, stage: { ...snapshot.stage, camera: { ...input.camera } } }, effects: [] };
      case "bgm": {
        const { track } = input;
        const stage = { ...snapshot.stage, bgm: track && structuredClone(track) };
        if (!track) return { next: { ...snapshot, stage }, effects: [] };
        const old = snapshot.system.bgm_heard;
        const heard = old && typeof old === "object" && !Array.isArray(old) ? old : {};
        return { next: { ...snapshot, stage, system: { ...snapshot.system, bgm_heard: { ...heard, [track.file]: true } } }, effects: [] };
      }
      case "audio-mix": {
        const stage = { ...snapshot.stage };
        if (input.name === null) delete stage.audioMix;
        else stage.audioMix = input.name;
        return { next: { ...snapshot, stage }, effects: [] };
      }
      case "looping-se": {
        const { channel, track } = input;
        const loopingSe = { ...snapshot.stage.loopingSe };
        if (track) {
          return { next: { ...snapshot, stage: { ...snapshot.stage, loopingSe: { ...loopingSe, [channel]: structuredClone(track) } } }, effects: [] };
        }
        delete loopingSe[channel];
        return { next: { ...snapshot, stage: { ...snapshot.stage, loopingSe } }, effects: [] };
      }
      case "position":
        return { next: { ...snapshot, position: { ...input.position }, locals: input.resetLocals ? {} : snapshot.locals }, effects: [] };
      case "call":
        return {
          next: {
            ...snapshot, callStack: [...snapshot.callStack, structuredClone(input.frame)],
            locals: input.locals ? structuredClone(input.locals) : {},
            ...(input.frame.choice ? { choice: null } : {}),
            ...(input.frame.dialogue ? { dialogue: null } : {}),
            ...(input.position ? { position: { ...input.position } } : {}),
          },
          effects: [],
        };
      case "return": {
        const frame = snapshot.callStack.at(-1);
        if (!frame) return { next: snapshot, effects: [] };
        return {
          next: {
            ...snapshot, position: { ...frame.return }, locals: frame.locals, callStack: snapshot.callStack.slice(0, -1),
            ...(frame.choice ? { choice: frame.choice } : {}),
            ...(frame.dialogue ? { dialogue: frame.dialogue } : {}),
          },
          effects: [],
        };
      }
      case "leave-scene":
        return {
          next: snapshot.callStack.at(-1)?.scene ? { ...snapshot, callStack: snapshot.callStack.slice(0, -1) } : snapshot,
          effects: [],
        };
      case "visit": {
        const next = { ...snapshot, visits: { ...snapshot.visits }, system: { ...snapshot.system, [READ_KEY]: { ...readLabels(snapshot) } } };
        recordVisit(next, input.key);
        return { next, effects: [] };
      }
      case "clock": {
        const { ms, offsetMinutes } = input;
        if (!Number.isSafeInteger(ms) || Math.abs(ms) > 8.64e15 - 86_400_000 || !Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 1440) {
          throw new EvalError("Invalid clock input");
        }
        return { next: { ...snapshot, clock: { ms, offsetMinutes } }, effects: [] };
      }
      case "random": {
        const { value, seed } = nextRandom(snapshot.seed);
        return { next: { ...snapshot, seed }, effects: [{ type: "random-value", value }] };
      }
      case "assign": {
        const { key, replacement, effect } = planAssignment(snapshot, input);
        const next = { ...snapshot, [input.scope]: { ...snapshot[input.scope], [key]: replacement } };
        return { next, effects: [effect] };
      }
    }
  };
}

function readLabels(snapshot: RuntimeSnapshot): Scope | undefined {
  const read = snapshot.system[READ_KEY];
  return read && typeof read === "object" && !Array.isArray(read) ? read : undefined;
}

/** 実行中の辞書に 1 件加える。純粋な step 側からは必ず複製した辞書を渡す。 */
export function recordVisit(state: RuntimeSnapshot, key: string): void {
  const visits = state.visits ??= {};
  const seen = readLabels(state) ?? (state.system[READ_KEY] = {});
  const count = Object.hasOwn(visits, key) ? visits[key] ?? 0 : 0;
  // ファイル名が __proto__ でも通常の自前キーとして記録する。
  Object.defineProperty(visits, key, { value: count + 1, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(seen, key, { value: true, writable: true, enumerable: true, configurable: true });
}

/**
 * 代入の検査と新しい値の構築は書き込み前に終える。公開 step は元の
 * スコープを残し、Runtime は自身の作業用スコープの該当キーだけを置換する。
 */
export function planAssignment(snapshot: RuntimeSnapshot, input: Extract<UserInput, { type: "assign" }>) {
  const { scope, keys, operator, value } = input;
  if (!keys.length) throw new EvalError("代入先の変数がありません");
  const forbidden = keys.find((key) => FORBIDDEN_PROPERTIES.has(String(key)));
  if (forbidden !== undefined) throw new EvalError(`${forbidden} は変数の名前やキーに使えません（代入しません）`);
  let assigned: Value = null;
  const update = (node: Value, depth: number): Value => {
    if (depth === keys.length) {
      const result = compute(node, operator, value);
      assigned = typeof result === "number" && result === 0 ? 0 : result;
      assertJson(assigned);
      return assigned !== null && typeof assigned === "object" ? structuredClone(assigned) : assigned;
    }
    const key = keys[depth]!;
    if (Array.isArray(node)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= 0xffffffff || index - node.length > 10_000 || String(index) !== String(key)) {
        throw new EvalError(`配列の [${key}] には代入できません`);
      }
      const copy = Array.from({ length: Math.max(node.length, index + 1) }, (_, i) => node[i] ?? null);
      copy[index] = update(copy[index] ?? null, depth + 1);
      return copy;
    }
    const object = node && typeof node === "object" ? node : {};
    const current = Object.hasOwn(object, key) ? object[key] ?? null : null;
    return { ...object, [key]: update(current, depth + 1) };
  };
  const key = keys[0]!;
  const root = snapshot[scope];
  const replacement = update(Object.hasOwn(root, key) ? root[key] ?? null : null, 1);
  const path = (scope === "locals" ? keys : [scope, ...keys]).join(".");
  return { key, replacement, effect: { type: "assigned" as const, path, value: assigned } };
}

function compute(current: Value, operator: Operator, value: Value): Value {
  if (operator === "=") return value;
  if (operator === "+=" && (typeof current === "string" || typeof value === "string")) return display(current) + display(value);
  const a = current === null ? 0 : current;
  if (typeof a !== "number" || typeof value !== "number") throw new EvalError(`${operator} は数値にだけ使えます`);
  switch (operator) {
    case "+=": return a + value;
    case "-=": return a - value;
    case "*=": return a * value;
    case "/=": return checkedDivision(a, value, "/");
  }
}
