import { managedPath } from "./managed-path.ts";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { MEDIA_EXTENSIONS } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import type { AssetRefusal } from "@liminalia/editor/asset-change-types";
import type { AssetUploadResult, DataText, DataWriteResult, StudioEvent } from "../protocol.ts";
import { HISTORY_DIR, hashText, StudioError } from "./workspace.ts";
import { putFile, type Journals } from "./file-undo.ts";
import { keepVersion, writeAtomic } from "./versions.ts";

/** 素材として追加可能なファイル拡張子のメディア種別ごとの定義（ビルド時のバンドル対象と同じ `@liminalia/lang` の MEDIA_EXTENSIONS）。 */
const IMAGE_EXTENSIONS = MEDIA_EXTENSIONS.image;
const AUDIO_EXTENSIONS = MEDIA_EXTENSIONS.audio;
const VIDEO_EXTENSIONS = MEDIA_EXTENSIONS.video;
/** 字幕ファイル拡張子（WebVTT、`@movie` の subtitles 引数で video フォルダから読み込む）。 */
const SUBTITLE_EXTENSIONS = MEDIA_EXTENSIONS.subtitle;
/** 素材として追加可能な全拡張子セット（画像・音声・動画・字幕・フォント・シェーダー・立ち絵モデル・外部ランタイム）。 */
const ASSET_EXTENSIONS = new Set(Object.values(MEDIA_EXTENSIONS).flat());
/**
 * 標準素材カテゴリフォルダごとに配置可能なファイル種別制限。背景フォルダへの音声配置など、コマンドから参照できない取り違えを事前に拒否する。
 * 未記載のフォルダ（`others` やプロジェクト・プラグイン独自のフォルダ）には、素材として許可された拡張子であればどの種別でも配置できる。
 */
const KIND_EXTENSIONS: Record<string, { what: string; extensions: readonly string[] }> = {
  backgrounds: { what: "画像", extensions: IMAGE_EXTENSIONS },
  characters: { what: "画像と立ち絵のモデル", extensions: [...IMAGE_EXTENSIONS, ...MEDIA_EXTENSIONS.model] },
  images: { what: "画像", extensions: IMAGE_EXTENSIONS },
  bgm: { what: "音声", extensions: AUDIO_EXTENSIONS },
  se: { what: "音声", extensions: AUDIO_EXTENSIONS },
  voice: { what: "音声", extensions: AUDIO_EXTENSIONS },
  video: { what: "動画と字幕", extensions: [...VIDEO_EXTENSIONS, ...SUBTITLE_EXTENSIONS] },
};
/** アップロード可能な素材 1 ファイルの最大サイズ（動画素材も扱うため 256 MB）。 */
export const ASSET_LIMIT = 256 * 1024 * 1024;

/**
 * 素材書き込み前のバリデーションを行い、不許可ならエラー情報、書き込み可能なら null を返す（`assets` 配下の `kind/path` およびバイト数 `bytes` を検証）。
 * ファイル名・拡張子・カテゴリフォルダとメディア種別の対応・空ファイル・サイズ上限を検査し、通常の upload と AI 案の素材反映（agent-assets.ts）で共用する。
 */
export function assetProblem(assets: string, kind: string, path: string, bytes: number): { status: number; message: string; code: AssetRefusal } | null {
  if (!/^[A-Za-z0-9_-]+$/.test(kind)) return { status: 400, message: `素材の種類として使えない名前です: ${kind}`, code: "name" };
  let clean: string;
  try {
    clean = managedPath(assets, `${kind}/${path}`, "素材");
  } catch (e) {
    if (e instanceof StudioError) return { status: e.status, message: e.message, code: "name" };
    throw e;
  }
  const ext = extname(clean).toLowerCase();
  if (!ASSET_EXTENSIONS.has(ext)) return { status: 400, message: `素材として追加できない種類のファイルです: ${path}`, code: "type" };
  const allowed = KIND_EXTENSIONS[kind];
  if (allowed && !allowed.extensions.includes(ext)) {
    return { status: 400, message: `${kind} のフォルダには${allowed.what}（${allowed.extensions.join(" ")}）だけを置けます。${path} は別の種類のフォルダへ追加してください`, code: "folder" };
  }
  if (bytes === 0) return { status: 400, message: "空のファイルは追加できません", code: "empty" };
  if (bytes > ASSET_LIMIT) return { status: 413, message: "ファイルが大きすぎます", code: "large" };
  return null;
}

/**
 * プロジェクトデータ（`paths.data` 配下の `.json`）および素材の Studio からの読み書き管理（プラグイン画面の独自データ編集などで使用）。
 * - データは有効な JSON のみ書き込み、変更前の版を `.liminalia/history/@data/<名前>/` にタイムスタンプ付きで保存する（シナリオ履歴と同様に間引く、./versions.ts）
 * - 読み取り後に外部で変更されていた場合は書き込まず現在の内容を返す（`.lim` の楽観的ロックと同じ）
 * - 自身で書き込んだハッシュを記録しておき、ファイルウォッチャーが検知しても外部変更イベントを重複発火させない
 * - 素材は許可された拡張子のファイルのみ `paths.assets/<カテゴリ>/` に保存し、同名ファイルは `overwrite` 指定時のみ上書きする
 */
export class DataStore {
  /** データファイル名 → 直近に自身で書き込んだ内容のハッシュ。 */
  private readonly written = new Map<string, string>();

  constructor(private readonly project: Project) {}

  read(name: string): DataText {
    const path = this.path(name);
    if (!existsSync(path)) throw new StudioError(404, `data/${name} がありません`);
    const text = readFileSync(path, "utf8");
    return { name, text, hash: hashText(text) };
  }

  write(name: string, text: string, baseHash: string | null): DataWriteResult {
    const path = this.path(name);
    try {
      JSON.parse(text);
    } catch (e) {
      throw new StudioError(400, `data/${name} に保存する内容を JSON として読み込めません: ${e instanceof Error ? e.message : String(e)}`);
    }
    const current = existsSync(path) ? readFileSync(path, "utf8") : null;
    const currentHash = current === null ? null : hashText(current);
    if (currentHash !== baseHash) {
      if (current === null) throw new StudioError(404, `data/${name} がありません（ほかで削除されたか、名前が変更されました）`);
      return { ok: false, current: { name, text: current, hash: currentHash! } };
    }
    const hash = hashText(text);
    if (current !== text) {
      if (current !== null) this.keepHistory(name, current);
      this.written.set(name, hash);
      writeAtomic(path, text);
    }
    return { ok: true, name, hash };
  }

  /** ファイルウォッチャーから呼ばれ、`data/*.json` が外部プロセスで変更された場合に通知イベントを返す。 */
  changed(path: string): StudioEvent | null {
    const rel = relative(this.project.paths.data, path);
    if (rel.startsWith("..") || rel.split(sep).some((p) => p.startsWith(".")) || extname(rel) !== ".json") return null;
    const name = rel.split(sep).join("/");
    if (existsSync(path) && this.written.get(name) === hashText(readFileSync(path, "utf8"))) return null;
    return { type: "data-changed", name };
  }

  /** 素材を保存する。`kind` は `paths.assets` 直下のカテゴリフォルダ名、`path` はその配下の相対パス。 */
  /** 素材ファイルを書き込む。`undo` を渡すと ⌘Z 用の Undo ジャーナル ID も生成して返す（`after` は Undo/Redo 実行後のフック）。 */
  upload(kind: string, path: string, body: Buffer, overwrite: boolean, undo?: { journals: Journals; after?: () => void }): AssetUploadResult {
    const bad = assetProblem(this.project.paths.assets, kind, path, body.length);
    if (bad) throw new StudioError(bad.status, bad.message);
    const clean = managedPath(this.project.paths.assets, `${kind}/${path}`, "素材");
    if (existsSync(clean) && !overwrite) return { ok: false, exists: true };
    const rel = relative(join(this.project.paths.assets, kind), clean).split(sep).join("/");
    if (!undo) {
      writeAtomic(clean, body);
      return { ok: true, kind, path: rel };
    }
    // ⌘Z でロールバック可能な形で書き込む（上書き前の既存ファイルは Undo 退避ディレクトリへ移動し、Undo 時に元の場所へ戻す。./file-undo.ts）
    const id = undo.journals.add(putFile(undo.journals, `${kind}/${rel}`, clean, body, join(this.project.paths.assets, kind)), undo.after);
    return { ok: true, kind, path: rel, ...(id ? { undo: id } : {}) };
  }

  private path(name: string): string {
    if (extname(name) !== ".json") throw new StudioError(400, `プロジェクトのデータとして扱えるのは .json だけです: ${name}`);
    return managedPath(this.project.paths.data, name, "データ");
  }

  private keepHistory(name: string, text: string): void {
    keepVersion(join(this.project.root, HISTORY_DIR, "@data", ...name.split("/")), ".json", text);
  }
}
