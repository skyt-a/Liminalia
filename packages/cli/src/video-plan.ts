import { existsSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chapterOf, textStats, type ChapterInfo, type StoryMap } from "@liminalia/lang";
import { projectScripts, type Project } from "@liminalia/project";
import type { ChooserState } from "./video-timeline.ts";

/**
 * lim shot --video の録画計画と進捗管理。
 * セグメント分割（--split）、進捗の保存と再開（--resume / --redo）、終了位置の判定（--until）、
 * 録画前の推定時間・ファイルサイズおよび空き容量の算出を担う。
 */

/** 動画の分割単位。none は単一の MP4 ファイルに出力する。 */
export type VideoSplit = "none" | "file" | "chapter";

/** 出力ディレクトリ内に保存する録画進捗ファイル名。 */
export const PROGRESS_FILE = "liminalia-video.json";

/** セグメントの MP4 ファイル名を生成する（3桁の連番 + 名前。ファイル名に使えない文字は _ に置換）。 */
export function segmentFileName(n: number, name: string): string {
  const safe =
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "part";
  return `${String(n).padStart(3, "0")}_${safe}.mp4`;
}

/** 分割単位に応じたセグメントのキーと名前を返す（file はファイル名、chapter は章 ID。章に属さないファイルはファイル名）。 */
export function segmentKey(split: VideoSplit, file: string, chapters: readonly ChapterInfo[] | undefined): { key: string; name: string } {
  if (split === "none") return { key: "", name: "" };
  if (split === "chapter") {
    const c = chapterOf(chapters, file);
    if (c) return { key: `chapter:${c.id}`, name: c.id };
  }
  return { key: `file:${file}`, name: file };
}

/** 録画の終了位置（--until ファイル[#ラベル]）。ラベル指定時は line にその行番号が入る（該当行以降に到達したら停止）。 */
export interface UntilPoint {
  file: string;
  line: number | null;
  /** 指定文字列（"ファイル" または "ファイル#ラベル"）。 */
  target: string;
}

/** 正規化済みの --until 指定（resolveShotTarget の結果）から UntilPoint を生成する。 */
export function untilPoint(project: Project, target: string): UntilPoint {
  const hash = target.indexOf("#");
  const file = hash < 0 ? target : target.slice(0, hash);
  if (hash < 0) return { file, line: null, target };
  const label = target.slice(hash + 1);
  const body = projectScripts(project).get(file)?.script.body ?? [];
  const hit = body.find((s) => s.kind === "label" && s.name === label);
  return { file, line: hit?.line ?? null, target };
}

/** 終了位置に到達したか判定する（サブルーチン呼び出しやマクロ展開中ではなく、トップレベルの実行位置で判定）。 */
export function reachedUntil(until: UntilPoint | null, at: { file: string; line: number } | null, depth: number): boolean {
  if (!until || !at || depth > 0 || at.file !== until.file) return false;
  return until.line === null || at.line >= until.line;
}

/** 各セグメントの録画記録。 */
export interface SegmentRecord {
  /** セグメント番号（1 始まり）。 */
  n: number;
  /** セグメント名（ファイル名または章 ID）。 */
  name: string;
  key: string;
  /** 出力ディレクトリ内の MP4 ファイル名。 */
  file: string;
  /** recording は録画中を表す（中断された場合、--resume 時に再録画される）。 */
  status: "recording" | "done";
  seconds?: number;
  pages?: number;
  /** セグメント先頭ページの再開用データ（--resume / --redo 時はここから再録画する）。 */
  resume?: ResumePoint;
}

/** 再開地点のスナップショット（セーブデータ、temp 変数、選択肢の選択状態）。 */
export interface ResumeSnapshot {
  save: unknown;
  /** その時点の temp 変数（通常セーブには含まれないため別途保持し、ロード後に復元する）。 */
  temp?: Record<string, unknown>;
  chooser: ChooserState;
}

export interface ResumePoint extends ResumeSnapshot {
  pages: number;
  /**
   * セグメントに入る直前の待機地点（クリック待ちまたは選択肢表示）のスナップショット。
   * 存在する場合は再開時にここから録画せず進行させ、セグメント突入時点から録画を開始する
   * （セグメント冒頭のトランジション演出などを連続録画時と同様に収めるため）。先頭セグメントや旧バージョンの記録には存在しない。
   */
  lead?: ResumeSnapshot;
}

/** 録画全体の進捗データ（出力ディレクトリの liminalia-video.json）。 */
export interface VideoProgress {
  version: 1;
  project: string;
  split: Exclude<VideoSplit, "none">;
  /** 録画開始位置の指定文字列。 */
  start: string;
  segments: SegmentRecord[];
  /**
   * シナリオ末尾まで録画が完了したかどうか。
   * --until や --pages で停止した場合は false とし、stopped に停止理由を、次セグメントの記録に再開用スナップショットを保持する。
   */
  finished: boolean;
  /** 最後に停止した理由。 */
  stopped?: string;
  updated: string;
}

/** 指定条件（--until / --pages）による停止理由。--resume で続きから録画を再開できる。 */
export const RESUMABLE_STOPS: ReadonlySet<string> = new Set(["until", "pages"]);

/**
 * 最後まで録画が完了しているか判定する。
 * v0.1.20 以前は --until や --pages での停止時も finished: true にしていたため、stopped を併せて確認する。
 */
export function recordedToEnd(progress: VideoProgress): boolean {
  return progress.finished && !RESUMABLE_STOPS.has(progress.stopped ?? "");
}

export function readProgress(dir: string): VideoProgress | null {
  const path = join(dir, PROGRESS_FILE);
  if (!existsSync(path)) return null;
  const data = JSON.parse(readFileSync(path, "utf8")) as VideoProgress;
  if (data?.version !== 1 || !Array.isArray(data.segments)) throw new Error(`${path} の形が読めません（消してから録り直してください）`);
  return data;
}

/** 進捗ファイルをアトミックに更新する（一時ファイルに書き出してからリネームし、中断時の破損を防ぐ）。 */
export function writeProgress(dir: string, progress: VideoProgress): void {
  const path = join(dir, PROGRESS_FILE);
  writeFileSync(`${path}.tmp`, `${JSON.stringify({ ...progress, updated: new Date().toISOString() }, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

/** 再開起点となるセグメント（resume データを持つ最後のセグメント）を返す。存在しなければ null。 */
export function resumePoint(progress: VideoProgress): SegmentRecord | null {
  for (let i = progress.segments.length - 1; i >= 0; i--) if (progress.segments[i]!.resume) return progress.segments[i]!;
  return null;
}

/**
 * 再録画対象のセグメント（--redo 番号）を取得する。該当セグメントの resume データから再録画を行う。
 * 指定番号のセグメントが存在しない場合や resume データがない場合（録画開始前に中断したセグメントや旧形式の記録）は例外を投げる。
 */
export function redoSegment(progress: VideoProgress, n: number): SegmentRecord {
  const s = progress.segments.find((x) => x.n === n);
  if (!s) throw new Error(`${n} 番の区切りはありません（あるもの: ${progress.segments.map((x) => String(x.n).padStart(3, "0")).join("、") || "なし"}）`);
  if (!s.resume) throw new Error(`${n} 番の区切りには、録り直す所の記録がありません（--resume で続きを録るか、はじめから録り直します）`);
  return s;
}

/** 指定パス（未作成なら存在する親ディレクトリ）の空き容量（バイト）を返す。取得できない場合は Infinity。 */
export function freeBytes(path: string): number {
  let dir = resolve(path);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    // 空き容量を取得できない環境では容量不足とみなさず録画を続行する
    return Infinity;
  }
}

/** 1 秒あたりの推定データサイズ（バイト）。映像は 1280×720 で約 1.6Mbps（静止場面中心の想定）、音声は 160kbps で算出する。 */
export function bytesPerSecond(screen: { width: number; height: number }, audio: boolean): number {
  const video = (1_600_000 / 8) * ((screen.width * screen.height) / (1280 * 720));
  return Math.round(video + (audio ? 160_000 / 8 : 0));
}

/** 録画時間とデータサイズの見積もり結果。 */
export interface VideoEstimate {
  /** 推定ページ数（分岐ルートをすべて合算するため、単一ルートの実数より多くなる）。 */
  pages: number;
  seconds: number;
  bytes: number;
}

/**
 * 録画時間とデータサイズを見積もる。シナリオマップ（buildStoryMap）上で開始位置から到達可能なシーンのページ数と文字数を集計し（--until 以降は除外）、
 * 1 ページあたり「待機時間（readMs）+ 演出の間（0.4 秒）+ 文字送り時間（30ms/文字）+ ボイス付き台詞の推定再生時間（150ms/文字）」として算出する。
 */
export function estimateVideo(project: Project, map: StoryMap, o: { start: string; until: UntilPoint | null; pages: number; readMs: number; audio: boolean }): VideoEstimate {
  const startFile = o.start.split("#")[0]!;
  const ids = new Set(map.nodes.map((n) => n.id));
  const first = ids.has(o.start) ? o.start : map.nodes.filter((n) => n.file === startFile).sort((a, b) => a.line - b.line)[0]?.id;
  const stop = (id: string) => {
    if (!o.until) return false;
    const n = map.nodes.find((x) => x.id === id);
    return !!n && n.file === o.until.file && (o.until.line === null || n.line >= o.until.line);
  };
  const next = new Map<string, string[]>();
  for (const e of map.edges) if (!e.missing) (next.get(e.from) ?? next.set(e.from, []).get(e.from)!).push(e.to);
  const seen = new Set<string>();
  const queue = first ? [first] : [];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (seen.has(id) || stop(id)) continue;
    seen.add(id);
    for (const to of next.get(id) ?? []) if (!seen.has(to)) queue.push(to);
  }
  const scenes = new Map(textStats(new Map([...projectScripts(project)].map(([name, s]) => [name, s.script] as const))).scenes.map((s) => [`${s.file}#${s.label ?? ""}`, s] as const));
  let pages = 0;
  let chars = 0;
  let voicedChars = 0;
  for (const n of map.nodes) {
    if (!seen.has(n.id)) continue;
    pages += n.pages;
    const s = scenes.get(`${n.file}#${n.label ?? ""}`);
    if (!s) continue;
    const c = s.say.chars + s.prose.chars;
    const lines = s.say.lines + s.prose.lines;
    chars += c;
    if (lines > 0) voicedChars += (c * s.voiced) / lines;
  }
  const scale = Number.isFinite(o.pages) && pages > o.pages ? o.pages / pages : 1;
  const seconds = (pages * (o.readMs / 1000 + 0.4) + chars * 0.03 + voicedChars * 0.15) * scale;
  return { pages: Math.round(pages * scale), seconds: Math.round(seconds), bytes: Math.round(seconds * bytesPerSecond(project.screen, o.audio)) };
}

/** バイト数を GB または MB 表記にフォーマットする（英語出力時は CLI の翻訳テーブルで変換される）。 */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return "不明";
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

/** 秒数を時間・分・秒表記にフォーマットする（英語出力時は CLI の翻訳テーブルで変換される）。 */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} 時間 ${m} 分`;
  return m > 0 ? `${m} 分 ${s % 60} 秒` : `${s} 秒`;
}
