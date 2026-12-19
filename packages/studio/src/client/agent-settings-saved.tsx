import { createSignal, For, Show } from "solid-js";
import { CONSULT_ACTIONS } from "@liminalia/editor/agent-types";
import { AI_RECIPE_AGENTS_MAX, AI_RECIPE_NAME_MAX, AI_RECIPE_PROMPT_MAX, type AiRecipe } from "../protocol.ts";
import { Toggle } from "./agent-settings-parts.tsx";
import type { SettingsCtx } from "./agent-settings-shared.ts";
import { notifyOff, osNoticeOn, setNotifyOff, setOsNotice } from "./agents-memory.ts";
import { hue } from "./agents-shared.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { canAddRecipe, recipeId } from "./model/ai-recipes.ts";
import { allowOsNotify, canOsNotify } from "./os-notice.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 設定の「保存した依頼」および「通知」セクション。
 * - 保存した依頼（レシピ）: プロンプト、モード種別、対象スコープ、承認レベル、使用エージェントに名前を付けて保存するチーム共有設定（shared.json の aiRecipes）。AI 入力欄から呼び出せる。
 * - 通知: 承認待ち・作業完了・失敗の各イベント通知の ON/OFF（ローカル設定 studio.json の aiNotify）と OS デスクトップ通知の許可設定。
 */

export function SavedSection(props: { ctx: SettingsCtx }) {
  const recipes = () => props.ctx.state().aiRecipes ?? [];
  const [selected, setSelected] = createSignal<string | null>(null);
  /** フォーム上で編集中のレシピ下書き（保存ボタンを押すまで shared.json 側の登録内容は変更しない）。 */
  const [form, setForm] = createSignal<AiRecipe | null>(null);
  const agents = () => (props.ctx.catalog()?.agents ?? []).filter((a) => a.found || a.source === "registry");
  const agentName = (id: string) => (props.ctx.catalog()?.agents ?? []).find((a) => a.id === id)?.name ?? id;

  const open = (r: AiRecipe) => {
    setSelected(r.id);
    setForm(structuredClone(r));
  };
  const create = () => {
    if (!canAddRecipe(recipes().length)) return props.ctx.src.notify(S.agents.set.savedPage.full(50));
    const id = recipeId(recipes().map((r) => r.id));
    setSelected(id);
    setForm({ id, name: S.agents.set.savedPage.newName, prompt: "", kind: "task", target: "selection" });
  };
  const change = (patch: Partial<AiRecipe>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const save = () => {
    const f = form();
    const name = f?.name.trim();
    const prompt = f?.prompt.trim();
    if (!f || !name || !prompt) return;
    const next: AiRecipe = { ...f, kind: "task", name, prompt };
    props.ctx.update((s) => {
      const list = [...(s.aiRecipes ?? [])];
      const at = list.findIndex((r) => r.id === next.id);
      if (at >= 0) list[at] = next;
      else list.push(next);
      s.aiRecipes = list;
    });
    setForm(next);
  };
  const remove = async () => {
    const f = form();
    if (!f) return;
    const exists = recipes().some((r) => r.id === f.id);
    if (exists && !(await askConfirm(S.agents.set.savedPage.removeConfirm(f.name), { ok: S.agents.set.savedPage.remove }))) return;
    props.ctx.update((s) => {
      const rest = (s.aiRecipes ?? []).filter((r) => r.id !== f.id);
      if (rest.length > 0) s.aiRecipes = rest;
      else delete s.aiRecipes;
    });
    setSelected(null);
    setForm(null);
  };
  const addAgent = (id: string) => {
    const f = form();
    if (!f || id === "") return;
    const list = [...(f.agents ?? [])];
    if (list.length >= AI_RECIPE_AGENTS_MAX || list.some((a) => a.id === id && !a.options)) return;
    list.push({ id });
    change({ agents: list });
  };
  const dropAgent = (index: number) => {
    const f = form();
    if (!f) return;
    const list = (f.agents ?? []).filter((_, i) => i !== index);
    // 指定エージェントが 0 件になった場合は agents プロパティ自体を省略する（実行時にその時点で選択中のエージェントが使われる）
    if (list.length === 0)
      setForm((cur) => {
        if (!cur) return cur;
        const { agents: _gone, ...rest } = cur;
        return rest;
      });
    else change({ agents: list });
  };

  return (
    <>
      <div class="agents-pgt">
        <h1 class="agents-set-title">{S.agents.set.sections.saved}</h1>
      </div>
      <div class="agents-two">
        <section class="agents-col" aria-label={S.agents.set.savedPage.opsTitle}>
          <div class="agents-row">
            <b>{S.agents.set.savedPage.opsTitle}</b>
            <span class="spacer" />
            <span class="agents-note">{S.agents.set.savedPage.opsNote}</span>
          </div>
          <ul class="agents-tbl">
            <For each={CONSULT_ACTIONS}>
              {(id) => (
                <li class="agents-trow wide">
                  <span>{S.agents.consulting.actions[id]}</span>
                  <span class="agents-small agents-mut">{S.agents.set.savedPage.opsHow[id]}</span>
                </li>
              )}
            </For>
          </ul>
          <div class="agents-row">
            <b>{S.agents.set.savedPage.recipesTitle}</b>
            <span class="spacer" />
            <button type="button" class="agents-sm agents-recipe-add" onClick={create}>
              <Icon name="plus" />
              {S.agents.set.savedPage.add}
            </button>
          </div>
          <Show when={recipes().length > 0} fallback={<p class="agents-note">{S.agents.set.savedPage.empty}</p>}>
            <ul class="agents-tbl agents-recipes">
              <For each={recipes()}>
                {(r) => (
                  <li class={["agents-trow wide", { on: selected() === r.id }]} data-recipe={r.id}>
                    <button type="button" class="agents-recipe-open" aria-current={selected() === r.id ? "true" : "false"} onClick={() => open(r)}>
                      {r.name}
                    </button>
                    <span class={["agents-pill", r.kind === "task" ? "ac" : ""]}>{r.kind === "task" ? S.agents.consulting.kindTask : S.agents.consulting.kindConsult}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>

        <section class="agents-col" aria-label={S.agents.set.savedPage.recipesTitle}>
          <Show when={form()}>
            {(f) => (
              <div class="agents-card agents-col agents-recipe-form">
                <div class="agents-row">
                  <input
                    type="text"
                    class="agents-recipe-name"
                    aria-label={S.agents.set.savedPage.fieldName}
                    maxlength={AI_RECIPE_NAME_MAX}
                    value={f().name}
                    onInput={(e) => change({ name: e.currentTarget.value })}
                  />
                  <button type="button" class="ghost danger agents-sm" onClick={() => void remove()}>
                    {S.agents.set.savedPage.remove}
                  </button>
                  <button type="button" class="primary agents-sm agents-recipe-save" disabled={!f().name.trim() || !f().prompt.trim()} onClick={save}>
                    {S.agents.set.savedPage.save}
                  </button>
                </div>
                <label class="agents-fld">
                  <span class="agents-lbl">{S.agents.set.savedPage.fieldPrompt}</span>
                  <textarea class="agents-prompt agents-recipe-prompt" rows="4" maxlength={AI_RECIPE_PROMPT_MAX} value={f().prompt} onInput={(e) => change({ prompt: e.currentTarget.value })} />
                </label>
                <div class="agents-row wrap">
                  <label class="agents-fld">
                    <span class="agents-lbl">{S.agents.set.savedPage.fieldTarget}</span>
                    <select class="agents-sel" value={f().target} onChange={(e) => change({ target: e.currentTarget.value as AiRecipe["target"] })}>
                      <For each={["selection", "scene", "project"] as const}>{(t) => <option value={t}>{S.agents.set.savedPage.targets[t]}</option>}</For>
                    </select>
                  </label>
                  <label class="agents-fld">
                    <span class="agents-lbl">{S.agents.set.savedPage.fieldApproval}</span>
                    <select
                      class="agents-sel"
                      value={f().approval === undefined ? "follow" : f().approval}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        // 承認レベルが未指定（デフォルト設定に従う）の場合は approval プロパティを持たせない
                        setForm((cur) => {
                          if (!cur) return cur;
                          const { approval: _drop, ...rest } = cur;
                          return v === "follow" ? rest : { ...rest, approval: v as "" | "ask" | "all" };
                        });
                      }}
                    >
                      <option value="follow">{S.agents.set.permsPage.fromDefault}</option>
                      <For each={["", "ask", "all"] as const}>{(v) => <option value={v}>{S.agents.approvalLevels[v]}</option>}</For>
                    </select>
                  </label>
                </div>
                <div class="agents-fld">
                  <span class="agents-lbl">{S.agents.set.savedPage.fieldAgents}</span>
                  <div class="agents-row wrap">
                    <Show when={(f().agents ?? []).length === 0}>
                      <span class="agents-note">{S.agents.set.savedPage.useCurrent}</span>
                    </Show>
                    <For each={f().agents ?? []}>
                      {(a, i) => (
                        <span class="agents-chip agent" style={{ "--agent-hue": String(hue(a.id)) }}>
                          <i class="agents-dot" aria-hidden="true" />
                          {agentName(a.id)}
                          <Show when={a.options}>
                            <span class="agents-mut">{Object.values(a.options ?? {}).join(" ")}</span>
                          </Show>
                          <button type="button" class="ghost agents-x" aria-label={S.agents.set.agentsPage.remove} onClick={() => dropAgent(i())}>
                            <Icon name="close" />
                          </button>
                        </span>
                      )}
                    </For>
                    <label class="agents-chip dash agents-add-agent">
                      <span>{S.agents.set.savedPage.addAgent}</span>
                      <select
                        aria-label={S.agents.set.savedPage.addAgent}
                        value=""
                        onChange={(e) => {
                          addAgent(e.currentTarget.value);
                          e.currentTarget.value = "";
                        }}
                      >
                        <option value="" />
                        <For each={agents().filter((a) => f().kind === "task" || a.protocol !== "cli")}>{(a) => <option value={a.id}>{a.name}</option>}</For>
                      </select>
                    </label>
                  </div>
                </div>
              </div>
            )}
          </Show>
        </section>
      </div>
    </>
  );
}

export function NotifySection(props: { ctx: SettingsCtx }) {
  const off = () => props.ctx.state().aiNotify ?? {};
  const set = (key: "approval" | "done" | "failed", on: boolean) => {
    props.ctx.update((s) => {
      const next: NonNullable<typeof s.aiNotify> = { ...(s.aiNotify ?? {}) };
      if (on) delete next[key];
      else next[key] = false;
      if (Object.keys(next).length > 0) s.aiNotify = next;
      else delete s.aiNotify;
    });
    // 変更した通知設定をエージェント画面側のランタイム状態（notifyOff）にも即座に反映する
    const now = { ...notifyOff() };
    if (on) delete now[key];
    else now[key] = false;
    setNotifyOff(now);
  };
  return (
    <>
      <div class="agents-pgt">
        <h1 class="agents-set-title">{S.agents.set.notifyPage.title}</h1>
      </div>
      <div class="agents-card agents-col agents-notify">
        <div class="agents-row">
          <Toggle on={off().approval !== false} label={S.agents.set.notifyPage.approval} change={(on) => set("approval", on)} />
          <span>{S.agents.set.notifyPage.approval}</span>
          <span class="spacer" />
          <span class="agents-small agents-mut">{S.agents.set.notifyPage.approvalNote}</span>
        </div>
        <div class="agents-row">
          <Toggle on={off().done !== false} label={S.agents.set.notifyPage.done} change={(on) => set("done", on)} />
          <span>{S.agents.set.notifyPage.done}</span>
        </div>
        <div class="agents-row">
          <Toggle on={off().failed !== false} label={S.agents.set.notifyPage.failed} change={(on) => set("failed", on)} />
          <span>{S.agents.set.notifyPage.failed}</span>
        </div>
        <Show when={canOsNotify()}>
          <hr class="agents-hr" />
          <div class="agents-row">
            <Toggle
              on={osNoticeOn()}
              label={S.agents.set.notifyPage.desktop}
              change={(on) => {
                if (!on) return setOsNotice(false);
                // ブラウザ環境で OS 通知を ON にする際は Notification API の権限許可を要求する（拒否された場合は ON にしない）
                void allowOsNotify().then((ok) => (ok ? setOsNotice(true) : props.ctx.src.notify(S.agents.osNoticeDenied)));
              }}
            />
            <span>{S.agents.set.notifyPage.desktop}</span>
            <span class="spacer" />
            <span class="agents-small agents-mut">{S.agents.set.notifyPage.desktopNote}</span>
          </div>
        </Show>
      </div>
    </>
  );
}
