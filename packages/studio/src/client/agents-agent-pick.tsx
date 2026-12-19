import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { AgentOption, LoginState } from "@liminalia/editor/agent-types";
import { AI_AGENT_VARIANTS_MAX, type AgentCatalogView } from "../protocol.ts";
import { Check, Toggle } from "./agent-settings-parts.tsx";
import type { Draft } from "./agents-draft.ts";
import { aiPrefs } from "./agents-memory.ts";
import { closeOnOutside } from "./agents-popup.ts";
import { BLIND_HUE, hue, type AgentsPane } from "./agents-shared.ts";
import { APPROVAL_EDITS } from "./model/ai-prefs.ts";
import { S } from "./strings.ts";
import { ClaudeConnectionGuide } from "./claude-connection-guide.tsx";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 入力欄下部のエージェント選択ポップアップ。
 * - 1 行につき 1 つの実行構成（チェックボックス、エージェント名、モデル等のオプション）を表示する。複数選択すると個別の作業コピーで並列実行され、
 *   「別の設定を追加」で同一エージェントの別パラメータ構成を追加すると構成ごとに案が生成される。
 * - 承認レベル（依頼モード時のみ）と匿名比較マスク（2 構成以上選択時のみ）は選択構成全体に対して一括指定する。
 * - 相談モード非対応のエージェント（ローカル CLI）には「依頼のみ」、認証が必要なエージェントには「未ログイン」バッジを表示する。
 * エージェントの新規登録（ローカル CLI・ACP Registry）や OS 通知設定は「エージェントの設定」画面側で行う。
 */

/** エージェントごとのログイン状態キャッシュ（確認時に外部プロセスを起動するため、ポップアップ表示時に 1 度だけ取得してセッション中保持する）。 */
const [logins, setLogins] = createSignal<Record<string, LoginState>>({});
const asked = new Set<string>();

/** オプションの表示ラベルを返す（主要カテゴリは Studio のローカライズ文言に統一し、それ以外はエージェント側の申告名を使用）。 */
export function optionName(o: AgentOption): string {
  if (o.id === "approvals") return S.agents.optionNames.approvals!;
  const k = o.category === "model" || o.id === "model" ? "model" : o.id === "effort" || /effort|reasoning|thought/i.test(o.id) ? "effort" : o.category === "mode" || o.id === "mode" ? "mode" : o.id === "serviceTier" ? "speed" : null;
  return k ? S.agents.optionNames[k]! : o.name;
}

/** オプション選択肢の表示名を返す（承認レベルは Studio の文言、それ以外はエージェント側の申告名を使用）。 */
export function choiceName(o: AgentOption, c: AgentOption["choices"][number]): string {
  return o.id === "approvals" ? (S.agents.approvalLevels[c.value] ?? c.name) : c.name;
}

/**
 * 入力欄のポップアップに候補表示するエージェントかを判定する。
 * ローカルにインストール済みのエージェント、および ACP Registry エージェントのうち現在選択中または設定画面でデフォルト有効化されたものを表示する。
 */
export function usable(a: AgentCatalogView[number], picks: Record<string, unknown>): boolean {
  return !!a.found || (a.source === "registry" && (a.id in picks || !!aiPrefs().agents[a.id]?.pick));
}

const isModel = (o: AgentOption) => o.category === "model" || o.id === "model";

export function AgentPicker(props: { draft: Draft; pane: AgentsPane; agents: AgentCatalogView }) {
  const [open, setOpen] = createSignal(false);
  /** エージェント ID ごとの利用可能オプション一覧（選択中または有効化済みのエージェント分のみ遅延取得）。 */
  const [options, setOptions] = createSignal<Record<string, AgentOption[]>>({});
  /** 直近でチェック操作したエージェント ID（「別の設定を追加」押下時にどのエージェントの構成行を増やすかの判定用）。 */
  const [touched, setTouched] = createSignal<string | null>(null);
  let root: HTMLDivElement | undefined;
  const wanted = new Set<string>();
  closeOnOutside(() => root, open, () => setOpen(false));
  const d = () => props.draft;
  const api = () => props.pane.src.api;
  /** ポップアップに表示するエージェント一覧（インストール済みおよび有効化済みの ACP Registry エージェント）。 */
  const rows = createMemo(() => props.agents.filter((a) => usable(a, d().picks())));
  // ポップアップ展開中、選択中（またはデフォルト有効）のエージェントのみ順番にオプションとログイン状態を取得する（未使用の外部 CLI を裏で一斉起動しない）
  createEffect(
    () => {
      if (!open()) return "";
      const picked = d().picked();
      const configured = props.agents.filter((a) => a.found && aiPrefs().agents[a.id]?.pick).map((a) => a.id);
      return [...new Set([...picked, ...configured])].join("|");
    },
    (key) => {
      if (!key) return;
      const ids = key.split("|").filter((id) => !wanted.has(id) || !asked.has(id));
      if (ids.length === 0) return;
      for (const id of ids) {
        wanted.add(id);
        asked.add(id);
      }
      const client = untrack(api);
      void (async () => {
        for (const id of ids) {
          try {
            const res = await client.agentProbe(id);
            setOptions((m) => ({ ...m, [id]: res.options }));
            setLogins((m) => ({ ...m, [id]: res.login }));
          } catch {
            // ステータス取得 API が応答しない場合はオプションなし・状態不明（unknown）とし、「未ログイン」の誤表示は出さない
            setOptions((m) => ({ ...m, [id]: [] }));
            setLogins((m) => ({ ...m, [id]: "unknown" }));
          }
        }
      })();
    },
  );

  /** トリガーボタンに表示する要約ラベル（先頭の選択エージェント名＋他 N 件）。 */
  const label = () => {
    const ids = d().picked();
    if (ids.length === 0) return S.agents.pane.pickAgents;
    const first = props.agents.find((a) => a.id === ids[0])?.name ?? ids[0]!;
    return S.agents.pane.agentsChip(first, ids.length - 1);
  };
  /** 各構成行に並べるオプション一覧（承認レベルは下部フッターで一括設定するため除外し、モデル選択を先頭に並べる）。 */
  const shown = (id: string) => {
    const all = (options()[id] ?? []).filter((o) => o.id !== "approvals");
    return [...all.filter(isModel), ...all.filter((o) => !isModel(o))];
  };
  const current = (id: string, option: string) => options()[id]?.find((x) => x.id === option)?.current ?? "";
  /** オプションの選択肢リストを返す（他オプションの値に依存して候補が変わる dependsOn 指定がある場合は現在の選択値に応じて解決）。 */
  const choicesOf = (id: string, o: AgentOption, values: Record<string, string>) => (o.dependsOn ? (o.dependsOn.choices[values[o.dependsOn.option] || current(id, o.dependsOn.option)] ?? o.choices) : o.choices);
  const defaultOf = (id: string, o: AgentOption, values: Record<string, string>) => (o.dependsOn ? (o.dependsOn.current[values[o.dependsOn.option] || current(id, o.dependsOn.option)] ?? o.current) : o.current);
  const variants = (id: string) => d().picks()[id] ?? [];
  const change = (id: string, n: number, o: AgentOption, value: string) => {
    const next = { ...variants(id)[n], [o.id]: value };
    // 親オプションの変更により依存オプションの現在値が有効候補から外れた場合はリセットする
    for (const dep of options()[id] ?? []) if (dep.dependsOn?.option === o.id && next[dep.id] && !choicesOf(id, dep, next).some((c) => c.value === next[dep.id])) delete next[dep.id];
    d().setPick(
      id,
      variants(id).map((v, i) => (i === n ? next : v)),
    );
  };
  /** 構成行の選択 ON/OFF を切り替える（n はバリエーション番号。未選択エージェントを ON にした際は初期構成 1 件を追加）。 */
  const toggle = (id: string, n: number, on: boolean) => {
    setTouched(id);
    if (on) return d().setPick(id, [{}]);
    const rest = variants(id).filter((_, i) => i !== n);
    d().setPick(id, rest.length > 0 ? rest : null);
  };
  /** 「別の設定を追加」の対象エージェントを解決する（直近で操作した選択中エージェント、なければ選択一覧の末尾）。 */
  const addTo = () => {
    const t = touched();
    const id = t && t in d().picks() ? t : d().picked().at(-1);
    return id && variants(id).length < AI_AGENT_VARIANTS_MAX ? id : null;
  };
  const addVariant = () => {
    const id = addTo();
    if (id) d().setPick(id, [...variants(id), { ...variants(id).at(-1) }]);
  };

  /** 設定画面の「権限と承認」で指定されたデフォルト承認レベル（未設定時は「編集を自動許可」）。 */
  const approvalStart = () => aiPrefs().approval;
  /** 現在選択中の全構成に共通の承認レベル（構成間で値が揃っていない場合はデフォルト表示にフォールバック）。 */
  const approval = () => {
    const all = new Set(d().picked().flatMap((id) => variants(id).map((v) => v.approvals ?? "")));
    return all.size === 1 ? [...all][0]! : "";
  };
  const setApproval = (value: string) => {
    for (const id of d().picked())
      d().setPick(
        id,
        variants(id).map((v) => {
          const { approvals: _approvals, ...rest } = v;
          return value ? { ...rest, approvals: value } : rest;
        }),
      );
  };
  /** 承認レベルドロップダウンに並べる選択肢一覧。 */
  const approvalChoices = () => [...(approvalStart() ? [APPROVAL_EDITS] : []), ...["ask", "all"].filter((v) => v !== approvalStart())];

  return (
    <div class="agents-agent-wrap" ref={(el) => (root = el)}>
      <button
        type="button"
        class={["agents-agent-chip", { on: d().picked().length > 0 }]}
        style={{ "--agent-hue": String(d().picked()[0] ? hue(d().picked()[0]!) : BLIND_HUE) }}
        aria-haspopup="dialog"
        aria-expanded={open() ? "true" : "false"}
        title={S.agents.pane.pickerTitle}
        onClick={() => setOpen(!open())}
      >
        <i class="agents-dot" aria-hidden="true" />
        <span class="agents-agent-chip-name">{label()}</span>
        <Icon name="chevron" />
      </button>
      <Show when={open()}>
        <div class="agents-pop agents-agent-pop" role="dialog" aria-label={S.agents.pane.pickerTitle}>
          <div class="agents-pick" role="group" aria-label={S.agents.pick}>
            <For each={rows()} keyed={(a) => a.id} fallback={<p class="agents-note agents-pop-note">{S.agents.noAgents}</p>}>
              {(a) => {
                const id = () => a().id;
                const cli = () => a().protocol === "cli";
                /** エージェント行の右端に表示するステータスバッジ（未ログイン、依頼のみ）。 */
                const Status = () => (
                  <>
                    <Show when={logins()[id()] === "required"}>
                      <span class="agent-row-state is-login">{S.agents.pane.loginNeeded}</span>
                    </Show>
                    <Show when={cli()}>
                      <span class="agent-row-state">{S.agents.pane.taskOnly}</span>
                    </Show>
                  </>
                );
                return (
                  <>
                    <Show
                      when={variants(id()).length > 0}
                      fallback={
                        <div class="agent-row" data-agent={id()} style={{ "--agent-hue": String(hue(id())) }} title={a().found ?? S.agents.registry}>
                          <Check on={false} label={a().name} change={(on) => toggle(id(), 0, on)} />
                          <span class="agent-dot" />
                          <span class="agent-name">{a().name}</span>
                          <span class="spacer" />
                          <Status />
                        </div>
                      }
                    >
                      <For each={variants(id())} keyed={false}>
                        {(values, n) => (
                          <div class="agent-row on" data-agent={id()} style={{ "--agent-hue": String(hue(id())) }} title={a().found ?? S.agents.registry}>
                            <Check on={true} label={a().name} change={(on) => toggle(id(), n, on)} />
                            <span class="agent-dot" />
                            <span class="agent-name">{a().name}</span>
                            <span class="spacer" />
                            <span class="agent-opts">
                              <Show when={options()[id()] === undefined}>
                                <span class="agent-row-state">{S.agents.optionsLoading}</span>
                              </Show>
                              <For each={shown(id())}>
                                {(o) => (
                                  <select class="agents-sel agent-option" aria-label={optionName(o)} title={optionName(o)} value={values()[o.id] ?? ""} onChange={(e) => (setTouched(id()), change(id(), n, o, e.currentTarget.value))}>
                                    <option value="">{choicesOf(id(), o, values()).find((c) => c.value === defaultOf(id(), o, values()))?.name || S.agents.optionDefault("")}</option>
                                    <For each={choicesOf(id(), o, values()).filter((c) => c.value !== "" && c.value !== defaultOf(id(), o, values()))}>
                                      {(c) => (
                                        <option value={c.value} title={c.description ?? ""}>
                                          {choiceName(o, c)}
                                        </option>
                                      )}
                                    </For>
                                  </select>
                                )}
                              </For>
                            </span>
                            <Status />
                          </div>
                        )}
                      </For>
                    </Show>
                    <Show when={(a().protocol === "claude" || id() === "acp:claude-agent-acp") && variants(id()).length > 0}>
                      <ClaudeConnectionGuide acp={a().protocol === "acp"} />
                    </Show>
                  </>
                );
              }}
            </For>
          </div>
          <hr class="agents-hr" />
          <Show when={!api().phoneLan}>
            <label class="agent-row agent-row-all" title={S.agents.approvalHints[approval() === APPROVAL_EDITS ? "" : approval() || (approvalStart() ?? "")] ?? ""}>
              <span>{S.agents.optionNames.approvals}</span>
              <span class="spacer" />
              <select class="agents-sel agent-approval-all" aria-label={S.agents.optionNames.approvals} disabled={d().picked().length === 0} value={approval()} onChange={(e) => setApproval(e.currentTarget.value)}>
                <option value="">{S.agents.approvalLevels[approvalStart() ?? ""]}</option>
                <For each={approvalChoices()}>{(v) => <option value={v}>{S.agents.approvalLevels[v === APPROVAL_EDITS ? "" : v]}</option>}</For>
              </select>
            </label>
          </Show>
          <div class={["agent-row agent-row-all", { off: d().count() < 2 }]} title={S.agents.blindTitle}>
            <span>{S.agents.blind}</span>
            <span class="spacer" />
            <Toggle on={d().blindNext() && d().count() > 1} label={S.agents.blind} disabled={d().count() < 2} change={(on) => d().setBlind(on)} />
          </div>
          <hr class="agents-hr" />
          <div class="agents-pop-foot">
            <button type="button" class="ghost agent-variant-add" disabled={!addTo()} onClick={() => addVariant()}>
              {S.agents.addVariant}
            </button>
            <span class="spacer" />
            <button
              type="button"
              class="ghost agents-open-settings"
              onClick={() => {
                setOpen(false);
                props.pane.src.openSettings("agents");
              }}
            >
              {S.agents.pane.agentSettings}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
