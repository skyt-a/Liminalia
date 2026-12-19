import { unpackSweep, type CompactSweep, type WireReach } from "../sweep-wire.ts";
import type { LoreEdit, LoreScope, LoreState } from "../model/lore-harvest.ts";
import {
  PLAY_FROM_ROUTE,
  STUDIO_API,
  STUDIO_LANGUAGE_HEADER,
  STUDIO_WINDOW_HEADER,
  type AssetFolderListing,
  type PlayFromOffer,
  type AgentCatalogView,
  type PausedAgent,
  type AgentPlayResult,
  type ImportReportSummary,
  type AgentTaskView,
  type ScreenInfo,
  type ScreenCopyResult,
  type ScreenDiffInfo,
  type ScreenFiles,
  type ScreenResetResult,
  type AssetRenameResult,
  type AssetReplaceResult,
  type AssetTrashResult,
  type AssetUploadResult,
  type SampleAssetsResult,
  type AssetRequestsResult,
  type AssetUsage,
  type VoiceList,
  type CastRenameRequest,
  type CastRenameResult,
  type CastUsage,
  type SpeakerLine,
  type MacroUse,
  type ThemeSaveResult,
  type TrashEntry,
  type CatalogInstallResult,
  type CatalogPluginInfo,
  type LabelRenameResult,
  type CoverageEvent,
  type SceneMoveResult,
  type PartFileName,
  type PartFileWrite,
  type PartRead,
  type PartWrite,
  type PluginList,
  type PluginPart,
  type PluginTemplate,
  type ProjectSettings,
  type SettingsResult,
  type ScenarioRenameResult,
  type TranslationStatus,
  type TranslationView,
  type VariableInfo,
  type CheckResult,
  type DataText,
  type DataWriteResult,
  type CoverageResult,
  type StoryMap,
  type FileText,
  type HistoryEntry,
  type ImportResult,
  type ProjectInfo,
  type ReloadResult,
  type ReviewAction,
  type ReviewList,
  type FeedbackImportResult,
  type SearchRequest,
  type SearchResult,
  type StageTrack,
  type StudioState,
  type Sweep,
  type SweepReach,
  type WriteConflict,
  type WriteRequest,
  type WriteResult,
  type TextReport,
  type ProfileEvent,
  type RegressEvent,
  type VoiceLockResult,
  type ProfileRequest,
  type ShotRequest,
  type ShotResult,
  type StreamLine,
  type MacroRenameResult,
  type UndoJournalApply,
  type UndoJournalState,
  UNDO_JOURNAL_PREFIX,
} from "../protocol.ts";
import type { PluginGuideResult, PluginGuideSummary, ShownGuide } from "../plugin-guide.ts";
import type { AssetAdoptRequest, AssetAdoptResult, AssetChangeList } from "@liminalia/editor/asset-change-types";
import { AiNotice, sendsToAgent } from "./model/ai-notice.ts";
import type { AiRoutine, RoutinesState, RunTrigger } from "@liminalia/editor/routine-types";
import type { PlaytestChatMessage, PlaytestEvaluation, PlaytestRunDelta, PlaytestRunView, PlaytestsState, PlaytestStartBody } from "@liminalia/editor/playtest-types";
import type { KnowledgePlace, KnowledgeResult } from "../model/character-knowledge.ts";
import { S, studioLanguage } from "./strings.ts";
import type { CommandDefaults, CssRuleEdit, ExtraConfig, ScreenTemplateRules, TranslationFile, UiConfig, UiThemePreset } from "@liminalia/lang";
import type { StageState, Value } from "@liminalia/runtime";
import { MODEL_THUMBNAIL_ROUTE, type ModelThumbnail } from "../model-thumbnail.ts";

/** このブラウザウィンドウ（タブ）の一意識別子。開発サーバーがファイル更新通知の送信元ウィンドウを識別し、自ウィンドウ起因の通知を無視するために使用する。 */
export const WINDOW_ID = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `w${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

/** 開発サーバーへのリクエストに付与する共通ヘッダー（ウィンドウ ID、および英語 UI 表示時に英語エラーメッセージを要求する言語ヘッダー: server/errors-en.ts）。 */
export function languageHeader(): Record<string, string> {
  return { [STUDIO_WINDOW_HEADER]: WINDOW_ID, ...(studioLanguage() === "en" ? { [STUDIO_LANGUAGE_HEADER]: "en" } : {}) };
}

/** 開発サーバー API（protocol.ts）がエラー応答を返した際に送出する例外クラス。 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type WriteOutcome = { ok: true; result: WriteResult } | { ok: false; conflict: WriteConflict };

/**
 * Undo 履歴に記録する単一ファイルの変更単位（edit-undo.ts の UndoStep と同形式）。
 * `file` には設定ファイル（`"@config"`, `"@lang/<言語>"`）、`cast.json`（`"@cast"`）、またはサーバー側のファイル操作ジャーナル（`"@files/<id>"`: before="undone", after="applied"）が入る。
 */
export interface PartChange {
  file: PartFileName | `@${string}`;
  before: string;
  after: string;
  depth: null;
}

/** 開発サーバーのレスポンスに含まれるファイル操作ジャーナル ID（`undo`）から Undo 用の `PartChange` エントリを生成する。 */
export function journalChange(id: string): PartChange {
  return { file: `${UNDO_JOURNAL_PREFIX}${id}` as `@${string}`, before: "undone", after: "applied", depth: null };
}

export class Api {
  constructor(private readonly base = STUDIO_API) {}

  /** エージェントタスク送信の直前に、未保存のシナリオ編集および分割表示バッファの保存完了を待機するフック。 */
  beforeAgentTask?: () => Promise<void>;

  readonly phoneLan = typeof location !== "undefined" && new URLSearchParams(location.search).get("lan") === "1";

  /**
   * 設定ファイル（liminalia.json や翻訳ファイル）を更新する API の実行前後の内容を通知するフック（app.ts 側が登録し、各画面の ⌘Z で Undo できるよう記録する）。
   * `surface` は変更を行った画面名、`notice` は `undoGroup` に渡されたトースト通知文（「元に戻す」ボタン付きで表示）。
   */
  partChanged: ((surface: string, changes: PartChange[], notice?: string) => void) | null = null;
  /** `undoGroup` 実行中フラグ（グループ内の個別 API 書き込みを 1 件ずつ別個に履歴登録せず、1 つの Undo ステップにまとめる）。 */
  private grouping = false;
  /** `undoGroup` 実行中に蓄積する追加変更リスト（ファイル操作ジャーナルや画面側から手動登録された `cast.json` 変更など）。 */
  private collected: PartChange[] | null = null;

  /**
   * ファイル操作ジャーナル ID（レスポンスの `undo`）を Undo 履歴へ記録する。
   * `undoGroup` 内であれば現在のグループに追加し、外であれば指定画面（`surface`）の単発操作として記録する（`surface` が null の場合は `undoGroup` 内でのみ記録）。
   */
  private journal(id: string | undefined, surface: string | null): void {
    if (!id) return;
    if (this.collected) this.collected.push(journalChange(id));
    else if (surface) this.partChanged?.(surface, [journalChange(id)]);
  }

  /** `undoGroup` 実行中に画面側で行われたファイル変更（`cast.json` の更新前後など）を同一 Undo ステップへ追加登録する（グループ外では何もしない）。 */
  noteChange(change: PartChange): void {
    this.collected?.push(change);
  }

  /** 指定した設定ファイルの変更前後のテキストを取得し、差分があれば `partChanged` フックへ通知する（取得失敗時は履歴登録のみスキップして書き込み自体は実行する）。 */
  private async tracked<T>(surface: string, parts: readonly PartFileName[], run: () => Promise<T>, notice?: string): Promise<T> {
    const watch = this.partChanged;
    if (!watch || this.grouping) return run();
    const read = () => Promise.all(parts.map((p) => this.partFile(p).then((f) => f.text, () => null)));
    const before = await read();
    const collected: PartChange[] = [];
    this.collected = collected;
    let out: T;
    try {
      out = await run();
    } finally {
      this.collected = null;
    }
    const after = await read();
    const changes = parts.flatMap((file, i): PartChange[] => {
      const b = before[i];
      const a = after[i];
      return b !== null && b !== undefined && a !== null && a !== undefined && a !== b ? [{ file, before: b, after: a, depth: null }] : [];
    });
    // 設定ファイルの前後差分を先頭に置き、ファイル移動ジャーナルや画面追加変更を後ろに並べる（Undo 時は逆順で適用される）
    changes.push(...collected);
    if (changes.length > 0) watch(surface, changes, notice);
    return out;
  }

  /**
   * 複数の書き込み処理（テーマ適用や一括リセットなど）を指定画面の単一 Undo 操作としてグループ化し、`notice` 指定時は「元に戻す」ボタン付きトーストを表示する。
   * `parts` には変更前後を比較記録する設定ファイル群を指定する。サーバー側のファイル操作ジャーナルだけで設定変更まで一括復元される操作（テーマ適用、アセット追加・改名・削除、キャスト改名など）では、
   * 二重記録による競合エラーを防ぐため `parts` に空配列 `[]` を渡す。
   */
  async undoGroup<T>(surface: string, notice: string | undefined, run: () => Promise<T>, parts: readonly PartFileName[] = ["@config"]): Promise<T> {
    if (this.grouping) return run();
    return this.tracked(
      surface,
      parts,
      async () => {
        this.grouping = true;
        try {
          return await run();
        } finally {
          this.grouping = false;
        }
      },
      notice,
    );
  }

  /** 設定ファイルの現在テキストを取得する（`"@config"` は liminalia.json、`"@lang/<言語>"` は翻訳ファイルで未作成時は空文字列）。 */
  async partFile(part: PartFileName): Promise<FileText> {
    return (await this.request<FileText>("GET", `/part-file?part=${encodeURIComponent(part)}`)).data;
  }

  /** 設定ファイルの内容を指定テキストで上書きする（Undo および変更履歴からの復元用。`baseHash` から外部変更されていた場合は `ok: false` を返す）。 */
  async writePartFile(part: PartFileName, text: string, baseHash: string): Promise<PartFileWrite> {
    return (await this.request<PartFileWrite>("PUT", "/part-file", { part, text, baseHash })).data;
  }

  /** 設定ファイルの変更履歴一覧を取得する（新しい順）。 */
  async partHistory(part: PartFileName): Promise<HistoryEntry[]> {
    return (await this.request<HistoryEntry[]>("GET", `/part-file/history?part=${encodeURIComponent(part)}`)).data;
  }

  /** 設定ファイルの変更履歴から指定 ID のスナップショット内容を取得する（`"current"` 指定時は現在の内容）。 */
  async partHistoryItem(part: PartFileName, id: string): Promise<FileText> {
    return (await this.request<FileText>("GET", `/part-file/history/item?part=${encodeURIComponent(part)}&id=${encodeURIComponent(id)}`)).data;
  }

  eventsCursor = "";

  private readonly aiNotice = new AiNotice();

  async confirmAiUse(): Promise<boolean> {
    return this.aiNotice.ensure(async () => {
      const key = "liminalia.studio.ai-notice-v1";
      if (this.phoneLan) {
        try {
          if (localStorage.getItem(key) === "1") return true;
        } catch {
          // 保存領域が使えないときはこの画面の間だけ覚える。
        }
      } else if ((await this.request<{ acknowledged: boolean }>("GET", "/agents/notice")).data.acknowledged) return true;
      const { askConfirm } = await import("./confirm-dialog.tsx");
      if (!await askConfirm(S.agents.firstUse.message, { ok: S.agents.firstUse.continue })) return false;
      if (this.phoneLan) {
        try {
          localStorage.setItem(key, "1");
        } catch {
          // この画面を閉じたら次回の送信前に再確認する。
        }
      } else await this.request("POST", "/agents/notice", { acknowledged: true });
      return true;
    });
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; data: T }> {
    if (sendsToAgent(method, path, body) && !await this.confirmAiUse()) throw new ApiError(0, S.agents.firstUse.cancelled);
    if (!signal && this.phoneLan && method === "GET" && (path === "/project" || path.startsWith("/file?"))) signal = AbortSignal.timeout(20000);
    const init: RequestInit = { method, ...(signal ? { signal } : {}), headers: { ...languageHeader(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) } };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetch(`${this.base}${path}`, init);
    if (path === "/project" && res.ok) this.eventsCursor = res.headers.get("X-Liminalia-Events") ?? "";
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text === "" ? null : JSON.parse(text);
    } catch {
      data = text;
    }
    if (!res.ok && res.status !== 409) throw new ApiError(res.status, typeof data === "object" && data && "error" in data ? String((data as { error: unknown }).error) : String(data));
    return { status: res.status, data: data as T };
  }

  async project(): Promise<ProjectInfo> {
    return (await this.request<ProjectInfo>("GET", "/project")).data;
  }

  async modelThumbnail(key: URLSearchParams, signal: AbortSignal): Promise<{ png: string | null; started: number }> {
    return (await this.request<{ png: string | null; started: number }>("GET", `${MODEL_THUMBNAIL_ROUTE}?${key}`, undefined, signal)).data;
  }

  async saveModelThumbnail(key: URLSearchParams, started: number, thumbnail: ModelThumbnail, signal: AbortSignal): Promise<void> {
    await this.request("POST", `${MODEL_THUMBNAIL_ROUTE}?${key}`, { started, thumbnail }, signal);
  }

  async file(file: string): Promise<FileText> {
    return (await this.request<FileText>("GET", `/file?file=${encodeURIComponent(file)}`)).data;
  }

  async write(req: WriteRequest): Promise<WriteOutcome> {
    const res = await this.request<WriteResult | WriteConflict>("PUT", "/file", req);
    if (res.status !== 409) for (const listener of this.writtenListeners) listener(req.file);
    return res.status === 409 ? { ok: false, conflict: res.data as WriteConflict } : { ok: true, result: res.data as WriteResult };
  }

  /** シナリオ保存完了時（自ウィンドウからの書き込みを含む）に呼ばれるリスナーセット（定期実行の「保存のあと」トリガー用）。 */
  private readonly writtenListeners = new Set<(file: string) => void>();
  onWritten(listener: (file: string) => void): () => void {
    this.writtenListeners.add(listener);
    return () => void this.writtenListeners.delete(listener);
  }

  /** シナリオの静的スイープ解析結果を取得する。`range`（1 始まり閉区間）を指定した場合はその行範囲の状態のみを返す。 */
  async sweep(file: string, range?: { from: number; to: number }): Promise<Sweep> {
    const r = range ? `&from=${range.from}&to=${range.to}` : "";
    return unpackSweep((await this.request<Sweep | CompactSweep>("GET", `/sweep?file=${encodeURIComponent(file)}${r}&compact=1&delta=1`)).data);
  }

  async draftSweep(file: string, text: string, line: number, signal: AbortSignal): Promise<Sweep> {
    return unpackSweep((await this.request<Sweep | CompactSweep>("POST", `/sweep/draft?file=${encodeURIComponent(file)}&compact=1&delta=1`, { text, line }, signal)).data);
  }

  /** 指定行へ到達するスイープ状態を取得する（現在の選択ルートで未到達の場合は到達可能な別ルートを探索して再計算する）。 */
  async reach(file: string, line: number, range: { from: number; to: number }): Promise<SweepReach> {
    const data = (await this.request<WireReach>("GET", `/sweep/reach?file=${encodeURIComponent(file)}&line=${line}&from=${range.from}&to=${range.to}&compact=1&delta=1`)).data;
    return data.sweep ? { sweep: unpackSweep(data.sweep) } : data;
  }

  /** ファイル全体のステージ状態タイムライン（背景・BGM・立ち絵の持続トラック）を取得する。 */
  async stageTrack(file: string): Promise<StageTrack> {
    return (await this.request<StageTrack>("GET", `/sweep/stage?file=${encodeURIComponent(file)}`)).data;
  }

  /** プロジェクト全体の全文・正規表現検索を実行する（不正な正規表現はステータス 400）。 */
  async search(req: SearchRequest): Promise<SearchResult> {
    return (await this.request<SearchResult>("POST", "/search", req)).data;
  }

  /** 指定シナリオファイルの変更履歴一覧を取得する（新しい順）。 */
  async history(file: string): Promise<HistoryEntry[]> {
    return (await this.request<HistoryEntry[]>("GET", `/history?file=${encodeURIComponent(file)}`)).data;
  }

  async historyItem(file: string, id: string): Promise<FileText> {
    return (await this.request<FileText>("GET", `/history/item?file=${encodeURIComponent(file)}&id=${encodeURIComponent(id)}`)).data;
  }

  async check(): Promise<CheckResult> {
    return (await this.request<CheckResult>("POST", "/check", {})).data;
  }

  /** シナリオ全体から構築した分岐グラフ（ストーリーマップ）を取得する。 */
  async map(): Promise<StoryMap> {
    return (await this.request<StoryMap>("GET", "/map")).data;
  }

  /** 各シーンに登場する話者一覧マップを取得する（ストーリーマップ上のキャラクター絞り込み用）。 */
  async mapCast(): Promise<Record<string, string[]>> {
    return (await this.request<Record<string, string[]>>("GET", "/map/cast")).data;
  }

  async coverage(): Promise<CoverageResult> {
    return (await this.request<CoverageResult>("POST", "/coverage", {})).data;
  }

  /** 前回実行した全ルートテストのカバレッジ結果（`.liminalia/coverage.json`、未実行時は null）を取得する。 */
  async lastCoverage(): Promise<CoverageResult | null> {
    return (await this.request<CoverageResult | null>("GET", "/coverage")).data;
  }

  /** 全ルートテストをストリーミング実行し、進捗と結果を順次受け取る（`signal` で中断可能）。 */
  coverageStream(signal: AbortSignal): AsyncIterable<CoverageEvent> {
    const base = this.base;
    return {
      async *[Symbol.asyncIterator]() {
        const res = await fetch(`${base}/coverage/stream`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" }, body: "{}", signal });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
          throw new ApiError(res.status, typeof data?.error === "string" ? data.error : `${res.status}`);
        }
        yield* readStream<CoverageEvent>(res);
      },
    };
  }

  /** プロジェクトデータ（`paths.data` 配下の JSON ファイル）を読み込む（存在しない場合は null）。 */
  async readData(name: string): Promise<DataText | null> {
    try {
      return (await this.request<DataText>("GET", `/data?name=${encodeURIComponent(name)}`)).data;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  async writeData(name: string, text: string, baseHash: string | null): Promise<DataWriteResult> {
    return (await this.request<DataWriteResult>("PUT", "/data", { name, text, baseHash })).data;
  }

  /** アセットファイルをアップロードする（同名ファイルが存在する場合は `overwrite` が true のときのみ上書き、それ以外は 409 を返す）。 */
  async uploadAsset(kind: string, path: string, file: Blob, overwrite = false): Promise<AssetUploadResult> {
    const q = new URLSearchParams({ kind, path, ...(overwrite ? { overwrite: "1" } : {}) });
    const res = await fetch(`${this.base}/asset?${q}`, { method: "POST", headers: languageHeader(), body: file });
    const data = (await res.json().catch(() => null)) as AssetUploadResult | { error?: string } | null;
    if (!res.ok && res.status !== 409) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? S.uploadFailed);
    const r = data as AssetUploadResult;
    // アップロードの Undo ジャーナルは undoGroup 内でのみ記録する（素材画面やキャラクター画面で cast.json 更新等と 1 操作にまとめるため）
    if (r.ok) this.journal(r.undo, null);
    return r;
  }

  /** アセット種別ディレクトリごとのファイル一覧を取得する。 */
  async assetList(): Promise<AssetFolderListing[]> {
    return (await this.request<AssetFolderListing[]>("GET", "/assets/list")).data;
  }

  /** 各アセットのシナリオ・設定内での参照箇所一覧を取得する。 */
  async assetUsage(): Promise<AssetUsage> {
    return (await this.request<AssetUsage>("GET", "/assets/usage")).data;
  }

  /** アセットをリネームし、シナリオや設定内の参照パスも一括更新する（素材画面の ⌘Z でファイル名・参照ともに Undo 可能）。 */
  async renameAsset(kind: string, from: string, to: string): Promise<AssetRenameResult> {
    const r = (await this.request<AssetRenameResult>("POST", "/assets/rename", { kind, from, to })).data;
    this.journal(r.undo, "assets");
    return r;
  }

  /** アセットファイルを新しいデータ（圧縮後の音声・画像など）で差し替える。`to` が `from` と異なる場合は参照パスも更新し、素材画面の ⌘Z で一括 Undo できる。 */
  async replaceAsset(kind: string, from: string, to: string, file: Blob): Promise<AssetReplaceResult> {
    const q = new URLSearchParams({ kind, from, to });
    const res = await fetch(`${this.base}/assets/replace?${q}`, { method: "POST", headers: languageHeader(), body: file });
    const data = (await res.json().catch(() => {
      // 非 JSON レスポンスの場合は null とし、直後の res.ok チェックでエラー送出する
      return null;
    })) as AssetReplaceResult | { error?: string } | null;
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? S.uploadFailed);
    const r = data as AssetReplaceResult;
    this.journal(r.undo, "assets");
    return r;
  }

  /** 音声アセットをサーバー側（ffmpeg）で一時圧縮し、試聴比較用の音声 Blob を取得する。 */
  async compressAudioPreview(
    kind: string,
    path: string,
    format: "opus" | "m4a",
    bitrate: "64k" | "96k" | "128k" | "192k",
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; ext: ".ogg" | ".m4a"; originalBytes: number; hasLoop: boolean }> {
    const res = await fetch(`${this.base}/assets/compress-audio`, {
      method: "POST",
      ...(signal ? { signal } : {}),
      headers: { ...languageHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ kind, path, format, bitrate }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => {
        // 非 JSON エラーレスポンスの場合はデフォルトの失敗メッセージへフォールバックする
        return null;
      })) as { error?: string } | null;
      throw new ApiError(res.status, err?.error ?? S.uploadFailed);
    }
    const blob = await res.blob();
    const ext = res.headers.get("X-Liminalia-Ext") === ".m4a" ? ".m4a" : ".ogg";
    const originalBytes = Number(res.headers.get("X-Liminalia-Original-Bytes") ?? "0");
    const hasLoop = res.headers.get("X-Liminalia-Has-Loop") === "1";
    return { blob, ext, originalBytes, hasLoop };
  }

  /** アセットをゴミ箱へ移動する（素材画面の ⌘Z で復元可能）。 */
  async trashAsset(kind: string, path: string): Promise<AssetTrashResult> {
    const r = (await this.request<AssetTrashResult>("POST", "/assets/trash", { kind, path })).data;
    this.journal(r.undo, "assets");
    return r;
  }

  /** 複数のアセットを一括でゴミ箱へ移動する（単一のジャーナル ID にまとめられ、素材画面の ⌘Z で一括復元可能）。 */
  async trashAssets(items: { kind: string; path: string }[]): Promise<AssetTrashResult> {
    const r = (await this.request<AssetTrashResult>("POST", "/assets/trash-many", { items })).data;
    this.journal(r.undo, "assets");
    return r;
  }

  /** ファイル操作ジャーナルの現在の適用状態を取得する（Undo 実行前に外部変更が加わっていないか検証するために使用）。 */
  async undoState(id: string): Promise<UndoJournalState> {
    return (await this.request<{ state: UndoJournalState }>("GET", `/undo/state?id=${encodeURIComponent(id)}`)).data.state;
  }

  /** ファイル操作ジャーナルの Undo（`to: "undone"`）または Redo（`to: "applied"`）を適用する（期待状態と食い違う場合は `ok: false`）。 */
  async undoApply(id: string, to: "undone" | "applied"): Promise<UndoJournalApply> {
    return (await this.request<UndoJournalApply>("POST", "/undo/apply", { id, to })).data;
  }

  /** 全台詞行に対するボイスファイルの割り当て・存在状態一覧を取得する。 */
  async voices(): Promise<VoiceList> {
    return (await this.request<VoiceList>("GET", "/voices")).data;
  }

  async agentStorage(clean = false) {
    return (await this.request<import("../protocol.ts").AgentStorage>(clean ? "POST" : "GET", "/agents/storage", clean ? { clean } : undefined)).data;
  }

  /** AI 機能の状態と利用可能エージェント一覧およびタスク履歴を取得する（制限モード等で無効な場合は `enabled: false`）。 */
  async agents(refresh = false, session = false): Promise<{ catalogPending?: boolean; enabled: boolean; reason?: string; scenario?: string; entry?: string; agents: AgentCatalogView; tasks: AgentTaskView[] }> {
    return (await this.request<{ catalogPending?: boolean; enabled: boolean; reason?: string; scenario?: string; entry?: string; agents: AgentCatalogView; tasks: AgentTaskView[] }>("GET", `/agents${refresh ? "?refresh=1" : session ? "?view=session" : ""}`)).data;
  }

  async agentCatalog(): Promise<AgentCatalogView> {
    return (await this.request<{ agents: AgentCatalogView }>("GET", "/agents?view=catalog")).data.agents;
  }

  /** プロジェクト外のローカル添付ファイルをサーバーの一時領域へアップロードし、送信用添付 ID を取得する。 */
  async uploadAgentAttachment(file: File): Promise<{ id: string; name: string; kind: import("@liminalia/editor/agent-types").PromptAttachmentKind; mimeType: string; bytes: number }> {
    const q = new URLSearchParams({ name: file.name || "attachment", ...(file.type ? { mime: file.type } : {}) });
    const res = await fetch(`${this.base}/agents/attachments?${q}`, { method: "POST", headers: languageHeader(), body: file });
    const data = (await res.json().catch(() => {
      // 非 JSON レスポンスの場合は null とし、直後の res.ok チェックでエラー送出する
      return null;
    })) as ({ id: string; name: string; kind: import("@liminalia/editor/agent-types").PromptAttachmentKind; mimeType: string; bytes: number } | { error?: string }) | null;
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? S.uploadFailed);
    return data as { id: string; name: string; kind: import("@liminalia/editor/agent-types").PromptAttachmentKind; mimeType: string; bytes: number };
  }

  /** 選択された複数エージェント（構成）に対して同一プロンプトの依頼タスクを並列開始する。 */
  async startAgents(prompt: string, agents: readonly (string | { id: string; options?: Record<string, string> })[], target?: NonNullable<AgentTaskView["target"]> & { /** 対象行範囲のシナリオ本文を保存済みファイルから抽出してプロンプトに自動添付するか（`line` 指定時のみ有効）。 */ attach?: boolean }, blind = false, thread?: string, /** 複数ターゲットまたはシナリオ外ターゲットを含む場合のターゲット配列（`attach: true` の行範囲は本文を自動添付）。 */ targets?: readonly (import("@liminalia/editor/agent-targets").TaskTargetItem & { attach?: boolean })[], /** アップロード済み外部添付ファイルの ID 配列。 */ attachments?: readonly string[], /** キャラクターの視点・記憶を引き継いで実行する場合のキャラクター指定。 */ character?: import("@liminalia/editor/agent-types").CharacterAsk): Promise<AgentTaskView[]> {
    await this.beforeAgentTask?.();
    if (this.phoneLan) agents = agents.map((a) => typeof a === "string" ? a : { ...a, options: { ...a.options, approvals: "ask" } });
    const requestId = globalThis.crypto?.randomUUID?.() ?? `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return (await this.request<{ tasks: AgentTaskView[] }>("POST", "/agents/tasks", { prompt, agents, requestId, ...(target ? { target } : {}), ...(targets && targets.length > 0 ? { targets } : {}), ...(attachments && attachments.length > 0 ? { attachments } : {}), ...(blind ? { blind: true } : {}), ...(thread ? { thread } : {}), ...(character ? { character } : {}) })).data.tasks;
  }

  /** 読み取り専用の相談リクエストを送信する（作業コピーは作成せず、進捗と結果は依頼と同じタスク一覧および `agent-task` 通知で配信される）。 */
  async consult(body: import("@liminalia/editor/agent-types").ConsultRequestBody): Promise<AgentTaskView[]> {
    const requestId = body.requestId ?? (globalThis.crypto?.randomUUID?.() ?? `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
    return (await this.request<{ tasks: AgentTaskView[] }>("POST", "/agents/consult", { ...body, requestId })).data.tasks;
  }

  /** 「キャラクターに聞く」の対象行へゲーム開始位置から到達可能かを判定する（保存済みシナリオ基準、コマンドを持たない行は後続行で判定）。 */
  async characterReach(file: string, line: number): Promise<boolean> {
    return (await this.request<{ reached: boolean }>("POST", "/agents/character/reach", { file, line })).data.reached;
  }

  /** 既存の AI タスクに対して操作（承認応答、中止、追加指示、反映、破棄、削除、再チェック、適用済み記録、ルール削除、承認レベル変更）を実行する。 */
  async agentTask(id: string, action: "answer" | "cancel" | "follow-up" | "adopt" | "discard" | "remove" | "recheck" | "applied" | "rule-remove" | "set-approval", extra: { approval?: string; option?: string; /** 承認応答時に「この依頼の間は許可」の一時ルールとして記憶させる指定。 */ remember?: "request"; /** 削除する依頼単位承認ルールの ID（`rule-remove` 用）。 */ rule?: string; /** スレッド途中で切り替える新しい承認レベル（`set-approval` 用）。 */ approvalLevel?: "" | "ask" | "all"; text?: string; paths?: string[]; /** 相談提案のエディタ適用完了フラグ（`applied` 用、null で解除）。 */ how?: "insert" | "replace" | null; /** 部分反映するシナリオ差分ハンクのインデックス指定（ファイルパス → ハンク番号配列）および差分取得時の `updated` タイムスタンプ。 */ picks?: Record<string, number[]>; stamp?: string; /** 追加指示（`follow-up`）時に付与するターゲット配列。 */ targets?: readonly (import("@liminalia/editor/agent-targets").TaskTargetItem & { attach?: boolean })[]; /** 追加指示（`follow-up`）時に添付する外部ファイル ID 配列。 */ attachments?: readonly string[]; /** 追加指示（`follow-up`）時に切り替える実行エージェント指定。 */ agent?: string | import("@liminalia/editor/agent-types").AgentPick } = {}): Promise<AgentTaskView | null> {
    if (action === "follow-up") await this.beforeAgentTask?.();
    return (await this.request<{ task?: AgentTaskView }>("POST", "/agents/task", { id, action, ...extra })).data.task ?? null;
  }

  /** タスクの作業コピーと依頼開始時点のストーリーマップ差分（追加・削除されたシーンと遷移エッジ）を取得する。 */
  async agentDraftMap(id: string): Promise<import("@liminalia/editor/agent-types").AgentDraftMap> {
    return (await this.request<import("@liminalia/editor/agent-types").AgentDraftMap>("GET", `/agents/map?id=${encodeURIComponent(id)}`)).data;
  }

  /** タスクの作業コピー上で指定位置からの「ここからテストプレイ」用一時セーブを生成し、セーブ ID と開始位置を返す。 */
  async agentPlay(id: string, at?: { file: string; line?: number }): Promise<AgentPlayResult> {
    return (await this.request<AgentPlayResult>("POST", "/agents/play", { id, ...(at ? { file: at.file, ...(at.line !== undefined ? { line: at.line } : {}) } : {}) })).data;
  }

  /**
   * タスクの変更をプロジェクトへ反映する（`agentTask` の `adopt` アクションの拡張レスポンス版）。
   * 返り値の `undo` は反映直前のバックアップ ID（書き込みファイルがない場合は null）で、完了トーストの「元に戻す」から `undoAgentAdopt` に渡す。
   */
  async adoptAgentTask(id: string, extra: { paths?: string[]; picks?: Record<string, number[]>; stamp: string }): Promise<{ task: AgentTaskView | null; undo: string | null; assets?: AssetAdoptResult }> {
    const r = await this.request<{ task?: AgentTaskView; undo?: string | null; assets?: AssetAdoptResult; error?: string }>("POST", "/agents/task", { id, action: "adopt", ...extra });
    // 差分取得後にタスクが更新された等の競合（409）はエラーメッセージ付きの ApiError として送出する
    if (r.status === 409) throw new ApiError(409, r.data.error ?? id);
    return { task: r.data.task ?? null, undo: r.data.undo ?? null, ...(r.data.assets ? { assets: r.data.assets } : {}) };
  }

  /**
   * 直前の変更反映をバックアップから元に戻す（`id` はタスク ID、`undo` は反映時のバックアップ ID）。
   * 反映後に手動編集されていたり後続ターンが進行していた場合は 409 / 404 の ApiError で拒否される。
   */
  async undoAgentAdopt(id: string, undo: string): Promise<{ task: AgentTaskView; files: string[]; assets: string[] }> {
    const r = await this.request<{ task: AgentTaskView; files: string[]; assets: string[]; error?: string }>("POST", "/agents/adopt/undo", { id, undo });
    if (r.status === 409) throw new ApiError(409, r.data.error ?? id);
    return r.data;
  }

  async pausedAgents(): Promise<PausedAgent[]> {
    return (await this.request<{ pauses: PausedAgent[] }>("GET", "/agents/pauses")).data.pauses;
  }

  async resumeAgent(id: string, revision: string): Promise<boolean> {
    return (await this.request<{ resumed: boolean }>("POST", "/agents/resume", { id, revision })).data.resumed;
  }

  /** 指定エージェントの選択可能オプション一覧とログイン状態を 1 回のリクエストでまとめて取得する（同一エージェントの二重起動を防ぐ）。 */
  async agentProbe(id: string, refresh = false): Promise<{ options: import("@liminalia/editor/agent-types").AgentOption[]; login: import("@liminalia/editor/agent-types").LoginState }> {
    const data = (await this.request<{ options: import("@liminalia/editor/agent-types").AgentOption[]; login?: import("@liminalia/editor/agent-types").LoginState }>("GET", `/agents/options?id=${encodeURIComponent(id)}${refresh ? "&refresh=1" : ""}`)).data;
    return { options: data.options, login: data.login ?? "unknown" };
  }

  /** 指定エージェントの選択可能オプション一覧（モデル・思考の深さ・モードなど、非対応時は空配列）を取得する。 */
  async agentOptions(id: string): Promise<import("@liminalia/editor/agent-types").AgentOption[]> {
    return (await this.agentProbe(id)).options;
  }

  /** 指定エージェントのログイン状態（`ok` / `required` / `unknown`、`refresh` で再確認）を取得する。 */
  async agentLogin(id: string, refresh = false): Promise<import("@liminalia/editor/agent-types").LoginState> {
    return (await this.agentProbe(id, refresh)).login;
  }

  /** タスク内の単一ファイルについて、基準時点（`base`）・現在のプロジェクト（`mine`）・作業コピー（`theirs`）の各テキストを取得する。 */
  async agentDiff(id: string, path: string): Promise<{ base: string | null; mine: string | null; theirs: string | null; /** 部分反映済みファイルにおける直近の反映結果テキスト（残り差分はこの `taken` と `theirs` の比較になる）。 */ taken?: string }> {
    const r = await this.request<{ base: string | null; mine: string | null; theirs: string | null; taken?: string; error?: string }>("GET", `/agents/diff?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`);
    if (r.status === 409) throw new ApiError(409, r.data.error ?? id);
    return r.data;
  }

  /**
   * LAN 接続したスマートフォン向けのタスク一覧・状態取得（エージェントカタログは返さない）。
   * スマートフォンから利用できる AI エンドポイントはこの `/agents/phone/...` 配下のみに制限され（承認応答・差分確認・反映・破棄・中止）、ローカルコマンドの新規起動は行えない（src/phone-agents.ts）。
   */
  async phoneAgents(): Promise<{ enabled: boolean; reason?: string; scenario: string; tasks: AgentTaskView[] }> {
    return (await this.request<{ enabled: boolean; reason?: string; scenario: string; tasks: AgentTaskView[] }>("GET", "/agents/phone/tasks")).data;
  }

  /** スマートフォン向けにタスク内の変更ファイルの 3-way テキストを取得する（当該タスクの変更リストに含まれるファイルのみ取得可能）。 */
  async phoneAgentDiff(id: string, path: string): Promise<{ base: string | null; mine: string | null; theirs: string | null; taken?: string }> {
    const r = await this.request<{ base: string | null; mine: string | null; theirs: string | null; taken?: string; error?: string }>("GET", `/agents/phone/diff?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`);
    if (r.status === 409) throw new ApiError(409, r.data.error ?? id);
    return r.data;
  }

  /**
   * スマートフォンからタスク操作（承認応答・中止・反映・破棄）を実行する（反映対象はサーバー側でシナリオの追加・変更のみに限定される）。
   * 状態競合時（409）はエラー理由付きの ApiError を送出する。
   */
  async phoneAgentTask(action: "answer" | "cancel" | "adopt" | "discard", body: { id: string; approval?: string; option?: string; stamp?: string }): Promise<AgentTaskView | null> {
    const r = await this.request<{ task?: AgentTaskView; error?: string }>("POST", `/agents/phone/${action}`, body);
    if (r.status === 409) throw new ApiError(409, r.data.error ?? action);
    return r.data.task ?? null;
  }

  /** ローカルコマンドをカスタムエージェント（ACP または CLI プロトコル）として登録する。 */
  async addAgent(agent: { name: string; protocol: "acp" | "cli"; command: string; args: string[] }): Promise<void> {
    await this.request("POST", "/agents/local", agent);
  }

  /** ローカルコマンドとして追加されたカスタムエージェントの登録を解除する。 */
  async removeAgent(id: string): Promise<boolean> {
    return (await this.request<{ removed: boolean }>("POST", "/agents/local/remove", { id })).data.removed;
  }

  /** AI に送信されるシステム前置きの全文（相談モードまたは依頼モード）を取得する。 */
  async preface(kind: "consult" | "task"): Promise<string> {
    return (await this.request<{ text: string }>("GET", `/agents/preface?kind=${kind}`)).data.text;
  }

  /** 参照資料ファイル（プロジェクト相対パス）の種別とファイルサイズ一覧を取得する。 */
  async referenceInfo(paths: readonly string[]): Promise<import("../protocol.ts").ReferenceInfo[]> {
    return (await this.request<{ info: import("../protocol.ts").ReferenceInfo[] }>("GET", `/agents/reference-info?paths=${encodeURIComponent(paths.join("\n"))}`)).data.info;
  }

  /** 世界観・用語の自動抽出（Lore Harvest）の現在の状態を取得する。 */
  async loreHarvest(signal?: AbortSignal): Promise<LoreState> {
    return this.loreRequest("GET", "", undefined, signal);
  }

  async extractLore(scope: LoreScope, agent: string, signal: AbortSignal): Promise<LoreState> {
    return this.loreRequest("POST", "/run", { scope, agent }, signal);
  }

  async ignoreLore(id: string, ignored: boolean): Promise<LoreState> {
    return this.loreRequest("POST", "/ignore", { id, ignored });
  }

  async applyLore(edits: readonly LoreEdit[]): Promise<LoreState & { undo: string | null }> {
    return this.loreRequest("POST", "/apply", { edits });
  }

  private async loreRequest<T>(method: string, action: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const result = await this.request<T & { error?: string }>(method, "/agents/lore-harvest" + action, body, signal);
    if (result.status === 409) throw new ApiError(result.status, result.data.error ?? S.agents.loreHarvest.undoConflict);
    return result.data;
  }

  async setReviewApproval(routine: AiRoutine, allow: boolean, instructions = ""): Promise<RoutinesState> {
    const result = await this.request<RoutinesState>("POST", "/agents/routines/approval", { routine, allow, instructions });
    if (result.status === 409) throw new ApiError(409, S.agents.routines.changed);
    return result.data;
  }

  async agentRoutines(): Promise<RoutinesState> {
    return (await this.request<RoutinesState>("GET", "/agents/routines")).data;
  }

  /** 保存済みの定期実行スケジュールを開始する（完了は待たずに即時応答し、開始見送り時は理由を返す。結果は `agentRoutines` で取得）。 */
  async runAgentRoutine(id: string, trigger: RunTrigger): Promise<{ started: true } | { started: false; reason: "busy" | "recent" | "disabled" }> {
    return (await this.request<{ started: true } | { started: false; reason: "busy" | "recent" | "disabled" }>("POST", "/agents/routines/run", { id, trigger })).data;
  }

  /** 定期実行の指摘項目の無視状態を更新する（`ignore: false` で無視解除）。 */
  async ignoreRoutineFinding(finding: string, ignore: boolean): Promise<RoutinesState> {
    return (await this.request<RoutinesState>("POST", "/agents/routines/ignore", { finding, ignore })).data;
  }

  /** AI テストプレイの実行履歴一覧・無視した反応・実行中ジョブの状態を取得する。 */
  async playtests(signal?: AbortSignal): Promise<PlaytestsState> {
    return (await this.request<PlaytestsState>("GET", "/agents/playtests", undefined, signal)).data;
  }

  /** 指定 ID の AI テストプレイ詳細データと現在のシナリオからの行移動・変更情報を取得する。 */
  async playtest(id: string, signal?: AbortSignal): Promise<PlaytestRunView> {
    return (await this.request<PlaytestRunView>("GET", `/agents/playtests/run?id=${encodeURIComponent(id)}`, undefined, signal)).data;
  }

  /** 実行中の AI テストプレイについて `since` 以降の増分データを取得する（完了済みの場合は全量を返す）。 */
  async playtestDelta(
    id: string,
    since: { pages: number; reactions: number; choices: number; turns: number; handoffs: number; retries: number; memoEdits?: number; rev?: number },
    signal?: AbortSignal,
  ): Promise<PlaytestRunView | PlaytestRunDelta> {
    const q = new URLSearchParams({
      id,
      pages: String(since.pages),
      reactions: String(since.reactions),
      choices: String(since.choices),
      turns: String(since.turns),
      handoffs: String(since.handoffs),
      retries: String(since.retries),
      ...(since.memoEdits !== undefined ? { memoEdits: String(since.memoEdits) } : {}),
      ...(since.rev !== undefined ? { rev: String(since.rev) } : {}),
    });
    return (await this.request<PlaytestRunView | PlaytestRunDelta>("GET", `/agents/playtests/run?${q}`, undefined, signal)).data;
  }

  /** テストプレイ記録の指定ステージ状態スナップショット（プレイ順プレビュー用の `StageState`）を取得する。 */
  async playtestScene(id: string, index: number): Promise<StageState> {
    return (await this.request<StageState>("GET", `/agents/playtests/scene?id=${encodeURIComponent(id)}&i=${index}`)).data;
  }

  async characterKnowledge(at: KnowledgePlace, agent: string | null, signal: AbortSignal): Promise<KnowledgeResult | null> {
    if (agent !== null) return (await this.request<KnowledgeResult>("POST", "/agents/character-knowledge", { ...at, agent }, signal)).data;
    const query = new URLSearchParams({ file: at.file, line: String(at.line) });
    return (await this.request<KnowledgeResult | null>("GET", `/agents/character-knowledge?${query}`, undefined, signal)).data;
  }

  /** AI テストプレイを開始する（完了は待たずに即時応答し、他ジョブ実行中は `busy` を返す）。 */
  async startPlaytest(body: PlaytestStartBody): Promise<{ started: true; id: string } | { started: false; reason: "busy" }> {
    return (await this.request<{ started: true; id: string } | { started: false; reason: "busy" }>("POST", "/agents/playtests/start", body)).data;
  }

  /** 失敗または中止された AI テストプレイを最後のセッション引き継ぎ地点から再開する（他ジョブ実行中は `busy` を返す）。 */
  async resumePlaytest(id: string): Promise<{ started: true; id: string; ended?: true } | { started: false; reason: "busy" }> {
    return (await this.request<{ started: true; id: string; ended?: true } | { started: false; reason: "busy" }>("POST", "/agents/playtests/resume", { id })).data;
  }

  /** 実行中の AI テストプレイを一時停止する（次の区切り手前で待機し、セッションを保ったまま再開可能）。 */
  async pausePlaytest(id: string): Promise<PlaytestsState> {
    return (await this.request<PlaytestsState>("POST", "/agents/playtests/pause", { id })).data;
  }

  /** 一時停止中の AI テストプレイを再開する。 */
  async unpausePlaytest(id: string): Promise<PlaytestsState> {
    return (await this.request<PlaytestsState>("POST", "/agents/playtests/unpause", { id })).data;
  }

  /** 実行中の AI テストプレイを中止する（中止時点までに取得した反応ログは保持される）。 */
  async cancelPlaytest(id: string): Promise<PlaytestsState> {
    return (await this.request<PlaytestsState>("POST", "/agents/playtests/cancel", { id })).data;
  }

  /** AI テストプレイの反応項目の無視状態を更新する（`ignore: false` で無視解除）。 */
  async ignorePlaytestReaction(reaction: string, ignore: boolean): Promise<PlaytestsState> {
    return (await this.request<PlaytestsState>("POST", "/agents/playtests/ignore", { reaction, ignore })).data;
  }

  /** AI テストプレイの実行記録を削除する。 */
  async removePlaytest(id: string): Promise<PlaytestsState> {
    return (await this.request<PlaytestsState>("POST", "/agents/playtests/remove", { id })).data;
  }

  /** AI テストプレイの多観点シナリオ評価（S+〜D ランクおよび 6 観点レーダーチャート）を生成する。 */
  async evaluatePlaytest(id: string): Promise<PlaytestEvaluation> {
    return (await this.request<PlaytestEvaluation>("POST", "/agents/playtests/evaluate", { id })).data;
  }

  /** テストプレイ完了後の AI 読者へメッセージを送り、応答と会話履歴を受け取る。 */
  async chatPlaytest(id: string, text: string): Promise<{ reply: PlaytestChatMessage; chat: PlaytestChatMessage[] }> {
    return (await this.request<{ reply: PlaytestChatMessage; chat: PlaytestChatMessage[] }>("POST", "/agents/playtests/chat", { id, text })).data;
  }

  /** テストプレイ完了後の AI 読者とのチャット履歴をリセットする。 */
  async resetPlaytestChat(id: string): Promise<{ ok: true }> {
    return (await this.request<{ ok: true }>("POST", "/agents/playtests/chat/reset", { id })).data;
  }

  /** 分割実行プランを作成する（親エージェントによるサブタスク分割を開始し、完了を待たず親タスク記録を返す）。 */
  async startPlan(req: { prompt: string; agent: string | { id: string; options?: Record<string, string> }; target?: { file: string; line?: number; to?: number; label?: string } }): Promise<AgentTaskView> {
    await this.beforeAgentTask?.();
    return (await this.request<{ task: AgentTaskView }>("POST", "/agents/plan", req)).data.task;
  }

  /** 分割実行プランの内容を更新する（確認フェーズでは全項目、実行開始後は未開始のサブタスクと同時実行数のみ変更可能）。 */
  async updatePlan(id: string, change: { jobs?: import("@liminalia/editor/agent-types").PlanJob[]; parallel?: number }): Promise<AgentTaskView> {
    return (await this.request<{ task: AgentTaskView }>("POST", "/agents/plan/update", { id, ...change })).data.task;
  }

  /** 確認済みの分割実行プラン（または一時停止中の残りサブタスク）の実行を開始する。 */
  async startPlanJobs(id: string): Promise<AgentTaskView> {
    await this.beforeAgentTask?.();
    return (await this.request<{ task: AgentTaskView }>("POST", "/agents/plan/start", { id })).data.task;
  }

  /** 進行中の分割実行プラン全体を中止する。 */
  async stopPlan(id: string): Promise<AgentTaskView> {
    return (await this.request<{ task: AgentTaskView }>("POST", "/agents/plan/stop", { id })).data.task;
  }

  /** 分割実行プラン内で失敗または中止された特定のサブタスクのみを再実行する。 */
  async retryPlanJob(id: string, job: number): Promise<AgentTaskView> {
    await this.beforeAgentTask?.();
    return (await this.request<{ task: AgentTaskView }>("POST", "/agents/plan/retry", { id, job })).data.task;
  }

  /** タスクの作業コピー内で追加・変更されたアセットの件数を取得する。 */
  async agentAssetCount(id: string): Promise<number> {
    const data = (await this.request<{ count: number } | AssetChangeList>("GET", `/agents/assets?id=${encodeURIComponent(id)}&count=1`)).data;
    return "count" in data ? data.count : data.items.length;
  }

  async agentAssets(id: string): Promise<AssetChangeList> {
    return (await this.request<AssetChangeList>("GET", `/agents/assets?id=${encodeURIComponent(id)}`)).data;
  }

  /** タスクの作業コピー内アセット（画像・音声）のプレビュー取得 URL を返す（`stamp` はキャッシュバスティング用の更新時刻）。 */
  agentAssetUrl(id: string, path: string, stamp: number): string {
    return `${this.base}/agents/assets/file?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}&v=${stamp}`;
  }

  /** 選択したアセット変更をプロジェクト本体へ反映する（`scenario: true` の場合はシナリオ変更も同時反映。実行中タスクやシンボリックリンクは 409 で拒否）。 */
  async adoptAgentAssets(req: AssetAdoptRequest): Promise<AssetAdoptResult & { /** 反映直前のバックアップ ID（書き込みファイルがない場合は null）。 */ undo?: string | null }> {
    const r = await this.request<AssetAdoptResult & { undo?: string | null; error?: string }>("POST", "/agents/assets/adopt", req);
    if (r.status === 409) throw new ApiError(409, r.data.error ?? req.id);
    return r.data;
  }

  /** タスクの作業コピーディレクトリを OS のファイラ（Finder / Explorer）で開く。 */
  async revealAgentWorkcopy(id: string): Promise<void> {
    await this.request("POST", "/agents/reveal", { id });
  }

  /** 上書き反映したアセットをゴミ箱内のバックアップから復元し、上書き後の新ファイルをゴミ箱へ戻す。 */
  async restoreAgentAsset(id: string, path: string): Promise<{ restored: string }> {
    const r = await this.request<{ restored: string; error?: string }>("POST", "/agents/assets/restore", { id, path });
    if (r.status === 409) throw new ApiError(409, r.data.error ?? path);
    return r.data;
  }

  async trash(): Promise<TrashEntry[]> {
    return (await this.request<TrashEntry[]>("GET", "/trash")).data;
  }

  /** ゴミ箱内のアイテムを元の場所へ復元する（復元先に同名ファイルが存在する場合は 409 の ApiError を送出）。 */
  async restoreAsset(id: string): Promise<{ restored: string[] }> {
    const r = await this.request<{ restored: string[] } & { error?: string }>("POST", "/assets/restore", { id });
    if (r.status === 409) throw new ApiError(409, r.data.error ?? id);
    return r.data;
  }

  async makeAssetFolder(kind: string, path: string): Promise<void> {
    await this.request("POST", "/assets/folder", { kind, path });
  }

  /** 未揃いのアセット・立ち絵差分・ボイスの発注リストを `exports/asset-requests.csv` に書き出す。 */
  async writeAssetRequests(): Promise<AssetRequestsResult> {
    return (await this.request<AssetRequestsResult>("POST", "/assets/requests", {})).data;
  }

  /** アセット発注リスト CSV のブラウザダウンロード用 URL を返す。 */
  assetRequestsUrl(): string {
    return `${this.base}/assets/requests.csv${studioLanguage() === "en" ? "?lang=en" : ""}`;
  }

  /** テンプレート同梱のサンプルアセット（CC0）をプロジェクトのアセットディレクトリへコピーする（既存ファイルは上書きしない）。 */
  async addSampleAssets(): Promise<SampleAssetsResult> {
    return (await this.request<SampleAssetsResult>("POST", "/assets/samples", {})).data;
  }

  async revealAssetFolder(kind: string, path: string): Promise<void> {
    await this.request("POST", "/assets/reveal", { kind, path });
  }

  async revealAssetFile(kind: string, path: string): Promise<void> {
    await this.request("POST", "/assets/reveal-file", { kind, path });
  }

  async revealScenarioFolder(file: string): Promise<void> {
    await this.request("POST", "/files/reveal", { file });
  }

  async createFile(file: string, text?: string): Promise<void> {
    await this.request("POST", "/files/create", text === undefined ? { file } : { file, text });
  }

  async duplicateFile(from: string, to: string): Promise<void> {
    await this.request("POST", "/files/duplicate", { from, to });
  }

  async renameFile(from: string, to: string): Promise<ScenarioRenameResult> {
    return (await this.request<ScenarioRenameResult>("POST", "/files/rename", { from, to })).data;
  }

  async moveScenes(file: string, labels: string[], to: string): Promise<SceneMoveResult> {
    return (await this.request<SceneMoveResult>("POST", "/scenes/move", { file, labels, to })).data;
  }

  async renameLabel(file: string, from: string, to: string): Promise<LabelRenameResult> {
    return (await this.request<LabelRenameResult>("POST", "/labels/rename", { file, from, to })).data;
  }

  async trashFile(file: string): Promise<AssetTrashResult> {
    return (await this.request<AssetTrashResult>("POST", "/files/trash", { file })).data;
  }

  /** ビルド用アプリアイコンのプレビュー URL を返す（`path` 省略時は `liminalia.json` の `build.icon`、`v` はキャッシュ更新用パラメータ）。 */
  iconUrl(path?: string, v = 0): string {
    const q = new URLSearchParams({ ...(path ? { path } : {}), v: String(v) });
    return `${this.base}/icon?${q}`;
  }

  /** プロジェクト設定と競合検出用のハッシュ（`setSettings` の `baseHash`）を取得する。 */
  async settings(): Promise<{ settings: ProjectSettings; hash: string; restart?: boolean }> {
    return (await this.request<{ settings: ProjectSettings; hash: string; restart?: boolean }>("GET", "/settings")).data;
  }

  /** プロジェクト設定を保存する（読み取り後に外部変更されていた場合は書き込まず `ok: false` と最新設定を返す）。 */
  async setSettings(settings: ProjectSettings, baseHash: string): Promise<({ ok: true; hash: string } & SettingsResult) | { ok: false; current: PartRead<ProjectSettings> }> {
    return this.tracked("project", ["@config"], async () => (await this.request<({ ok: true; hash: string } & SettingsResult) | { ok: false; current: PartRead<ProjectSettings> }>("POST", "/settings", { settings, baseHash })).data);
  }

  /** 指定言語の翻訳データを CSV または XLIFF 形式でエクスポートし、出力ファイルパスを返す。 */
  async exportTranslation(lang: string, format: "csv" | "xliff"): Promise<{ path: string }> {
    return (await this.request<{ path: string }>("POST", "/i18n/export", { lang, format })).data;
  }

  async importTranslation(lang: string, text: string): Promise<{ applied: number; changedSource: number; unknown: number; rejected?: unknown[] }> {
    return (await this.request<{ applied: number; changedSource: number; unknown: number; rejected?: unknown[] }>("POST", "/i18n/import", { lang, text })).data;
  }

  async exportVoiceScript(): Promise<{ folder: string; lines: number; speakers: number; missing: number }> {
    return (await this.request<{ folder: string; lines: number; speakers: number; missing: number }>("POST", "/voice-script", {})).data;
  }

  /** 指定した診断コードの重要度を `liminalia.json` の `check.severity` に保存する（null で個別設定を削除、`"off"` で非表示化）。 */
  async setCheckSeverity(code: string, level: "error" | "warning" | "info" | "off" | null): Promise<void> {
    await this.request("POST", "/check/severity", { code, level });
  }

  /** シーンごとのメタ情報マップ（`liminalia.json` の `scenes`: `ファイル` または `ファイル#ラベル` → `{ pov, date, place, ... }`）を取得する。 */
  async scenes(): Promise<Record<string, Record<string, unknown>>> {
    return (await this.request<{ scenes: Record<string, Record<string, unknown>> }>("GET", "/scenes")).data.scenes;
  }

  /** 指定シーンの `pov` / `date` / `place` を更新する（空文字列の項目は削除し、その他のカスタム項目は維持する）。 */
  async setSceneInfo(key: string, info: { pov: string; date: string; place: string }): Promise<void> {
    await this.request("POST", "/scenes", { key, info });
  }

  /** 校正用のシナリオ本文一覧を `exports/script` に書き出す（テキストまたは HTML 形式）。 */
  async exportScript(format: "text" | "html"): Promise<{ folder: string; files: number; lines: number }> {
    return (await this.request<{ folder: string; files: number; lines: number }>("POST", "/script-export", { format })).data;
  }

  async extra(): Promise<{ extra: ExtraConfig; shown: string[]; hash: string }> {
    return (await this.request<{ extra: ExtraConfig; shown: string[]; hash: string }>("GET", "/extra")).data;
  }

  /** エクストラ（おまけ）設定を保存する（読み取り後に外部変更されていた場合は書き込まず `ok: false` と最新設定を返す）。 */
  async setExtra(extra: ExtraConfig, baseHash: string): Promise<PartWrite<ExtraConfig>> {
    return this.tracked("project", ["@config"], async () => (await this.request<PartWrite<ExtraConfig>>("POST", "/extra", { extra, baseHash })).data);
  }

  async translationStatus(): Promise<TranslationStatus> {
    return (await this.request<TranslationStatus>("GET", "/i18n")).data;
  }

  async translation(lang: string): Promise<TranslationView> {
    return (await this.request<TranslationView>("GET", `/i18n/file?lang=${encodeURIComponent(lang)}`)).data;
  }

  /** 指定言語の翻訳ファイルを保存する（`baseHash` は取得時の `TranslationView.hash`。外部変更時は `ok: false` と最新データを返す）。 */
  async writeTranslation(lang: string, file: TranslationFile, baseHash: string | null): Promise<PartWrite<TranslationView>> {
    return this.tracked("project", [`@lang/${lang}`], async () => (await this.request<PartWrite<TranslationView>>("PUT", "/i18n/file", { lang, file, baseHash })).data);
  }

  /** 対応言語リストを保存する（外部変更時は `ok: false` と最新の配列を返す）。 */
  async setLanguages(languages: string[], baseHash: string): Promise<PartWrite<string[]>> {
    return this.tracked("project", ["@config"], async () => (await this.request<PartWrite<string[]>>("POST", "/i18n/languages", { languages, baseHash })).data);
  }

  async plugins(): Promise<PluginList> {
    return (await this.request<PluginList>("GET", "/plugins")).data;
  }

  /** プラグインリストを保存する（外部変更時は `ok: false` と最新の配列を返す）。 */
  async setPlugins(plugins: string[], baseHash: string): Promise<PartWrite<string[]>> {
    return (await this.request<PartWrite<string[]>>("POST", "/plugins", { plugins, baseHash })).data;
  }

  /**
   * 文字列配列の設定（対応言語やプラグイン一覧）に変換関数 `change` を適用して保存する。
   * ハッシュ競合が発生した場合は最新配列に対して同じ変換を再適用して 1 回だけリトライし、再度競合した場合は例外を送出する。
   */
  async updateList(write: (list: string[], baseHash: string) => Promise<PartWrite<string[]>>, list: readonly string[], hash: string, change: (list: string[]) => string[]): Promise<void> {
    let r = await write(change([...list]), hash);
    if (!r.ok) r = await write(change([...r.current.value]), r.current.hash ?? "");
    if (!r.ok) throw new ApiError(409, S.merge.busy);
  }

  /** `plugins/<name>` にサンプルコード入りのローカルプラグインを新規生成して登録し、その指定文字列（`./plugins/<name>`）を返す。 */
  async createPlugin(name: string, parts: PluginPart[], template: PluginTemplate = "basic"): Promise<string> {
    return (
      await this.request<{ spec: string }>("POST", "/plugins/create", {
        name,
        parts,
        ...(template === "basic" ? {} : { template }),
      })
    ).data.spec;
  }

  async updatePlugin(spec: string, change: { name?: string; description?: string }): Promise<void> {
    await this.request("POST", "/plugins/update", { spec, ...change });
  }

  async revealPlugin(spec: string): Promise<void> {
    await this.request("POST", "/plugins/reveal", { spec });
  }

  /** 公式プラグインカタログの一覧と現在のプロジェクトへの導入状態を取得する。 */
  async catalogPlugins(): Promise<CatalogPluginInfo[]> {
    return (await this.request<CatalogPluginInfo[]>("GET", "/plugins/catalog")).data;
  }

  /** 公式プラグインを `plugins/<id>` にコピーして登録する（導入済みの場合は上書き更新、再起動後に有効化）。 */
  async installPlugin(id: string): Promise<CatalogInstallResult> {
    return (await this.request<CatalogInstallResult>("POST", "/plugins/install", { id })).data;
  }

  /** セットアップガイドを持つ導入済みプラグインのステップ進行状況一覧を取得する。 */
  async pluginGuides(): Promise<PluginGuideSummary[]> {
    return (await this.request<PluginGuideSummary[]>("GET", "/plugins/guides")).data;
  }

  /** 指定プラグインのセットアップガイド（本文・画像・各ステップの完了状態、ガイドがない場合は null）を取得する。 */
  async pluginGuide(spec: string): Promise<PluginGuideResult | null> {
    return (await this.request<PluginGuideResult | null>("GET", `/plugins/guide?spec=${encodeURIComponent(spec)}`)).data;
  }

  /** セットアップガイドの指定ステップの完了状態を更新する。 */
  async setPluginGuideStep(spec: string, step: string, done: boolean): Promise<PluginGuideResult> {
    return (await this.request<PluginGuideResult>("POST", "/plugins/guide/step", { spec, step, done })).data;
  }

  /** セットアップガイドのファイル配置ステップで対象ディレクトリを作成し、OS のファイラで開く。 */
  async revealPluginGuideFolder(spec: string, step: string): Promise<void> {
    await this.request("POST", "/plugins/guide/reveal", { spec, step });
  }

  /** 公式カタログ上のプラグイン詳細ガイド（本文と画像、ガイドがない場合は null）を取得する。 */
  async catalogGuide(id: string): Promise<ShownGuide | null> {
    return (await this.request<ShownGuide | null>("GET", `/plugins/catalog/guide?id=${encodeURIComponent(id)}`)).data;
  }

  async ui(): Promise<UiConfig> {
    return (await this.request<{ ui: UiConfig }>("GET", "/ui")).data.ui;
  }

  /** ゲーム画面 UI 設定（`liminalia.json` の `ui`）と競合検出用ハッシュを取得する。 */
  async uiState(): Promise<{ ui: UiConfig; hash: string }> {
    return (await this.request<{ ui: UiConfig; hash: string }>("GET", "/ui")).data;
  }

  /** ゲーム画面 UI 設定を保存する（外部変更時は `ok: false` と最新設定を返す）。 */
  async setUi(ui: UiConfig, baseHash: string): Promise<PartWrite<UiConfig>> {
    return this.tracked("game", ["@config"], async () => (await this.request<PartWrite<UiConfig>>("POST", "/ui", { ui, baseHash })).data);
  }

  /** プロジェクト共通のコマンドデフォルト値（`liminalia.json` の `commandDefaults`）と競合検出用ハッシュを取得する。 */
  async commandDefaults(): Promise<PartRead<CommandDefaults>> {
    const { defaults, hash } = (await this.request<{ defaults: CommandDefaults; hash: string }>("GET", "/command-defaults")).data;
    return { value: defaults, hash };
  }

  /** コマンドデフォルト値を保存する（外部変更時は `ok: false` と最新設定を返す）。 */
  async setCommandDefaults(defaults: CommandDefaults, baseHash: string | null): Promise<PartWrite<CommandDefaults>> {
    return this.tracked("game", ["@config"], async () => (await this.request<PartWrite<CommandDefaults>>("POST", "/command-defaults", { defaults, ...(baseHash === null ? {} : { baseHash }) })).data);
  }

  /** 「ここからテストプレイ」用の一時セーブデータを開発サーバーに登録し、引き換え用の ID を受け取る（別オリジンのプレイヤーから `localStorage` を直接参照できないため）。 */
  async offerPlayFrom(offer: PlayFromOffer): Promise<string> {
    return (await this.request<{ id: string }>("POST", PLAY_FROM_ROUTE, offer)).data.id;
  }

  async uiThemes(): Promise<UiThemePreset[]> {
    return (await this.request<UiThemePreset[]>("GET", "/ui/themes")).data;
  }

  /** UI エディタと CSS エディタが読み書きするプロジェクトのカスタム CSS（`ui.css` の先頭ファイルまたは `ui/screens.css`）の内容とアセットディレクトリパスを取得する。 */
  async uiCss(): Promise<{ file: string; text: string; assets?: string }> {
    return (await this.request<{ file: string; text: string; assets?: string }>("GET", "/ui/css")).data;
  }

  /**
   * プロジェクトのカスタム CSS ファイルを全文保存する（未登録の場合は新規作成して `ui.css` に追加）。
   * `before` が現在のファイル内容と一致しない場合は書き込まず `ok: false` を返す。画面デザインタブの ⌘Z で CSS ファイルと `ui.css` の双方を Undo 可能。
   */
  async writeUiCss(text: string, before: string, file?: string): Promise<{ ok: boolean; file: string; text: string }> {
    const r = await this.request<{ ok: boolean; file: string; text: string; undo?: string }>("PUT", "/ui/css", { text, before, ...(file !== undefined ? { file } : {}) });
    if (r.status === 409) return { ok: false, file: r.data.file, text: r.data.text };
    this.journal(r.data.undo, "screens");
    return { ok: true, file: r.data.file, text: r.data.text };
  }

  /**
   * カスタム CSS ファイル内の単一プロパティ 1 行ルール（`セレクタ { プロパティ: 値; }`）を追加・更新・削除する（未登録時はファイルを作成して `ui.css` に追加）。
   * 画面デザインタブの ⌘Z で Undo 可能。
   */
  async setUiCssRules(edits: readonly CssRuleEdit[]): Promise<{ file: string; text: string }> {
    const r = (await this.request<{ file: string; text: string; undo?: string }>("POST", "/ui/css-rule", { edits })).data;
    this.journal(r.undo, "screens");
    return { file: r.file, text: r.text };
  }

  /** 標準システム画面の一覧とプレビュー表示対応状況を取得する。 */
  async screens(): Promise<ScreenInfo[]> {
    return (await this.request<ScreenInfo[]>("GET", "/screens")).data;
  }

  /** カスタマイズ可能な画面 HTML テンプレートの検証・補完ルールを取得する（未提供時は null）。 */
  async screenRules(): Promise<ScreenTemplateRules | null> {
    return (await this.request<ScreenTemplateRules | null>("GET", "/screens/rules")).data;
  }

  /** 指定システム画面のテンプレート HTML と画面スクリプト（`.js`）の内容・登録状況・競合プラグイン情報を取得する。 */
  async screenFiles(screen: string): Promise<ScreenFiles> {
    return (await this.request<ScreenFiles>("GET", `/screens/files?screen=${encodeURIComponent(screen)}`)).data;
  }

  /** 標準画面テンプレート（`parts` 指定時は該当パーツのみ）をプロジェクトへコピーして `ui.templates` に登録する（画面デザインタブの ⌘Z で Undo 可能）。 */
  async copyScreen(screen: string, parts?: readonly string[]): Promise<ScreenCopyResult> {
    const r = (await this.request<ScreenCopyResult>("POST", "/screens/copy", { screen, ...(parts && parts.length > 0 ? { parts } : {}) })).data;
    this.journal(r.undo, "screens");
    return r;
  }

  /** 指定システム画面の画面スクリプト（`.js`）のボイラープレートを作成する（画面デザインタブの ⌘Z で Undo 可能）。 */
  async addScreenScript(screen: string): Promise<{ file: string; text: string }> {
    const r = (await this.request<{ file: string; text: string; undo?: string }>("POST", "/screens/script", { screen })).data;
    this.journal(r.undo, "screens");
    return { file: r.file, text: r.text };
  }

  /** 画面テンプレート HTML または画面スクリプトを全文保存する（`before` と不一致の場合は書き込まず `ok: false` と最新内容を返す）。 */
  async writeScreenFile(screen: string, kind: "template" | "script", text: string, before: string): Promise<{ ok: boolean; file: string; text: string }> {
    const r = await this.request<{ ok: boolean; file: string; text: string; undo?: string }>("PUT", "/screens/file", { screen, kind, text, before });
    if (r.status === 409) return { ok: false, file: r.data.file, text: r.data.text };
    this.journal(r.data.undo, "screens");
    return { ok: true, file: r.data.file, text: r.data.text };
  }

  /** プロジェクトの画面テンプレートとエンジン標準テンプレートの差分情報（`lim screens diff` 相当）を取得する。 */
  async screenDiff(screen: string): Promise<ScreenDiffInfo> {
    return (await this.request<ScreenDiffInfo>("GET", `/screens/diff?screen=${encodeURIComponent(screen)}`)).data;
  }

  /** カスタマイズした画面テンプレートを標準画面に戻す（既存ファイルはバックアップ名にリネームして残し、⌘Z で Undo 可能）。 */
  async resetScreen(screen: string): Promise<ScreenResetResult> {
    const r = (await this.request<ScreenResetResult>("POST", "/screens/reset", { screen })).data;
    this.journal(r.undo, "screens");
    return r;
  }

  /**
   * UI テーマプリセットを適用する（同梱アセットをプロジェクトへコピーし、`ui` 設定を更新して新しい `UiConfig` を返す）。
   * ゲーム設定画面の ⌘Z で `ui` 設定・コピーしたアセット・ゴミ箱へ移動した旧テーマアセットを一括で Undo できる。
   */
  async applyTheme(id: string): Promise<UiConfig> {
    const r = (await this.request<{ ui: UiConfig; undo?: string }>("POST", "/ui/theme", { id })).data;
    this.journal(r.undo, "game");
    return r.ui;
  }

  /** 現在の UI 外観設定をプロジェクトローカルのカスタムテーマとして保存する（同名テーマが存在し `overwrite: false` の場合は `{ ok: false, exists }` を返す）。 */
  async saveTheme(name: string, overwrite = false): Promise<ThemeSaveResult> {
    return (await this.request<ThemeSaveResult>("POST", "/ui/theme/save", { name, overwrite })).data;
  }

  /** プロジェクトローカルのカスタムテーマをゴミ箱へ移動する（復元は `restoreAsset` を使用）。 */
  async trashTheme(id: string): Promise<AssetTrashResult> {
    return (await this.request<AssetTrashResult>("POST", "/ui/theme/trash", { id })).data;
  }

  async variables(): Promise<VariableInfo[]> {
    return (await this.request<VariableInfo[]>("GET", "/variables")).data;
  }

  async setVariable(path: string, value: Value | undefined, create = false): Promise<void> {
    await this.tracked("variables", ["@config"], async () => {
      const r = await this.request<{ error?: string }>("POST", "/variables/set", value === undefined ? { path, remove: true } : { path, value, create });
      if (r.status === 409) throw new ApiError(409, r.data.error ?? path);
    });
  }

  async renameVariable(from: string, to: string): Promise<{ files: string[] }> {
    return (await this.request<{ files: string[] }>("POST", "/variables/rename", { from, to })).data;
  }

  /** キャスト名・話者名のシナリオ内での使用箇所一覧を取得する。 */
  async castUsage(): Promise<CastUsage> {
    return (await this.request<CastUsage>("GET", "/cast/usage")).data;
  }

  /**
   * マクロ（`@define`）をリネームし、定義・呼び出し・インライン `{@マクロ}`・`commandDefaults` のキーを一括更新する（`lim rename macro` 相当）。
   * 同名の `@define` が複数ファイルに存在する場合は `file` で対象ファイルを指定し、その定義に対応する呼び出しのみを書き換える。
   */
  async renameMacro(from: string, to: string, file?: string): Promise<MacroRenameResult> {
    return (await this.request<MacroRenameResult>("POST", "/macros/rename", { from, to, ...(file !== undefined ? { file } : {}) })).data;
  }

  /** 指定マクロの呼び出し行一覧を取得する（ファイル名順・行番号順）。 */
  async macroUses(name: string): Promise<MacroUse[]> {
    return (await this.request<MacroUse[]>("GET", `/macro/uses?name=${encodeURIComponent(name)}`)).data;
  }

  /** 指定した話者群の全台詞行一覧を取得する（ファイル順）。 */
  async speakerLines(speakers: readonly string[]): Promise<SpeakerLine[]> {
    const q = speakers.map((s) => `speaker=${encodeURIComponent(s)}`).join("&");
    return (await this.request<SpeakerLine[]>("GET", `/cast/lines?${q}`)).data;
  }

  /** キャラクター ID または表示名をリネームし、シナリオ内の参照も一括更新する（キャラクター画面の ⌘Z で Undo 可能）。 */
  async renameCast(req: CastRenameRequest): Promise<CastRenameResult> {
    const r = (await this.request<CastRenameResult>("POST", "/cast/rename", req)).data;
    this.journal(r.undo, "cast");
    return r;
  }

  /** `cast.json` の変更履歴一覧を取得する（新しい順）。 */
  async castBackups(): Promise<HistoryEntry[]> {
    return (await this.request<HistoryEntry[]>("GET", "/cast/backups")).data;
  }

  /** `cast.json` の変更履歴から指定 ID のスナップショット内容を取得する（`"current"` 指定時は現在の `cast.json`）。 */
  async castBackup(id: string): Promise<FileText> {
    return (await this.request<FileText>("GET", `/cast/backups/item?id=${encodeURIComponent(id)}`)).data;
  }

  /** Studio 用メタデータ（`.liminalia/studio.json` および共有設定）を取得する。 */
  async studioState(): Promise<StudioState> {
    return (await this.request<StudioState>("GET", "/studio-state")).data;
  }

  /** Studio 用メタデータを保存（全体置換）し、スキーマ検証・正規化後の保存内容を返す。 */
  async setStudioState(state: StudioState): Promise<StudioState> {
    return (await this.request<StudioState>("PUT", "/studio-state", { state })).data;
  }

  /** レビューコメント一覧（`reviews/`）と現在の投稿者名を取得する。 */
  async reviews(): Promise<ReviewList> {
    return (await this.request<ReviewList>("GET", "/reviews")).data;
  }

  /** レビューコメントの作成・返信・解決・削除・行移動を実行し、更新後の一覧を返す。 */
  async review(action: ReviewAction): Promise<ReviewList> {
    return (await this.request<ReviewList>("POST", "/reviews", action)).data;
  }

  /**
   * テストプレイ画面から送信されたレビューコメントを保存する（`testPlay` にイベント ID を指定）。
   * 同一 ID のコメントが既に別タブやスマートフォン経由で保存済みの場合は 409 を受けて null を返す。
   */
  async reviewFromTestPlay(action: Extract<ReviewAction, { kind: "create" }> & { testPlay: string }): Promise<ReviewList | null> {
    const r = await this.request<ReviewList>("POST", "/reviews", action);
    return r.status === 409 ? null : r.data;
  }

  /** プレビュー画面上で投稿されたコメントに対し、開発サーバー側でステージのスクリーンショットを撮影して添付し、更新後の一覧を返す。 */
  async reviewShot(req: { id: string; comment: string; show: ShotRequest["show"]; cast?: ShotRequest["cast"] }): Promise<ReviewList> {
    return (await this.request<ReviewList>("POST", "/reviews/shot", req)).data;
  }

  /** レビューコメントに添付されたスクリーンショット画像の URL を返す（`path` は `reviews/` からの相対パス `shots/...`）。 */
  reviewShotUrl(path: string): string {
    return `${this.base}/reviews/shot?path=${encodeURIComponent(path)}`;
  }

  /** テスト配布版から書き出されたフィードバック JSON ファイル群をレビューコメントとしてインポートする。 */
  async importFeedback(files: { name: string; data: unknown }[]): Promise<FeedbackImportResult> {
    return (await this.request<FeedbackImportResult>("POST", "/reviews/import", { files })).data;
  }

  /** 外部エディタ等で変更されたプロジェクトファイルをサーバー側で再読み込みする。 */
  async reload(): Promise<ReloadResult> {
    return (await this.request<ReloadResult>("POST", "/reload", {})).data;
  }

  /** インポート元（TyranoScript 等）からプロジェクトを再インポートする（インポート構成のプロジェクト専用）。 */
  async reimport(): Promise<ImportResult> {
    return (await this.request<ImportResult>("POST", "/import", {})).data;
  }

  /** インポートレポートの要約情報を取得する（レポートファイルが存在しない場合は null）。 */
  async importReport(): Promise<ImportReportSummary | null> {
    return (await this.request<ImportReportSummary | null>("GET", "/import-report")).data;
  }

  /** シナリオ全体の文字数・行数集計および表記ゆれ候補を取得する。 */
  async stats(): Promise<TextReport> {
    return (await this.request<TextReport>("GET", "/stats")).data;
  }

  /** 指定した表記ゆれグループを除外リスト（`liminalia.json` の `stats.variants.ignore`）に追加する。 */
  async ignoreVariant(id: string): Promise<void> {
    await this.request("POST", "/stats/ignore", { id });
  }
  /** 表記ゆれグループの除外設定を解除する。 */
  async unignoreVariant(id: string): Promise<void> {
    await this.request("POST", "/stats/unignore", { id });
  }


  /** 指定箇所のステージ画面をプロジェクト解像度で撮影し、`exports/shots` に保存する。 */
  async shot(req: ShotRequest): Promise<ShotResult> {
    return (await this.request<ShotResult>("POST", "/shot", req)).data;
  }

  /** 撮影したスクリーンショット画像のダウンロード用 URL を返す（`path` は `exports/shots/...` の相対パス）。 */
  shotUrl(path: string): string {
    return `${this.base}/shots/file?name=${encodeURIComponent(path.split("/").pop() ?? "")}`;
  }

  /** 自動連番ボイスの番号をロックファイルに固定する（`lim voice-lock` 相当）。 */
  async voiceLock(): Promise<VoiceLockResult> {
    return (await this.request<VoiceLockResult>("POST", "/voice-lock", {})).data;
  }

  /** ビジュアルリグレッションテストの画像（`baseline` / `current` / `diff`）の取得 URL を返す。 */
  regressUrl(kind: "baseline" | "current" | "diff", name: string): string {
    return `${this.base}/regress/file?kind=${kind}&name=${encodeURIComponent(name)}&t=${Date.now()}`;
  }

  /** ビジュアルリグレッションテスト（`lim regress` 相当）をストリーミング実行し、進捗と結果を順次受け取る（`signal` で中断可能）。 */
  regress(req: { update: boolean }, signal: AbortSignal): AsyncIterable<RegressEvent> {
    return this.stream<RegressEvent>("/regress", req, signal);
  }

  private stream<T>(path: string, body: unknown, signal: AbortSignal): AsyncIterable<T> {
    const base = this.base;
    return {
      async *[Symbol.asyncIterator]() {
        const res = await fetch(`${base}${path}`, { method: "POST", headers: { ...languageHeader(), "Content-Type": "application/json", Accept: "application/x-ndjson" }, body: JSON.stringify(body), signal });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
          throw new ApiError(res.status, typeof data?.error === "string" ? data.error : `${res.status}`);
        }
        yield* readStream<T>(res);
      },
    };
  }

  /** パフォーマンス計測（`lim profile` 相当）をストリーミング実行し、進捗と結果を順次受け取る（`signal` で中断可能）。 */
  profile(req: ProfileRequest, signal: AbortSignal): AsyncIterable<ProfileEvent> {
    const base = this.base;
    return {
      async *[Symbol.asyncIterator]() {
        const res = await fetch(`${base}/profile`, { method: "POST", headers: { ...languageHeader(), "Content-Type": "application/json", Accept: "application/x-ndjson" }, body: JSON.stringify(req), signal });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
          throw new ApiError(res.status, typeof data?.error === "string" ? data.error : `${res.status}`);
        }
        yield* readStream<ProfileEvent>(res);
      },
    };
  }
}

/** NDJSON（`application/x-ndjson`、各行が `StreamLine`）のストリーミングレスポンスを 1 行ずつ読み取る。エラー行を受信した場合は `ApiError` を送出する。 */
export async function* readStream<T>(res: Response): AsyncGenerator<T> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += value;
    let nl: number;
    while ((nl = rest.indexOf("\n")) >= 0) {
      const text = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      if (text === "") continue;
      const line = JSON.parse(text) as StreamLine;
      if ("error" in line) throw new ApiError(line.status, line.error);
      yield line.event as T;
    }
  }
}
