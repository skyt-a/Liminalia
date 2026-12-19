import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { CONFIG_FILE } from "./folder.ts";
import { samePath } from "./recent.ts";
import { validDigest } from "./code-review.ts";

/**
 * 外部からダウンロードされたプロジェクトを制限モード（プラグインコードおよび AI エージェント実行無効、@liminalia/project の `LIMINALIA_RESTRICTED=1`）で開く判定ロジック。
 *
 * 実行対象がある作品の初回・内容変更時は制限モード。OS が付与したダウンロード検疫属性も確認し、記録する:
 * - macOS: プロジェクトフォルダまたは liminalia.json の拡張属性 `com.apple.quarantine`（`/usr/bin/xattr` で確認）
 * - Windows: liminalia.json の代替データストリーム `Zone.Identifier` の `ZoneId >= 3`（インターネット／未信頼ゾーン）
 * - Linux: OS 標準の検疫属性がないため属性なし
 *
 * 属性の読み取り自体に失敗した場合は安全側（制限モード）に倒す（ヘッダーバーやメニューの「プラグインを読み込む…」から許可した版のみ通常起動）。
 * 一度検疫属性を検出して制限モードで開いたプロジェクトは `userData/restricted.json` に記録し、後からファイル保存等で属性が消えても制限モードを維持する
 * （制限解除はメインプロセスのネイティブ確認ダイアログ `allowPlugins` でユーザーが明示許可した場合のみ行う）。
 */

/** OS のダウンロード検疫属性の検査結果（marked: 属性あり / none: 属性なし / unknown: 読み取り失敗のため安全側で制限モード扱い）。 */
export type DownloadMark = "marked" | "none" | "unknown";

/** 検疫属性を読み取るための環境抽象インターフェース（単体テストでのモック差し替え用）。 */
export interface MarkReader {
  platform: NodeJS.Platform;
  /** 外部コマンドを実行し、終了コード 0 なら標準出力を、それ以外は `{ ok: false }` を返す。 */
  run(command: string, args: string[]): Promise<{ ok: true; stdout: string } | { ok: false }>;
  /** ファイルを UTF-8 文字列として読み取る（存在しない場合は `code: "ENOENT"` の例外を投げる）。 */
  readText(path: string): Promise<string>;
}

/** `xattr` コマンド実行のタイムアウト時間（ミリ秒）。 */
const MARK_TIMEOUT_MS = 5000;

export const nodeMarkReader: MarkReader = {
  platform: process.platform,
  run: (command, args) =>
    new Promise((resolve) => {
      execFile(command, args, { timeout: MARK_TIMEOUT_MS, encoding: "utf8" }, (error, stdout) => resolve(error ? { ok: false } : { ok: true, stdout }));
    }),
  readText: (path) => readFile(path, "utf8"),
};

const QUARANTINE = "com.apple.quarantine";

/** プロジェクトフォルダまたは liminalia.json に OS のダウンロード検疫属性が付与されているか検査する。 */
export async function downloadMark(root: string, reader: MarkReader = nodeMarkReader): Promise<DownloadMark> {
  if (reader.platform === "darwin") {
    const marks = await Promise.all(
      [root, posix.join(root, CONFIG_FILE)].map(async (path): Promise<DownloadMark> => {
        const r = await reader.run("/usr/bin/xattr", [path]);
        if (!r.ok) return "unknown";
        return r.stdout.split(/\r?\n/).some((name) => name.trim() === QUARANTINE) ? "marked" : "none";
      }),
    );
    return marks.includes("marked") ? "marked" : marks.includes("unknown") ? "unknown" : "none";
  }
  if (reader.platform === "win32") {
    let text: string;
    try {
      text = await reader.readText(`${win32.join(root, CONFIG_FILE)}:Zone.Identifier`);
    } catch (e) {
      // Zone.Identifier ストリームが存在しない（ENOENT）場合は属性なし（none）、それ以外のエラーは読み取り不能（unknown）とする
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "unknown";
    }
    const zone = /^\s*ZoneId\s*=\s*(\d+)\s*$/im.exec(text);
    if (!zone) return "unknown";
    return Number(zone[1]) >= 3 ? "marked" : "none";
  }
  return "none";
}

/** 永続化される制限モード管理レコード（userData/restricted.json。allowed: プラグイン実行許可済みパス、restricted: 制限モード対象パス）。 */
export interface RestrictedRecord {
  allowed: string[];
  restricted: string[];
  /** 古いパスだけの許可は実行権限として扱わない。 */
  versions?: { root: string; digest: string }[];
}

const has = (list: readonly string[], root: string) => list.some((r) => samePath(r, root));
const without = (list: readonly string[], root: string) => list.filter((r) => !samePath(r, root));

/** restricted.json のパース結果を検証・正規化して返す（不正な要素は除外）。 */
export function parseRestrictedRecord(json: unknown): RestrictedRecord {
  const list = (v: unknown): string[] => {
    const out: string[] = [];
    if (!Array.isArray(v)) return out;
    for (const item of v) if (typeof item === "string" && item !== "" && !has(out, item)) out.push(item);
    return out;
  };
  const o = typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {};
  const allowed = list(o.allowed);
  const restricted = list(o.restricted);
  const versions: NonNullable<RestrictedRecord["versions"]> = [];
  if (Array.isArray(o.versions)) {
    for (const path of allowed) {
      const rows = o.versions.filter((entry: unknown) => {
        const item = entry as { root?: unknown } | null;
        return typeof item?.root === "string" && samePath(item.root, path);
      });
      if (rows.length === 1 && validDigest(rows[0].digest) && !has(restricted, path)) versions.push({ root: path, digest: rows[0].digest });
    }
  }
  return { allowed, restricted, ...(versions.length ? { versions } : {}) };
}

export function serializeRestrictedRecord(record: RestrictedRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/** 指定プロジェクトを制限モード対象として記録する（検疫属性検出時や「制限付きで開く…」選択時。既存の許可リストからは除外）。 */
export function rememberRestricted(record: RestrictedRecord, root: string): RestrictedRecord {
  const versions = record.versions?.filter((entry) => !samePath(entry.root, root));
  return { allowed: without(record.allowed, root), restricted: [...without(record.restricted, root), root], ...(versions?.length ? { versions } : {}) };
}

/** 指定プロジェクトをプラグイン実行許可済みとして記録する（確認済みまたは実行コードなし）。 */
export function rememberAllowed(record: RestrictedRecord, root: string, digest: string): RestrictedRecord {
  if (!validDigest(digest)) return rememberRestricted(record, root);
  const versions = (record.versions ?? []).filter((entry) => !samePath(entry.root, root));
  return { allowed: [...without(record.allowed, root), root], restricted: without(record.restricted, root), versions: [...versions, { root, digest }] };
}

/** 同じパスの拒否が併存したり、有効な版が一意に決まらなかったりする場合も許可しない。 */
export function approvalState(record: RestrictedRecord, root: string): string {
  if (has(record.restricted, root)) return "restricted";
  if (!has(record.allowed, root)) return "unknown";
  const matches = record.versions?.filter((entry) => samePath(entry.root, root));
  const digest = matches?.length === 1 ? matches[0]?.digest : undefined;
  return validDigest(digest) ? digest : "unversioned";
}

/** OS 属性の有無は実行の許可にならない。照合不能・変更は失効させ、復元時にも再確認する。 */
export async function decideRestricted(record: RestrictedRecord, root: string, mark: () => Promise<DownloadMark>,
  matches: (expected: string) => Promise<boolean> = async () => false,
  codeFreeRevision?: () => Promise<string | undefined>): Promise<{ restricted: boolean; mark?: DownloadMark; record: RestrictedRecord }> {
  const state = approvalState(record, root);
  if (state === "restricted") return { restricted: true, record };
  if (validDigest(state) && await matches(state)) return { restricted: false, record };
  // 旧方式の許可やプラグインを外した作品も、現在実行対象がなければ確認は不要。
  const m = await mark();
  if (m === "none" && codeFreeRevision) {
    const digest = await codeFreeRevision();
    if (validDigest(digest)) return { restricted: false, record: rememberAllowed(record, root, digest) };
  }
  return { restricted: true, mark: m, record: state !== "unknown" || m === "marked" ? rememberRestricted(record, root) : record };
}

/**
 * 制限モードの解除フローを実行する。レンダラ側から要求されても、メインプロセスのネイティブ確認ダイアログ（confirm）で許可されない限り解除しない。
 * 制限モードでない場合や確認ダイアログ表示中（busy）は何もしない。
 */
export async function allowPlugins(o: { restricted: boolean; busy: boolean; confirm(): Promise<boolean>; remember(): boolean | void; restart(): Promise<void> }): Promise<"not-restricted" | "busy" | "cancelled" | "allowed"> {
  if (!o.restricted) return "not-restricted";
  if (o.busy) return "busy";
  if (!(await o.confirm())) return "cancelled";
  if (o.remember() === false) return "cancelled";
  await o.restart();
  return "allowed";
}

/** エンジン側プロセスへ制限モードを伝達する環境変数名（@liminalia/project の restrictedFromEnv が参照）。 */
export const RESTRICTED_ENV = "LIMINALIA_RESTRICTED";

/**
 * エンジンワーカープロセス（開発サーバー、エクスポート、パッチ、録画）に渡す環境変数を構築する。
 * restricted: true の場合は親プロセスの環境変数より優先して `LIMINALIA_RESTRICTED=1` を強制設定する。
 */
export function engineEnv(base: Readonly<Record<string, string | undefined>>, o: { restricted: boolean; platform: NodeJS.Platform }): Record<string, string | undefined> {
  return {
    ...base,
    PATH: [base.PATH, ...(o.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])].filter(Boolean).join(o.platform === "win32" ? ";" : ":"),
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    ...(o.restricted ? { [RESTRICTED_ENV]: "1" } : {}),
  };
}
