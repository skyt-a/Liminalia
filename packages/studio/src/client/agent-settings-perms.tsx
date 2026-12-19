import { createSignal, For, Show } from "solid-js";
import type { ApprovalKind, ApprovalRisk, ApprovalRule } from "@liminalia/editor/agent-types";
import { decideApproval, READ_ONLY_REASON, WORKCOPY_KEY, type ApprovalSubject } from "@liminalia/editor/approval-rules";
import type { StudioState } from "../protocol.ts";
import { Radio } from "./agent-settings-parts.tsx";
import type { SettingsCtx } from "./agent-settings-shared.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 設定の「権限と承認」セクション。
 * 左側にデフォルトの承認レベルとエージェント個別の承認レベル設定、右側に承認ルール一覧（デフォルト・固定・この依頼中のみ・エージェント別。削除可能なのは後者 2 種のみ）とルール追加フォームを配置する。
 * デフォルト承認レベル（aiApprovalDefault）、エージェント別レベル（aiAgents[id].options.approvals）、エージェント別ルール（aiApprovalRules）はすべてローカル設定（studio.json）に保存される。
 * 依頼単位の一時ルールはタスク記録（TaskRecord.approvalRules）に保持され、実際の承認判定はサーバー側（packages/agents の TaskManager）が行う。
 */

/** 承認レベル設定値（"" はプロジェクト内編集を自動許可）。 */
type Level = "" | "ask" | "all";
const LEVELS: readonly Level[] = ["", "ask", "all"];

/**
 * デフォルトおよび固定ルールの表示用定義一覧。
 * 実際の判定ロジックと同じ decideApproval に各行の代表リクエストを通して表示アクションを算出するため、承認レベルを変更すると一覧上の表示も連動して切り替わる。
 * （判定の実装本体は packages/editor/src/approval-rules.ts と TaskManager にあり、これらの組み込みルールは削除できない。）
 */
const INSIDE: ApprovalRisk = { level: "inside", reasons: [] };
const BUILT_IN: readonly { kind: ApprovalKind; scope: "scopeInside" | "scopeMcp" | "scopeReadOnly" | "scopeFollow" | "scopeOutside"; origin: "default" | "fixed"; subject: ApprovalSubject }[] = [
  { kind: "read", scope: "scopeInside", origin: "default", subject: { kind: "read", keys: [WORKCOPY_KEY], risk: INSIDE } },
  { kind: "tool", scope: "scopeMcp", origin: "default", subject: { kind: "read", keys: ["liminalia.check"], risk: INSIDE } },
  { kind: "edit", scope: "scopeFollow", origin: "default", subject: { kind: "edit", keys: [WORKCOPY_KEY], risk: INSIDE } },
  { kind: "command", scope: "scopeReadOnly", origin: "default", subject: { kind: "command", keys: ["ls"], risk: { level: "inside", reasons: [READ_ONLY_REASON] } } },
  { kind: "command", scope: "scopeInside", origin: "default", subject: { kind: "command", keys: ["lim check"], risk: INSIDE } },
  { kind: "command", scope: "scopeOutside", origin: "fixed", subject: { kind: "command", keys: [], risk: { level: "outside", reasons: [] } } },
];

export function PermsSection(props: { ctx: SettingsCtx }) {
  const st = () => props.ctx.state();
  const level = (): Level => st().aiApprovalDefault ?? "";
  const agents = () => (props.ctx.catalog()?.agents ?? []).filter((a) => a.found && a.protocol !== "cli");
  const [adding, setAdding] = createSignal(false);
  const [formAgent, setFormAgent] = createSignal("");
  const [formKind, setFormKind] = createSignal<ApprovalKind>("command");
  const [formKey, setFormKey] = createSignal("");
  const [formAction, setFormAction] = createSignal<"allow" | "ask">("allow");

  /** 現在のデフォルト承認レベルにおける組み込みルールの動作（自動許可 / 確認する / 毎回確認［固定］）を算出する。 */
  const builtInAction = (subject: ApprovalSubject): "allow" | "ask" | "always" => {
    const d = decideApproval(subject, { level: level() });
    return d.action === "allow" ? "allow" : d.by === "fixed" ? "always" : "ask";
  };
  const setLevel = (v: Level) =>
    props.ctx.update((s) => {
      if (v === "") delete s.aiApprovalDefault;
      else s.aiApprovalDefault = v;
    });
  /** エージェント個別の承認レベルを更新する（空文字はデフォルトの承認レベルに従う）。 */
  const setAgentLevel = (id: string, v: string) =>
    props.ctx.update((s) => {
      const all: NonNullable<StudioState["aiAgents"]> = { ...(s.aiAgents ?? {}) };
      const pref = { ...(all[id] ?? {}) };
      const options = { ...(pref.options ?? {}) };
      if (v === "") delete options.approvals;
      else options.approvals = v;
      if (Object.keys(options).length > 0) pref.options = options;
      else delete pref.options;
      if (pref.pick || pref.options) all[id] = pref;
      else delete all[id];
      if (Object.keys(all).length > 0) s.aiAgents = all;
      else delete s.aiAgents;
    });

  /** 現在有効な依頼単位の承認ルール一覧をタスク記録から抽出する（同一リクエスト内のタスクは重複を除いてまとめる）。 */
  const requestRules = () => {
    const seen = new Set<string>();
    const out: { task: string; title: string; rule: ApprovalRule }[] = [];
    for (const t of props.ctx.catalog()?.tasks ?? []) {
      for (const rule of t.approvalRules ?? []) {
        const key = `${t.thread ?? t.group}\0${rule.kind}\0${rule.key}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ task: t.id, title: t.prompt.split("\n")[0]!.slice(0, 40), rule });
      }
    }
    return out;
  };
  const agentName = (id: string) => (props.ctx.catalog()?.agents ?? []).find((a) => a.id === id)?.name ?? id;
  const removeRequestRule = async (task: string, rule: string) => {
    try {
      await props.ctx.src.api.agentTask(task, "rule-remove", { rule });
      await props.ctx.loadCatalog();
    } catch (e) {
      props.ctx.src.notify(S.agents.failed(errorText(e)));
    }
  };
  const removeAgentRule = (id: string) =>
    props.ctx.update((s) => {
      const rest = (s.aiApprovalRules ?? []).filter((r) => r.id !== id);
      if (rest.length > 0) s.aiApprovalRules = rest;
      else delete s.aiApprovalRules;
    });
  const addRule = () => {
    const key = formKey().trim();
    const agent = formAgent() || agents()[0]?.id;
    if (!key || !agent) return;
    const rule: ApprovalRule = { id: `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: formKind(), key: key.slice(0, 200), label: key.slice(0, 120), action: formAction(), origin: "agent", agent, created: new Date().toISOString() };
    props.ctx.update((s) => {
      s.aiApprovalRules = [...(s.aiApprovalRules ?? []), rule];
    });
    setFormKey("");
    setAdding(false);
  };

  return (
    <>
      <div class="agents-pgt">
        <h1 class="agents-set-title">{S.agents.set.sections.perms}</h1>
        <span class="spacer" />
        <span class="agents-small agents-mut">{S.agents.set.permsPage.local}</span>
      </div>
      <div class="agents-two wide-right">
        <section class="agents-col" aria-label={S.agents.set.permsPage.levelTitle}>
          <div class="agents-row">
            <b>{S.agents.set.permsPage.levelTitle}</b>
          </div>
          <div class="agents-card agents-col" role="radiogroup" aria-label={S.agents.set.permsPage.levelTitle}>
            <For each={LEVELS}>
              {(v) => (
                <div class="agents-row top">
                  <Radio on={level() === v} label={S.agents.approvalLevels[v]!} change={() => setLevel(v)} />
                  <div class="agents-col">
                    <b>{S.agents.approvalLevels[v]}</b>
                    <span class={["agents-small", v === "all" ? "agents-warn" : "agents-mut"]}>{S.agents.approvalHints[v]}</span>
                  </div>
                </div>
              )}
            </For>
          </div>
          <div class="agents-row">
            <b>{S.agents.set.permsPage.perAgent}</b>
          </div>
          <Show when={agents().length > 0} fallback={<p class="agents-note">{S.agents.set.permsPage.noAgents}</p>}>
            <div class="agents-tbl">
              <For each={agents()}>
                {(a) => (
                  <div class="agents-trow wide" data-agent={a.id}>
                    <span class="agents-row">
                      <i class="agents-dot" aria-hidden="true" />
                      {a.name}
                    </span>
                    <select class="agents-sel" aria-label={`${a.name} ${S.agents.optionNames.approvals}`} value={st().aiAgents?.[a.id]?.options?.approvals ?? ""} onChange={(e) => setAgentLevel(a.id, e.currentTarget.value)}>
                      <option value="">{S.agents.set.permsPage.fromDefault}</option>
                      <For each={LEVELS.filter((v) => v !== "")}>{(v) => <option value={v}>{S.agents.approvalLevels[v]}</option>}</For>
                    </select>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </section>

        <section class="agents-col" aria-label={S.agents.set.permsPage.rulesTitle}>
          <div class="agents-row">
            <b>{S.agents.set.permsPage.rulesTitle}</b>
            <span class="spacer" />
            <button type="button" class="agents-sm" aria-expanded={adding() ? "true" : "false"} onClick={() => setAdding(!adding())}>
              <Icon name="plus" />
              {S.agents.set.permsPage.addRule}
            </button>
          </div>
          <Show when={adding()}>
            <form
              class="agents-rule-form"
              onSubmit={(e) => {
                e.preventDefault();
                addRule();
              }}
            >
              <label class="agents-fld">
                <span class="agents-lbl">{S.agents.set.permsPage.formAgent}</span>
                <select class="agents-sel" value={formAgent() || agents()[0]?.id || ""} onChange={(e) => setFormAgent(e.currentTarget.value)}>
                  <For each={agents()}>{(a) => <option value={a.id}>{a.name}</option>}</For>
                </select>
              </label>
              <label class="agents-fld">
                <span class="agents-lbl">{S.agents.set.permsPage.formKind}</span>
                <select class="agents-sel" value={formKind()} onChange={(e) => setFormKind(e.currentTarget.value as ApprovalKind)}>
                  <For each={["read", "edit", "command", "tool"] as const}>{(k) => <option value={k}>{S.agents.set.permsPage.kinds[k]}</option>}</For>
                </select>
              </label>
              <label class="agents-fld grow">
                <span class="agents-lbl">{S.agents.set.permsPage.formKey}</span>
                <input type="text" class="mono" placeholder={S.agents.set.permsPage.formKeyPlaceholder} value={formKey()} onInput={(e) => setFormKey(e.currentTarget.value)} />
              </label>
              <label class="agents-fld">
                <span class="agents-lbl">{S.agents.set.permsPage.formAction}</span>
                <select class="agents-sel" value={formAction()} onChange={(e) => setFormAction(e.currentTarget.value as "allow" | "ask")}>
                  <option value="allow">{S.agents.set.permsPage.actions.allow}</option>
                  <option value="ask">{S.agents.set.permsPage.actions.ask}</option>
                </select>
              </label>
              <div class="agents-row">
                <button type="submit" class="primary agents-sm" disabled={!formKey().trim() || agents().length === 0}>
                  {S.agents.set.permsPage.formAdd}
                </button>
                <button type="button" class="ghost agents-sm" onClick={() => setAdding(false)}>
                  {S.agents.set.permsPage.formCancel}
                </button>
              </div>
            </form>
          </Show>
          <ul class="agents-tbl agents-rules">
            <li class="agents-trow h rules">
              <span>{S.agents.set.permsPage.colKind}</span>
              <span>{S.agents.set.permsPage.colScope}</span>
              <span>{S.agents.set.permsPage.colAction}</span>
              <span>{S.agents.set.permsPage.colOrigin}</span>
              <span />
            </li>
            <For each={BUILT_IN}>
              {(r) => (
                <li class="agents-trow rules" data-origin={r.origin}>
                  <span>{S.agents.set.permsPage.kinds[r.kind]}</span>
                  <span class="agents-small">{S.agents.set.permsPage[r.scope]}</span>
                  <span class={["agents-pill", builtInAction(r.subject) === "allow" ? "ok" : builtInAction(r.subject) === "ask" ? "warn" : "err"]}>{S.agents.set.permsPage.actions[builtInAction(r.subject)]}</span>
                  <span class="agents-small agents-mut">{S.agents.set.permsPage.origins[r.origin]}</span>
                  <span />
                </li>
              )}
            </For>
            <For each={requestRules()}>
              {(r) => (
                <li class="agents-trow rules" data-origin="request">
                  <span>{S.agents.set.permsPage.kinds[r.rule.kind]}</span>
                  <span class="agents-small agents-ell" title={`${r.rule.label}`}>
                    {S.agents.set.permsPage.requestScope(r.title, r.rule.label)}
                  </span>
                  <span class={["agents-pill", r.rule.action === "allow" ? "ok" : "warn"]}>{S.agents.set.permsPage.actions[r.rule.action]}</span>
                  <span class="agents-small agents-mut">{S.agents.set.permsPage.origins.request}</span>
                  <button type="button" class="ghost agents-x" aria-label={S.agents.set.permsPage.removeRule} title={S.agents.set.permsPage.removeRule} onClick={() => void removeRequestRule(r.task, r.rule.id)}>
                    <Icon name="close" />
                  </button>
                </li>
              )}
            </For>
            <For each={st().aiApprovalRules ?? []}>
              {(r) => (
                <li class="agents-trow rules" data-origin="agent" data-rule={r.id}>
                  <span>{S.agents.set.permsPage.kinds[r.kind]}</span>
                  <span class="agents-small agents-ell" title={r.key}>
                    {agentName(r.agent ?? "")}
                    {"　"}
                    {r.label}
                  </span>
                  <span class={["agents-pill", r.action === "allow" ? "ok" : "warn"]}>{S.agents.set.permsPage.actions[r.action]}</span>
                  <span class="agents-small agents-mut">{S.agents.set.permsPage.origins.agent}</span>
                  <button type="button" class="ghost agents-x" aria-label={S.agents.set.permsPage.removeRule} title={S.agents.set.permsPage.removeRule} onClick={() => removeAgentRule(r.id)}>
                    <Icon name="close" />
                  </button>
                </li>
              )}
            </For>
          </ul>
          {/* LAN 接続したスマートフォン側から応答可能な承認種別の一覧表示（判定ロジック自体は src/phone-agents.ts の phoneCanAnswer） */}
          <div class="agents-row">
            <b>{S.agents.set.permsPage.phoneTitle}</b>
          </div>
          <div class="agents-tbl agents-phone-rules">
            <div class="agents-trow wide">
              <span>{S.agents.set.permsPage.phoneCan}</span>
              <span class="agents-pill ok">{S.agents.set.permsPage.phoneCanAction}</span>
            </div>
            <div class="agents-trow wide">
              <span>{S.agents.set.permsPage.phoneCannot}</span>
              <span class="agents-pill">{S.agents.set.permsPage.phoneCannotAction}</span>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
