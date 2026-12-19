#!/usr/bin/env node
/**
 * エンジンのバージョン番号（ルート package.json の version を単一の基準とする）をリポジトリ内の全関連ファイルへ同期するスクリプト。
 * バージョニング方針の詳細は docs/versioning.md を参照。
 *
 *   pnpm run engine-version                        現在のバージョンを表示
 *   pnpm run engine-version check               全ファイルのバージョン整合性を検証（不一致があれば一覧表示して終了コード 1）
 *   pnpm run engine-version set 0.2.0           バージョンを更新（関連ファイルを書き換え、CHANGELOG.md の「未公開」を新バージョン見出しに変換）
 *   pnpm run engine-version set 0.2.0 --date 2026-12-01
 *   pnpm run engine-version set 0.1.9 --force   現在より低いバージョンへのダウングレードを強制許可（通常はエラーで防止）
 *   pnpm run engine-version tag                 バージョン更新コミット（HEAD）に v<version> の注釈付きタグを作成（push は行わない）
 *   pnpm run engine-version tag d3ca5961        指定した過去のバージョン更新コミットに対して後からタグを作成
 *   pnpm run engine-version tag --dry-run       作成予定のタグ名と対象コミットのみ表示
 *
 * CHANGELOG 見出しの日付は --date 省略時にローカルタイムゾーンの日付（UTC ではない）を使う。「未公開」セクションが空の場合は警告を出す（更新自体は続行）。
 *
 * 同期対象:
 * - packages/* の package.json の version および @liminalia/* への依存指定（dependencies / devDependencies / optionalDependencies / peerDependencies）
 * - 内部依存の workspace:* は版を上げても変わらないため、ロックファイルの書き換えは不要。
 * - プロジェクト用 CI テンプレート（templates/ci/*.yml、英語版含む）の LIMINALIA_ENGINE_VERSION（プロジェクト CI が npm から導入する @liminalia/cli のバージョン）
 *
 * 参照元: `lim --version` とビルドメタデータ（packages/cli/package.json）、デスクトップ版 Studio のバージョン表示
 * （packages/studio-desktop/package.json）、VS Code 拡張（packages/vscode/package.json）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** セマンティックバージョンの正規表現（例: 1.2.3、1.2.3-beta.1）。 */
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** CHANGELOG.md 内の未リリース変更セクションの見出し。 */
export const UNRELEASED = "## 未公開";
/** プロジェクト用 CI テンプレート内でエンジンバージョンを指定する行（env の LIMINALIA_ENGINE_VERSION）。 */
const ENGINE_VERSION_LINE = /^(\s*LIMINALIA_ENGINE_VERSION:\s*)(?:"([^"]*)"|'([^']*)'|(\S*))(.*)$/gm;

/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
/** @param {string} file @param {unknown} value */
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/**
 * packages/* 配下の各 package.json の相対パス一覧を返す。
 * @param {string} root
 * @returns {string[]}
 */
function packageFiles(root) {
  const dir = join(root, "packages");
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "package.json")))
    .map((e) => `packages/${e.name}/package.json`)
    .sort();
}

/**
 * プロジェクト用 CI テンプレート（templates/ci/*.yml）の相対パス一覧をファイル名順で返す。
 * @param {string} root
 * @returns {string[]}
 */
function ciTemplates(root) {
  const dir = join(root, "templates", "ci");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".yml"))
    .map((e) => relative(root, join(e.parentPath, e.name)).split("\\").join("/"))
    .sort();
}

/**
 * エンジンバージョン番号を埋め込んでいる外部参照ファイルと抽出用正規表現のペア一覧を返す。
 * @param {string} root
 * @returns {[string, RegExp][]}
 */
function engineRefFiles(root) {
  /** @type {[string, RegExp][]} */
  const out = ciTemplates(root).map((f) => [f, ENGINE_VERSION_LINE]);
  return out;
}

/**
 * 現在のエンジンバージョン（ルート package.json の version）を返す。
 * @param {string} [root]
 * @returns {string}
 */
export function engineVersion(root = ROOT) {
  return readJson(join(root, "package.json")).version;
}

/**
 * 単一の package.json内で期待バージョンと不一致の箇所を列挙する。
 * @param {Record<string, any>} pkg
 * @param {string} version
 * @param {string} where
 * @returns {string[]}
 */
function driftOf(pkg, version, where) {
  const out = [];
  if (pkg.version !== version) out.push(`${where}: version が ${pkg.version ?? "（無い）"}`);
  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      if (name.startsWith("@liminalia/") && spec !== "workspace:*") out.push(`${where}: ${field} の ${name} が ${spec}`);
    }
  }
  return out;
}

/**
 * リポジトリ内でエンジンバージョンが不整合を起こしている箇所の一覧を返す（整合していれば空配列）。
 * @param {string} [root]
 * @returns {string[]}
 */
export function versionDrift(root = ROOT) {
  const pkg = readJson(join(root, "package.json"));
  const version = pkg.version;
  const out = driftOf(pkg, version, "package.json");
  if (!VERSION.test(version ?? "")) out.push(`package.json: version が版の形（1.2.3）ではない: ${version}`);
  for (const file of packageFiles(root)) out.push(...driftOf(readJson(join(root, file)), version, file));
  for (const [file, re] of engineRefFiles(root)) {
    const matches = [...readFileSync(join(root, file), "utf8").matchAll(re)];
    if (matches.length === 0) out.push(`${file}: 使うエンジンの版（LIMINALIA_ENGINE_VERSION）がありません`);
    for (const m of matches) {
      const ver = m[2] ?? m[3] ?? m[4] ?? "";
      if (ver !== version) out.push(`${file}: LIMINALIA_ENGINE_VERSION が ${ver || "（空）"}`);
    }
  }
  return out;
}

/**
 * 単一の package.json の version を更新し、内部依存を workspace:* にそろえる。
 * @param {Record<string, any>} pkg
 * @param {string} version
 */
function stamp(pkg, version) {
  pkg.version = version;
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of Object.keys(pkg[field] ?? {})) if (name.startsWith("@liminalia/")) pkg[field][name] = "workspace:*";
  }
}

/**
 * ローカルタイムゾーン基準の日付文字列（YYYY-MM-DD）を返す（toISOString は UTC のため JST 0〜9 時で前日になるのを防ぐ）。
 * @param {Date} [d]
 * @returns {string}
 */
export function localDate(d = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 2 つのバージョンを比較する（a > b なら正、a < b なら負、同一なら 0）。同一コアバージョンではプレリリース（1.0.0-beta.1）を正式版より古いとみなす。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const split = (/** @type {string} */ v) => {
    const [core, pre] = v.split(/-(.*)/s);
    return { core: (core ?? "").split(".").map(Number), pre: pre ? pre.split(".") : null };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) if ((x.core[i] ?? 0) !== (y.core[i] ?? 0)) return (x.core[i] ?? 0) - (y.core[i] ?? 0);
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const numeric = /^\d+$/.test(p) && /^\d+$/.test(q);
    return numeric ? Number(p) - Number(q) : p < q ? -1 : 1;
  }
  return 0;
}

/**
 * CHANGELOG.md の「未公開」セクションが空かどうか判定する（次のバージョン見出しまでに非空行が無いか、「未公開」見出し自体が無い場合に true）。
 * @param {string} text
 * @returns {boolean}
 */
export function unreleasedIsEmpty(text) {
  const lines = text.split("\n");
  const at = lines.indexOf(UNRELEASED);
  if (at < 0) return true;
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith("## ")) break;
    if (line.trim() !== "") return false;
  }
  return true;
}

/**
 * CHANGELOG.md の「未公開」セクションを指定バージョンのリリース見出しに変換し、先頭に新しい空の「未公開」セクションを追加する。
 * @param {string} text
 * @param {string} version
 * @param {string} date YYYY-MM-DD
 * @returns {string}
 */
export function releaseChangelog(text, version, date) {
  const heading = `## ${version}（${date}）`;
  const lines = text.split("\n");
  // 指定バージョンの見出しが既に存在する場合は（同一バージョンで再実行されたときなど）そのまま返す
  if (lines.some((l) => l === `## ${version}` || l.startsWith(`## ${version}（`))) return text;
  const at = lines.indexOf(UNRELEASED);
  if (at >= 0) {
    lines.splice(at, 1, UNRELEASED, "", heading);
    return lines.join("\n");
  }
  // 「未公開」見出しが存在しない場合は、最初のバージョン見出しの直前（見出し自体が無ければ末尾）に挿入する
  const first = lines.findIndex((l) => l.startsWith("## "));
  const insert = [UNRELEASED, "", heading, ""];
  if (first < 0) return `${text.replace(/\n*$/, "\n\n")}${insert.join("\n")}`;
  lines.splice(first, 0, ...insert);
  return lines.join("\n");
}

/**
 * エンジンバージョンを一括更新し（ルートと packages/* の package.json、CI テンプレート、CHANGELOG.md）、変更したファイルの相対パス一覧を返す。
 * 現在より低いバージョンへの変更は force 未指定時にエラーとする（同一バージョンでの再同期は許可）。date 省略時はローカル日付を使う。
 * @param {string} version
 * @param {{ root?: string, date?: string, force?: boolean }} [o]
 * @returns {string[]}
 */
export function setEngineVersion(version, o = {}) {
  const root = o.root ?? ROOT;
  if (!VERSION.test(version)) throw new Error(`版は 1.2.3（か 1.2.3-beta.1）の形で書きます: ${version}`);
  const current = engineVersion(root);
  if (!o.force && VERSION.test(current ?? "") && compareVersions(version, current) < 0) throw new Error(`${version} は今の版 ${current} より小さい版です（下げるなら --force を付けます）`);
  const changed = [];
  const rootPkg = readJson(join(root, "package.json"));
  stamp(rootPkg, version);
  writeJson(join(root, "package.json"), rootPkg);
  changed.push("package.json");
  for (const file of packageFiles(root)) {
    const pkg = readJson(join(root, file));
    stamp(pkg, version);
    writeJson(join(root, file), pkg);
    changed.push(file);
  }
  // プロジェクト用 CI テンプレートが参照する @liminalia/cli のバージョンを更新する
  for (const [file, re] of engineRefFiles(root)) {
    const text = readFileSync(join(root, file), "utf8");
    const next = text.replace(re, (_m, head, _dq, _sq, _bare, tail) => `${head}"${version}"${tail}`);
    if (next === text) continue;
    writeFileSync(join(root, file), next);
    changed.push(file);
  }
  const changelog = join(root, "CHANGELOG.md");
  if (existsSync(changelog)) {
    const date = o.date ?? localDate();
    writeFileSync(changelog, releaseChangelog(readFileSync(changelog, "utf8"), version, date));
    changed.push("CHANGELOG.md");
  }
  return changed;
}

/**
 * バージョン更新コミット（commit 省略時は HEAD）に注釈付き Git タグ（v1.2.3）を作成する（push は行わない）。
 * 対象コミットの package.json の version が不正、CHANGELOG.md に対象バージョンの見出しが無い、または「未公開」に未リリース項目が残っている場合や、
 * 同名タグが既に存在する場合はエラーにする。HEAD 対象時は未コミット変更が無いことと versionDrift が空であることも検証する。
 * dryRun 指定時はタグを作成せず、タグ名・コミットハッシュ・バージョンのみを返す。
 * @param {{ root?: string, commit?: string, dryRun?: boolean }} [o]
 * @returns {{ tag: string, commit: string, version: string }}
 */
export function tagEngineVersion(o = {}) {
  const root = o.root ?? ROOT;
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  let commit;
  try {
    commit = git("rev-parse", "--verify", "--quiet", `${o.commit ?? "HEAD"}^{commit}`);
  } catch {
    throw new Error(`コミット ${o.commit ?? "HEAD"} が見つかりません`);
  }
  // HEAD にタグを打つ場合は、未コミットの変更が残っていないことを先に確認する
  if (o.commit === undefined && git("status", "--porcelain") !== "") throw new Error("コミットしていない変更があります（版を上げたらコミットしてから付けます）");
  /** 対象コミット時点の指定ファイルの内容を取得する（存在しなければ null）。 */
  const at = (/** @type {string} */ path) => {
    try {
      return git("show", `${commit}:${path}`);
    } catch {
      // 対象コミットに該当ファイルが存在しない場合は null を返す
      return null;
    }
  };
  const pkg = at("package.json");
  if (pkg === null) throw new Error(`${commit.slice(0, 8)} に package.json がありません`);
  const version = JSON.parse(pkg).version;
  if (!VERSION.test(version ?? "")) throw new Error(`${commit.slice(0, 8)} の package.json の version が版の形（1.2.3）ではありません: ${version}`);
  const tag = `v${version}`;
  let existing = "";
  try {
    existing = git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`);
  } catch {
    // 同名タグが未作成の場合は正常系として続行する
  }
  if (existing) throw new Error(`タグ ${tag} はもうあります（${existing.slice(0, 8)}）`);
  const changelog = at("CHANGELOG.md");
  if (changelog !== null) {
    const lines = changelog.split("\n");
    if (!lines.some((l) => l === `## ${version}` || l.startsWith(`## ${version}（`))) throw new Error(`CHANGELOG.md に ${version} の見出しがありません（pnpm run engine-version set ${version} で付けます）`);
    if (!unreleasedIsEmpty(changelog)) throw new Error(`CHANGELOG.md の「未公開」に変更があります（${version} のあとの変更です。版を上げてコミットしてから付けるか、版を上げたコミットを指定します）`);
  }
  if (o.commit === undefined) {
    const drift = versionDrift(root);
    if (drift.length > 0) throw new Error(`版がそろっていません（pnpm run engine-version check）: ${drift[0]}`);
  }
  if (!o.dryRun) git("tag", "-a", tag, "-m", `Liminalia ${version}`, commit);
  return { tag, commit, version };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, ...rest] = process.argv.slice(2);
  if (!command) {
    console.log(engineVersion());
  } else if (command === "check") {
    const drift = versionDrift();
    if (drift.length > 0) {
      console.error(`エンジンの版（package.json の ${engineVersion()}）にそろっていない所があります（pnpm run engine-version set ${engineVersion()} でそろえます）:`);
      for (const d of drift) console.error(`- ${d}`);
      process.exit(1);
    }
    console.log(`${engineVersion()}（すべてそろっています）`);
  } else if (command === "set" && rest[0]) {
    const force = rest.includes("--force");
    const dateAt = rest.indexOf("--date");
    const date = dateAt >= 0 ? rest[dateAt + 1] : undefined;
    if (dateAt >= 0 && !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
      console.error("--date は 2026-12-01 の形で書きます");
      process.exit(2);
    }
    try {
      const changelog = join(ROOT, "CHANGELOG.md");
      const empty = existsSync(changelog) && unreleasedIsEmpty(readFileSync(changelog, "utf8"));
      const changed = setEngineVersion(rest[0], { ...(date ? { date } : {}), force });
      console.log(`エンジンの版を ${rest[0]} にしました:`);
      for (const f of changed) console.log(`- ${f}`);
      if (empty) console.log(`注意: CHANGELOG.md の「未公開」に何も書いていなかったので、${rest[0]} の見出しの下は空です`);
      console.log(`CHANGELOG.md のその版の見出しの下に変更を書き、コミットしてから pnpm run engine-version tag で v${rest[0]} のタグを付けます（docs/versioning.md）`);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    }
  } else if (command === "tag") {
    const dryRun = rest.includes("--dry-run");
    const commit = rest.find((a) => !a.startsWith("--"));
    try {
      const t = tagEngineVersion({ ...(commit ? { commit } : {}), dryRun });
      const short = t.commit.slice(0, 8);
      if (dryRun) console.log(`付けるタグ: ${t.tag}（${short}）。--dry-run を外すと付けます`);
      else {
        console.log(`タグ ${t.tag} を ${short} に付けました（まだ送っていません）`);
      }
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    }
  } else {
    console.error("使い方: pnpm run engine-version [check | set <版> [--date YYYY-MM-DD] [--force] | tag [コミット] [--dry-run]]");
    process.exit(2);
  }
}
