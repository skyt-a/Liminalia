import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { installSteamPlugin, STEAM_VERSION, steamPluginInstalled } from "../steam-plugin.ts";
import { CONFIG_FILE, RETIRED_BUILTIN_PLUGINS } from "@liminalia/project";
import { readCatalog } from "@liminalia/studio/catalog";
import { installPlugin } from "@liminalia/studio/manage-catalog";
import { filterCatalogPlugins, PLUGIN_CATEGORIES } from "@liminalia/studio/plugin-search";
import { isPluginTemplate, PLUGIN_TEMPLATES, scaffoldProjectPlugin } from "@liminalia/studio/plugin-templates";
import type { PluginCategory, PluginPart, PluginScope } from "@liminalia/studio/protocol";

const CATEGORY_LABELS: Record<PluginCategory, { ja: string; en: string }> = {
  effects: { ja: "演出", en: "Effects" },
  gameplay: { ja: "ゲーム進行", en: "Gameplay" },
  studio: { ja: "制作画面", en: "Studio" },
  import: { ja: "インポート", en: "Import" },
  publishing: { ja: "配信と書き出し", en: "Publishing" },
  ai: { ja: "AI", en: "AI" },
  motion: { ja: "立ち絵の動き", en: "Sprite motion" },
};

const SCOPE_LABELS: Record<PluginScope, { ja: string; en: string }> = {
  project: { ja: "作品向け", en: "Game" },
  tool: { ja: "制作ツール", en: "Tool" },
};

export interface PluginCommandOptions {
  subcommand: string;
  args: string[];
  projectDir: string | null;
  category?: string;
  scope?: string;
  template?: string;
  noStudio?: boolean;
  json?: boolean;
  lang: "ja" | "en";
}

function installedSpecs(projectDir: string | null): Set<string> {
  if (!projectDir) return new Set();
  const file = join(projectDir, CONFIG_FILE);
  if (!existsSync(file)) return new Set();
  try {
    const cfg = JSON.parse(readFileSync(file, "utf8")) as { plugins?: unknown };
    return new Set(Array.isArray(cfg.plugins) ? cfg.plugins.filter((x): x is string => typeof x === "string") : []);
  } catch {
    // liminalia.json を読み込めない場合は導入済みプラグイン一覧を空として扱う（構文エラーは lim check が報告する）
    return new Set();
  }
}

export async function runPluginCommand(opts: PluginCommandOptions): Promise<number> {
  const en = opts.lang === "en";
  const sub = opts.subcommand || "list";

  if (sub === "install") {
    const id = opts.args[0];
    if (!id) {
      console.error(en ? "Specify a plugin ID to install (example: lim plugin install live2d)" : "インストールするプラグインの ID を指定してください（例: lim plugin install live2d）");
      return 2;
    }
    if (id === "steam") {
      if (opts.args.length > 2) throw new Error("lim plugin install steam [steamworks.js-0.4.0.tgz]");
      await installSteamPlugin(opts.args[1]);
      if (opts.json) console.log(JSON.stringify({ id, version: STEAM_VERSION, scope: "tool" }, null, 2));
      else console.log(en ? "Steam integration is installed on this computer." : "この端末に Steam 連携を追加しました。");
      return 0;
    }
    if (RETIRED_BUILTIN_PLUGINS.has(id)) {
      if (opts.json) {
        console.log(JSON.stringify({ id, builtin: true }, null, 2));
      } else {
        console.log(
          en
            ? `${id} is built into Liminalia by default; installing a plugin is not needed.`
            : `${id} は Liminalia 本体に標準搭載されているため、プラグインのインストールは不要です。`,
        );
      }
      return 0;
    }
    const dir = opts.projectDir ?? (existsSync(CONFIG_FILE) ? resolve(".") : null);
    if (!dir) {
      console.error(en ? `No project found. Run inside a folder with ${CONFIG_FILE} or pass the project path.` : `プロジェクトが見つかりません。${CONFIG_FILE} のあるフォルダで実行するか、プロジェクトのパスを指定してください`);
      return 2;
    }
    const result = await installPlugin(dir, id);
    if (opts.json) {
      console.log(JSON.stringify({ id, ...result }, null, 2));
    } else {
      console.log(
        en
          ? `Installed ${id} (${result.version}) to ${result.spec}. Restart Studio if it is open.`
          : `${id}（${result.version}）を ${result.spec} にインストールしました。Studio を開いている場合は再起動してください。`,
      );
    }
    return 0;
  }

  if (sub === "new") {
    const name = opts.args[0];
    if (!name) {
      console.error(
        en
          ? "Specify a plugin name to create (example: lim plugin new training --template minigame)"
          : "作成するプラグインの名前を指定してください（例: lim plugin new training --template minigame）",
      );
      return 2;
    }
    const dir = opts.projectDir ?? (existsSync(CONFIG_FILE) ? resolve(".") : null);
    if (!dir) {
      console.error(
        en
          ? `No project found. Run inside a folder with ${CONFIG_FILE} or pass the project path.`
          : `プロジェクトが見つかりません。${CONFIG_FILE} のあるフォルダで実行するか、プロジェクトのパスを指定してください`,
      );
      return 2;
    }
    const tpl = opts.template ?? "basic";
    if (!isPluginTemplate(tpl)) {
      console.error(
        en
          ? `Unknown template: ${tpl} (${PLUGIN_TEMPLATES.join(", ")})`
          : `テンプレート ${tpl} はありません（${PLUGIN_TEMPLATES.join(", ")}）`,
      );
      return 2;
    }
    const parts: PluginPart[] = opts.noStudio ? ["commands", "web"] : ["commands", "web", "studio"];
    const created = scaffoldProjectPlugin(resolve(dir), name, {
      parts,
      language: opts.lang,
      template: tpl,
    });
    if (opts.json) {
      console.log(JSON.stringify({ name, ...created }, null, 2));
    } else {
      const cmds = created.commands.map((c) => `@${c}`).join(", ");
      const dataNote = created.dataFile
        ? en
          ? ` (data: data/${created.dataFile})`
          : `（データ: data/${created.dataFile}）`
        : "";
      console.log(
        en
          ? `Created ${created.spec} [${created.template}] (${cmds})${dataNote}. Restart Studio if it is open.`
          : `${created.spec}（${created.template}、${cmds}）を作成しました${dataNote}。Studio を開いている場合は再起動してください。`,
      );
    }
    return 0;
  }

  if (sub !== "search" && sub !== "list") {
    console.error(en ? `Unknown subcommand: ${sub} (use search, list, install, or new)` : `lim plugin: ${sub} という操作はありません（search、list、install、new のどれかを指定してください）`);
    return 2;
  }

  if (opts.category && !PLUGIN_CATEGORIES.includes(opts.category as PluginCategory)) {
    console.error(en ? `Unknown category: ${opts.category} (${PLUGIN_CATEGORIES.join(", ")})` : `分類 ${opts.category} はありません（${PLUGIN_CATEGORIES.join(", ")}）`);
    return 2;
  }
  if (opts.scope && opts.scope !== "project" && opts.scope !== "tool") {
    console.error(en ? `Unknown scope: ${opts.scope} (project or tool)` : `適用範囲 ${opts.scope} はありません（project か tool）`);
    return 2;
  }

  const items = await readCatalog();
  const specs = installedSpecs(opts.projectDir);
  const query = sub === "search" ? opts.args.join(" ") : "";

  const normalized = items.filter((item) => item.entry.id !== "steam").map((item) => ({
    id: item.entry.id,
    name: item.entry.name,
    nameEn: item.entry.nameEn,
    description: item.entry.description,
    descriptionEn: item.entry.descriptionEn,
    ...(item.entry.category ? { category: item.entry.category } : {}),
    ...(item.entry.scope ? { scope: item.entry.scope } : {}),
    ...(item.entry.tags ? { tags: item.entry.tags } : {}),
    ...(item.entry.commands ? { commands: item.entry.commands } : {}),
    version: item.version,
    entries: item.entries,
    installed: specs.has(`./plugins/${item.entry.id}`),
  }));

  normalized.push({
    id: "steam",
    name: "Steam 連携",
    nameEn: "Steam integration",
    description: "Steam パートナー向け。実績や DLC の連携に使う steamworks.js をこの端末に追加します。",
    descriptionEn: "For Steam partners. Install steamworks.js on this computer for achievements and DLC.",
    category: "publishing",
    scope: "tool",
    version: STEAM_VERSION,
    entries: ["build"],
    installed: steamPluginInstalled(),
  });

  const matched = filterCatalogPlugins(normalized, {
    query,
    category: (opts.category as PluginCategory | undefined) ?? "",
    scope: (opts.scope as PluginScope | undefined) ?? "",
  });

  if (opts.json) {
    console.log(JSON.stringify(matched, null, 2));
    return 0;
  }

  if (matched.length === 0) {
    console.log(en ? "No matching official plugins found." : "条件に合う公式プラグインは見つかりませんでした。");
    return 0;
  }

  console.log(en ? `Official plugins (${matched.length} of ${normalized.length}):` : `公式プラグイン（${normalized.length} 件中 ${matched.length} 件）:`);
  for (const item of matched) {
    const title = en ? item.nameEn : item.name;
    const desc = en ? item.descriptionEn : item.description;
    const meta: string[] = [];
    if (item.scope) meta.push(SCOPE_LABELS[item.scope][en ? "en" : "ja"]);
    if (item.category) meta.push(CATEGORY_LABELS[item.category][en ? "en" : "ja"]);
    if (item.installed) meta.push(en ? "installed" : "導入済み");
    const badge = meta.length > 0 ? ` [${meta.join(" / ")}]` : "";
    console.log(`  ${item.id.padEnd(20)} ${title}${badge}`);
    if (desc) console.log(`    ${desc}`);
    if (item.commands && item.commands.length > 0) console.log(`    ${en ? "Commands" : "コマンド"}: ${item.commands.join(", ")}`);
  }
  console.log("");
  console.log(en ? "Install with: lim plugin install <id>" : "導入するには: lim plugin install <id>");
  return 0;
}
