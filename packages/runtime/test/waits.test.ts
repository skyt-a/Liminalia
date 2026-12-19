import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, type CommandSpec, type ParamType } from "@liminalia/lang";
import { HeadlessHost, Runtime, type PresentEvent } from "../src/index.ts";

/**
 * コマンド仕様の待機設定（CommandSpec.waits）と、組み込みコマンド実装がホスト側へ渡す wait フラグの一致を検証する。
 * 必須パラメータのみを指定した 1 行を実際に実行してホストへ渡された wait を確認し、wait パラメータを持つコマンドでは明示指定が優先されることも確認する。
 */

function sample(t: ParamType): string {
  switch (t.kind) {
    case "number":
    case "int":
      return String(t.min ?? 1);
    case "bool":
      return "true";
    case "duration":
      return "10ms";
    case "color":
      return "#000000";
    case "enum":
      return t.values[0]!;
    case "asset":
      return "x.png";
    case "cast":
      return "A";
    case "variant":
      return "normal";
    case "position":
      return "center";
    case "target":
      return "#end";
    case "variable":
      return "game.v";
    default:
      return "a";
  }
}

/** 必須パラメータのみを並べたコマンド行を生成する（extra に追加パラメータを指定可能）。 */
export function commandLine(spec: CommandSpec, extra = ""): string {
  const parts = [`@${spec.name}`];
  for (const name of spec.positional) if (spec.params[name]?.required) parts.push(sample(spec.params[name]!.type));
  for (const [name, p] of Object.entries(spec.params)) if (p.required && !spec.positional.includes(name)) parts.push(`${name}=${sample(p.type)}`);
  if (extra) parts.push(extra);
  return parts.join(" ");
}

class Recorder extends HeadlessHost {
  readonly waits: { name: string; wait: boolean }[] = [];
  override async present(event: PresentEvent) {
    if (event.type === "command") this.waits.push({ name: event.name, wait: event.wait });
    return super.present(event);
  }
}

/** コマンド行を 1 行実行し、ホスト側の present に渡された wait フラグを返す（present 未呼び出し時は null）。 */
async function presented(spec: CommandSpec, extra = ""): Promise<boolean | null> {
  const source = `${commandLine(spec, extra)}\n# end\nおわり。\n`;
  const host = new Recorder({ loadSource: async () => source });
  await new Runtime(host, { onError: "continue" }).start("main");
  return host.waits.find((w) => w.name === spec.name)?.wait ?? null;
}

describe("命令の仕様の waits", () => {
  it("組み込みの命令の実装が描画側に渡す待ちと同じ", async () => {
    let checked = 0;
    for (const spec of CORE_COMMANDS) {
      const wait = await presented(spec);
      if (wait === null) continue;
      checked++;
      expect(wait, `@${spec.name}`).toBe(spec.waits ?? false);
      if (spec.params.wait) {
        expect(spec.waits ?? false, `@${spec.name} の wait の既定値`).toBe(spec.params.wait.default === "true");
        expect(await presented(spec, "wait=false"), `@${spec.name} wait=false`).toBe(false);
        expect(await presented(spec, "wait=true"), `@${spec.name} wait=true`).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(30);
  });
});
