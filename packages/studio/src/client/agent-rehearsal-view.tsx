import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { REHEARSAL_CAST_MAX, REHEARSAL_SEPARATE_MAX, type RehearsalMode } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import { rehearsalLines } from "../model/rehearsal.ts";
import { CharacterFace } from "./agent-character-view.tsx";
import { caretTargetOf, sameProposalTarget } from "./code-proposal.tsx";
import { usable } from "./agents-agent-pick.tsx";
import type { AgentsSession } from "./agents-session.tsx";
import { ACTIVE } from "./agents-shared.ts";
import { closeOnOutside, openDialog } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import type { Thread } from "./model/agent-threads.ts";
import { firstAgent, pickOf } from "./model/character-ask.ts";
import { recordText } from "./record-text.ts";
import { S } from "./strings.ts";

const T = () => S.agents.rehearsal;

interface Setup {
  ses: AgentsSession;
  file: string;
  from: number;
  to: number;
  cast: { id: string; speaker: string }[];
  onStage: readonly string[];
}

export async function startRehearsal(o: Setup): Promise<void> {
  await o.ses.ready();
  const chosen = await openDialog<SetupAnswer | null>(
    (answer, cancel) => <RehearsalSetup {...o} answer={answer} cancel={cancel} />,
    { fallback: null, back: true, focus: (dialog) => dialog.querySelector("textarea") },
  );
  if (!chosen) return;
  const picks = o.ses.draft.picks();
  const agent = firstAgent([{ id: chosen.agent }], picks);
  if (!agent) return;
  let rehearsalAgents: Record<string, import("@liminalia/editor/agent-types").AgentPick> | undefined;
  if (chosen.mode === "separate" && chosen.rehearsalAgents) {
    const entries = Object.entries(chosen.rehearsalAgents).flatMap(([who, agId]) => {
      const pick = firstAgent([{ id: agId }], picks);
      return pick ? [[who, pick] as const] : [];
    });
    if (entries.length > 0) rehearsalAgents = Object.fromEntries(entries);
  }
  await o.ses.rehearsal.send({
    ids: chosen.ids,
    message: chosen.message,
    mode: chosen.mode,
    ...(rehearsalAgents ? { rehearsalAgents } : {}),
    file: o.file,
    from: o.from,
    to: o.to,
    agent,
  });
}

interface SetupAnswer {
  ids: string[];
  message: string;
  agent: string;
  mode: RehearsalMode;
  rehearsalAgents?: Record<string, string>;
}

function RehearsalSetup(props: Setup & { answer(value: SetupAnswer): void; cancel(): void }) {
  const available = props.ses.agents().filter((agent) => agent.protocol !== "cli" && usable(agent, props.ses.draft.picks()));
  const [agent, setAgent] = createSignal(firstAgent(available, props.ses.draft.picks())?.id ?? "");
  const [mode, setModeSignal] = createSignal<RehearsalMode>("single");
  const [query, setQuery] = createSignal("");
  const [situation, setSituation] = createSignal("");
  const [selected, setSelected] = createSignal(props.onStage.filter((id) => props.cast.some((who) => who.id === id)).slice(0, REHEARSAL_CAST_MAX));
  const [castAgents, setCastAgents] = createSignal<Record<string, string>>({});
  const maxCast = () => (mode() === "separate" ? REHEARSAL_SEPARATE_MAX : REHEARSAL_CAST_MAX);
  const setMode = (next: RehearsalMode) => {
    setModeSignal(next);
    if (next === "separate") setSelected((ids) => ids.slice(0, REHEARSAL_SEPARATE_MAX));
  };
  const filtered = () => props.cast.filter(({ id, speaker }) => `${speaker} ${id}`.toLocaleLowerCase().includes(query().trim().toLocaleLowerCase()));
  const speakers = () => props.cast.filter((who) => selected().includes(who.id)).map((who) => who.speaker);
  const ready = () => selected().length >= 2 && selected().length <= maxCast() && new Set(speakers()).size === selected().length && !!situation().trim() && !!agent();
  const buildRehearsalAgents = (): Record<string, string> | undefined => {
    if (mode() !== "separate") return undefined;
    const map = castAgents();
    const entries = selected().flatMap((id) => (map[id] && map[id] !== agent() ? [[id, map[id]!] as const] : []));
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };
  return (
    <dialog class="dialog confirm-dialog rehearsal-setup" aria-label={T().title} onMouseDown={closeOnOutside}>
      <h2 class="ca-tt2">{T().title}</h2>
      <p class="ca-s ca-mut">{S.agents.character.at(props.file, props.from, props.to)}</p>
      <div class="ca-col g6">
        <span>{T().mode}</span>
        <div class="agents-segd" role="group" aria-label={T().mode}>
          <button type="button" class={["agents-seg", { on: mode() === "single" }]} aria-pressed={mode() === "single" ? "true" : "false"} onClick={() => setMode("single")}>
            {T().modeSingle}
          </button>
          <button type="button" class={["agents-seg", { on: mode() === "separate" }]} aria-pressed={mode() === "separate" ? "true" : "false"} onClick={() => setMode("separate")}>
            {T().modeSeparate}
          </button>
        </div>
      </div>
      <fieldset>
        <legend>{T().cast(selected().length)}</legend>
        <input type="search" aria-label={T().search} placeholder={T().search} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
        <div class="rehearsal-cast">
          <For each={filtered()}>
            {(who) => (
              <div class="rehearsal-cast-row">
                <label class="ca-row g8">
                  <input type="checkbox" checked={selected().includes(who.id)}
                    disabled={!selected().includes(who.id) && (selected().length >= maxCast() || speakers().includes(who.speaker))}
                    onChange={(e) => {
                      const checked = e.currentTarget.checked;
                      setSelected((ids) => checked ? [...ids, who.id] : ids.filter((id) => id !== who.id));
                    }} />
                  <CharacterFace src={props.ses.src} who={who.id} size={18} />
                  <span>{who.speaker}</span>
                </label>
                <Show when={mode() === "separate" && selected().includes(who.id) && available.length > 1}>
                  <select
                    class="rehearsal-cast-agent"
                    aria-label={T().castAgent(who.speaker)}
                    value={castAgents()[who.id] ?? ""}
                    onChange={(e) => {
                      const val = e.currentTarget.value;
                      setCastAgents((prev) => ({ ...prev, [who.id]: val }));
                    }}
                  >
                    <option value="">{T().sameAgent}</option>
                    <For each={available}>
                      {(item) => (
                        <option value={item.id} selected={castAgents()[who.id] === item.id}>
                          {item.name}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
              </div>
            )}
          </For>
        </div>
      </fieldset>
      <label class="ca-col g6">
        {T().situation}
        <textarea rows={3} maxlength={2000} value={situation()} onInput={(e) => setSituation(e.currentTarget.value)} />
      </label>
      <label class="ca-col g6">
        {S.agents.playtest.agent}
        <select value={agent()} onChange={(e) => setAgent(e.currentTarget.value)}>
          <Show when={available.length === 0}><option value="">{S.agents.character.noAgent}</option></Show>
          <For each={available}>{(item) => <option value={item.id} selected={item.id === agent()}>{item.name}</option>}</For>
        </select>
      </label>
      <footer>
        <button type="button" class="ghost" onClick={props.cancel}>{S.confirm.cancel}</button>
        <button type="button" class="primary" disabled={!ready()} onClick={() => {
          const perCast = buildRehearsalAgents();
          props.answer({ ids: selected(), message: situation().trim(), agent: agent(), mode: mode(), ...(perCast ? { rehearsalAgents: perCast } : {}) });
        }}>{T().start}</button>
      </footer>
    </dialog>
  );
}

function visibleDialogue(task: AgentTaskView) {
  if (task.consult?.result?.dialogue) return task.consult.result.dialogue;
  if (task.status !== "running" || !task.consult?.rehearsal) return [];
  let id: string | undefined;
  let raw = "";
  for (const event of task.events) {
    if (event.type !== "message") continue;
    if (event.id !== id) { id = event.id; raw = ""; }
    raw += event.text;
  }
  return rehearsalLines(raw, task.consult.rehearsal, false);
}

export function RehearsalThread(props: { ses: AgentsSession; thread: Thread }) {
  const turns = () => props.thread.turns.map((turn) => turn.list[0]!);
  const first = () => turns()[0]!;
  const active = () => turns().find((task) => ACTIVE.has(task.status));
  const [direction, setDirection] = createSignal(props.ses.rehearsal.direction(props.thread.id));
  const [sending, setSending] = createSignal(false);
  let scroller: HTMLDivElement | undefined;
  let stick = true;
  let prevTurns = 0;
  const onScroll = () => {
    if (scroller) stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
  };
  const scrollKey = createMemo(() => {
    const list = turns();
    const task = list.at(-1);
    return task ? `${list.length}:${task.id}:${visibleDialogue(task).length}` : "";
  });
  createEffect(scrollKey, () => {
    const count = turns().length;
    const isFirst = prevTurns === 0;
    const addedTurn = !isFirst && count > prevTurns;
    prevTurns = count;
    const shouldScroll = addedTurn || (isFirst ? count > 1 || !!active() : stick);
    if (!shouldScroll) return;
    if (addedTurn) stick = true;
    requestAnimationFrame(() => {
      if (scroller && (addedTurn || stick)) scroller.scrollTop = scroller.scrollHeight;
    });
  });
  const send = async () => {
    const source = first().consult?.source;
    const cast = first().consult?.rehearsal;
    const mode = first().consult?.rehearsalMode;
    const message = direction().trim();
    if (!source || !cast || !message || active() || sending()) return;
    setSending(true);
    try {
      const perCast = mode === "separate"
        ? Object.fromEntries(
            cast.flatMap((who) =>
              who.agent && who.agent.id !== first().agent.id
                ? [[who.id, { id: who.agent.id, ...(who.agent.options ? { options: who.agent.options } : {}) }] as const]
                : [],
            ),
          )
        : undefined;
      if (await props.ses.rehearsal.send({
        file: source.file, from: source.from, to: source.to, ids: cast.map(({ id }) => id),
        agent: pickOf(first()), thread: props.thread.id, message,
        ...(mode ? { mode } : {}),
        ...(perCast && Object.keys(perCast).length > 0 ? { rehearsalAgents: perCast } : {}),
      })) {
        setDirection("");
        props.ses.rehearsal.setDirection(props.thread.id, "");
      }
    } finally {
      setSending(false);
    }
  };
  return (
    <div class="ca-thread rehearsal-thread">
      <div class="ca-ait" ref={(element) => (scroller = element)} onScroll={onScroll}>
        <div class="ca-col g6">
          <h2 class="ca-tt2">{T().title}</h2>
          <div class="ca-row g6 wrap">
            <Show when={first().consult?.rehearsalMode === "separate"}>
              <span class="agents-chip sm on">{T().modeSeparate}</span>
            </Show>
            <For each={first().consult?.rehearsal}>
              {(who) => (
                <span class="agents-chip sm">
                  <CharacterFace src={props.ses.src} who={who.id} size={14} /> {who.speaker}
                  <Show when={who.agent && who.agent.id !== first().agent.id}>
                    <span class="ca-mut">({who.agent?.name ?? who.agent?.id})</span>
                  </Show>
                </span>
              )}
            </For>
            <Show when={first().consult?.source}>{(at) => (
              <button type="button" class="agents-chip sm" onClick={() => props.ses.src.open(at().file, at().from)}>{S.agents.character.at(at().file, at().from, at().to)}</button>
            )}</Show>
          </div>
        </div>
        <For each={turns()} keyed={(task) => task.id}>
          {(task) => <RehearsalTurn ses={props.ses} task={task()} />}
        </For>
      </div>
      <form class="ca-aic rehearsal-follow" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea rows={2} aria-label={T().continue} placeholder={T().continue} maxlength={2000}
          value={direction()} onInput={(e) => {
            setDirection(e.currentTarget.value);
            props.ses.rehearsal.setDirection(props.thread.id, e.currentTarget.value);
          }} />
        <Show when={active()} fallback={<button type="submit" class="primary" disabled={!direction().trim() || sending()}>{T().send}</button>}>
          {(task) => <button type="button" onClick={() => void props.ses.src.api.agentTask(task().id, "cancel").then(() => props.ses.load(), (e) => props.ses.src.notify(errorText(e)))}>{T().cancel}</button>}
        </Show>
      </form>
    </div>
  );
}

function RehearsalTurn(props: { ses: AgentsSession; task: AgentTaskView }) {
  const [selected, setSelected] = createSignal<number[]>([]);
  const [proposing, setProposing] = createSignal(false);
  const [useCaret, setUseCaret] = createSignal(false);
  const dialogue = createMemo(() => visibleDialogue(props.task));
  const editable = () => !!props.task.consult?.result?.dialogue && !props.task.consult.applied;
  const name = (id: string) => props.task.consult?.rehearsal?.find((who) => who.id === id)?.speaker ?? id;
  const origin = () => {
    const s = props.task.consult?.source;
    return s ? { file: s.file, from: s.from, to: s.to } : null;
  };
  const caret = () => caretTargetOf(props.ses.src);
  const canSwitch = () => {
    const c = caret();
    return !!c && !sameProposalTarget(origin(), c);
  };
  const target = () => (useCaret() && caret() ? caret()! : undefined);
  const targetLabel = () => {
    const at = target() ?? origin();
    return at ? S.agents.character.at(at.file, at.from, at.to) : "";
  };
  const createProposal = async () => {
    if (proposing()) return;
    setProposing(true);
    try {
      await props.ses.rehearsal.propose(props.task, selected(), target());
    } finally {
      setProposing(false);
    }
  };
  return (
    <>
      <div class="ca-me"><p class="ca-me-text">{props.task.prompt}</p></div>
      <div class="ca-card rehearsal-response">
        <Show when={ACTIVE.has(props.task.status)}><span role="status" class="ca-s ca-mut">{T().running}</span></Show>
        <Show when={props.task.error}><p role="alert" class="ca-fail">{recordText(props.task.error!)}</p></Show>
        <Show when={props.task.status === "cancelled"}><span class="ca-s ca-mut">{S.agents.status.cancelled}</span></Show>
        <For each={dialogue()} keyed={false}>
          {(line, index) => (
            <label class="rehearsal-line">
              <Show when={editable()}>
                <input type="checkbox" checked={selected().includes(index)} onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  setSelected((old) => checked ? [...old, index] : old.filter((i) => i !== index));
                }} />
              </Show>
              <CharacterFace src={props.ses.src} who={line().character} size={20} />
              <span class="rehearsal-speech"><b>{name(line().character)}</b><span>{line().text}</span></span>
            </label>
          )}
        </For>
        <Show when={editable()}>
          <div class="ca-row g6 wrap">
            <button type="button" class="ghost ca-btn" disabled={selected().length === 0} onClick={() => void props.ses.rehearsal.show(props.task, selected(), target())}>
              {S.agents.character.showInScenario}
            </button>
            <button type="button" class="ca-btn" disabled={proposing()} onClick={() => void createProposal()}>
              {proposing() ? T().proposing : T().propose}
            </button>
            <Show when={canSwitch()}>
              <button type="button" class="ghost ca-btn sm" title={targetLabel()} onClick={() => setUseCaret((v) => !v)}>
                {useCaret() ? `${S.agents.consulting.useOrigin}` : `${S.agents.consulting.useCaret} (${S.agents.character.at(caret()!.file, caret()!.from, caret()!.to)})`}
              </button>
            </Show>
          </div>
        </Show>
        <Show when={props.task.consult?.applied}><span class="agents-chip sm">{S.agents.status.adopted}</span></Show>
      </div>
    </>
  );
}
