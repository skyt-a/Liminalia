import { describe, expect, it } from "vitest";
import { convert, resolveImportProfile } from "@liminalia/cli/testing";
import { CORE_COMMANDS, createRegistry } from "@liminalia/cli/testing";
import { HeadlessHost, Runtime } from "@liminalia/cli/testing";
import { check, parse } from "@liminalia/cli/testing";
import { checkPluginManifest, combinePlugins, runPluginChecks } from "@liminalia/cli/testing";
import type { PluginCheckProject } from "@liminalia/sdk";
import { readFileSync } from "node:fs";
import stampPlugin, { readStamps } from "../src/commands.ts";
import stampImport from "../src/import.ts";

const { implementations, specs } = combinePlugins([stampPlugin]);
// インポート用のタグ変換テーブルを、コマンド仕様レジストリと "./import" の mappings から構築する
const { tags: profile } = resolveImportProfile(stampImport, createRegistry(CORE_COMMANDS, specs));

describe("プラグインの例（@stamp）", () => {
  it("状態に積まれ、@stamp-clear で消える", async () => {
    const run = async (src: string) => {
      const runtime = new Runtime(new HeadlessHost({ loadSource: async () => src }), { commands: implementations });
      await runtime.start("a");
      return readStamps(runtime.state.stage.extra);
    };
    expect(await run("@stamp stamps/ok.png x=900\n本文")).toEqual([{ image: "stamps/ok.png", x: 900, y: 360 }]);
    expect(await run("@stamp a.png\n@stamp-clear\n本文")).toEqual([]);
    // @stamp-burst は一時演出のためセーブ状態に残らない
    expect(await run("@stamp-burst a.png notice=確かめました\n本文")).toEqual([]);
  });

  it("@stamp-pick は描画側が返した画像を変数に入れ、自動確認（画面なし）では一覧を選択肢にして選ぶ", async () => {
    const src = "@stamp-pick images=stamps/ok.png,stamps/ng.png\n本文";
    // プレイヤー操作時: Web 描画側（present）がクリックされた画像パスを返す
    const screen = new HeadlessHost({ loadSource: async () => src });
    screen.automated = false;
    screen.present = async (e) => (e.type === "command" && e.name === "stamp-pick" ? "stamps/ng.png" : undefined);
    const played = new Runtime(screen, { commands: implementations });
    await played.start("a");
    expect(played.state.game.stamp).toBe("stamps/ng.png");
    // 自動テスト時（HeadlessHost は既定で automated = true）: autoplay により UI 表示を省略し、choices 指定に従って 2 番目の選択肢を選ぶ
    const auto = new HeadlessHost({ loadSource: async () => src, choices: [1] });
    const checked = new Runtime(auto, { commands: implementations });
    await checked.start("a");
    expect(checked.state.game.stamp).toBe("stamps/ng.png");
    expect(auto.trace.find((t) => t.type === "choice")).toEqual({ type: "choice", options: ["stamps/ok.png", "stamps/ng.png"], selected: 1 });
  });

  it("check は、画像が素材に無いスタンプ帳のメモを知らせる", () => {
    const project = { data: () => ({ "stamps/ok.png": "あり", "stamps/gone.png": "なし" }), assetExists: (_folder: string, path: string) => path === "stamps/ok.png" } as unknown as PluginCheckProject;
    expect(stampPlugin.check!(project)).toEqual([expect.objectContaining({ severity: "warning", code: "stamp-memo-orphan", file: "data/stamps.json", messageEn: "The image stamps/gone.png of a stamp memo isn't in the assets" })]);
  });

  it("命令の要約と引数の説明に英語がある", () => {
    for (const spec of specs) {
      expect(spec.summaryEn, spec.name).toBeTruthy();
      for (const [name, p] of Object.entries(spec.params)) expect(p.docEn, `${spec.name} ${name}`).toBeTruthy();
    }
    expect(specs.find((s) => s.name === "stamp-burst")!.exampleEn).toBe("@stamp-burst stamps/ok.png notice=Checked");
  });

  it("命令の行ごとの検査と式の関数、package.json の合うエンジンの宣言", async () => {
    const src = '@stamp a.png x=100 y=100\n@set game.name = stamp_label("stamps/ok.png")\n本文';
    const registry = createRegistry(CORE_COMMANDS, specs);
    const d = runPluginChecks([stampPlugin], { root: "/", config: {}, scripts: new Map([["a", parse(src, "a")]]), text: () => src, cast: {}, speakers: [], registry, data: () => undefined, assetExists: () => true });
    expect(d.map((x) => `${x.code}:${x.line}`)).toEqual(["stamp-diagonal:1"]);
    // プラグインで登録したカスタム式関数が lim check で未定義関数エラーにならないことを確認する
    expect(check(parse(src, "a"), { registry }).filter((x) => x.code === "unknown-function")).toEqual([]);
    const runtime = new Runtime(new HeadlessHost({ loadSource: async () => src }), { commands: implementations });
    await runtime.start("a");
    expect(runtime.state.game.name).toBe("ok");
    expect(checkPluginManifest("./plugins/stamp", JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")))).toEqual([]);
  });

  it(".ks の [stamp_show] から取り込める", () => {
    expect(convert('[stamp_show storage="stamps/ok.png" x="900"]', "t.ks", { profile }).text).toBe("@stamp stamps/ok.png x=900\n");
  });
});
