import type { AgentTaskView } from "../protocol.ts";
import type { Api } from "./api.ts";
import type { AgentsSource } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";

/**
 * エージェントタスク（提案・実行記録）に対する操作アクション共通処理（承認応答、停止、変更の反映、追加指示、破棄、削除、再チェック）。
 * 会話タイムライン上のタスクカードと右側の差分確認ペインの双方から共用する。
 * 変更をプロジェクトへ反映した際は競合ファイルやコード変更の有無を通知し、失敗時はエラー理由を通知する。すべての操作完了後にタスク一覧を再取得する。
 */
export type TaskAction = Parameters<Api["agentTask"]>[1];
export type TaskExtra = Parameters<Api["agentTask"]>[2];

/** プロジェクトへの反映を取り消すコールバック型（undo は反映レスポンスで返されたバックアップ ID）。 */
export type UndoAdopt = (task: AgentTaskView, undo: string) => void;

/** 反映完了トーストのアクションボタン構築および即時同期に必要なホスト機能（scenario はプロジェクトのシナリオディレクトリ名）。 */
export interface AdoptNoticeHost {
  undo?: UndoAdopt;
  scenario?(): string;
  /** 操作レスポンスに含まれる最新タスクを、一覧全件の再取得を待たずに画面へ即時反映する。 */
  sync?(task: AgentTaskView): void;
}

/**
 * タスク操作を実行する関数を生成する。
 * notice は競合なく反映完了した際のカスタム通知文（ハンク単位の部分反映時に反映数・保留数を表示する用途など。省略時は反映ファイル数の標準文言）。
 * 反映完了トーストには「元に戻す」（バックアップ ID がある場合）と「変更履歴」（.lim ファイルを書き込んだ場合）のアクションボタンを添える
 * （button 引数が渡された場合は「変更履歴」の代わりに第 2 ボタンとして使用する）。
 */
export function taskActs(src: AgentsSource, reload: () => Promise<void>, host: AdoptNoticeHost = {}): (task: AgentTaskView, action: TaskAction, extra?: TaskExtra, notice?: string, button?: { label: string; run(): void }) => Promise<boolean> {
  return async (task, action, extra = {}, notice, button) => {
    try {
      if (action === "adopt") {
        const stamp = extra.stamp ?? task.updated;
        if (task.plan) await src.flush();
        const { task: r, undo, assets } = await src.api.adoptAgentTask(task.id, { ...(extra.paths ? { paths: extra.paths } : {}), ...(extra.picks ? { picks: extra.picks } : {}), stamp });
        if (r?.adopted) {
          const code = r.adopted.conflicts.filter((p) => /\.(m?[jt]sx?|cjs)$/i.test(p));
          const clash = r.adopted.conflicts.filter((p) => !code.includes(p));
          const assetCount = assets?.written.length ?? 0;
          if (code.length > 0) src.notify(S.agents.codeNotAdopted);
          if (clash.length > 0) src.notify(S.agents.conflicts(clash.join(S.listSep)));
          else src.notify(notice ?? (assetCount > 0 ? S.agents.adoptedWithAssets(r.adopted.written.length, assetCount) : S.agents.adopted(r.adopted.written.length)), adoptButtons(src, r, undo, host, button));
        }
      } else {
        const updated = await src.api.agentTask(task.id, action, extra);
        if (updated && host.sync) {
          host.sync(updated);
          void reload();
          return true;
        }
      }
      await reload();
      return true;
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
      if (action === "adopt") await reload().catch(() => {
        // 反映の失敗は直前の通知で伝えたため、一覧の再取得失敗で上書きしない。
        return undefined;
      });
      return false;
    }
  };
}

/**
 * 反映完了トーストに添えるアクションボタンを構築する。
 * 第 1 ボタンは「元に戻す」（undo バックアップがある場合）、第 2 ボタンは「変更履歴」（反映で .lim シナリオが更新された場合）。
 * バックアップがない場合（書き込みファイルなし、またはサイズ上限超過）は「変更履歴」のみを返す。
 */
export function adoptButtons(src: AgentsSource, task: AgentTaskView, undo: string | null, host: AdoptNoticeHost, history?: { label: string; run(): void }): { label: string; run(): void; more?: { label: string; run(): void } } | undefined {
  const undoAdopt = host.undo;
  // 変更履歴機能が追跡するのはシナリオファイル（.lim）のみのため、今回書き込まれた .lim の末尾ファイルを開く
  const scenario = `${host.scenario?.() ?? "scenario"}/`;
  const written = (task.adopted?.written ?? []).filter((p) => p.startsWith(scenario) && p.endsWith(".lim")).map((p) => p.slice(scenario.length, -4));
  const more = history ?? (src.openHistory && written.length > 0 ? { label: S.history.open, run: () => src.openHistory?.(written.at(-1)) } : undefined);
  if (undo && undoAdopt) return { label: S.agents.undoAdopt.button, run: () => undoAdopt(task, undo), ...(more ? { more } : {}) };
  return more;
}

export type TaskActs = ReturnType<typeof taskActs>;
