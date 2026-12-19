import { EvalError, validatePluginValue, type Args, type CommandContext, type PluginContext, type PluginContract, type PickOutcome, type StateSchema, type Value } from "@liminalia/runtime";
import { exprEvaluator, FIRST_VISIT, INVESTIGATION_FILE, INVESTIGATION_KEY, INVESTIGATION_STATE_KEY, investigationOutcomes, investigationState, readInvestigation, type Investigation, type InvestigationAnswer } from "./investigate.ts";

type Scope = Record<string, Value>;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const PLUGIN_ID = "std.investigation";
const VERSION = 1;

type Progress = { id: string; view: string; opened: boolean; examined: string[]; entered: string[] };
type InvestigationState = { rooms: Progress[]; opening: boolean; reveal: boolean };
type Prepared = { id: string; place: Investigation; view: string; complete: boolean; visible: Record<string, string[]>; openingTitle: string; legacy: Progress[] };
type Outcome = { background: string | null; target: string | null; call: boolean; flag?: string; firstVisit?: boolean };

const stringList = { type: "array", items: { type: "string" } } as const;
const stateSchema: StateSchema = {
  type: "object",
  properties: {
    rooms: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, view: { type: "string" }, opened: { type: "boolean" }, examined: stringList, entered: stringList },
        required: ["id", "view", "opened", "examined", "entered"],
        additionalProperties: false,
      },
    },
    opening: { type: "boolean" },
    reveal: { type: "boolean" },
  },
  required: ["rooms", "opening", "reveal"],
  additionalProperties: false,
};

const blankProgress = (id: string): Progress => ({ id, view: "", opened: false, examined: [], entered: [] });
const asValue = (v: InvestigationState | Prepared | Outcome): Value => v as unknown as Value;
const flags = (keys: readonly string[]): Scope => Object.fromEntries(keys.map((key) => [key, true]));
const flagNames = (data: unknown): string[] => isRecord(data) ? Object.keys(data).filter((key) => data[key] === true) : [];
const eventKey = (event: InvestigationAnswer) => JSON.stringify(event);

function legacyProgress(game: Scope): Progress[] {
  const examined = game[INVESTIGATION_KEY];
  const state = game[INVESTIGATION_STATE_KEY];
  return [...new Set([...Object.keys(isRecord(examined) ? examined : {}), ...Object.keys(isRecord(state) ? state : {})])].map((id) => {
    const record = isRecord(state) && Object.hasOwn(state, id) ? state[id] : null;
    const old = isRecord(record) ? record : {};
    return {
      id,
      view: typeof old.view === "string" ? old.view : "",
      opened: old.opened === true,
      examined: flagNames(isRecord(examined) && Object.hasOwn(examined, id) ? examined[id] : null),
      entered: flagNames(old.entered),
    };
  });
}

/** 画面描画・リプレイ記録・ルート探索で使用する選択可能なアクション一覧を構築する。別視点の調査スポットは視点切り替え後に選択する。 */
function optionsFor(context: PluginContext) {
  const { id, place, visible, complete } = context.args as unknown as Prepared;
  const state = context.state.value as unknown as InvestigationState;
  const room = state.rooms.find((r) => r.id === id)!;
  const current = room.view;
  const spots = new Map(place.views.map((v) => [v.id, (v.spots ?? []).filter((s) => visible[v.id]?.includes(s.id))]));
  const available = investigationOutcomes(place, current, spots, flags(room.examined), complete, flags(room.entered))
    .filter(({ value }) => value.action !== "spot" || value.view === current);
  const switches: PickOutcome<InvestigationAnswer>[] = place.views
    .filter((v) => v.id !== current && (!v.enter || room.entered.includes(v.id)))
    .map((v) => ({ label: v.label, target: null, value: { action: "view", view: v.id } }));
  const requiredHere = (spots.get(current) ?? []).some((spot) => spot.required !== false && !room.examined.includes(spot.id));
  const suggests = switches.filter(({ value }) => "view" in value && (spots.get(value.view) ?? []).some((spot) => spot.required !== false && !room.examined.includes(spot.id)));
  const requiredEntry = available.filter(({ value }) => value.action === "enter" && (spots.get(value.view) ?? []).some((spot) => spot.required !== false && !room.examined.includes(spot.id)));
  const preferred = complete || requiredHere ? [] : [...suggests, ...requiredEntry];
  const routes = [...new Set([...preferred, ...available, ...switches])];
  const actions: PickOutcome<InvestigationAnswer>[] = [
    ...routes,
    { label: "場所を示す", target: null, value: { action: "reveal" } },
    ...(state.opening ? [{ label: "扉を閉じる", target: null, value: { action: "dismiss" as const } }] : []),
  ];
  return { actions, routes, room, state };
}

export const investigationContract: PluginContract = Object.freeze<PluginContract>({
  id: PLUGIN_ID,
  version: VERSION,
  schema: stateSchema,
  initial(args, previous) {
    const prepared = args as unknown as Prepared;
    const rooms = structuredClone((previous?.value as unknown as InvestigationState | undefined)?.rooms ?? prepared.legacy);
    const index = rooms.findIndex((r) => r.id === prepared.id);
    const room = { ...(rooms[index] ?? blankProgress(prepared.id)), view: prepared.view, opened: true };
    if (index < 0) rooms.push(room);
    else rooms[index] = room;
    return { screen: PLUGIN_ID, value: asValue({ rooms, opening: Boolean(prepared.openingTitle), reveal: false }) };
  },
  validate(state) {
    if (!state || (state.screen !== PLUGIN_ID && state.screen !== null)) throw new EvalError("Invalid investigation screen");
    validatePluginValue(stateSchema, state.value);
  },
  render(context) {
    const { id, complete, visible, place, openingTitle } = context.args as unknown as Prepared;
    const { room, state, routes } = optionsFor(context);
    return {
      options: routes.map(({ value, label, target }) => ({ id: eventKey(value), label, target })),
      ...(complete && place.finish !== "button" ? { automatic: eventKey({ action: "finish", view: room.view }) } : {}),
      presentation: {
        id, view: room.view, complete, visible, examined: room.examined, entered: room.entered, reveal: state.reveal,
        place: place as unknown as Value,
        ...(state.opening && openingTitle ? { openingTitle } : {}),
        routes: routes.map(({ value, label, target }) => ({ event: eventKey(value), label, target })),
      },
    };
  },
  enumerateEvents(context) {
    return optionsFor(context).actions.map(({ value }) => eventKey(value));
  },
  reduce(context, event) {
    const { place, complete } = context.args as unknown as Prepared;
    const { actions, state, room } = optionsFor(context);
    const selected = actions.find(({ value }) => eventKey(value) === event);
    if (!selected) throw new EvalError("Unavailable investigation event");
    const { value, target } = selected;
    const rooms = structuredClone(state.rooms);
    const changed = rooms.find((r) => r.id === room.id)!;
    const ui = { rooms, opening: false, reveal: state.reveal };
    if (value.action === "dismiss" || value.action === "reveal" || value.action === "view") {
      if (value.action === "view") changed.view = value.view;
      if (value.action === "reveal") ui.reveal = !ui.reveal;
      return { nextState: { screen: PLUGIN_ID, value: asValue(ui) }, effects: [], gamePatches: [] };
    }
    if (value.action === "enter") changed.view = value.view;
    const view = place.views.find((item) => item.id === changed.view)!;
    const result: Outcome = { background: complete && place.finish !== "button" ? null : view.background, target, call: value.action !== "finish" };
    if (value.action === "finish") {
      changed.view = "";
      changed.opened = false;
    } else if (value.action === "enter") {
      changed.entered.push(value.view);
      if (view.enterFlag) result.flag = view.enterFlag;
    } else if (value.action === "spot") {
      const spot = view.spots.find((s) => s.id === value.spot)!;
      result.firstVisit = !changed.examined.includes(spot.id);
      if (result.firstVisit) changed.examined.push(spot.id);
      if (spot.flag) result.flag = spot.flag;
    }
    return {
      nextState: { screen: null, value: asValue({ ...ui, reveal: false }) },
      effects: [{ type: "plugin-result", pluginId: PLUGIN_ID, value: asValue(result) }],
      gamePatches: [],
    };
  },
});

export async function runInvestigate(args: Args, ctx: CommandContext): Promise<void> {
  const resume = ctx.state.interaction?.pluginId === PLUGIN_ID;
  const id = String(args.id ?? "");
  let input: Args = {};
  if (!resume) {
    const place = readInvestigation(await ctx.data(INVESTIGATION_FILE), id);
    if (!place || place.views.length === 0) {
      ctx.runtime.report("error", "unknown-investigation", `調べる場所 ${id} が data/${INVESTIGATION_FILE} にありません`);
      return;
    }
    const previous = ctx.state.plugins[PLUGIN_ID]?.state as { value: InvestigationState } | undefined;
    const legacy = previous ? [] : legacyProgress(ctx.state.game);
    const progress = (previous?.value.rooms ?? legacy).find((room) => room.id === id) ?? blankProgress(id);
    const saved = ctx.state.stage.extra[PLUGIN_ID];
    const oldView = isRecord(saved) && saved.id === id && typeof saved.view === "string" ? saved.view : "";
    const requested = oldView || progress.view || (typeof args.view === "string" ? args.view : "");
    const view = place.views.some((v) => v.id === requested) ? requested : place.views[0]!.id;
    const { visible, complete } = investigationState(place, flags(progress.examined), exprEvaluator(ctx));
    input = {
      id, view, complete, place: place as unknown as Value,
      visible: Object.fromEntries([...visible].map(([key, spots]) => [key, spots.map((s) => s.id)])),
      openingTitle: !progress.opened && !oldView && args.opening !== false ? (place.opening ?? "") : "",
      legacy: legacy as unknown as Value,
    };
    delete ctx.state.stage.extra[PLUGIN_ID];
    delete ctx.state.game[INVESTIGATION_STATE_KEY];
    delete ctx.state.game[INVESTIGATION_KEY];
  }
  const result = await ctx.interact(input) as Outcome | undefined;
  if (!result) return;
  if (result.background !== null) {
    ctx.runtime.state.stage.background = result.background;
    delete ctx.runtime.state.stage.backgroundColor;
    ctx.runtime.unlockCgImage("backgrounds", result.background);
  }
  if (result.flag) ctx.runtime.setVariable(result.flag.includes(".") ? result.flag : `game.${result.flag}`, true);
  if (result.firstVisit !== undefined) ctx.runtime.setVariable(FIRST_VISIT, result.firstVisit);
  if (result.target) {
    if (result.call) await ctx.runtime.callScene(result.target, true);
    else await ctx.runtime.jump(result.target);
  }
}


export function resetInvestigation(args: Args, ctx: CommandContext): void {
  const id = String(args.id ?? "");
  const plugin = ctx.state.plugins[PLUGIN_ID];
  if (plugin) {
    const state = (plugin.state as { value: InvestigationState }).value;
    plugin.state = { screen: null, value: asValue({ ...state, rooms: state.rooms.filter((room) => room.id !== id) }) };
  }
  for (const key of [INVESTIGATION_KEY, INVESTIGATION_STATE_KEY]) {
    const all = ctx.state.game[key];
    if (isRecord(all)) delete (all as Scope)[id];
  }
}
