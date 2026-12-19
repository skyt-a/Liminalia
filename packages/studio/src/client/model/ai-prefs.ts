import { consultSettings } from "../../model/ai-settings.ts";
import type { AiAgentPref, StudioState } from "../../protocol.ts";
import type { Picks } from "../agents-memory.ts";

/**
 * Studio 設定（「エージェント」「権限と承認」「通知」）で保存された AI 依頼入力欄の既定プリファレンスモデル（UI 非依存）。
 */
export interface AiPrefs {
  /** エージェント ID ごとの初期選択フラグと既定オプション設定。 */
  agents: Record<string, AiAgentPref>;
  /** プロジェクト全体の既定承認レベル（未設定時はエージェント別の設定に従う）。 */
  approval?: NonNullable<StudioState["aiApprovalDefault"]>;
  /** 無効化された通知種別マップ（オフにした種別のみ `false`）。 */
  notifyOff: NonNullable<StudioState["aiNotify"]>;
  /** 相談モードで常時添付対象に選ばれている参照資料ファイルパス一覧。 */
  references: string[];
}

/** 送信時に指定するエージェント選択項目（オプション付きオブジェクトまたはエージェント ID 文字列）。 */
export type PickItem = string | { id: string; options?: Record<string, string> };

export function prefsOf(state: StudioState): AiPrefs {
  return { agents: state.aiAgents ?? {}, ...(state.aiApprovalDefault ? { approval: state.aiApprovalDefault } : {}), notifyOff: state.aiNotify ?? {}, references: consultSettings(state).references };
}

/** 新たにエージェントをチェック選択した際の初期オプションオブジェクトのコピーを返す。 */
export function startOptions(prefs: AiPrefs, id: string): Record<string, string> {
  return { ...(prefs.agents[id]?.options ?? {}) };
}

/** 新規依頼開始時に初期選択するエージェントとオプション配列のマップを返す（環境に未導入のエージェントは除外）。 */
export function startPicks(prefs: AiPrefs, known: (id: string) => boolean): Picks {
  return Object.fromEntries(
    Object.entries(prefs.agents)
      .filter(([id, p]) => p.pick && known(id))
      .map(([id, p]) => [id, [startOptions(prefs, id), ...(p.variants ?? []).map((v) => ({ ...v }))]]),
  );
}

/**
 * 入力欄で「編集は任せる（標準）」を明示選択したことを表すセンチネル値。
 * プロジェクト全体の既定承認レベルが「毎回尋ねる」や「すべて任せる」に設定されている場合でも、この依頼だけ標準に戻せるよう空文字と区別し、送信直前に空へ正規化する。
 */
export const APPROVAL_EDITS = "edits";

/**
 * 依頼送信用のエージェントリストに既定承認レベルを適用する（読み取り専用の相談では不使用）。
 * `APPROVAL_EDITS` が明示されていれば標準（指定なし）に変換し、未指定のエージェントにはプロジェクト既定の承認レベルを補う。
 */
export function withApprovalDefault(list: readonly PickItem[], approval: AiPrefs["approval"]): PickItem[] {
  return list.map((item) => {
    const id = typeof item === "string" ? item : item.id;
    const { approvals, ...rest } = typeof item === "string" ? ({} as Record<string, string>) : (item.options ?? {});
    const level = approvals === APPROVAL_EDITS ? "" : (approvals ?? approval);
    const options = level ? { ...rest, approvals: level } : rest;
    return Object.keys(options).length > 0 ? { id, options } : id;
  });
}
