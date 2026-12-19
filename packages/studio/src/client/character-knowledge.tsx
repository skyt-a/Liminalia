import { createSignal, For, onCleanup, Show } from "solid-js";
import { isThirdPartyHarness } from "@liminalia/editor/agent-types";
import type { KnowledgePlace, KnowledgeResult } from "../model/character-knowledge.ts";
import type { Api } from "./api.ts";
import { openDialog } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import type { ProblemAskItem } from "./model/problem-ask.ts";
import { S } from "./strings.ts";

const T = () => S.agents.knowledge;

interface KnowledgeActions {
  api: Api;
  at: KnowledgePlace;
  name(id: string): string;
  open(at: KnowledgePlace): void;
  ask(item: ProblemAskItem, mode: "task" | "consult"): void;
}

export function showCharacterKnowledge(o: KnowledgeActions): void {
  void openDialog<void>((_answer, close) => <KnowledgeDialog {...o} close={close} />, { fallback: undefined, back: true });
}

function KnowledgeDialog(props: KnowledgeActions & { close(): void }) {
  const [choices, setChoices] = createSignal<{ id: string; name: string }[]>([]);
  const [agent, setAgent] = createSignal("");
  const [result, setResult] = createSignal<KnowledgeResult | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const controller = new AbortController();
  let started = false;
  onCleanup(() => controller.abort());
  void props.api.agents().then(
    (catalog) => {
      const found = catalog.agents.filter((a) => a.found && a.protocol !== "cli");
      setChoices(found);
      setAgent(found.find((a) => !isThirdPartyHarness(a))?.id ?? "");
    },
    (e: unknown) => setError(errorText(e)),
  );
  void props.api.characterKnowledge(props.at, null, controller.signal).then(
    (saved) => { if (!started) setResult(saved); },
    () => undefined,
  );
  const run = async () => {
    if (busy() || !agent()) return;
    started = true;
    setBusy(true);
    setError("");
    try {
      setResult(await props.api.characterKnowledge(props.at, agent(), controller.signal));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const place = (at: KnowledgePlace) => `${at.file}.lim:${at.line}`;
  const characters = () => [...new Set(result()?.findings.map((finding) => finding.character) ?? [])];
  return (
    <dialog class="dialog confirm-dialog pt-knowledge" aria-label={T().title}>
      <h2 class="pt-title">{T().title}</h2>
      <p class="pt-s pt-mut">{place(props.at)}</p>
      <div class="pt-row g6 wrap">
        <label class="pt-fld">
          <span class="pt-s">{S.agents.playtest.agent}</span>
          <span class="pt-sel">
            <select value={agent()} onChange={(e) => setAgent(e.currentTarget.value)}>
              <Show when={choices().length === 0}><option value="">{S.agents.playtest.noAgent}</option></Show>
              <Show when={choices().length > 0 && !agent()}><option value="" selected>{S.agents.routines.items.chooseAgent}</option></Show>
              <For each={choices()}>{(a) => <option value={a.id} selected={a.id === agent()}>{a.name}</option>}</For>
            </select>
          </span>
        </label>
        <button type="button" class="primary" disabled={busy() || !agent()} onClick={() => void run()}>{busy() ? T().running : T().run}</button>
      </div>
      <Show when={error()}><p role="alert" class="pt-wrn">{error()}</p></Show>
      <Show when={result()}>
        {(report) => (
          <div class="pt-col pt-knowledge-results">
            <Show when={report().changed}><p class="pt-wrn">{T().changed}</p></Show>
            <Show when={report().limited}><p class="pt-mut">{T().limited}</p></Show>
            <Show when={report().routes.length === 0}><p>{T().unreachable}</p></Show>
            <For each={report().routes}>
              {(route) => (
                <article class="pt-card">
                  <b>{T().route(route.id)}</b>
                  <Show when={route.choices.length > 0}>
                    <p class="pt-ans">{route.choices.map((choice) => choice.text).join(" → ")}</p>
                  </Show>
                </article>
              )}
            </For>
            <Show when={report().routes.length > 0 && characters().length === 0}><p class="pt-s pt-mut">{T().empty}</p></Show>
            <For each={characters()}>
              {(id) => (
                <article class="pt-card">
                  <b>{props.name(id)}</b>
                  <For each={report().findings.filter((finding) => finding.character === id)}>
                    {(finding) => (
                      <section class="pt-inset pt-col">
                        <b>{T().route(finding.route)}</b>
                        <Show when={finding.known.length > 0}><p class="pt-ans">{T().known} {finding.known.join(" / ")}</p></Show>
                        <Show when={finding.unknown.length > 0}><p class="pt-ans">{T().unknown} {finding.unknown.join(" / ")}</p></Show>
                        <Show when={finding.address}><p class="pt-ans">{T().address} {finding.address}</p></Show>
                        <div class="pt-row g6 wrap">
                          <For each={finding.evidence}>
                            {(at) => <button type="button" class="pt-link" disabled={report().changed} onClick={() => { props.close(); props.open(at); }}>{place(at)}</button>}
                          </For>
                        </div>
                      </section>
                    )}
                  </For>
                </article>
              )}
            </For>
            <For each={report().warnings}>
              {(warning) => {
                const ask = (mode: "task" | "consult") => {
                  props.close();
                  props.ask({
                    ...props.at, key: `knowledge:${props.at.file}:${props.at.line}:${warning.character}:${warning.routes.join(",")}`,
                    look: "warning", kind: T().title, message: warning.issue, hint: warning.suggestion,
                  }, mode);
                };
                return (
                <article class="pt-card">
                  <b>{props.name(warning.character)} {warning.routes.map((id) => T().route(id)).join(" / ")}</b>
                  <p class="pt-ans">{warning.issue}</p>
                  <Show when={warning.suggestion}><p class="pt-ans">{warning.suggestion}</p></Show>
                  <div class="pt-row g6 wrap">
                    <button type="button" disabled={report().changed} onClick={() => ask("task")}>{S.agents.playtest.fix}</button>
                  </div>
                </article>
                );
              }}
            </For>
          </div>
        )}
      </Show>
      <footer><button type="button" class="ghost" onClick={props.close}>{T().close}</button></footer>
    </dialog>
  );
}
