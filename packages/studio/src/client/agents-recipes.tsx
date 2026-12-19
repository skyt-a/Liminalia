import { createSignal, For, Show } from "solid-js";
import { CONSULT_ACTIONS, CONSULT_NEEDS_INSTRUCTION } from "@liminalia/editor/agent-types";
import type { AiRecipe } from "../protocol.ts";
import type { Draft } from "./agents-draft.ts";
import { closeOnOutside } from "./agents-popup.ts";
import type { AgentsPane, AgentTarget } from "./agents-shared.ts";
import { agentsOfPicks, approvalOfPicks, canAddRecipe, picksOfRecipe, recipeId, recipeName } from "./model/ai-recipes.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 入力欄の「クイック操作」メニュー。定型のクイック操作（相談アクション）と、設定画面で登録した「保存した依頼（レシピ）」を一覧表示する。
 * - クイック操作: 選択すると現在の対象スコープに対して即座に相談リクエストを送信する（追加指示が必須の操作では入力欄のテキストを指示として使用する）。
 * - 保存した依頼: 選択するとプロンプト・対象スコープ・エージェント設定を入力欄に展開する（即時送信はせず、編集してから送信できる）。
 * メニュー末尾の「この依頼を保存」から、現在入力欄にある内容を新規レシピとして登録できる。
 */
export function QuickMenu(props: { draft: Draft; pane: AgentsPane; /** 直前の相談応答待ちでクイック操作の即時送信をロックするかどうか。 */ locked?: boolean }) {
  const d = () => props.draft;
  const src = () => props.pane.src;
  const [open, setOpen] = createSignal(false);
  const [list, setList] = createSignal<AiRecipe[] | null>(null);
  let root: HTMLDivElement | undefined;
  closeOnOutside(() => root, open, () => setOpen(false));

  /** メニューを開くたびに最新のレシピ一覧を再取得する（設定画面で追加されたレシピを即座に反映するため）。 */
  const show = () => {
    if (open()) return setOpen(false);
    setOpen(true);
    void src().recipes().then(setList, () => setList([]));
  };
  /** クイック操作の即時送信を無効化する条件（エージェント未選択、送信処理中、相談非対応の CLI エージェント選択中、またはロック中）。 */
  const opsOff = () => d().busy() || d().count() === 0 || d().consultBlocked() || !!props.locked;

  /** レシピの対象スコープ設定を現在のカーソル位置に基づく `AgentTarget` に変換する（`selection` は選択範囲、`scene` は現在シーン、`project` は全体＝null）。 */
  const targetOf = (r: AiRecipe): AgentTarget | null => {
    const at = src().cursor();
    if (r.target === "project") return null;
    if (!at) return null;
    if (r.target === "scene") return at.label ? { file: at.file, label: at.label } : { file: at.file };
    return at;
  };
  const apply = (r: AiRecipe) => {
    d().setPrompt(r.prompt);
    // 「選択中の行」対象のレシピは動的ターゲット追従（破線タグ）のまま維持し、固定ピンにはしない
    if (r.target === "selection") d().unpin();
    else d().setTarget(targetOf(r));
    const picks = picksOfRecipe(r);
    if (picks) {
      for (const id of d().picked()) if (!(id in picks)) d().setPick(id, null);
      for (const [id, variants] of Object.entries(picks)) d().setPick(id, variants);
    }
    setOpen(false);
    d().focusPrompt.run();
  };
  const saveCurrent = async () => {
    const prompt = d().prompt().trim();
    if (!prompt) return;
    const current = list() ?? [];
    if (!canAddRecipe(current.length)) return src().notify(S.agents.set.savedPage.full(50));
    const at = d().aim();
    const target: AiRecipe["target"] = at?.line ? "selection" : at?.label ? "scene" : "project";
    const agents = agentsOfPicks(d().picks());
    const approval = approvalOfPicks(d().picks());
    const name = recipeName(prompt, S.agents.set.savedPage.newName);
    const recipe: AiRecipe = { id: recipeId(current.map((r) => r.id)), name, prompt, kind: "task", target, ...(approval !== undefined ? { approval } : {}), ...(agents.length > 0 ? { agents } : {}) };
    try {
      await src().saveRecipes((all) => [...all, recipe]);
      setList([...current, recipe]);
      src().notify(S.agents.set.savedPage.savedNow(name));
    } catch (e) {
      src().notify(S.agents.failed(e instanceof Error ? e.message : String(e)));
    }
  };

  return (
    <div class="agents-quick-wrap" ref={(el) => (root = el)}>
      <button type="button" class={["ghost agents-quick", { on: open() }]} aria-haspopup="menu" aria-expanded={open() ? "true" : "false"} onClick={show}>
        {S.agents.consulting.operations}
        <Icon name="chevron" />
      </button>
      <Show when={open()}>
        <div class="agents-pop agents-quick-pop" role="menu" aria-label={S.agents.consulting.operations}>
          <p class="agents-pop-group">{S.agents.consulting.operations}</p>
          <For each={CONSULT_ACTIONS}>
            {(id) => (
              <button
                type="button"
                class="agents-pop-item"
                role="menuitem"
                data-action={id}
                disabled={opsOff()}
                title={CONSULT_NEEDS_INSTRUCTION.includes(id) ? S.agents.consulting.commandTitle : ""}
                onClick={() => {
                  setOpen(false);
                  d().operate(id);
                }}
              >
                <span>{S.agents.consulting.actions[id]}</span>
                <Show when={CONSULT_NEEDS_INSTRUCTION.includes(id)}>
                  <span class="agents-pop-count">{S.agents.consulting.needsInstruction}</span>
                </Show>
              </button>
            )}
          </For>
          <hr class="agents-hr" />
          <p class="agents-pop-group">{S.agents.set.savedPage.pick}</p>
          <Show when={list()} fallback={<p class="agents-note agents-pop-note">…</p>}>
            {(all) => (
              <Show when={all().length > 0} fallback={<p class="agents-note agents-pop-note">{S.agents.set.savedPage.pickNone}</p>}>
                <For each={all()}>
                  {(r) => (
                    <button type="button" class="agents-pop-item" role="menuitem" data-recipe={r.id} title={S.agents.set.savedPage.pickTitle} onClick={() => apply(r)}>
                      <span>{r.name}</span>
                      <span class="agents-pop-count">{r.kind === "task" ? S.agents.consulting.kindTask : S.agents.consulting.kindConsult}</span>
                    </button>
                  )}
                </For>
              </Show>
            )}
          </Show>
          <button type="button" class="ghost agents-recipe-save-now" role="menuitem" disabled={!d().prompt().trim()} title={S.agents.set.savedPage.saveCurrentTitle} onClick={() => void saveCurrent()}>
            {S.agents.set.savedPage.saveCurrent}
          </button>
        </div>
      </Show>
    </div>
  );
}
