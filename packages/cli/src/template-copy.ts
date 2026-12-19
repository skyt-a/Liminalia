import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative, sep } from "node:path";

/**
 * 配布用テンプレート（lim new --template）から新規プロジェクトを作成する際のコピー除外ルール。
 * テンプレート作者固有の識別子や送信先設定（liminalia.json）、.gitignore 対象、ビルド出力先（paths.out）、署名用のキーストア・証明書ファイルを除外する。
 */

/**
 * テンプレート作者固有のため新規プロジェクトへ引き継がない liminalia.json の設定パス（ドット区切り）。
 * そのまま残すとクラッシュレポート、アナリティクス、フィードバック、アップデート確認がテンプレート作者のサーバーへ送信されるほか、
 * バンドル ID、Steam App ID、itch.io ターゲット、コード署名、ストア商品 ID などが衝突する。
 */
export const TEMPLATE_OWNER_SETTINGS = [
  "author",
  "saves.carryFrom",
  "build.bundleId",
  "build.executableName",
  "build.buildNumber",
  "build.crashReport",
  "build.analytics",
  "build.feedback",
  "build.update",
  "build.steam",
  "build.itch",
  "build.store",
  "build.gameCenter",
  "build.playGames",
  "build.mac.signIdentity",
  "build.mac.notaryProfile",
  "build.windows.sign",
  "build.android.keystore",
  "build.android.alias",
  "build.android.storePasswordEnv",
  "build.android.keyPasswordEnv",
  "build.ios.team",
] as const;

/** config から TEMPLATE_OWNER_SETTINGS の項目を除去し（空になった親オブジェクトも削除）、除去したドット区切りパスの一覧を返す。 */
export function stripTemplateOwner(config: Record<string, unknown>): string[] {
  const removed: string[] = [];
  for (const path of TEMPLATE_OWNER_SETTINGS) {
    const keys = path.split(".");
    const parents: Record<string, unknown>[] = [config];
    let node: unknown = config;
    for (const k of keys.slice(0, -1)) {
      node = node && typeof node === "object" && !Array.isArray(node) ? (node as Record<string, unknown>)[k] : undefined;
      if (!node || typeof node !== "object" || Array.isArray(node)) break;
      parents.push(node as Record<string, unknown>);
    }
    const holder = parents[keys.length - 1];
    const last = keys.at(-1)!;
    if (!holder || !Object.hasOwn(holder, last)) continue;
    delete holder[last];
    removed.push(path);
    // 子キーがなくなって空になった親オブジェクト（build.mac など）も遡って削除する
    for (let i = keys.length - 2; i >= 0; i--) {
      const child = parents[i + 1]!;
      if (Object.keys(child).length > 0) break;
      delete parents[i]![keys[i]!];
    }
  }
  return removed;
}

/**
 * .gitignore 形式のテキストから、テンプレートルート基準の "/" 区切り相対パスに対する除外判定関数を生成する。
 * 主要な記法（# コメント、! 否定、末尾 / のディレクトリ限定、/ を含むルート基準マッチ、*, **, ?）に対応し、後勝ちで評価する。
 */
export function gitignoreMatcher(text: string): (path: string, isDir: boolean) => boolean {
  const rules = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((line) => {
      const negate = line.startsWith("!");
      let p = negate ? line.slice(1) : line;
      const dirOnly = p.endsWith("/");
      if (dirOnly) p = p.slice(0, -1);
      const anchored = p.includes("/");
      p = p.replace(/^\//, "");
      const glob = p
        .split(/(\*\*\/?|\*|\?)/)
        .map((part) => (part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
        .join("");
      return { negate, dirOnly, anchored, re: new RegExp(`^${glob}$`) };
    });
  return (path, isDir) => {
    let ignored = false;
    const name = path.slice(path.lastIndexOf("/") + 1);
    for (const r of rules) {
      if (r.dirOnly && !isDir) continue;
      if (r.re.test(r.anchored ? path : name)) ignored = !r.negate;
    }
    return ignored;
  };
}

/** テンプレートコピー時のファイル除外判定オブジェクト。 */
export interface TemplateSkips {
  /** 指定パス（src はテンプレート内の実ファイルパス）をコピー対象から除外すべきか判定する。除外したパスは skipped に記録される。 */
  skip(src: string): boolean;
  /** コピーから除外されたパスの一覧（テンプレートルートからの相対パス。ディレクトリは末尾 "/" 付き）。 */
  skipped: string[];
}

/**
 * テンプレートの .gitignore（npm パッケージ配布時の gitignore ファイルを含む）に一致するパス、ビルド出力先（paths.out）、
 * コード署名用ファイル（build.android.keystore, build.windows.sign.pfx）を除外する判定オブジェクトを生成する。
 */
export function templateSkips(src: string, config: { paths?: { out?: unknown }; build?: { android?: { keystore?: unknown }; windows?: { sign?: { pfx?: unknown } } } }): TemplateSkips {
  const ignores = [".gitignore", "gitignore"].filter((f) => existsSync(join(src, f))).map((f) => gitignoreMatcher(readFileSync(join(src, f), "utf8")));
  /** 設定値がテンプレートディレクトリ内部を指す相対パスの場合のみ正規化して返す（外部参照や絶対パスは無視する）。 */
  const inside = (p: unknown): string | null => {
    if (typeof p !== "string" || p === "" || isAbsolute(p)) return null;
    const rel = normalize(p).split(sep).join("/").replace(/\/$/, "");
    return rel.startsWith("../") || rel === ".." || rel === "." ? null : rel;
  };
  const exact = new Set([inside(config.paths?.out), inside(config.build?.android?.keystore), inside(config.build?.windows?.sign?.pfx)].filter((p): p is string => p !== null));
  const skipped: string[] = [];
  return {
    skipped,
    skip(path: string) {
      const rel = relative(src, path).split(sep).join("/");
      if (rel === "" || rel === ".gitignore" || rel === "gitignore") return false;
      const isDir = statSync(path).isDirectory();
      if (!exact.has(rel) && !ignores.some((m) => m(rel, isDir))) return false;
      skipped.push(isDir ? `${rel}/` : rel);
      return true;
    },
  };
}
