import type { CommandSpec, ParamSpec } from "@liminalia/lang";
import { compileInteraction, EvalError, type CommandImpl, type NativeInteractionProvider } from "@liminalia/runtime";
import type { CommandDefinition } from "@liminalia/sdk";

/** コマンド定義の公開型とパラメータビルダ `t` は @liminalia/sdk から再エクスポートし、本モジュールでは定義をエンジン用の CommandSpec とランタイム実装へ変換する。 */
export { t, type CommandDefinition, type CommandDiagnostic, type CommandValidateContext, type ParamDefinition } from "@liminalia/sdk";

/** 標準コマンド（@liminalia/std）のみが使用するエンジン内部インタラクション用の識別シンボル。 */
const nativeContract = Symbol("native interaction");
declare const __LIMINALIA_EXTERNAL_COMMANDS__: boolean | undefined;

export function nativeInteraction(command: CommandDefinition, contract: NativeInteractionProvider): CommandDefinition {
  const definition: CommandDefinition & { [nativeContract]?: NativeInteractionProvider } = { ...command };
  definition[nativeContract] = contract;
  return definition;
}

export function toSpec(c: CommandDefinition): CommandSpec {
  const params: Record<string, ParamSpec> = {};
  for (const [name, p] of Object.entries(c.params)) {
    const spec: ParamSpec = { type: p.type, doc: p.doc };
    if (p.docEn !== undefined) spec.docEn = p.docEn;
    if (p.default !== undefined) spec.default = p.default;
    if (p.required) spec.required = true;
    if (p.significantIf !== undefined) spec.significantIf = p.significantIf;
    params[name] = spec;
  }
  const waits = c.waits ?? c.params.wait?.default === "true";
  return { name: c.name, summary: c.summary, ...(c.summaryEn ? { summaryEn: c.summaryEn } : {}), positional: c.positional ?? [], ...(c.bare ? { bare: c.bare } : {}), params, example: c.example, ...(c.exampleEn ? { exampleEn: c.exampleEn } : {}), ...(waits ? { waits } : {}), ...(c.ends ? { ends: true } : {}), ...(c.category ? { category: c.category } : {}), ...(c.keywords?.length ? { keywords: c.keywords } : {}), ...(c.keywordsEn?.length ? { keywordsEn: c.keywordsEn } : {}) };
}

export function toImplementation(c: CommandDefinition): CommandImpl {
  const spec = toSpec(c);
  let interaction: CommandImpl["interaction"];
  const native = (c as CommandDefinition & { [nativeContract]?: NativeInteractionProvider })[nativeContract];
  if ((typeof __LIMINALIA_EXTERNAL_COMMANDS__ === "undefined" || __LIMINALIA_EXTERNAL_COMMANDS__) && c.interaction) {
    try {
      if (c.run || c.apply || c.autoplay) throw new EvalError(`@${c.name}: interaction already defines execution`);
      interaction = compileInteraction(c.interaction);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { spec, run: () => { throw new EvalError(message); } };
    }
  }
  return {
    spec,
    ...(interaction ? { interaction } : {}),
    ...(native ? { nativeInteraction: native } : {}),
    run: async (args, ctx) => {
      if (c.run) return c.run(args, ctx);
      if (c.apply) {
        const extra = structuredClone(ctx.state.stage.extra);
        c.apply(args, extra);
        ctx.applyStage({ type: "stage-extra", extra });
      }
      await ctx.present(args, typeof args.wait === "boolean" ? args.wait : (c.waits ?? false));
    },
    ...(c.autoplay ? { autoplay: c.autoplay } : {}),
  };
}
