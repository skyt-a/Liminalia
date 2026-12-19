import type { FileInfo } from "../../protocol.ts";
import type { LineInfo } from "./lines.ts";
import { lineSpeakerCounts, walkScene } from "./speaker-ranking.ts";

export interface RehearsalCastItem {
  id: string;
  speaker: string;
}

export interface RankRehearsalCastInput {
  cast: readonly RehearsalCastItem[];
  onStage: readonly string[];
  file: string;
  from: number;
  to: number;
  table?: readonly LineInfo[] | null | undefined;
  files: readonly FileInfo[];
  castOf?: ((speaker: string) => string | null) | undefined;
}

/** 同一シーンの前後で近接度を評価する探索行数（後方は前方より重みを下げる）。 */
const SCENE_BEFORE = 40;
const SCENE_AFTER = 20;
const AFTER_WEIGHT = 2;

/**
 * 読み合わせ（リハーサル）の参加キャラクター一覧を、現在位置との関連度が高い順にソートする。
 * 1. 現在ステージ上に登場中のキャラクター（初期選択対象、`onStage` 順）
 * 2. 選択範囲内（`from`..`to`）で発話しているキャラクター（出現順）
 * 3. 同一シーンの前後（`walkScene`）で発話しているキャラクター（近い順、前方を優先）
 * 4. 同一ファイル内で発話しているキャラクター（ファイル内の台詞数降順）
 * 5. プロジェクト全体での台詞数が多いキャラクター（残りは定義順）
 */
export function rankRehearsalCast(input: RankRehearsalCastInput): RehearsalCastItem[] {
  const { cast, onStage, file, from, to, table, files } = input;
  const validIds = new Set(cast.map((c) => c.id));
  const bySpeaker = new Map<string, string>();
  for (const c of cast) {
    if (!bySpeaker.has(c.speaker)) bySpeaker.set(c.speaker, c.id);
  }
  const resolveId = (speaker: string): string | null => {
    const id = input.castOf ? input.castOf(speaker) : (bySpeaker.get(speaker) ?? null);
    return id && validIds.has(id) ? id : null;
  };

  const stageRank = new Map<string, number>();
  for (const id of onStage) {
    if (validIds.has(id) && !stageRank.has(id)) stageRank.set(id, stageRank.size);
  }

  const rangeRank = new Map<string, number>();
  const nearDist = new Map<string, number>();
  if (table && table.length > 0) {
    const lo = Math.max(1, Math.min(from, to));
    const hi = Math.min(table.length, Math.max(from, to));
    for (let ln = lo; ln <= hi; ln++) {
      const info = table[ln - 1];
      if (info?.kind === "say" && info.name) {
        const id = resolveId(info.name);
        if (id && !rangeRank.has(id)) rangeRank.set(id, rangeRank.size);
      }
    }
    walkScene(table, lo, -1, SCENE_BEFORE, (index, step) => {
      const info = table[index]!;
      if (info.kind === "say" && info.name) {
        const id = resolveId(info.name);
        if (id) nearDist.set(id, Math.min(nearDist.get(id) ?? Infinity, step));
      }
    });
    walkScene(table, hi, 1, SCENE_AFTER, (index, step) => {
      const info = table[index]!;
      if (info.kind === "say" && info.name) {
        const id = resolveId(info.name);
        if (id) nearDist.set(id, Math.min(nearDist.get(id) ?? Infinity, step * AFTER_WEIGHT + 0.5));
      }
    });
  }

  const fileCounts = new Map<string, number>();
  const totalCounts = new Map<string, number>();
  const addCounts = (target: Map<string, number>, raw: Readonly<Record<string, number>> | undefined) => {
    if (!raw) return;
    for (const [speaker, count] of Object.entries(raw)) {
      const id = resolveId(speaker);
      if (id && count > 0) target.set(id, (target.get(id) ?? 0) + count);
    }
  };

  const currentFileCounts = table ? lineSpeakerCounts(table) : files.find((f) => f.file === file)?.speakerCounts;
  addCounts(fileCounts, currentFileCounts);
  addCounts(totalCounts, currentFileCounts);
  for (const f of files) {
    if (f.file !== file) addCounts(totalCounts, f.speakerCounts);
  }

  const origIndex = new Map(cast.map((c, i) => [c.id, i] as const));

  const tierOf = (id: string): number => {
    if (stageRank.has(id)) return 0;
    if (rangeRank.has(id)) return 1;
    if (nearDist.has(id)) return 2;
    if ((fileCounts.get(id) ?? 0) > 0) return 3;
    return 4;
  };

  return [...cast].sort((a, b) => {
    const ta = tierOf(a.id);
    const tb = tierOf(b.id);
    if (ta !== tb) return ta - tb;
    if (ta === 0) return stageRank.get(a.id)! - stageRank.get(b.id)!;
    if (ta === 1) return rangeRank.get(a.id)! - rangeRank.get(b.id)!;
    if (ta === 2) return nearDist.get(a.id)! - nearDist.get(b.id)!;
    if (ta === 3) {
      const fc = (fileCounts.get(b.id) ?? 0) - (fileCounts.get(a.id) ?? 0);
      if (fc !== 0) return fc;
    }
    const tc = (totalCounts.get(b.id) ?? 0) - (totalCounts.get(a.id) ?? 0);
    if (tc !== 0) return tc;
    return origIndex.get(a.id)! - origIndex.get(b.id)!;
  });
}
