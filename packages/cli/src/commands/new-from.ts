import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILE } from "@liminalia/project";
import { projectCode, projectCodeLine } from "@liminalia/project/trust";
import { updateModule } from "../update.ts";
import { runNew, type NewOptions } from "./new.ts";

/**
 * lim new <フォルダ> --from <URL> — 外部で配布されているプロジェクトテンプレートを Git リポジトリまたは zip URL から取得して新規作成する（取得後は --template と同じ手順で初期化）。
 *
 * - URL 形式: `github:owner/repo[#tag|branch]`、`https://...`（`.zip` 末尾なら zip、それ以外は Git リポジトリとして扱い `#tag|branch` 指定可）、`file://...`（ローカル Git リポジトリ）。
 *   通信経路での改ざんを防ぐため、平文の `http://` はループバックアドレス（localhost / 127.0.0.1 / [::1]）のみ許可する。
 * - Git 取得はシャロークローン（--depth 1）で行い、サブモジュール取得と Git フック実行を無効化する。zip 展開時はエントリパスを検証しパストラバーサルを遮断する。
 * - テンプレートのルートは展開先の直下または 1 階層下にある liminalia.json を含むディレクトリとする（GitHub のアーカイブ zip 等でトップディレクトリが 1 層挟まる構造に対応）。
 * - 作成したプロジェクトにプラグインや署名コマンドなどプロジェクトを開いた際に実行され得るコードが含まれる場合は、開く前に内容を確認できるよう一覧を表示する。
 *   lim new 自体は取得したテンプレート内のコードを一切実行しない（liminalia.json を JSON として読み取りファイルをコピーするのみ）。
 */

export type TemplateSource = { kind: "git"; url: string; ref?: string } | { kind: "zip"; url: string };

/** 平文の http:// を許可するローカルループバックホスト名一覧。 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** --from に指定されたテンプレート取得元 URL を解析する（非対応の形式は例外を投げる）。 */
export function parseTemplateSource(text: string): TemplateSource {
  const gh = /^github:([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:#(.+))?$/.exec(text);
  if (gh) return { kind: "git", url: `https://github.com/${gh[1]}/${gh[2]}.git`, ...(gh[3] ? { ref: gh[3] } : {}) };
  if (text.startsWith("github:")) throw new Error(`github: は github:人/リポジトリ の形で書きます: ${text}`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`ひな形の URL として読めません: ${text}（github:人/リポジトリ、https の Git か zip の URL を書きます）`);
  }
  if (url.protocol === "file:") return { kind: "git", url: text };
  if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) throw new Error(`ひな形は https の URL から取ります（http は手元の名前だけ）: ${text}`);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`ひな形の URL は https か github: で書きます: ${text}`);
  const ref = url.hash ? decodeURIComponent(url.hash.slice(1)) : undefined;
  url.hash = "";
  const bare = url.toString();
  if (/\.zip$/i.test(url.pathname)) return { kind: "zip", url: bare };
  return { kind: "git", url: bare, ...(ref ? { ref } : {}) };
}

/** 取得・展開したディレクトリからテンプレートのルート（直下または 1 階層下の liminalia.json があるディレクトリ）を特定する。 */
function templateRoot(dir: string, shown: string): string {
  if (existsSync(join(dir, CONFIG_FILE))) return dir;
  const inner = readdirSync(dir)
    .filter((n) => !n.startsWith(".") && n !== "__MACOSX" && statSync(join(dir, n)).isDirectory())
    .filter((n) => existsSync(join(dir, n, CONFIG_FILE)));
  if (inner.length === 1) return join(dir, inner[0]!);
  if (inner.length > 1) throw new Error(`${shown} の中に作品が ${inner.length} つあります（${inner.join("、")}）。一つの作品のリポジトリか zip を指定します`);
  throw new Error(`${shown} の中に ${CONFIG_FILE} がありません（ひな形には作品のリポジトリか zip を指定します）`);
}

/** Git リポジトリをシャロークローンする（フックとサブモジュールを無効化し、認証プロンプトも抑止する）。 */
function cloneGit(source: Extract<TemplateSource, { kind: "git" }>, into: string): void {
  const noHooks = process.platform === "win32" ? join(tmpdir(), "liminalia-no-hooks") : "/dev/null";
  const args = ["-c", `core.hooksPath=${noHooks}`, "-c", "core.fsmonitor=false", "clone", "--quiet", "--depth", "1", "--no-recurse-submodules", ...(source.ref ? ["--branch", source.ref] : []), source.url, into];
  const r = spawnSync("git", args, { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (r.error) throw new Error(`git を動かせません（Git を入れます）: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ひな形を取れませんでした（git clone ${source.url}）\n${(r.stderr || r.stdout || "").trim()}`);
}

/** zip アーカイブをダウンロードして展開する。 */
async function fetchZip(url: string, into: string, work: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (e) {
    throw new Error(`ひな形を取れませんでした（${url}）: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) throw new Error(`ひな形を取れませんでした（${url}）: HTTP ${res.status}`);
  const zip = join(work, "template.zip");
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  try {
    updateModule.extractZip(zip, into);
  } catch (e) {
    throw new Error(`ひな形の zip を広げられませんでした（${url}）: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 外部 URL のテンプレートから新規プロジェクトを作成する（実行コードが含まれる場合は確認案内も表示する）。 */
export async function runNewFrom(dir: string, from: string, o: Omit<NewOptions, "template"> = {}, output: "ja" | "en" = "ja"): Promise<void> {
  const en = output === "en";
  const source = parseTemplateSource(from);
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} はもうあり、空ではありません`);
  const work = mkdtempSync(join(tmpdir(), "liminalia-template-"));
  try {
    const fetched = join(work, "fetched");
    if (source.kind === "git") cloneGit(source, fetched);
    else await fetchZip(source.url, fetched, work);
    const src = templateRoot(fetched, from);
    runNew(dir, { ...o, template: src });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  // 取得したテンプレート内にプラグイン等の実行可能コードが含まれていればファイル一覧を通知する
  const code = projectCode(dir);
  if (code.length === 0) return;
  console.log("");
  console.log(en ? "This template has code that runs when the project is opened:" : "このひな形には、作品を開くと動くコードがあります:");
  for (const c of code) console.log(`  ${projectCodeLine(c, en ? "en" : "ja")}`);
  console.log(
    en
      ? "This code runs when you open the project, so check its contents first if you don't know who made it."
      : "作品を開くとこのコードが動きます。作った人が分からないときは、開く前に中身を確かめてください",
  );
}
