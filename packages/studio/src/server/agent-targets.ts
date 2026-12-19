import { cleanTaskTarget, primaryTarget, taskTargetKey, TASK_TARGETS_MAX, type LegacyTarget, type TaskTargetItem } from "@liminalia/editor/agent-targets";
import { SELECTED_MAX_CHARS, selectedLines } from "./agent-selected-lines.ts";
import type { Project } from "@liminalia/project";
import { listReviews } from "./reviews.ts";
import { screenTable } from "./screens.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * 依頼・相談・追加依頼エンドポイントが受け取る対象リスト（targets）のパースとバリデーション（docs/design/ai-mode.md 第 7 章）。
 * - スキーマ（種別・文字列長・件数上限）を検証し、不正なら 400
 * - プロジェクト内に実在する対象か検証する（シナリオファイル・シーン名・キャラクター ID・素材・レビューコメント・画面 ID）。未存在なら 400
 * - 選択行の本文はリクエストの文字列を信用せず保存済みシナリオから取得する（attach が true の行範囲のみ、合計 SELECTED_MAX_CHARS 文字まで）
 * エラーメッセージは src/server 直下の規約に従い日本語で記述する（英訳テーブルは errors-en.ts、test/errors-en.test.ts で網羅性を検証）。
 */

/** 実在検証および本文取得に使用する現在のプロジェクト情報アクセサ。 */
export interface TargetsProject {
  /** シナリオファイル名一覧（拡張子なし）。 */
  files(): readonly string[];
  /** 指定シナリオ内のシーン（ラベル）名一覧。 */
  labels(file: string): readonly string[];
  /** キャラクター ID 一覧（cast.json）。 */
  characters(): readonly string[];
  /** 素材一覧（カテゴリ → 相対パス配列）。 */
  assets(): Readonly<Record<string, readonly string[]>>;
  /** レビューコメントのスレッド ID 一覧。 */
  comments(): readonly string[];
  /** カスタム画面パーツの画面 ID 一覧。 */
  screens(): readonly string[];
  /** 保存済みシナリオの本文を読み取る（読めない場合は例外を投げる）。 */
  read(file: string): string;
}

/**
 * リクエストの targets を検証・正規化する（未指定時は空配列、形式不正や存在しない対象は 400）。
 * 重複する対象は 1 件にまとめ、attach 指定のある行範囲には保存済みシナリオから抽出した本文を付与して返す。
 */
export function parseTaskTargets(raw: unknown, p: TargetsProject): TaskTargetItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new StudioError(400, "targets を、対象の並びで送ってください");
  if (raw.length > TASK_TARGETS_MAX) throw new StudioError(400, `対象は ${TASK_TARGETS_MAX} 件までです`);
  const files = new Set(p.files());
  const scenario = (file: string) => {
    if (!files.has(file)) throw new StudioError(400, `対象のシナリオ ${file}.lim がありません`);
  };
  const out: TaskTargetItem[] = [];
  const seen = new Set<string>();
  let budget = SELECTED_MAX_CHARS;
  for (const v of raw) {
    // リクエスト内の text は信用せず破棄し、サーバー側の保存済みシナリオから取得し直す
    const cleaned = cleanTaskTarget(v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>), text: undefined } : v);
    if (!cleaned) throw new StudioError(400, "targets に、形の合わない対象があります");
    let item: TaskTargetItem = cleaned;
    switch (item.kind) {
      case "lines": {
        scenario(item.file);
        // シナリオ内に実在するシーン名のみ残す（プロンプト前置きに含まれるため未知のラベル名は除去する）
        if (item.label && !p.labels(item.file).includes(item.label)) {
          const { label: _label, ...rest } = item;
          item = rest;
        }
        if ((v as { attach?: unknown }).attach === true && budget > 0) {
          const text = selectedLines((f) => p.read(f), item);
          if (text) {
            const cut = text.length > budget ? `${text.slice(0, budget)}…` : text;
            budget -= cut.length;
            item = { ...item, text: cut };
          }
        }
        break;
      }
      case "scene":
        scenario(item.file);
        if (item.label && !p.labels(item.file).includes(item.label)) throw new StudioError(400, `対象のシーン ${item.file}.lim #${item.label} がありません`);
        // attach が true かつ行範囲指定がある場合、保存済みシナリオから該当行の本文を切り出して添付する
        if ((v as { attach?: unknown }).attach === true && item.line && budget > 0) {
          const text = selectedLines((f) => p.read(f), item);
          if (text) {
            const cut = text.length > budget ? `${text.slice(0, budget)}…` : text;
            budget -= cut.length;
            item = { ...item, text: cut };
          }
        }
        break;
      case "character":
        if (!p.characters().includes(item.id)) throw new StudioError(400, `対象のキャラクター ${item.id} がありません`);
        break;
      case "asset": {
        const at = item.path.indexOf("/");
        if (!(p.assets()[item.path.slice(0, at)] ?? []).includes(item.path.slice(at + 1))) throw new StudioError(400, `対象の素材 ${item.path} がありません`);
        break;
      }
      case "part":
        if (!p.screens().includes(item.screen)) throw new StudioError(400, `対象の画面 ${item.screen} がありません`);
        break;
      case "comment":
        scenario(item.file);
        if (!p.comments().includes(item.id)) throw new StudioError(400, "対象のコメントがありません（削除されたか、まだ保存されていません）");
        break;
      case "problem":
        // シナリオファイルに紐づく診断項目はそのファイルの実在を検証する（設定やキャスト定義の診断はファイル名を持たない）
        if (item.file) scenario(item.file);
        break;
      case "element":
        scenario(item.file);
        break;
    }
    const key = taskTargetKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * TaskRecord.target（旧バージョンのクライアント互換用の単一行範囲・シーン）を導出する。
 * リクエストで target が明示されていればそれを使い、なければ targets 内の最初の行範囲またはシーンを返す。
 */
export function legacyTarget(sent: LegacyTarget | undefined, targets: readonly TaskTargetItem[]): LegacyTarget | undefined {
  return sent ?? primaryTarget(targets);
}

/**
 * TaskRecord.targets を保存すべきか判定する。単一の行範囲またはシーンのみ（旧仕様と同等の指定）なら undefined とし、旧形式のレコード構造を維持する。
 */
export function recordTargets(targets: readonly TaskTargetItem[]): TaskTargetItem[] | undefined {
  if (targets.length === 0) return undefined;
  if (targets.length === 1 && (targets[0]!.kind === "lines" || targets[0]!.kind === "scene")) return undefined;
  return [...targets];
}

/** 読み込み済みプロジェクトと StudioWorkspace から検証用の TargetsProject アダプタを生成する（各項目は必要時に遅延取得）。 */
export function targetsProject(project: Project, ws: StudioWorkspace): TargetsProject {
  return {
    files: () => ws.files(),
    labels: (file) => ws.script(file).script.body.flatMap((s) => (s.kind === "label" ? [s.name] : [])),
    characters: () => Object.keys(ws.castFile.cast),
    assets: () => ws.assets(),
    comments: () => listReviews(project).threads.map((t) => t.id),
    screens: () => screenTable().map((s) => s.id),
    read: (file) => ws.fileText(file).text,
  };
}
