import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { isThirdPartyHarness } from "@liminalia/editor/agent-types";
import type { LoreCandidate, LoreEdit, LoreScope, LoreState } from "../model/lore-harvest.ts";
import type { Api } from "./api.ts";
import { openDialog } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";
import "./lore-harvest.css";

const T = () => S.agents.loreHarvest;

interface Options {
  api: Api;
  at: { file: string; line: number } | null;
  name(id: string): string;
  open(file: string, line: number): void;
  queueWrite<T>(write: () => Promise<T>): Promise<T>;
}

export function showLoreHarvest(options: Options): void {
  void openDialog<void>((_answer, close) => <LoreDialog {...options} close={close} />, { fallback: undefined, back: true });
}

function LoreDialog(props: Options & { close(): void }) {
  const [catalog, setCatalog] = createSignal<{ id: string; name: string }[]>([]);
  const [agent, setAgent] = createSignal("");
  const [scope, setScope] = createSignal<LoreScope["kind"]>(props.at ? "scene" : "project");
  const [state, setState] = createSignal<LoreState | null>(null);
  const [edits, setEdits] = createSignal<Record<string, LoreEdit>>({});
  const [checked, setChecked] = createSignal<string[]>([]);
  const [ignored, setIgnored] = createSignal(false);
  const [busy, setBusy] = createSignal<"extract" | "save" | "">("");
  const [problem, setProblem] = createSignal("");
  const [undo, setUndo] = createSignal<string | null>(null);
  const controller = new AbortController();
  let extraction: AbortController | undefined;
  onCleanup(() => {
    controller.abort();
    extraction?.abort();
  });

  void props.api.agents().then((result) => {
    const agents = result.agents.filter((entry) => entry.found && entry.protocol !== "cli");
    setCatalog(agents);
    setAgent(agents.find((entry) => !isThirdPartyHarness(entry))?.id ?? "");
  }, (error: unknown) => setProblem(errorText(error)));
  void props.api.loreHarvest(controller.signal).then(setState, (error: unknown) => setProblem(errorText(error)));

  const shown = createMemo(() => state()?.candidates.filter((candidate) => candidate.status === (ignored() ? "ignored" : "pending")) ?? []);
  const selected = createMemo(() => shown().filter((candidate) => checked().includes(candidate.id)));
  const draft = (candidate: LoreCandidate): LoreEdit => edits()[candidate.id] ?? {
    id: candidate.id,
    text: candidate.text,
    ...(candidate.target.kind === "reference" ? { path: candidate.target.path } : {}),
  };
  const edit = (candidate: LoreCandidate, value: Partial<LoreEdit>) => setEdits((before) => ({ ...before, [candidate.id]: { ...draft(candidate), ...value } }));
  const perform = async (mode: "extract" | "save", action: () => Promise<void>) => {
    if (busy()) return;
    setProblem("");
    setBusy(mode);
    try {
      await action();
    } catch (error) {
      if (!controller.signal.aborted && !extraction?.signal.aborted) setProblem(errorText(error));
    } finally {
      setBusy("");
    }
  };
  const run = () => void perform("extract", async () => {
    const kind = scope();
    const target: LoreScope = kind === "project" || !props.at ? { kind: "project" } : kind === "scene" ? { kind, ...props.at } : { kind, file: props.at.file };
    extraction = new AbortController();
    try {
      setState(await props.api.extractLore(target, agent(), extraction.signal));
    } catch (error) {
      if (!extraction.signal.aborted) throw error;
    } finally {
      extraction = undefined;
    }
  });
  const apply = () => void perform("save", async () => {
    const edits = selected().map(draft);
    const result = await props.queueWrite(() => props.api.applyLore(edits));
    setState(result);
    setChecked([]);
    setUndo(result.undo);
  });
  const revert = () => void perform("save", async () => {
    const id = undo();
    if (!id) return;
    const result = await props.queueWrite(() => props.api.undoApply(id, "undone"));
    if (!result.ok) throw new Error(T().undoConflict);
    setUndo(null);
    setState(await props.api.loreHarvest(controller.signal));
  });
  const setIgnoredState = (candidate: LoreCandidate) => void perform("save", async () => {
    setState(await props.api.ignoreLore(candidate.id, candidate.status !== "ignored"));
    setChecked((before) => before.filter((id) => id !== candidate.id));
  });
  const targetName = (candidate: LoreCandidate) => {
    const target = candidate.target;
    if (target.kind === "cast") return T().castNote(props.name(target.character));
    if (target.kind === "glossary") return T().glossaryEntry(target.term);
    return T().reference;
  };

  return (
    <dialog class="dialog confirm-dialog lore-harvest" aria-label={T().title}>
      <h2 class="pt-title">{T().title}</h2>
      <div class="pt-row g6 wrap">
        <label class="pt-fld">
          <span class="pt-s">{T().scope}</span>
          <span class="pt-sel">
            <select disabled={!!busy()} value={scope()} onChange={(e) => {
              const v = e.currentTarget.value;
              setScope(v === "scene" || v === "file" ? v : "project");
            }}>
              <Show when={props.at}>
                <option value="scene">{T().scene}</option>
                <option value="file">{T().file}</option>
              </Show>
              <option value="project">{T().project}</option>
            </select>
          </span>
        </label>
        <label class="pt-fld">
          <span class="pt-s">{S.agents.playtest.agent}</span>
          <span class="pt-sel">
            <select disabled={!!busy()} value={agent()} onChange={(e) => setAgent(e.currentTarget.value)}>
              <Show when={!catalog().length}><option value="">{S.agents.playtest.noAgent}</option></Show>
              <Show when={catalog().length > 0 && !agent()}><option value="" selected>{S.agents.routines.items.chooseAgent}</option></Show>
              <For each={catalog()}>{(entry) => <option value={entry.id} selected={entry.id === agent()}>{entry.name}</option>}</For>
            </select>
          </span>
        </label>
        <button type="button" class="primary" disabled={!!busy() || !agent()} onClick={run}>
          {busy() === "extract" ? T().running : T().run}
        </button>
        <Show when={busy() === "extract"}>
          <button type="button" class="ghost" onClick={() => extraction?.abort()}>{T().stop}</button>
        </Show>
      </div>
      <Show when={problem()}><p role="alert" class="pt-wrn">{problem()}</p></Show>
      <label class="lore-harvest-check">
        <input type="checkbox" checked={ignored()} disabled={!!busy()} onChange={(e) => setIgnored(e.currentTarget.checked)} />
        {T().ignored}
      </label>
      <div class="lore-harvest-list" aria-busy={busy() ? "true" : "false"}>
        <Show when={state()}>
          <For each={shown()} fallback={<p>{T().empty}</p>}>
            {(candidate) => (
              <article class="pt-card lore-harvest-card">
                <div class="pt-row g6 wrap">
                  <Show when={!ignored()}>
                    <label class="lore-harvest-check">
                      <input type="checkbox" checked={checked().includes(candidate.id)} disabled={!!busy()} onChange={(e) => {
                        setChecked((before) => e.currentTarget.checked ? [...before, candidate.id] : before.filter((id) => id !== candidate.id));
                      }} />
                      {T().select}
                    </label>
                  </Show>
                  <b>{T().kinds[candidate.kind]}</b>
                  <button type="button" class="pt-link" onClick={() => { props.close(); props.open(candidate.file, candidate.line); }}>
                    {T().source(candidate.file, candidate.line)}
                  </button>
                </div>
                <blockquote>{candidate.quote}</blockquote>
                <label class="pt-fld">
                  <span>{T().text}</span>
                  <textarea rows={2} maxlength={1200} disabled={!!busy() || ignored()} value={draft(candidate).text} onInput={(e) => edit(candidate, { text: e.currentTarget.value })} />
                </label>
                <Show when={candidate.target.kind === "reference"} fallback={<span>{targetName(candidate)}</span>}>
                  <label class="pt-fld">
                    <span>{targetName(candidate)}</span>
                    <input type="text" spellcheck={false} disabled={!!busy() || ignored()} value={draft(candidate).path ?? ""} onInput={(e) => edit(candidate, { path: e.currentTarget.value })} />
                  </label>
                </Show>
                <button type="button" class="ghost" disabled={!!busy()} onClick={() => setIgnoredState(candidate)}>
                  {ignored() ? T().restore : T().ignore}
                </button>
              </article>
            )}
          </For>
        </Show>
      </div>
      <footer>
        <Show when={undo()}><button type="button" class="ghost" disabled={!!busy()} onClick={revert}>{T().undo}</button></Show>
        <button type="button" class="primary" disabled={!!busy() || !selected().length || selected().length > 100 || selected().some((candidate) => !draft(candidate).text.trim() || draft(candidate).path === "")} onClick={apply}>
          {T().apply(selected().length)}
        </button>
        <button type="button" class="ghost" onClick={props.close}>{T().close}</button>
      </footer>
    </dialog>
  );
}
