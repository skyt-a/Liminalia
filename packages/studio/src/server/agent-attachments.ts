import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { PromptAttachment, PromptAttachmentKind, TaskAttachment } from "@liminalia/editor/agent-types";
import { StudioError } from "./workspace.ts";

/** 1 回の送信で添付できる最大ファイル数。 */
export const AGENT_ATTACHMENTS_MAX = 8;
/** テキスト添付ファイルの最大サイズ（512 KB）。 */
export const AGENT_ATTACHMENT_TEXT_MAX_BYTES = 512 * 1024;
/** 画像添付ファイルの最大サイズ（10 MB）。 */
export const AGENT_ATTACHMENT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** その他バイナリ添付ファイル（PDF など）の最大サイズ（20 MB）。 */
export const AGENT_ATTACHMENT_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** テキスト添付 1 件あたりプロンプトへ展開する最大文字数。 */
export const AGENT_ATTACHMENT_TEXT_MAX_CHARS = 40_000;
/** 1 回の送信でプロンプトへ展開するテキスト添付の合計最大文字数。 */
export const AGENT_ATTACHMENT_TOTAL_TEXT_CHARS = 100_000;
/** 使用済み一時添付ファイルの保持期間（24 時間）。 */
const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const SUPPORTED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const TEXT_EXTS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml", ".toml",
  ".xml", ".svg", ".html", ".htm", ".css", ".scss", ".less", ".js", ".mjs", ".cjs",
  ".ts", ".tsx", ".jsx", ".lim", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift",
  ".c", ".cc", ".cpp", ".h", ".hpp", ".cs", ".php", ".sh", ".bash", ".zsh", ".ps1",
  ".sql", ".ini", ".conf", ".cfg", ".env", ".log", ".srt", ".vtt", ".ass", ".diff", ".patch",
]);

const TEXT_MIME_EXACT = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "image/svg+xml",
]);

const ID_RE = /^att-[a-f0-9]{12}$/;

export interface UploadedAgentAttachment extends TaskAttachment {
  id: string;
}

interface StoredMeta extends UploadedAgentAttachment {
  file: string;
  created: number;
}

/** 表示用ファイル名を安全な単一パスセグメントに正規化する。 */
function cleanDisplayName(raw: string): string {
  const base = basename(raw.replace(/\\/g, "/")).replace(/[\0-\x1f\x7f]/g, "").trim();
  return (base || "attachment").slice(0, 160);
}

/** ディスク保存用の安全なファイル名に変換する（パストラバーサルや禁止文字を除去）。 */
function safeDiskName(displayName: string): string {
  const cleaned = displayName.replace(/[<>:"/\\|?*\0-\x1f\x7f]/g, "_").replace(/^\.+/, "");
  return (cleaned || "attachment").slice(0, 120);
}

/** バッファが妥当な UTF-8 テキストか判定する（先頭に NUL バイトがなく、全体が UTF-8 としてデコード可能）。 */
function looksLikeUtf8Text(data: Buffer): boolean {
  const sample = data.subarray(0, Math.min(data.length, 8192));
  if (sample.includes(0)) return false;
  try {
    // マルチバイト文字の境界切れを誤判定しないよう全文をデコードして検証する（呼び出し側で 512 KB 以下に制限済み）
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    // UTF-8 としてデコードできない場合はバイナリファイルとして扱う
    return false;
  }
}

/** ファイル名・MIME タイプ・バイト列から添付種別と正規化済み MIME タイプを決定する。 */
export function classifyAttachment(name: string, rawMime: string, data: Buffer): { kind: PromptAttachmentKind; mimeType: string } {
  const ext = extname(name).toLowerCase();
  const mime = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";

  if (ext in IMAGE_MIME_BY_EXT) {
    return { kind: "image", mimeType: IMAGE_MIME_BY_EXT[ext]! };
  }
  if (SUPPORTED_IMAGE_MIMES.has(mime)) {
    return { kind: "image", mimeType: mime };
  }
  if (TEXT_EXTS.has(ext) || mime.startsWith("text/") || TEXT_MIME_EXACT.has(mime) || mime.endsWith("+json") || mime.endsWith("+xml")) {
    return { kind: "text", mimeType: mime || "text/plain" };
  }
  if (data.length <= AGENT_ATTACHMENT_TEXT_MAX_BYTES && looksLikeUtf8Text(data)) {
    return { kind: "text", mimeType: mime || "text/plain" };
  }
  return { kind: "file", mimeType: mime || "application/octet-stream" };
}

/**
 * AI コンポーザーに添付されたプロジェクト外のファイルを一時保存・解決するストア。
 * プロジェクトフォルダや作業コピーの外（`<agentStore>/attachments`）に保存するため、作品ツリーや変更差分に影響しない。
 */
export class AgentAttachmentStore {
  readonly dir: string;

  constructor(storeRoot: string) {
    this.dir = join(storeRoot, "attachments");
  }

  /** 添付ファイルを一時保存し、メタデータと添付 ID を返す。 */
  save(rawName: string, rawMime: string, data: Buffer): UploadedAgentAttachment {
    if (data.length === 0) throw new StudioError(400, "空のファイルは添付できません");
    const name = cleanDisplayName(rawName);
    const { kind, mimeType } = classifyAttachment(name, rawMime, data);
    if (kind === "image" && data.length > AGENT_ATTACHMENT_IMAGE_MAX_BYTES) {
      throw new StudioError(413, "添付できる画像は 10 MB までです");
    }
    if (kind === "text" && data.length > AGENT_ATTACHMENT_TEXT_MAX_BYTES) {
      throw new StudioError(413, "添付できるテキストファイルは 512 KB までです");
    }
    if (data.length > AGENT_ATTACHMENT_FILE_MAX_BYTES) {
      throw new StudioError(413, "添付できるファイルは 20 MB までです");
    }
    this.pruneExpired();
    const id = `att-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const file = `file-${safeDiskName(name)}`;
    const folder = join(this.dir, id);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    mkdirSync(folder, { mode: 0o700 });
    writeFileSync(join(folder, file), data, { mode: 0o600 });
    const meta: StoredMeta = { id, name, kind, mimeType, bytes: data.length, file, created: Date.now() };
    writeFileSync(join(folder, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
    return { id, name, kind, mimeType, bytes: data.length };
  }

  /** 添付 ID 配列からエージェントへ渡す PromptAttachment[] を解決する。 */
  resolve(rawIds: unknown, o: { allowBinary: boolean }): PromptAttachment[] {
    if (rawIds === undefined || rawIds === null) return [];
    if (!Array.isArray(rawIds)) throw new StudioError(400, "attachments を id の並びで送ってください");
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const v of rawIds) {
      if (typeof v !== "string" || !ID_RE.test(v)) throw new StudioError(400, "attachments の id が正しくありません");
      if (seen.has(v)) continue;
      seen.add(v);
      ids.push(v);
    }
    if (ids.length > AGENT_ATTACHMENTS_MAX) throw new StudioError(400, `添付できるファイルは ${AGENT_ATTACHMENTS_MAX} 件までです`);
    const out: PromptAttachment[] = [];
    let remainingChars = AGENT_ATTACHMENT_TOTAL_TEXT_CHARS;
    for (const id of ids) {
      const folder = join(this.dir, id);
      const metaPath = join(folder, "meta.json");
      if (!existsSync(metaPath)) throw new StudioError(400, "添付ファイルが見つかりません（もう一度添付してください）");
      let meta: StoredMeta;
      try {
        meta = JSON.parse(readFileSync(metaPath, "utf8")) as StoredMeta;
      } catch {
        // メタデータ破損時は未存在扱いとして再添付を促す
        throw new StudioError(400, "添付ファイルが見つかりません（もう一度添付してください）");
      }
      // 旧形式では表示名で保存していたため、管理ファイル名と衝突する不正なエントリは除外する
      if (!meta || typeof meta.file !== "string" || !meta.file || /[/\\\0]/.test(meta.file) || meta.file.startsWith(".") || /^meta\.json[. ]*$/i.test(meta.file)) {
        throw new StudioError(400, "添付ファイルが見つかりません（もう一度添付してください）");
      }
      const filePath = join(folder, meta.file);
      if (!existsSync(filePath)) throw new StudioError(400, "添付ファイルが見つかりません（もう一度添付してください）");
      if (meta.kind === "file" && !o.allowBinary) {
        throw new StudioError(400, "相談ではテキストファイルと画像のみ添付できます（そのほかのファイルは依頼で添付してください）");
      }
      if (meta.kind === "text") {
        const rawText = readFileSync(filePath, "utf8");
        const budget = Math.max(0, Math.min(AGENT_ATTACHMENT_TEXT_MAX_CHARS, remainingChars));
        const truncated = rawText.length > budget;
        const text = truncated ? rawText.slice(0, budget) : rawText;
        remainingChars = Math.max(0, remainingChars - text.length);
        out.push({ name: meta.name, kind: "text", mimeType: meta.mimeType, bytes: meta.bytes, path: filePath, text, ...(truncated ? { truncated: true } : {}) });
      } else if (meta.kind === "image") {
        out.push({ name: meta.name, kind: "image", mimeType: meta.mimeType, bytes: meta.bytes, path: filePath });
      } else {
        out.push({ name: meta.name, kind: "file", mimeType: meta.mimeType, bytes: meta.bytes, path: filePath });
      }
    }
    return out;
  }

  /** 保持期限を過ぎた一時添付ディレクトリを削除する。 */
  pruneExpired(now = Date.now()): void {
    if (!existsSync(this.dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(this.dir);
    } catch {
      // ディレクトリ一覧を読み取れない場合はクリーンアップをスキップする
      return;
    }
    for (const entry of entries) {
      const folder = join(this.dir, entry);
      try {
        const st = statSync(folder);
        if (now - st.mtimeMs > ATTACHMENT_TTL_MS) rmSync(folder, { recursive: true, force: true });
      } catch {
        // 既に削除されている場合や権限エラーは無視する
      }
    }
  }
}
