import { createSignal, Show } from "solid-js";
import type { AgentCatalogView, AgentTaskView, StudioState } from "../protocol.ts";
import { setAiPrefs } from "./agents-memory.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { listedAgents } from "./model/agent-caps.ts";
import { prefsOf } from "./model/ai-prefs.ts";
import { AgentsSection } from "./agent-settings-agents.tsx";
import { ContextSection } from "./agent-settings-context.tsx";
import { PermsSection } from "./agent-settings-perms.tsx";
import { NotifySection, SavedSection } from "./agent-settings-saved.tsx";
import type { AgentSettingsSource, SettingsCtx, SettingsSection } from "./agent-settings-shared.ts";
import { S } from "./strings.ts";

/**
 * Studio 設定ダイアログ内の AI 設定コントローラとセクション描画（docs/design/ai-mode.md）。
 * セクションは「エージェント」「参照資料と指示」「権限と承認」「保存した依頼」「作業コピー」「通知」の 6 つ（agent-settings-*.tsx）で、
 * 左メニューのセクション一覧と「AI 機能を有効にする」全体の切り替えは studio-settings.tsx 側が配置する。
 * 設定値は `.liminalia/shared.json`（共有）および `.liminalia/studio.json`（ローカル）に保存し、UI は楽観的更新後に失敗時ロールバックを行う。
 */

/** AI 設定の状態と各セクション用コンテキストを束ねたハンドル（設定ダイアログを開くたびに生成）。 */
export interface AgentSettings {
  ctx: SettingsCtx;
  /** 設定データの初回読み込みが完了したか（完了するまで各セクション本体は描画しない）。 */
  ready(): boolean;
  /** セクション名の右側に表示する件数バッジ値（検出済みエージェント数や保存済みレシピ数、該当なしは 0）。 */
  count(id: SettingsSection): number;
}

/** AI 設定データを読み込み、各セクションで共有する SettingsCtx を初期化する（ダイアログを開くたびに最新の共有設定も再取得する）。 */
export function createAgentSettings(src: AgentSettingsSource): AgentSettings {
  const [state, setState] = createSignal<StudioState | null>(null);
  const [catalog, setCatalog] = createSignal<{ agents: AgentCatalogView; tasks: AgentTaskView[] } | null>(null);
  const fail = (e: unknown) => src.notify(S.agents.consulting.settings.saveFailed(errorText(e)));
  const reload = async () => {
    try {
      const loaded = await src.loadState();
      setState(loaded);
      setAiPrefs(prefsOf(loaded));
    } catch (e) {
      fail(e);
    }
  };
  const loadCatalog = async (refresh = false) => {
    try {
      const r = await src.api.agents(refresh);
      setCatalog({ agents: r.agents, tasks: r.tasks });
    } catch (e) {
      fail(e);
    }
  };
  void reload();
  void loadCatalog();
  const update = (change: (s: StudioState) => void): void => {
    const now = structuredClone(state() ?? {}) as StudioState;
    change(now);
    setState(now);
    // エージェント会話ペインや通知制御側のメモリ上の設定キャッシュ（aiPrefs）にも即座に反映する
    setAiPrefs(prefsOf(now));
    void src.updateState(change).catch((e: unknown) => {
      fail(e);
      void reload();
    });
  };
  const ctx: SettingsCtx = { src, state: () => state() ?? {}, update, reload, catalog, loadCatalog };
  return {
    ctx,
    ready: () => state() !== null,
    count: (id) => (id === "saved" ? (state()?.aiRecipes?.length ?? 0) : id === "agents" ? listedAgents(catalog()?.agents ?? [], state()?.aiAgents ?? {}) : 0),
  };
}

/** 選択中の AI 設定セクション（ヘッダーと本体）を描画する。 */
export function AgentSettingsPage(props: { settings: AgentSettings; section: SettingsSection }) {
  return (
    <Show when={props.settings.ready()}>
      <Show when={props.section === "agents"}>
        <AgentsSection ctx={props.settings.ctx} />
      </Show>
      <Show when={props.section === "context"}>
        <ContextSection ctx={props.settings.ctx} />
      </Show>
      <Show when={props.section === "perms"}>
        <PermsSection ctx={props.settings.ctx} />
      </Show>
      <Show when={props.section === "saved"}>
        <SavedSection ctx={props.settings.ctx} />
      </Show>
      <Show when={props.section === "storage" && !props.settings.ctx.src.api.phoneLan}>
        <StorageSection ctx={props.settings.ctx} />
      </Show>
      <Show when={props.section === "notify"}>
        <NotifySection ctx={props.settings.ctx} />
      </Show>
    </Show>
  );
}

function StorageSection(props: { ctx: SettingsCtx }) {
  const label = S.agents.set.storage;
  const [data, setData] = createSignal<import("../protocol.ts").AgentStorage>();
  const [busy, setBusy] = createSignal(false);
  const size = (bytes: number) => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + " GB" : (bytes / 1e6).toFixed(2) + " MB";
  const load = async (clean = false) => {
    if (busy()) return;
    setBusy(true);
    try {
      if (clean && !(await askConfirm(label.confirm, { ok: label.clean }))) return;
      const next = await props.ctx.src.api.agentStorage(clean);
      setData(next);
      if (clean) props.ctx.src.notify(label.done(next.cleaned, next.skipped));
    } catch (e) {
      props.ctx.src.notify(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  queueMicrotask(() => void load());
  return (
    <>
      <div class="agents-pgt">
        <h1 class="agents-set-title">{S.agents.set.sections.storage}</h1>
        <span class="spacer" />
        <button type="button" class="ghost" disabled={busy()} onClick={() => void load()}>{label.refresh}</button>
      </div>
      <section class="agents-col" aria-busy={busy() ? "true" : "false"}>
        <Show when={data()}>{(info) => <>
          <div class="agents-row"><b title={label.sizeHint}>{label.total}</b><span class="spacer" />{size(info().bytes)}</div>
          <div class="agents-row">{label.count(info().count, info().compact, info().eligible)}</div>
          <div class="agents-row">{label.policy(info().days, size(info().limit))}</div>
        </>}</Show>
        <div class="agents-row">
          <button type="button" class="ghost" disabled={busy() || !data() || !data()?.eligible} onClick={() => void load(true)}>{busy() ? label.busy : label.clean}</button>
        </div>
      </section>
    </>
  );
}
