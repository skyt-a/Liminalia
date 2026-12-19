import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDraftSource, mediaKindOf } from "@liminalia/lang";
import { listScenarioFiles, loadProject, projectFlow, readScenarioFile, type Project } from "@liminalia/project";
import { containedPath, plainName } from "@liminalia/project/contained-path";
import { sendFolderFile } from "./serve-folder.ts";
import { WEB_ROOT } from "./web.ts";

export interface LanPlayer {
  serve(path: string, req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): void;
}

/** ゲーム実行に必要な data 配下の JSON ファイルのみをコピーする（非公開ファイルやプロジェクト直下を配信ルートに露出させない）。 */
function copyData(from: string, dest: string): void {
  if (!existsSync(from)) return;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(from, entry.name);
    if (entry.isDirectory()) copyData(path, join(dest, entry.name));
    else if (entry.isFile() && entry.name.endsWith(".json")) {
      mkdirSync(dest, { recursive: true });
      copyFileSync(path, join(dest, entry.name));
    }
  }
}

/** LAN 実機テスト用のプレイヤーバンドルを準備する。大きなメディア素材はコピーせずリクエスト時に元の素材フォルダから直接配信する。 */
export async function prepareLanPlayer(projectDir: string, cacheDir: string): Promise<LanPlayer> {
  const p = loadProject(projectDir, { skipBrokenPlugins: true });
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "liminalia-lan-play-")));
  const clean = () => rmSync(dir, { recursive: true, force: true });
  process.once("exit", clean);
  const close = () => { process.off("exit", clean); clean(); };
  try {
    // packages/web/vite.config.ts の buildLanPlayerBundle でプレイヤー本体をバンドルする（デスクトップ版 Studio では開発サーバー側で読み込み済み）
    const config: { buildLanPlayerBundle(p: Project, out: string, cache: string): Promise<void> } = await import(pathToFileURL(join(WEB_ROOT, "vite.config.ts")).href);
    await config.buildLanPlayerBundle(p, dir, cacheDir);
    const content = join(dir, "project");
    mkdirSync(content, { recursive: true });
    for (const { path, name } of listScenarioFiles(p.paths.scenario)) {
      if (!containedPath(p.paths.scenario, path)) continue;
      const { text } = readScenarioFile(path);
      if (isDraftSource(text)) continue;
      const dest = join(content, "scenario", `${name}.lim`);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
    }
    copyData(p.paths.data, join(content, "data"));
    if (existsSync(p.paths.cast)) copyFileSync(p.paths.cast, join(content, "cast.json"));
    for (const lang of p.config.languages?.slice(1) ?? []) {
      if (!plainName(lang)) continue;
      const file = join(p.paths.lang, `${lang}.json`);
      if (existsSync(file) && containedPath(p.paths.lang, file)) {
        mkdirSync(join(content, "lang"), { recursive: true });
        copyFileSync(file, join(content, "lang", `${lang}.json`));
      }
    }
    for (const name of ["assets", "assets-renamed", "assets-scale", "audio-loops"]) writeFileSync(join(content, name + ".json"), "{}");
    writeFileSync(join(content, "seed-saves.json"), "[]");
    writeFileSync(join(content, "flow.json"), JSON.stringify(await projectFlow(p)));
    writeFileSync(join(content, "build.json"), JSON.stringify({ id: p.config.id, version: p.config.version }));
    mkdirSync(join(dir, "packs"), { recursive: true });
    writeFileSync(join(dir, "packs/index.json"), "[]");

    const assets = existsSync(p.paths.assets) ? realpathSync(p.paths.assets) : null;
    const excluded = [...(p.config.build?.exclude ?? []), ...(p.config.build?.forbid ?? [])];
    return { close, async serve(path, req, res) {
      if (path.startsWith("/assets/")) {
        const file = path.slice("/assets/".length);
        if (!assets || !/^(backgrounds|characters|images|image|bgm|se|sound|voice|video|others)\//.test(file) || !mediaKindOf(file) || excluded.some(pattern => file.includes(pattern))) {
          res.writeHead(404).end();
          return;
        }
        return sendFolderFile(assets, file, req, res);
      }
      return sendFolderFile(dir, path, req, res);
    } };
  } catch (err) {
    close();
    throw err;
  }
}
