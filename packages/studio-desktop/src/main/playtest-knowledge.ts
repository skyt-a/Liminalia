import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { PLAYTEST_KNOWLEDGE_MAX } from "@liminalia/studio/protocol";

const MAX_TEXT_BYTES = 256 * 1024;
const MAX_RECORD_BYTES = 32 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

async function readText(file: string, max: number): Promise<string> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > max || stat.size === 0) return "";
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev) return "";
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > max || buffer.subarray(0, bytesRead).includes(0)) return "";
    return decoder.decode(buffer.subarray(0, bytesRead)).trim();
  } finally {
    await handle.close();
  }
}

/** 自動で読むディレクトリは選択されたフォルダ内に限り、各階層でリンクを除く。 */
async function childDirectory(root: string, child: string): Promise<string | null> {
  const dir = resolve(root, child);
  const rel = relative(root, dir);
  if (isAbsolute(child) || isAbsolute(rel) || !rel || rel.split(sep).some((part) => part === ".." || !part || (part.startsWith(".") && part !== ".liminalia"))) return null;
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const stat = await lstat(current).catch(() => {
      // 任意の参照フォルダなので、存在しない段は探索しない。
      return undefined;
    });
    if (!stat?.isDirectory()) return null;
  }
  return current;
}

function readingNotes(raw: string): string {
  if (!raw) return "";
  const { runs = [] } = JSON.parse(raw) as { runs?: unknown };
  if (!Array.isArray(runs)) return "";
  const result: string[] = [];
  for (const run of runs.slice(0, 3)) {
    if (!run || typeof run !== "object") continue;
    const summaries = Array.isArray(run.handoffs)
      ? run.handoffs.filter((entry: { summary?: unknown } | null) => typeof entry?.summary === "string")
      : [];
    const selected = summaries.length > 2 ? [summaries[0], ...summaries.slice(-2)] : summaries;
    const notes = [
      ...selected.map((entry: { summary: string }) => entry.summary.slice(0, 1600)),
      ...(Array.isArray(run.memo) ? run.memo.slice(-6).flatMap((note: { text?: unknown } | null) => typeof note?.text === "string" ? [note.text.slice(0, 200)] : []) : []),
      typeof run.final?.overall === "string" ? run.final.overall.slice(0, 500) : "",
    ].filter(Boolean);
    if (notes.length) result.push(notes.join("\n"));
  }
  return result.join("\n\n").slice(0, PLAYTEST_KNOWLEDGE_MAX);
}

/** OS のファイル／フォルダ選択ダイアログで選択されたパスのみからテストプレイ用の前作資料を読み込む（呼び出し元へ外部パス自体は公開しない）。 */
export async function importPlaytestKnowledge(path: string, kind: "file" | "project"): Promise<string> {
  if (kind === "file") {
    const name = basename(path);
    if (name.startsWith(".")) return "";
    if (name === "playtests.json") return readingNotes(await readText(path, MAX_RECORD_BYTES));
    if (!/\.(?:lim|txt|md)$/i.test(name)) return "";
    const value = await readText(path, MAX_TEXT_BYTES);
    return value ? `[${name}]\n${value}`.slice(0, PLAYTEST_KNOWLEDGE_MAX) : "";
  }
  if (!(await lstat(path)).isDirectory()) return "";
  const root = await realpath(path);
  const read = async (file: string, max: number) => {
    const physical = await realpath(file);
    const rel = relative(root, physical);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "";
    return readText(file, max);
  };
  const readOptional = (file: string, max: number) => read(file, max).catch(() => {
    // 任意の資料は、存在しないか読み取りできない場合は取り込まない。
    return "";
  });
  const result: string[] = [];
  const studio = await childDirectory(path, ".liminalia");
  if (studio) {
    const saved = await readOptional(join(studio, "playtests.json"), MAX_RECORD_BYTES).then(readingNotes).catch(() => {
      // 保存途中などで記録 JSON を読めない場合も、ほかの資料は取り込む。
      return "";
    });
    if (saved) result.push(`[playtests.json]\n${saved.slice(0, 5400)}`);
    const notes = await childDirectory(path, ".liminalia/playtest-notes");
    if (notes) {
      const names = (await readdir(notes)).filter((name) => /^[\w-]+\.md$/.test(name)).sort().slice(-2);
      for (const name of names) {
        const value = await readOptional(join(notes, name), MAX_TEXT_BYTES);
        if (value) result.push(`[playtest-notes/${name}]\n${value.slice(0, 1400)}`);
      }
    }
  }
  const project = await readOptional(join(path, "liminalia.json"), MAX_TEXT_BYTES).then((raw) => JSON.parse(raw) as { paths?: { scenario?: unknown } } | null).catch(() => {
    // 設定が読めない場合は既定のシナリオフォルダを探す。
    return null;
  });
  const folder = await childDirectory(path, typeof project?.paths?.scenario === "string" ? project.paths.scenario : "scenario");
  const docs = await childDirectory(path, "docs");
  const notes = await childDirectory(path, "notes");
  const roots = [{ dir: folder, count: 7 }, { dir: docs, count: 4 }, { dir: notes, count: 3 }];
  for (const { dir, count } of roots) {
    if (!dir) continue;
    const paths = [dir];
    const limit = result.length + count;
    for (let visited = 0; paths.length > 0 && visited < 20 && result.length < limit; visited++) {
      const here = paths.shift()!;
      const entries = (await readdir(here, { withFileTypes: true })).filter((entry) => !entry.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name, "en"));
      for (const entry of entries) {
        const file = join(here, entry.name);
        if (entry.isDirectory() && paths.length < 20 && !["node_modules", "dist"].includes(entry.name)) paths.push(file);
        else if (result.length < limit && entry.isFile() && /\.(?:lim|md|txt)$/i.test(entry.name)) {
          const value = await readOptional(file, MAX_TEXT_BYTES);
          if (value) result.push(`[${relative(path, file).split(sep).join("/")}]\n${value.slice(0, 900)}`);
        }
      }
    }
  }
  return result.join("\n\n").slice(0, PLAYTEST_KNOWLEDGE_MAX);
}
