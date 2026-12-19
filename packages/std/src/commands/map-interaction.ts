import { EvalError, validatePluginValue, type Args, type CommandContext, type PluginContext, type PluginContract, type StateSchema, type Value } from "@liminalia/runtime";
import { exprEvaluator, INVESTIGATION_FILE } from "./investigate.ts";
import { mapSelection, mapState, mapTarget, readMap, type ChoiceMap } from "./map-choice.ts";

const PLUGIN_ID = "std.map-choice";
type MapInput = { id: string; map: ChoiceMap; visible: string[]; locked: string[]; result: string };
type MapAnswer = { id: string; target: string | null; result: string };
const schema: StateSchema = { type: "string" };


function optionsFor({ args, state }: PluginContext) {
  const { map, visible, locked } = args as unknown as MapInput;
  const spots = map.spots.filter((spot) => visible.includes(spot.id));
  const enabled = spots.filter((spot) => !locked.includes(spot.id));
  const selected = state.value;
  const finish = enabled.map((spot) => ({ id: spot.id, label: spot.label, target: mapTarget(map, spot) }));
  const select = map.confirm === false ? [] : spots.filter((spot) => spot.id !== selected).map((spot) => ({ id: mapSelection(spot.id), label: spot.label, target: null }));
  return { finish, select };
}

export const mapContract: PluginContract = Object.freeze<PluginContract>({
  id: PLUGIN_ID,
  version: 1,
  schema,
  initial(args) {
    const { visible, locked } = args as unknown as MapInput;
    return { screen: PLUGIN_ID, value: visible.find((id) => !locked.includes(id)) ?? "" };
  },
  validate(state) {
    if (!state || (state.screen !== PLUGIN_ID && state.screen !== null)) throw new EvalError("Invalid map screen");
    validatePluginValue(schema, state.value);
  },
  render(context) {
    const { finish, select } = optionsFor(context);
    return {
      options: [...finish, ...select],
      presentation: { ...context.args, selected: context.state.value, routes: finish },
    };
  },
  enumerateEvents(context) {
    const { finish, select } = optionsFor(context);
    return [...finish, ...select].map(({ id }) => id);
  },
  reduce(context, event) {
    const { finish, select } = optionsFor(context);
    const chosen = finish.find(({ id }) => id === event);
    if (chosen) {
      const { result } = context.args as unknown as MapInput;
      return {
        nextState: { screen: null, value: chosen.id },
        effects: [{ type: "plugin-result", pluginId: PLUGIN_ID, value: { id: chosen.id, target: chosen.target, result } }],
        gamePatches: [],
      };
    }
    if (!select.some(({ id }) => id === event)) throw new EvalError("Unavailable map event");
    const [, id] = JSON.parse(event) as [string, string];
    return { nextState: { screen: PLUGIN_ID, value: id }, effects: [], gamePatches: [] };
  },
});

export async function runMapChoice(args: Args, ctx: CommandContext): Promise<void> {
  let input: Args = {};
  if (ctx.state.interaction?.pluginId !== PLUGIN_ID) {
    const id = String(args.id ?? "");
    const map = readMap(await ctx.data(INVESTIGATION_FILE), id);
    if (!map) {
      ctx.runtime.report("error", "unknown-map", `地図 ${id} が data/${INVESTIGATION_FILE} の maps にありません`);
      return;
    }
    const { visible, locked } = mapState(map, exprEvaluator(ctx));
    if (!visible.some((spot) => !locked.includes(spot.id))) {
      ctx.runtime.report("warning", "empty-map", `地図 ${id} に選べる地点がありません（次の行へ進みます）`);
      return;
    }
    input = {
      id, map: map as unknown as Value, visible: visible.map((spot) => spot.id), locked,
      result: typeof args.result === "string" ? args.result : "",
    };
  }
  const outcome = await ctx.interact(input) as MapAnswer | undefined;
  if (!outcome) return;
  if (outcome.result) ctx.runtime.setVariable(outcome.result, outcome.id);
  if (outcome.target) await ctx.runtime.jump(outcome.target);
}
