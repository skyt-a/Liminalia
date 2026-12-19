import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@liminalia/project";
import type { PluginBundle, PluginDecision, WebExportBundle } from "../src/protocol.ts";
import type { PluginScope } from "../src/sw/plugin-approval.ts";
import { PluginInputs } from "../src/plugin-inputs.ts";

/**
 * プラグインの実行同意とバンドルがディレクトリハンドルの実体に紐付くことを検証する（監査 W-2）。
 * 同名の別フォルダ（配布サンプルや差し替え版など）を開いた際に、無確認のままプラグインが実行されないようにする。
 */
const kv = new Map<string, unknown>();
vi.mock("../src/sw/db.ts", () => ({
  kvGet: async (key: string) => kv.get(key),
  kvSet: async (key: string, value: unknown) => void kv.set(key, value),
  kvDelete: async (key: string) => void kv.delete(key),
  kvKeys: async (prefix: string) => [...kv.keys()].filter((k) => k.startsWith(prefix)),
}));

// 内容は実行せず、バンドルとファイルの照合だけを扱う。
vi.mock("@liminalia/project", async (original) => ({
  ...(await original<typeof import("@liminalia/project")>()),
  pluginEntry: (dir: string, kind: string) => kind === "web" ? `${dir}/web.ts` : null,
}));

const { activeBundle, bundleFailed, exportApproval, forgetOldPluginConsent, needsBundle, hasPluginConsent, pluginsInfo, releaseBundleWaiters, saveBundle, setConsent, waitForBundle } = await import("../src/sw/plugins.ts");
const { ROOT } = await import("../src/sw/root.ts");

const folder = (name: string, entry = Symbol(name)) =>
  ({ kind: "directory", name, entry, isSameEntry: async (o: { entry?: symbol }) => o.entry === entry }) as unknown as FileSystemDirectoryHandle & { entry: symbol };
const project = { config: { plugins: ["./plugins/x"] }, plugins: ["/std", `${ROOT}/plugins/x`] } as unknown as Project;
const code = "/* 同意画面の組み立て */";
const from = (text: string) => new TextEncoder().encode(text);

function fixture(name = "my-game") {
  const root = folder(name);
  const files = new Map<string, Uint8Array>([
    ["liminalia.json", from(JSON.stringify(project.config))],
    ["plugins/x/web.ts", from("one")],
    ["shared/title.txt", from("abc")],
    ["node_modules/@fontsource/test/index.css", from("a{}")],
  ]);
  const scope: PluginScope = { root, session: crypto.randomUUID(), current: () => true, read: async (path) => files.get(path) ?? null };
  const again = (): PluginScope => ({ ...scope, root: folder(name, root.entry), session: crypto.randomUUID() });
  return { scope, files, again };
}

async function proposal(scope: PluginScope) {
  const { stamp, plugins } = await pluginsInfo(scope, project);
  const inputs = new PluginInputs(async (path) => await scope.read(path) as Uint8Array | null);
  for (const path of ["plugins/x/web.ts", "shared/title", "shared/title.ts", "shared/title.txt"]) await inputs.read(path);
  const bundle: PluginBundle = { stamp, inputs: await inputs.snapshot(), commands: "", web: code, studio: "", css: "" };
  await inputs.read("node_modules/@fontsource/test/index.css");
  const distribution: WebExportBundle = { stamp, inputs: await inputs.snapshot(), commands: "", web: "/* 配布 */", css: "a{}" };
  return { decision: { allow: true, stamp, bundle, distribution } satisfies PluginDecision, plugins };
}

async function allow(scope: PluginScope) {
  const { decision } = await proposal(scope);
  expect(await setConsent(scope, project, decision)).toBe(true);
  return decision;
}

beforeEach(() => kv.clear());

describe("ブラウザのプラグイン承認", () => {
  it("同じ実体を開き直すと同じ内容の承認だけが残り、同名の別フォルダには渡さない", async () => {
    const { scope, again } = fixture();
    await allow(scope);
    expect(await hasPluginConsent(again(), project)).toBe(true);
    expect((await pluginsInfo(again(), project)).built).toBe(false);
    expect((await pluginsInfo(fixture().scope, project)).consent).toBeNull();
    expect(await activeBundle(fixture().scope, project)).toBeNull();
  });

  it("組み立てただけでは実行可能にせず、別のタブで開き直した後の古い返事も受け取らない", async () => {
    const { scope, again } = fixture();
    const { decision } = await proposal(scope);
    expect(await activeBundle(scope, project)).toBeNull();
    expect(await saveBundle(scope, project, decision.bundle)).toBe(false);
    expect(await setConsent(again(), project, decision)).toBe(false);
    expect(await hasPluginConsent(scope, project)).toBe(false);
  });

  it("拒否は引き継ぐが、フォルダ名や実体だけの旧許可と保存済みコードは引き継がない", async () => {
    const { scope } = fixture();
    const denied = fixture("denied").scope;
    kv.set("plugins:folder:my-game", { consent: true });
    kv.set("folder", "keep");
    kv.set("plugin-consents", [{ root: scope.root, consent: true, bundle: { web: code } }, { root: denied.root, consent: false }]);
    expect((await pluginsInfo(scope, project)).consent).toBeNull();
    expect(await activeBundle(scope, project)).toBeNull();
    await forgetOldPluginConsent();
    expect(kv.has("plugins:folder:my-game")).toBe(false);
    expect(kv.get("folder")).toBe("keep");
    expect(kv.get("plugin-consents")).toEqual([{ root: scope.root, consent: null }, { root: denied.root, consent: false }]);
    expect((await pluginsInfo(denied, project)).consent).toBe(false);
  });

  it("生成物はメモリだけに置き、保存する記録は 16 件まで", async () => {
    const folders = Array.from({ length: 17 }, (_, i) => fixture(`game-${i}`).scope);
    for (const scope of folders) await allow(scope);
    const list = kv.get("plugin-consents") as object[];
    expect(list).toHaveLength(16);
    expect(JSON.stringify(list)).not.toContain(code);
    expect(JSON.stringify(list)).not.toContain("/* 配布 */");
    expect(await hasPluginConsent(folders.at(-1)!, project)).toBe(true);
    expect(await hasPluginConsent(folders[0]!, project)).toBe(false);
  });

  it("設定以外の原稿変更では許可を保ち、未解決の候補を含む依存の変化で失効する", async () => {
    for (const path of ["plugins/x/web.ts", "shared/title.txt", "shared/title.ts", "node_modules/@fontsource/test/index.css"]) {
      const { scope, files, again } = fixture();
      const before = files.get(path);
      await allow(scope);
      files.set("liminalia.json", from(JSON.stringify({ ...project.config, title: "新しい作品名" })));
      files.set("scenario/start.lim", from("別の原稿"));
      expect(await hasPluginConsent(scope, project)).toBe(true);
      files.set(path, from("xyz"));
      expect((await pluginsInfo(scope, project)).consent).toBeNull();
      if (before) files.set(path, before);
      else files.delete(path);
      expect(await hasPluginConsent(again(), project)).toBe(false);
    }
  });

  it("確認中の変更と、実行を選んだ後の設定変更を止める", async () => {
    const { scope, files } = fixture();
    const { decision } = await proposal(scope);
    files.set("shared/title.txt", from("def"));
    expect(await setConsent(scope, project, decision)).toBe(false);
    await allow(scope);
    files.set("liminalia.json", from(JSON.stringify({ plugins: ["./plugins/y"] })));
    expect(await activeBundle(scope, project)).toBeNull();
  });

  it("一時的な読取失敗でも古い承認に戻らず、再起動後も改めて確認する", async () => {
    const { scope, again } = fixture();
    await allow(scope);
    const unavailable = { ...scope, read: async () => { throw new Error("読込中"); } };
    expect(await activeBundle(unavailable, project)).toBeNull();
    expect(await hasPluginConsent(again(), project)).toBe(false);
    await allow(scope);
    expect((await activeBundle(scope, project))?.web).toBe(code);
  });

  it("プレビューと配布用で別々の出力を照合し、一致しない生成物では実行しない", async () => {
    const { scope, again } = fixture();
    const { decision, plugins } = await proposal(scope);
    expect(await setConsent(scope, project, decision)).toBe(true);
    expect(await exportApproval(scope, plugins, decision.distribution)).toBeTruthy();
    expect(await exportApproval(scope, plugins, { ...decision.distribution, css: "b{}" })).toBeNull();
    expect(await activeBundle(scope, project)).toBeNull();
    await allow(scope);
    const next = again();
    const { stamp } = await pluginsInfo(next, project);
    expect(await saveBundle(next, project, { ...decision.bundle, stamp, web: "/* 別の版 */" })).toBe(false);
    expect(await hasPluginConsent(scope, project)).toBe(false);
  });

  it("プレビューだけの入力も配布だけの入力も、変化したら両方の許可を破棄する", async () => {
    for (const path of ["shared/title.txt", "node_modules/@fontsource/test/index.css"]) {
      const { scope, files, again } = fixture();
      const { decision, plugins } = await proposal(scope);
      decision.distribution.inputs = decision.distribution.inputs.filter(([name]) => name !== "shared/title.txt");
      expect(await setConsent(scope, project, decision)).toBe(true);
      expect(await exportApproval(scope, plugins, decision.distribution)).toBeTruthy();
      files.set(path, from("別の版"));
      expect(await exportApproval(scope, plugins, decision.distribution)).toBeNull();
      expect(await activeBundle(scope, project)).toBeNull();
      expect(await hasPluginConsent(again(), project)).toBe(false);
    }
  });

  it("プレビューだけを確認した作品に、後からできた配布版を流用しない", async () => {
    const { scope } = fixture();
    const { decision, plugins } = await proposal(scope);
    expect(await setConsent(scope, project, { ...decision, distribution: null })).toBe(true);
    expect((await activeBundle(scope, project))?.web).toBe(code);
    expect(await exportApproval(scope, plugins, decision.distribution)).toBeNull();
    expect(await activeBundle(scope, project)).toBeNull();
  });

  it("同じ作業中の同じ版だけ再登録し、古い成功や失敗の報告を受け付けない", async () => {
    const { scope, again } = fixture();
    const { bundle } = await allow(scope);
    const next = again();
    const { stamp } = await pluginsInfo(next, project);
    expect(await needsBundle(next, project)).toBe(true);
    expect(await saveBundle(next, project, bundle)).toBe(false);
    expect(await bundleFailed(next, project, bundle.stamp)).toBe(false);
    let asked = 0;
    const ready = await waitForBundle(next, project, () => {
      asked++;
      void saveBundle(next, project, { ...bundle, stamp }).then(releaseBundleWaiters);
    });
    expect(ready).toBe(true);
    expect(await waitForBundle(next, project, () => asked++)).toBe(true);
    expect(asked).toBe(1);
    expect(await bundleFailed(next, project, stamp)).toBe(false);
    expect((await activeBundle(next, project))?.web).toBe(code);
  });

  it("組み立て失敗の通知で待機を終え、同じ許可で再開しない", async () => {
    const { scope, again } = fixture();
    await allow(scope);
    const next = again();
    const { stamp } = await pluginsInfo(next, project);
    expect(await waitForBundle(next, project, () => { void bundleFailed(next, project, stamp); })).toBe(false);
    expect(await needsBundle(next, project)).toBe(false);
    expect(await hasPluginConsent(again(), project)).toBe(false);
  });

  it("未承認、または応答がなく待機を打ち切った版は繰り返し要求しない", async () => {
    const { scope, again } = fixture();
    let asked = 0;
    expect(await waitForBundle(scope, project, () => asked++, 10)).toBe(false);
    await allow(scope);
    const next = again();
    expect(await waitForBundle(next, project, () => asked++, 10)).toBe(false);
    expect(await waitForBundle(next, project, () => asked++, 10)).toBe(false);
    expect(asked).toBe(1);
  });
});
