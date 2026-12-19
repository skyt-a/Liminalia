import { STUDIO_DESKTOP_GLOBAL, type StudioDesktopApi } from "../protocol.ts";

/**
 * 素材ファイル選択ヘルパー（素材画面の「ファイルを追加」、キャラクター画面の「差分を追加」などで使用）。
 * デスクトップ版ではネイティブ API（`pickAssetFiles`）経由でプロジェクトの該当素材フォルダ（または前回選択フォルダ）を初期表示し、
 * Web 版・モバイル版では `undefined` を返して呼び出し側の `<input type="file">` にフォールバックさせる。
 */
export interface FilePick {
  /** 素材カテゴリ名（`"characters"` など）。 */
  kind: string;
  /** カテゴリ内の初期サブフォルダ（キャラクター別画像フォルダなど）。 */
  folder?: string;
  /** `<input accept>` と同形式のフィルタ文字列（`".psd,image/png"` など、省略時は全ファイル許可）。 */
  accept?: string;
  multiple: boolean;
}

/** MIME タイプからファイル拡張子配列への対応表。 */
const MIME_EXTENSIONS: Record<string, string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "image/svg+xml": ["svg"],
};

/** `accept` 指定文字列から許可拡張子リストを抽出する（`image/*` 等のワイルドカードを含む場合は制限なしの空配列を返す）。 */
export function acceptExtensions(accept: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (accept ?? "").split(",").map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    if (part.startsWith(".")) out.push(part.slice(1));
    else if (MIME_EXTENSIONS[part]) out.push(...MIME_EXTENSIONS[part]);
    else return [];
  }
  return [...new Set(out)];
}

const desktopApi = () => (globalThis as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL];

/**
 * デスクトップ版のネイティブファイル選択 API が利用可能か判定する。
 * 利用不可の場合、ブラウザのユーザージェスチャ制約でダイアログがブロックされないよう、呼び出し側はその場のイベント内で同期的に `<input>` をクリックする必要がある。
 */
export function canPickAssetFiles(): boolean {
  return typeof desktopApi()?.pickAssetFiles === "function";
}

/** デスクトップ版のネイティブダイアログでファイルを選択する（API 非対応時は `undefined`、キャンセル時は空配列）。 */
export async function pickAssetFiles(pick: FilePick): Promise<File[] | undefined> {
  const desktop = desktopApi();
  if (typeof desktop?.pickAssetFiles !== "function") return undefined;
  const files = await desktop.pickAssetFiles({ kind: pick.kind, ...(pick.folder ? { folder: pick.folder } : {}), extensions: acceptExtensions(pick.accept), multiple: pick.multiple });
  return files.map((f) => new File([f.data as BlobPart], f.name));
}
