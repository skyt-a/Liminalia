import { createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { CodeBlockRenderer } from "./agent-text.tsx";
import type { AgentsSource } from "./agents-shared.ts";
import { applyEdit, isScenarioCodeLang, mergeCodeProposal, type ApplyHow, type ProposalTarget } from "./model/consult.ts";
import { S } from "./strings.ts";

/**
 * AI 応答（レポートや相談の回答）に含まれるシナリオコードブロック提案を、対象行範囲へワンクリックで適用するコンポーネント。
 * 適用時は最新のシナリオ行を再取得し、既存のコマンド行や空行を保持するマージ（`mergeCodeProposal`）および Undo 記録（`applyConsult`）を行う。
 */

export type ApplyCodeResult = false | { undo?: () => Promise<boolean> };

export type ApplyCodeFn = (target: ProposalTarget, code: string, how: ApplyHow, undone?: () => void) => Promise<ApplyCodeResult>;

/** 2つの適用先ターゲットが同一箇所を指しているか判定する（`createMemo` の等価比較用）。 */
export function sameProposalTarget(a: ProposalTarget | null, b: ProposalTarget | null): boolean {
  return a === b || (!!a && !!b && a.file === b.file && a.from === b.from && a.to === b.to);
}

/** 現在エディタで選択中の行範囲（未選択時はカーソル行）を適用先ターゲット形式に変換する。ファイル未オープン時は `null`。 */
export function caretTargetOf(src: Pick<AgentsSource, "caret">): ProposalTarget | null {
  const c = src.caret?.() ?? null;
  if (!c) return null;
  const from = Math.min(c.from, c.to ?? c.from);
  const to = Math.max(c.from, c.to ?? c.from);
  return { file: c.file, from, to };
}

/** AI 応答内の提案コードブロックを指定された行範囲へ適用する。 */
export async function applyCodeProposal(
  src: Pick<AgentsSource, "scriptLines" | "applyConsult" | "notify">,
  target: ProposalTarget,
  code: string,
  how: ApplyHow,
  undone?: () => void,
): Promise<ApplyCodeResult> {
  const lines = await src.scriptLines(target.file);
  if (!lines || target.from < 1 || target.to < target.from || target.to > lines.length) {
    src.notify(S.agents.consulting.applyFailed);
    return false;
  }
  const orig = lines.slice(target.from - 1, target.to);
  const expect = orig.join("\n");
  const next = how === "replace" ? mergeCodeProposal(orig, code) : code.replace(/\r\n/g, "\n");
  return src.applyConsult({ file: target.file, ...applyEdit({ ...target, expect }, next, how) }, how, undone);
}

/** 提案コードブロック表示とアクションバー（適用先表示・置換・直後に追加・元に戻す）。 */
export function CodeProposalBlock(props: {
  code: string;
  target: ProposalTarget;
  caret?: () => ProposalTarget | null;
  apply: ApplyCodeFn;
  open(file: string, line: number): void;
}): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  const [applied, setApplied] = createSignal<{ how: ApplyHow; at: ProposalTarget } | null>(null);
  const [undoFn, setUndoFn] = createSignal<(() => Promise<boolean>) | null>(null);
  const [useCaret, setUseCaret] = createSignal(false);
  const caret = () => props.caret?.() ?? null;
  const canSwitch = () => {
    const c = caret();
    return !!c && !sameProposalTarget(c, props.target);
  };
  const activeTarget = () => (useCaret() && caret() ? caret()! : props.target);

  const reset = () => {
    setApplied(null);
    setUndoFn(null);
  };

  const run = async (how: ApplyHow) => {
    if (busy() || applied()) return;
    const at = activeTarget();
    setBusy(true);
    try {
      const done = await props.apply(at, props.code, how, reset);
      if (!done) return;
      setApplied({ how, at });
      setUndoFn(() => done.undo ?? null);
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    const fn = undoFn();
    if (busy() || !fn) return;
    setBusy(true);
    try {
      const ok = await fn();
      if (ok) reset();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="agent-code-proposal">
      <pre>
        <code>{props.code}</code>
      </pre>
      <div class="agent-code-acts">
        <button type="button" class="ghost agent-code-place" onClick={() => props.open(activeTarget().file, activeTarget().from)}>
          {S.agents.pane.range(activeTarget().file, activeTarget().from, activeTarget().to)}
        </button>
        <Show when={!applied() && canSwitch()}>
          <button type="button" class="ghost" onClick={() => setUseCaret((v) => !v)}>
            {useCaret() ? S.agents.consulting.useOrigin : S.agents.consulting.useCaret}
          </button>
        </Show>
        <span class="spacer" />
        <Show
          when={applied()}
          fallback={
            <>
              <button type="button" class="primary" disabled={busy()} onClick={() => void run("replace")}>
                {S.agents.consulting.replace}
              </button>
              <button type="button" class="ghost" disabled={busy()} onClick={() => void run("insert")}>
                {S.agents.consulting.insert}
              </button>
            </>
          }
        >
          {(done) => (
            <>
              <span class="agent-card-meta">{S.agents.consulting.appliedRow(done().how, done().at.from, done().at.to)}</span>
              <Show when={undoFn()}>
                <button type="button" class="ghost" disabled={busy()} onClick={() => void undo()}>
                  {S.assets.undo}
                </button>
              </Show>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}

/** `AgentText` の `codeBlock` レンダラを生成する（シナリオ用コードブロックにのみ適用ボタンを付与し、`target` 未指定時は現在のカーソル位置にフォールバックする）。 */
export function codeProposalRenderer(
  target: () => ProposalTarget | null,
  apply: ApplyCodeFn,
  open: (file: string, line: number) => void,
  caret?: () => ProposalTarget | null,
): CodeBlockRenderer {
  return (code, lang) => {
    const primary = target();
    const fallback = primary ?? (caret?.() ?? null);
    if (!fallback || !isScenarioCodeLang(lang) || !code.trim()) return null;
    return <CodeProposalBlock code={code} target={fallback} {...(primary && caret ? { caret } : {})} apply={apply} open={open} />;
  };
}
