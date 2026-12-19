import { parse, type Script, type Statement } from "@liminalia/lang";
import { loadScenarioSource } from "@liminalia/project";
import { findRoute, type SaveData } from "@liminalia/runtime";
import { runtimeOptionsOf, type Context } from "./context.ts";

/**
 * ビルド成果物に同梱するシードセーブデータ（指定した途中場面から再開できる初期セーブ）を生成する。
 *
 * - `successful_route`: エントリポイントからヘッドレス実行し、指定位置の最初のページに到達した時点の状態を保存する。
 *   選択肢はバックトラック探索で決定し、バッドエンド等に逸れたルートを除外して最初に到達できたルートを採用する。
 * - `fresh`: 初期状態のまま指定位置へ直接ジャンプし、最初のページの状態を保存する。
 * 実際にランタイムを実行して生成するため、ゲーム変数だけでなくステージ状態（背景・立ち絵・音声）も正確に再現される。
 * ルート探索には Studio のプレビュー同期と共通の `findRoute`（`@liminalia/runtime`）を使用する。
 */
export interface SeedRequest {
  file: string;
  label: string | null;
  mode: "successful_route" | "fresh";
}

export async function buildSeedSave(ctx: Context, req: SeedRequest): Promise<SaveData> {
  // シナリオは lim test / lim reach と同じローダーで読み込む（ファイル欠損や不正な UTF-8 は例外で中断）
  const source = (file: string) => loadScenarioSource(ctx.project.paths.scenario, file);

  // 到達判定条件: 指定ファイル内（ラベル指定時はその定義行より後）の最初のページ停止位置
  let labelLine = 0;
  if (req.label) {
    labelLine = labelLineOf(parse(source(req.file), req.file, { speakers: ctx.cast.speakers }), req.label);
    if (labelLine === 0) throw new Error(`ラベル #${req.label} が ${req.file}.lim にありません`);
  }

  // findRoute は到達時点で runtime.save() を呼ぶため、そのページの先頭から再開できるセーブデータになる
  const target = req.label ? `${req.file}#${req.label}` : req.file;
  const found = await findRoute({
    loadSource: async (f) => source(f),
    // セーブデータの gameVersion をビルド成果物のバージョン（環境変数 LIMINALIA_VERSION 指定時はその値）と一致させる
    runtime: { ...runtimeOptionsOf(ctx), ...(process.env.LIMINALIA_VERSION ? { gameVersion: process.env.LIMINALIA_VERSION } : {}), onError: "continue", maxSteps: 500_000 },
    start: req.mode === "fresh" ? target : ctx.project.config.entry,
    reached: (kind, at) => kind === "page" && at.file === req.file && at.line > labelLine,
    // fresh モードはルート探索を行わず 1 回だけ実行する
    ...(req.mode === "fresh" ? { attempts: 1 } : {}),
  });
  if (found) return found.save;
  if (req.mode === "fresh") throw new Error(`${target} から始めても本文のページに到達しません`);
  throw new Error(`${ctx.project.config.entry} から ${target} に到達するルートが見つかりません。初期状態でジャンプする場合は --seed-mode fresh を指定してください`);
}

/**
 * シナリオ AST から指定ラベルの 1 始まりの行番号を返す（`@if`, `@while`, `@with`, `@define` のブロック内も記述順に探索し、見つからなければ 0）。
 * 構文解析済みのラベルノードのみを対象とするため、`@html` 内や選択肢テキスト内の `#` は誤検出しない。
 */
export function labelLineOf(script: Script, label: string): number {
  const find = (body: readonly Statement[]): number => {
    for (const s of body) {
      if (s.kind === "label" && s.name === label) return s.line;
      const inner = s.kind === "if" ? s.branches.map((b) => b.body) : s.kind === "define" ? [s.body] : [];
      for (const b of inner) {
        const line = find(b);
        if (line) return line;
      }
    }
    return 0;
  };
  return find(script.body);
}
