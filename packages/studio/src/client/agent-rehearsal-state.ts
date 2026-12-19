import { createSignal } from "solid-js";
import { threadOf, type AgentPick, type ConsultSource, type RehearsalMode } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import { rehearsalScript } from "../model/rehearsal.ts";
import type { AgentsSource } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { pickOf } from "./model/character-ask.ts";
import type { ProposalTarget } from "./model/consult.ts";
import { isEnglish } from "./parts-palette.tsx";
import { S } from "./strings.ts";

export function rehearsalProposal(
  task: AgentTaskView,
  indices: readonly number[],
  speakers: readonly string[],
  language: string,
  overrideSource?: ConsultSource,
) {
  const info = task.consult;
  const rows = info?.result?.dialogue;
  const source = overrideSource ?? info?.source;
  if (!source || !info?.rehearsal || !rows || info.applied) return null;
  const selected = new Set(indices);
  const add = rehearsalScript(rows.filter((_, index) => selected.has(index)), info.rehearsal, speakers, isEnglish(language));
  return add ? { source, add } : null;
}

export function createRehearsal(o: {
  src: AgentsSource;
  load(): Promise<void>;
  select(id: string): void;
  navSeq?(): number;
  tasks(): readonly AgentTaskView[];
  mark(task: AgentTaskView, how: "insert" | "replace" | null): Promise<void>;
}) {
  const [chosen, setChosen] = createSignal<{ task: string; indices: number[]; source?: ConsultSource } | null>(null);
  const directions = new Map<string, string>();

  const send = async (input: { file: string; from: number; to: number; ids: string[]; agent: AgentPick; rehearsalAgents?: Record<string, string | AgentPick>; message: string; thread?: string; mode?: RehearsalMode }): Promise<boolean> => {
    const seq = o.navSeq?.();
    try {
      await o.src.flush();
      const [task] = await o.src.api.consult({
        mode: "chat",
        message: input.message,
        rehearsal: input.ids,
        ...(input.mode ? { rehearsalMode: input.mode } : {}),
        ...(input.mode === "separate" && input.rehearsalAgents && Object.keys(input.rehearsalAgents).length > 0 ? { rehearsalAgents: input.rehearsalAgents } : {}),
        agents: [input.agent],
        file: input.file,
        from: input.from,
        to: input.to,
        ...(input.thread ? { thread: input.thread } : {}),
      });
      if (!task) return false;
      await o.load();
      if (seq === undefined || o.navSeq?.() === seq) {
        o.select(threadOf(task));
        (o.src.showHere ?? o.src.show)();
      }
      return true;
    } catch (error) {
      o.src.notify(errorText(error));
      return false;
    }
  };

  const show = async (task: AgentTaskView, indices: number[], target?: ProposalTarget) => {
    let overrideSource: ConsultSource | undefined;
    if (target) {
      const lines = await o.src.scriptLines(target.file);
      if (!lines || target.from < 1 || target.to < target.from || target.to > lines.length) {
        o.src.notify(S.agents.consulting.applyFailed);
        return;
      }
      overrideSource = { file: target.file, from: target.from, to: target.to, expect: lines.slice(target.from - 1, target.to).join("\n") };
    }
    const draft = rehearsalProposal(task, indices, o.src.speakers(), o.src.scriptLanguage?.() ?? "", overrideSource);
    if (!draft) return;
    const at = draft.source;
    if (!overrideSource) {
      const lines = await o.src.scriptLines(at.file);
      if (!lines || lines.slice(at.from - 1, at.to).join("\n") !== at.expect) {
        o.src.notify(S.agents.character.lineChanged);
        return;
      }
    }
    setChosen({ task: task.id, indices, ...(overrideSource ? { source: overrideSource } : {}) });
    o.src.open(at.file, at.to, true);
  };

  /** 掛け合いの内容をもとに、AI 相談と同じ形式の修正案（```lim の差分・校閲付き）を作成する。target を渡すと別の場所にも作成できる。 */
  const propose = async (task: AgentTaskView, indices: readonly number[] = [], target?: ProposalTarget): Promise<boolean> => {
    const info = task.consult;
    const at = target ?? info?.source;
    const cast = info?.rehearsal;
    const rows = info?.result?.dialogue;
    if (!at || !cast || !rows?.length) return false;
    const names = new Map(cast.map(({ id, speaker }) => [id, speaker]));
    const picked = indices.length > 0 ? rows.filter((_, i) => indices.includes(i)) : rows;
    const transcript = (picked.length > 0 ? picked : rows).map((line) => `${names.get(line.character) ?? line.character}「${line.text}」`).join("\n");
    const message = S.agents.rehearsal.proposePrompt(task.prompt, transcript);
    try {
      await o.src.flush();
      const [made] = await o.src.api.consult({
        mode: "chat",
        message,
        file: at.file,
        from: at.from,
        to: at.to,
        agents: [pickOf(task)],
      });
      if (!made) return false;
      await o.load();
      o.select(threadOf(made));
      o.src.open(at.file, at.from, true);
      (o.src.showHere ?? o.src.show)();
      return true;
    } catch (error) {
      o.src.notify(errorText(error));
      return false;
    }
  };

  return {
    send, show, propose, mark: o.mark,
    chosen,
    close: () => setChosen(null),
    direction: (thread: string) => directions.get(thread) ?? "",
    setDirection(thread: string, value: string) {
      if (value) directions.set(thread, value);
      else directions.delete(thread);
    },
    active() {
      const selection = chosen();
      const task = selection ? o.tasks().find((item) => item.id === selection.task) : undefined;
      return selection && task ? { task, indices: selection.indices, ...(selection.source ? { source: selection.source } : {}) } : null;
    },
  };
}
