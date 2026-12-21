import { FORBIDDEN_PROPERTIES, parseExpr, type Expr } from "@liminalia/lang";
import { assertJson } from "./json.ts";
export { assertJson };
import type { Position, RuntimeSnapshot } from "./state.ts";
import { evaluate, EvalError, truthy, type Scope, type Value } from "./value.ts";

/** 宣言的インタラクションの状態定義に使用できる JSON Schema サブセット。 */
export type StateSchema =
  | { type: "null" | "boolean" | "number" | "integer" }
  | { type: "string"; enum?: readonly string[] }
  | { type: "array"; items: StateSchema }
  | { type: "object"; properties: Readonly<Record<string, StateSchema>>; required?: readonly string[]; additionalProperties: false };

export interface InteractionOption {
  id: string;
  label: string;
  image?: string;
  when?: string;
  /** 遷移先の画面 ID。null を指定するとインタラクションを終了してシナリオ本編へ戻る。 */
  next: string | null;
  /** `state`、`args`、`game` を参照可能な状態更新式。各プロパティの計算は遷移前の値を基準に行われる。 */
  state?: string;
  gamePatches?: readonly { path: `game.${string}`; value: string }[];
}

/** 宣言的インタラクションの定義。コンパイル後は UI 描画・選択肢列挙・状態遷移のすべてで同一の遷移グラフを共有する。 */
export interface InteractionDefinition {
  id: string;
  version: number;
  /** 旧バージョンごとに、保存値 state から現行版へ直接変換する式と画面名の変更を宣言する。 */
  migrations?: readonly { from: number; state: string; screens?: Readonly<Record<string, string>> }[];
  schema: StateSchema;
  initialState: Value;
  entry: string;
  screens: Readonly<Record<string, readonly InteractionOption[]>>;
}

export type InteractionState = {
  screen: string | null;
  value: Value;
};

export interface PluginView {
  options: readonly { id: string; label: string; image?: string; target?: string | null }[];
  /** 組み込み画面へ渡す表示用データ。自動テスト時も options の遷移イベントを共通使用する。 */
  presentation?: Scope;
  automatic?: string;
}

export type UserInput = { type: "plugin"; pluginId: string; event: string };
export type Effect =
  | { type: "plugin-ended"; pluginId: string }
  | { type: "plugin-result"; pluginId: string; value: Value };

export interface PluginContext {
  state: Readonly<InteractionState>;
  args: Readonly<Scope>;
  game: Readonly<Scope>;
}

export interface PluginContract {
  readonly id: string;
  readonly version: number;
  readonly schema: StateSchema;
  initial(args?: Readonly<Scope>, previous?: Readonly<InteractionState>): InteractionState;
  migrate?(from: number, state: Value): InteractionState;
  validate(state: InteractionState): void;
  reduce(context: PluginContext, event: string): {
    nextState: InteractionState;
    gamePatches: readonly { path: string; value: Value }[];
    effects: readonly Effect[];
  };
  render(context: PluginContext): PluginView;
  enumerateEvents(context: PluginContext): readonly string[];
}

export interface PendingInteraction {
  pluginId: string;
  command: string;
  position: Position;
  args: Scope;
}

export function compileInteraction(raw: InteractionDefinition): PluginContract {
  assertJson(raw);
  const definition = structuredClone(raw);
  const { id, version, schema, screens, entry, initialState } = definition;
  if (!/^[a-z][a-z0-9.-]*$/.test(id) || !Number.isSafeInteger(version) || version < 1 || !Object.hasOwn(screens, entry)) {
    throw new EvalError("Invalid plugin id, version or entry screen");
  }
  validateSchema(schema);
  validatePluginValue(schema, initialState);
  const table = new Map(Object.entries(screens).map(([screen, options]) => {
    const seen = new Set<string>();
    return [screen, options.map(({ id: event, label, image, when, next, state, gamePatches }) => {
      if (!event || !label || seen.has(event) || (next !== null && !Object.hasOwn(screens, next))) {
        throw new EvalError(`Invalid option ${id}/${screen}/${event}`);
      }
      seen.add(event);
      return {
        view: { id: event, label, ...(image ? { image } : {}) },
        when: when === undefined ? null : expression(when),
        value: state === undefined ? null : expression(state),
        next,
        gamePatches: (gamePatches ?? []).map(({ path, value }) => {
          patchKeys(path);
          return { path, value: expression(value) };
        }),
      };
    })] as const;
  }));
  const validate = (state: InteractionState) => {
    if (!state || typeof state !== "object" || !Object.hasOwn(state, "value") || Object.keys(state).length !== 2
      || (state.screen !== null && !table.has(state.screen))) {
      throw new EvalError(`Invalid state for plugin ${id}`);
    }
    validatePluginValue(schema, state.value);
  };
  const available = (context: PluginContext) => {
    validate(context.state);
    const options = context.state.screen === null ? [] : table.get(context.state.screen)!;
    return options.filter(({ when }) => when === null || truthy(read(when, context)));
  };
  const migrations = new Map<number, { expr: Expr; screens: Readonly<Record<string, string>> }>();
  for (const rule of definition.migrations ?? []) {
    if (!Number.isSafeInteger(rule.from) || rule.from < 1 || rule.from >= version || migrations.has(rule.from)
      || Object.values(rule.screens ?? {}).some((name) => !table.has(name))) {
      throw new EvalError(`Invalid migration for plugin ${id} from ${rule.from}`);
    }
    migrations.set(rule.from, { expr: expression(rule.state), screens: rule.screens ?? {} });
  }
  const contract: PluginContract = {
    id, version,
    schema: deepFreeze(schema),
    initial: () => ({ screen: entry, value: structuredClone(initialState) }),
    validate,
    migrate(from, saved) {
      const rule = migrations.get(from);
      if (!rule || !saved || typeof saved !== "object" || Array.isArray(saved) || !Object.hasOwn(saved, "value")
        || (saved.screen !== null && typeof saved.screen !== "string")) {
        throw new EvalError(`Invalid or incompatible plugin state: ${id} (v${from} → v${version})`);
      }
      const screen = saved.screen !== null && Object.hasOwn(rule.screens, saved.screen) ? rule.screens[saved.screen]! : saved.screen;
      const value = evaluate(rule.expr, {
        lookup: (name) => {
          if (name !== "state") throw new EvalError(`Unknown migration variable: ${name}`);
          return saved.value!;
        },
        random: () => { throw new EvalError("Randomness is unavailable during migration"); },
      });
      const result = { screen, value: structuredClone(value) };
      validate(result);
      return result;
    },
    reduce: (context, event) => {
      const option = available(context).find(({ view }) => view.id === event);
      if (!option) throw new EvalError(`Unavailable event ${id}/${event}`);
      const nextState = {
        screen: option.next,
        value: structuredClone(option.value === null ? context.state.value : read(option.value, context)),
      };
      validate(nextState);
      const gamePatches = option.gamePatches.map(({ path, value }) => {
        const result = read(value, context);
        assertJson(result);
        return { path, value: structuredClone(result) };
      });
      return { nextState, gamePatches, effects: option.next === null ? [{ type: "plugin-ended", pluginId: id }] : [] };
    },
    render: (context) => ({ options: available(context).map(({ view }) => ({ ...view })) }),
    enumerateEvents: (context) => available(context).map(({ view }) => view.id),
  };
  return Object.freeze(contract);
}

/** インタラクションの選択を 1 ステップ進める。プレビューと本編実行で同一の状態遷移と副作用を返す。 */
export function stepInteraction(
  contract: PluginContract,
  snapshot: RuntimeSnapshot,
  input: UserInput,
): { next: RuntimeSnapshot; effects: readonly Effect[] } {
  if (input.pluginId !== contract.id) throw new EvalError(`Unexpected plugin ${input.pluginId}`);
  const context = interactionContext(contract, snapshot);
  const { nextState, gamePatches, effects } = contract.reduce(context, input.event);
  const next = structuredClone(snapshot);
  const { game } = next;
  for (const { path, value } of gamePatches) {
    const keys = patchKeys(path);
    let scope = game;
    for (const key of keys.slice(0, -1)) {
      const node = Object.hasOwn(scope, key) ? scope[key] : undefined;
      if (node === undefined) scope[key] = {};
      else if (!node || typeof node !== "object" || Array.isArray(node)) throw new EvalError(`Cannot assign ${path}`);
      scope = scope[key] as Scope;
    }
    scope[keys.at(-1)!] = value;
  }
  next.plugins[contract.id] = { version: contract.version, state: nextState };
  if (nextState.screen === null) next.interaction = null;
  return { next, effects };
}

export function interactionContext(contract: PluginContract, snapshot: RuntimeSnapshot): PluginContext {
  const slot = Object.hasOwn(snapshot.plugins, contract.id) ? snapshot.plugins[contract.id] : undefined;
  if (!slot || slot.version !== contract.version || snapshot.interaction?.pluginId !== contract.id) {
    throw new EvalError(`Invalid or incompatible plugin state: ${contract.id}`);
  }
  const state = slot.state as unknown as InteractionState;
  contract.validate(state);
  assertJson(snapshot.interaction.args);
  return { state, args: snapshot.interaction.args, game: snapshot.game };
}

function patchKeys(path: string): string[] {
  const [scope, ...keys] = path.split(".");
  if (scope !== "game" || !keys.length || keys.some((key) => !key || FORBIDDEN_PROPERTIES.has(key))) {
    throw new EvalError(`Invalid patch path ${path}`);
  }
  return keys;
}

function expression(source: string): Expr {
  const ast = parseExpr(source);
  // プラグインの宣言式では変数参照と演算子のみを許可し、関数呼び出し（call）は禁止する
  function check(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if ("kind" in value && value.kind === "call") throw new EvalError("Calls are unavailable in a plugin expression");
    for (const child of Object.values(value)) check(child);
  }
  check(ast);
  return ast;
}

function read(expr: Expr, { state, args, game }: PluginContext): Value {
  return evaluate(expr, {
    lookup: (name) => name === "state" ? state.value : name === "args" ? args : name === "game" ? game : null,
    random: () => { throw new EvalError("Randomness requires a runtime input"); },
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function validateSchema(schema: StateSchema): void {
  let keys = ["type"];
  switch (schema.type) {
    case "object":
      keys = [...keys, "properties", "required", "additionalProperties"];
      if (schema.additionalProperties !== false || !schema.properties || Array.isArray(schema.properties) || typeof schema.properties !== "object") throw new EvalError("Invalid object schema");
      if (schema.required !== undefined && (!Array.isArray(schema.required) || !schema.required.every((key) => typeof key === "string" && Object.hasOwn(schema.properties, key)))) throw new EvalError("Invalid schema required properties");
      Object.values(schema.properties).forEach(validateSchema);
      break;
    case "array":
      keys.push("items");
      validateSchema(schema.items);
      break;
    case "string":
      keys.push("enum");
      if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length || !schema.enum.every((item) => typeof item === "string"))) throw new EvalError("Invalid string enum");
      break;
    case "null": case "boolean": case "number": case "integer":
      break;
    default:
      throw new EvalError("Unsupported plugin schema type");
  }
  if (Object.keys(schema).some((key) => !keys.includes(key))) throw new EvalError("Unsupported plugin schema keyword");
}

export function validatePluginValue(schema: StateSchema, value: unknown): void {
  assertJson(value);
  function matches(s: StateSchema, v: Value): boolean {
    switch (s.type) {
      case "null": return v === null;
      case "boolean": return typeof v === "boolean";
      case "number": return typeof v === "number";
      case "integer": return Number.isInteger(v);
      case "string": return typeof v === "string" && (!s.enum || s.enum.includes(v));
      case "array": return Array.isArray(v) && v.every((item) => matches(s.items, item));
      case "object":
        return !!v && typeof v === "object" && !Array.isArray(v)
          && (s.required ?? []).every((key) => Object.hasOwn(v, key))
          && Object.entries(v).every(([key, item]) => Object.hasOwn(s.properties, key) && matches(s.properties[key]!, item));
    }
  }
  if (!matches(schema, value)) throw new EvalError("Plugin state does not match its JSON schema");
}
