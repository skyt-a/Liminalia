import { constants, existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolvePackageDir } from "@liminalia/project";

/** 動画書き出し（録画）用の一時プロジェクトスナップショットを作成する。分割録画モードでは再開・撮り直し時にも同一スナップショットを再利用する。 */
export async function videoSnapshot(root: string, out: string, split: boolean, resume: boolean): Promise<{ root: string; cleanup(): Promise<void> }> {
  root = resolve(root);
  const holder = split ? join(out, ".liminalia-recording-source") : await mkdtemp(join(tmpdir(), "liminalia-recording-"));
  const target = join(holder, "project");
  const cleanup = async () => { if (!split) await rm(holder, { recursive: true, force: true }); };
  if (resume) {
    if (!existsSync(join(target, "liminalia.json"))) throw new Error("前回の録画データが見つかりません。古いバージョンで開始した録画の可能性があります。新しく録画し直してください");
    return { root: target, cleanup };
  }
  if (existsSync(holder) && split) throw new Error("同じ出力名の録画データが既にあります。別の出力名を指定してください");
  const cfg = JSON.parse(await readFile(join(root, "liminalia.json"), "utf8")) as { paths?: Record<string, string>; plugins?: string[] };
  const output = resolve(root, cfg.paths?.out ?? "dist");
  await mkdir(holder, { recursive: true });
  const copy = async (source: string, dest: string) => {
    const filter = (p: string) => {
      const name = basename(p);
      if (name === ".git" || name === ".liminalia" || name === "node_modules" || name === ".DS_Store") return false;
      const abs = resolve(p);
      return abs !== output && abs !== resolve(holder) && !abs.startsWith(resolve(holder) + sep);
    };
    await mkdir(dest, { recursive: true });
    for (const name of await readdir(source)) {
      const from = join(source, name);
      if (filter(from)) await cp(from, join(dest, name), { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE, filter });
    }
    const modules = join(source, "node_modules");
    if (existsSync(modules)) await cp(modules, join(dest, "node_modules"), { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: false });
  };
  try {
    await copy(root, target);
    // プロジェクト外に配置されているアセットやシナリオフォルダもスナップショット内にコピーし、設定の paths 参照先をスナップショット内部へ向ける
    for (const [key, value] of Object.entries(cfg.paths ?? {})) {
      if (key === "out" || typeof value !== "string") continue;
      const source = resolve(root, value);
      const rel = relative(root, source);
      if (rel === "" || (!rel.startsWith(".." + sep) && !isAbsolute(rel))) continue;
      if (!existsSync(source)) continue;
      const dest = join(holder, "external-paths", key);
      await mkdir(join(holder, "external-paths"), { recursive: true });
      await cp(source, dest, { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE });
      cfg.paths![key] = dest;
    }
    if (cfg.plugins) {
      const plugins: string[] = [];
      for (const [i, spec] of cfg.plugins.entries()) {
        if (!spec.startsWith(".") && !isAbsolute(spec)) { plugins.push(spec); continue; }
        const source = resolvePackageDir(root, spec);
        const rel = relative(root, source);
        if (rel === "" || (!rel.startsWith(".." + sep) && !isAbsolute(rel))) { plugins.push(spec); continue; }
        const dest = join(holder, "external-plugins", String(i));
        await mkdir(join(holder, "external-plugins"), { recursive: true });
        await copy(source, dest);
        plugins.push(dest);
      }
      cfg.plugins = plugins;
    }
    await writeFile(join(target, "liminalia.json"), `${JSON.stringify(cfg, null, 2)}\n`);
    return { root: target, cleanup };
  } catch (e) {
    await rm(holder, { recursive: true, force: true });
    throw e;
  }
}
