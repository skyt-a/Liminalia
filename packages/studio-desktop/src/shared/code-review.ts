import { screenScriptFile } from "@liminalia/lang";
import { STANDARD_SCREENS } from "@liminalia/screens/rules";
import { build, type Loader } from "esbuild";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * デスクトップ版の起動・書き出し境界で照合する版。実行せずに、設定とローカルのコードを読む。
 * バンドルの証明やサンドボックスではない。任意の動的読込、外部ツール本体、間接の npm 依存、
 * すでに起動したプログラムや HMR はこの照合の対象外。プラグインは信頼できる場合だけ許可する。
 */
export interface CodeReview {
  digest: string;
  plugins: number;
  files: number;
  custom: boolean;
}

interface CodeSettings {
  plugins?: string[];
  import?: { tyrano?: { profile?: string } };
  build?: { windows?: { sign?: { command?: unknown }; wrap?: unknown }; store?: { desktop?: { module?: string } } };
  ui?: { templates?: unknown };
}

export const CODE_VERSION_ENV = "LIMINALIA_DESKTOP_CODE_VERSION";
export const STUDIO_VERSION_ENV = "LIMINALIA_DESKTOP_STUDIO_VERSION";
export const versionedJob = (job: string | undefined) => job === "serve" || job === "build" || job === "video" || job === "patch";
export const validDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

const SCRIPT = /\.(?:[cm]?[jt]sx?|node|wasm|vue|svelte|mdx)$/i;
const STYLE = /\.(?:css|scss|sass|less)$/i;
const PYTHON = /^python(?:\d+(?:\.\d+)*)?$/;
const CONFIG = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:js|ts)config(?:\.[^.]+)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i;
const EXCLUDED = new Set([".git", ".liminalia", "node_modules"]);
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
const MAX_FILES = 4096;
const outside = (rel: string) => isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

function check(value: unknown): asserts value {
  if (!value) throw new Error("プロジェクトのプログラムを確認できません");
}

/** 画像・台本・保存履歴は実行許可と無関係。プラグインの外の共通コードと画面スクリプトも拾う。 */
export async function reviewCode(folder: string, _studioVersion: string, options: { codeFreeOnly?: boolean } = {}): Promise<CodeReview | null> {
  try {
    const root = await realpath(folder);
    const sum = createHash("sha256");
    const add = (...row: unknown[]) => { sum.update(JSON.stringify(row)).update("\n"); };
    const visited = new Map<string, string>();
    const sources = new Map<string, Buffer>();
    const candidates = new Set<string>();
    const jsonFiles = new Set<string>();
    const entryPoints = new Set<string>();
    const directories = new Set<string>();
    let entries = 0;
    let bytes = 0;
    let custom = false;
    const identity = async (dir: string) => {
      const state = await lstat(dir, { bigint: true });
      check(state.isDirectory());
      add("directory", dir, String(state.dev), String(state.ino), String(state.birthtimeNs));
    };
    const read = async (path: string) => {
      const before = await lstat(path, { bigint: true });
      check(before.isFile() && before.size <= BigInt(MAX_BYTES - bytes));
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const file = await handle.stat({ bigint: true });
        check(file.isFile() && file.dev === before.dev && file.ino === before.ino && file.size === before.size);
        const data = await handle.readFile();
        const after = await handle.stat({ bigint: true });
        check(BigInt(data.length) === file.size && after.ctimeNs === file.ctimeNs && after.mtimeNs === file.mtimeNs);
        bytes += data.length;
        check(bytes <= MAX_BYTES);
        return data;
      } finally {
        await handle.close();
      }
    };
    const include = async (path: string) => {
      if (visited.has(path)) return;
      const data = await read(path);
      check(visited.size < MAX_FILES);
      visited.set(path, createHash("sha256").update(data).digest("hex"));
      if (SCRIPT.test(path)) sources.set(path, data);
    };
    const aliases = new Map<string, string>();
    const tree = async (dir: string, plugin: boolean, depth = 0): Promise<void> => {
      check(depth < 48);
      const key = `${plugin}:${dir}`;
      if (directories.has(key)) return;
      directories.add(key);
      const contents = await readdir(dir, { withFileTypes: true });
      entries += contents.length;
      check(entries <= MAX_ENTRIES);
      for (const item of contents) {
        if (EXCLUDED.has(item.name) || (!plugin && depth === 0 && item.name === "dist")) continue;
        const path = join(dir, item.name);
        if (item.isDirectory()) {
          await tree(path, plugin, depth + 1);
          continue;
        }
        // 作品内の別名はリンクをたどらず、走査済みのディレクトリと後で照合する。
        if (!plugin && item.isSymbolicLink()) {
          check(!SCRIPT.test(item.name) && !CONFIG.test(item.name));
          const target = await readlink(path);
          add("link", path, target);
          // Python 仮想環境のインタープリタは外部ツール。リンクの変更だけを記録する。
          if (process.platform !== "win32" && dir.endsWith("/.venv/bin") && PYTHON.test(item.name)) {
            const executable = await realpath(path);
            check(PYTHON.test(basename(executable)) && (await lstat(executable)).isFile());
            add("interpreter", path, executable);
            continue;
          }
          aliases.set(path, resolve(dir, target));
          continue;
        }
        check(item.isFile());
        if (path === join(root, "liminalia.json")) continue;
        // .env や認証情報、証明書など無関係なファイルの本文は読まない。
        if (/\.json$/i.test(item.name)) jsonFiles.add(path);
        if (SCRIPT.test(item.name) || CONFIG.test(item.name) || STYLE.test(item.name)) candidates.add(path);
      }
    };

    // 照合方式を変えたときだけ更新する。Studio 自体の更新は許可を失効させない。
    add("desktop-code/v2");
    await identity(root);
    const config = JSON.parse((await read(join(root, "liminalia.json"))).toString("utf8").replace(/^\uFEFF/, "")) as CodeSettings;
    check(config && typeof config === "object" && !Array.isArray(config));
    const specs = config.plugins ?? [];
    const profile = config.import?.tyrano?.profile;
    const windows = config.build?.windows;
    const store = config.build?.store?.desktop;
    check(Array.isArray(specs) && specs.every((p) => typeof p === "string" && p !== ""));
    check(profile === undefined || typeof profile === "string");
    check(store?.module === undefined || typeof store.module === "string");
    // コマンド引数を連結せず、引数の区切り・順序と設定上のプラグイン順を保持する。
    add("settings", specs, profile, windows?.sign?.command, windows?.wrap, store?.module);
    const plugins = [...new Set([...specs, ...(profile ? [profile] : [])])];
    custom = plugins.length > 0 || !!windows?.sign?.command || !!windows?.wrap || !!store?.module;
    // プレイヤーと同じ規則で、既定の画面と登録済みの別置きの画面を確認する。
    for (const screen of Object.keys(STANDARD_SCREENS)) {
      const path = resolve(root, screenScriptFile(config.ui?.templates, screen));
      check(!outside(relative(root, path)));
      try {
        const file = await realpath(path);
        check(!outside(relative(root, file)) && SCRIPT.test(file));
        entryPoints.add(file);
        add("screen", screen, path, file);
        custom = true;
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    if (!custom) return { digest: sum.digest("hex"), plugins: 0, files: 0, custom };
    // 初回の自動判定では、未知のプラグインの依存解決も行わない。
    if (options.codeFreeOnly) return null;
    const requireFromProject = createRequire(join(root, "package.json"));
    for (const spec of plugins) {
      const byPath = spec.startsWith(".") || isAbsolute(spec);
      const configured = byPath ? resolve(root, spec) : dirname(requireFromProject.resolve(`${spec}/package.json`));
      let dir: string;
      try {
        dir = await realpath(configured);
      } catch (error) {
        // project.pluginDirs 同様、任意の外部プラグインが未配置なら「不在」の版だけを記録する。
        if (!byPath || !outside(relative(root, configured)) || !missing(error)) throw error;
        add("absent", spec);
        continue;
      }
      add("plugin", spec, dir);
      await identity(dir);
      const manifest = join(dir, "package.json");
      const data = await read(manifest);
      const pkg = JSON.parse(data.toString("utf8")) as { exports?: Record<string, string | { import?: string; default?: string }> };
      visited.set(manifest, createHash("sha256").update(data).digest("hex"));
      for (const name of ["commands", "web", "import", "studio", "studio-server"]) {
        const target = pkg.exports?.[`./${name}`];
        const entry = typeof target === "string" ? target : target?.import ?? target?.default;
        if (!entry) continue;
        const file = await realpath(resolve(dir, entry));
        check(SCRIPT.test(file) && (!outside(relative(dir, file)) || !outside(relative(root, file))));
        add("entry", spec, name, file);
        entryPoints.add(file);
      }
      if (dir !== root) await tree(dir, true);
    }
    if (store?.module) {
      const file = await realpath(resolve(root, store.module));
      const dir = dirname(file);
      check(SCRIPT.test(file) && !outside(relative(root, file)));
      await identity(dir);
      entryPoints.add(file);
      if (dir !== root) await tree(dir, true);
    }
    // 作品自体がビルド済みのプラグインなら、通常は除く dist にも依存先がある。
    const dist = join(root, "dist");
    if ([...entryPoints].some((file) => !outside(relative(dist, file)))) {
      check((await lstat(dist)).isDirectory());
      await tree(dist, true);
    }
    await tree(root, false);
    for (const [path, target] of aliases) {
      check(directories.has(`false:${target}`) && await realpath(path) === target);
    }
    // 依存解決に関係する設定は、入口と実際に読んだファイルの親だけを対象にする。
    const parents = new Set<string>([root]);
    const track = async (path: string) => {
      await include(path);
      for (let dir = dirname(path); !parents.has(dir); dir = dirname(dir)) {
        parents.add(dir);
        if (dir === root || dir === dirname(dir)) break;
      }
    };
    for (const file of entryPoints) await track(file);
    // コマンドラインや動的な読み込みは静的に絞り込めない。従来の範囲で照合する。
    let broad = !!windows?.sign?.command || !!windows?.wrap;
    if (entryPoints.size) {
      try {
        const result = await build({
          absWorkingDir: root, entryPoints: [...entryPoints], bundle: true, write: false,
          outdir: ".liminalia/review", platform: "node", packages: "external",
          logLevel: "silent", treeShaking: false, format: "esm",
          plugins: [{
            name: "review",
            setup(ctx) {
              ctx.onLoad({ filter: /.*/ }, async ({ path }) => {
                // 作品のコードは実行しない。照合したバイト列をそのまま解析する。
                check(candidates.has(path) || entryPoints.has(path) || jsonFiles.has(path));
                await track(path);
                const contents = sources.get(path);
                if (!contents) return { contents: "", loader: "empty" };
                if (/\b(?:import|require)\s*\(\s*(?![\s'"])|\bimport\.meta\.glob\b/.test(contents.toString("utf8"))) broad = true;
                const loader = extname(path).slice(1).replace(/^[cm]([jt]s)$/, "$1") as Loader;
                return { contents, loader, resolveDir: dirname(path) };
              });
            },
          }],
        });
        if (result.warnings.some((warning) => warning.id.includes("dynamic") || warning.id.includes("require"))) broad = true;
      } catch {
        // 未対応の構文や未解決の import があれば、読めた部分だけで許可しない。
        broad = true;
      }
    }
    for (const file of candidates) {
      if (broad || (parents.has(dirname(file)) && CONFIG.test(basename(file)))) await include(file);
    }
    for (const file of [...visited.keys()].sort()) add("file", file, visited.get(file));
    return { digest: sum.digest("hex"), plugins: plugins.length, files: visited.size, custom };
  } catch {
    // 内容を証明できない場合の版はない。前回の版やパスにはフォールバックしない。
    return null;
  }
}

export async function matchesReview(root: string, studioVersion: string, expected: unknown): Promise<boolean> {
  return validDigest(expected) && (await reviewCode(root, studioVersion))?.digest === expected;
}

/** 明示的な制限を解除しない。起動は制限付きに戻せるが、書き出し・パッチ・録画は止める。 */
export async function reviewJob(job: string, root: string, studioVersion: string, expected: unknown, restricted: boolean): Promise<"allow" | "restrict" | "stop"> {
  if (!restricted && studioVersion && await matchesReview(root, studioVersion, expected)) return "allow";
  return job === "serve" ? "restrict" : "stop";
}
