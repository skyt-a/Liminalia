/**
 * sitemap.xml の lastmod（scripts/sitemap.mjs が使う）。
 * - /docs/<id>/ → site/src/data/specs/<group>.ts（TypeScript 構造化章データ）
 * - /howto/、/guide/、/tutorial/ の各ページ → site/src/content/<種類>/<名前>.md（英語版は site/src/content/en/<種類>/）
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Git 更新履歴を取得する対象ディレクトリ（リポジトリルートからの相対パス）。 */
export const SOURCE_DIRS = ["site/src/data/specs", "site/src/content"];
const COLLECTIONS = ["howto", "guide", "tutorial"];

/** 各章 ID から対応する specs データファイルへの対応表。 */
export const SPEC_FILES = {
  script: "site/src/data/specs/language.ts",
  project: "site/src/data/specs/language.ts",
  check: "site/src/data/specs/language.ts",
  player: "site/src/data/specs/runtime.ts",
  screens: "site/src/data/specs/runtime.ts",
  start: "site/src/data/specs/tools.ts",
  studio: "site/src/data/specs/tools.ts",
  vscode: "site/src/data/specs/tools.ts",
  ai: "site/src/data/specs/ai.ts",
  "ai-workflows": "site/src/data/specs/ai.ts",
  mcp: "site/src/data/specs/ai.ts",
  plugins: "site/src/data/specs/extend.ts",
  models: "site/src/data/specs/extend.ts",
  import: "site/src/data/specs/extend.ts",
  distribution: "site/src/data/specs/release.ts",
  versioning: "site/src/data/specs/release.ts",
};

export function sourceFor(path, exists, list = () => []) {
  const segs = path.split("/").filter(Boolean);
  const en = segs[0] === "en";
  const rest = en ? segs.slice(1) : segs;
  const [kind, ...names] = rest;
  if (kind === "docs" && names.length === 1) {
    const file = SPEC_FILES[names[0]];
    return file && exists(file) ? file : undefined;
  }
  if (COLLECTIONS.includes(kind) && names.length === 1) {
    const dir = `site/src/content/${en ? "en/" : ""}${kind}`;
    if (exists(`${dir}/${names[0]}.md`)) return `${dir}/${names[0]}.md`;
    const numbered = list(dir).find((f) => /^\d+-/.test(f) && f.replace(/^\d+-/, "") === `${names[0]}.md`);
    return numbered ? `${dir}/${numbered}` : undefined;
  }
  return undefined;
}

export function parseGitLog(text) {
  const dates = new Map();
  for (const chunk of text.split("\0")) {
    const lines = chunk.split("\n").map((l) => l.trim());
    const date = lines[0];
    if (!date) continue;
    for (const file of lines.slice(1)) if (file && !dates.has(file)) dates.set(file, date);
  }
  return dates;
}

export function lastmodFor(path, { dates, dirty, exists, list }) {
  const file = sourceFor(path, exists, list);
  if (!file || dirty.has(file)) return undefined;
  return dates.get(file);
}

export function readGit(repo) {
  const git = (...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  try {
    if (git("rev-parse", "--is-shallow-repository").trim() !== "false") return null;
    // 履歴を持たない初回インポートコミット（--min-parents=1 で除外）の日時は個別ページの最終更新日として扱わない
    const dates = parseGitLog(git("log", "--min-parents=1", "--no-renames", "--format=%x00%aI", "--name-only", "--", ...SOURCE_DIRS));
    const dirty = new Set(
      git("status", "--porcelain", "--untracked-files=all", "--", ...SOURCE_DIRS)
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(3).replace(/^.* -> /, "").replace(/^"|"$/g, "")),
    );
    const list = (dir) => {
      try {
        return readdirSync(join(repo, dir));
      } catch {
        return [];
      }
    };
    return { dates, dirty, exists: (rel) => existsSync(join(repo, rel)), list };
  } catch {
    return null;
  }
}
