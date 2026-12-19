import { describe, expect, it } from "vitest";
import { filterCatalogPlugins } from "../src/plugin-search.ts";
import type { CatalogPluginInfo } from "../src/protocol.ts";

const SAMPLES: CatalogPluginInfo[] = [
  {
    id: "live2d",
    name: "Live2D",
    nameEn: "Live2D",
    description: "Live2D Cubism のモデルを立ち絵にします",
    descriptionEn: "Shows Live2D Cubism models as character sprites",
    category: "motion",
    scope: "project",
    tags: ["Live2D", "Cubism", "立ち絵", "口パク", "sprite"],
    version: "0.2.0",
    entries: ["commands", "web"],
    installed: null,
    added: false,
    update: false,
  },
  {
    id: "spine",
    name: "Spine",
    nameEn: "Spine",
    description: "Spine の骨格を立ち絵にします",
    descriptionEn: "Shows Spine skeletons as character sprites",
    category: "motion",
    scope: "project",
    tags: ["Spine", "骨格", "立ち絵", "skeleton"],
    version: "0.2.0",
    entries: ["commands", "web"],
    installed: null,
    added: false,
    update: false,
  },
  {
    id: "remote-connect",
    name: "外出先から接続",
    nameEn: "Remote connection",
    description: "Cloudflare Access を使い、外出先から Studio に接続します",
    descriptionEn: "Connect to Studio remotely using Cloudflare Access",
    category: "studio",
    scope: "tool",
    tags: ["外出先", "スマホ", "Cloudflare", "Tunnel", "remote"],
    version: "0.2.0",
    entries: ["studio", "studio-server"],
    installed: "0.2.0",
    added: true,
    update: false,
  },
];

describe("公式プラグインの検索と絞り込み", () => {
  it("タグ・日本語名・英語名で横断検索できる", () => {
    expect(filterCatalogPlugins(SAMPLES, { query: "Cubism" }).map((x) => x.id)).toEqual(["live2d"]);
    expect(filterCatalogPlugins(SAMPLES, { query: "骨格" }).map((x) => x.id)).toEqual(["spine"]);
    expect(filterCatalogPlugins(SAMPLES, { query: "Cloudflare スマホ" }).map((x) => x.id)).toEqual(["remote-connect"]);
    expect(filterCatalogPlugins(SAMPLES, { query: "立ち絵" }).map((x) => x.id)).toEqual(["live2d", "spine"]);
  });

  it("分類と適用範囲で絞り込める", () => {
    expect(filterCatalogPlugins(SAMPLES, { category: "motion" }).map((x) => x.id)).toEqual(["live2d", "spine"]);
    expect(filterCatalogPlugins(SAMPLES, { scope: "project" }).map((x) => x.id)).toEqual(["live2d", "spine"]);
    expect(filterCatalogPlugins(SAMPLES, { scope: "tool" }).map((x) => x.id)).toEqual(["remote-connect"]);
    expect(filterCatalogPlugins(SAMPLES, { scope: "tool", category: "studio" }).map((x) => x.id)).toEqual(["remote-connect"]);
    expect(filterCatalogPlugins(SAMPLES, { scope: "project", category: "studio" })).toEqual([]);
  });
});
