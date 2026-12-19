import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import { AI_REFERENCES_MAX, type ReferenceInfo } from "../protocol.ts";
import { cleanReference } from "../model/ai-references.ts";
import { Check, Toggle } from "./agent-settings-parts.tsx";
import { sizeText, type SettingsCtx } from "./agent-settings-shared.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 設定の「資料と指示」セクション。
 * 左側に参照資料テーブル（送信 ON/OFF、パス、種別、ファイルサイズ、登録解除）、右側にプロジェクト共通指示テキスト、
 * AI に送信されるシステム前置きの全文プレビュー、および「依頼（編集タスク）の前置きにも共通指示を含める」切り替えスイッチを配置する。
 * 参照資料リストと共通指示はチーム共有設定（shared.json の aiReferences, aiReferencesOff, aiInstructions）、依頼への添付フラグはローカル設定（studio.json）に保存する。
 */
export function ContextSection(props: { ctx: SettingsCtx }) {
  const st = () => props.ctx.state();
  const refs = () => st().aiReferences ?? [];
  const off = () => new Set(st().aiReferencesOff ?? []);
  const [info, setInfo] = createSignal<ReferenceInfo[]>([]);
  const [fresh, setFresh] = createSignal("");
  const [adding, setAdding] = createSignal<"file" | "dir" | null>(null);
  const [bad, setBad] = createSignal(false);
  const [preface, setPreface] = createSignal<{ kind: "consult" | "task"; text: string | null } | null>(null);

  // 参照資料一覧が変化したら各ファイルの種別とサイズを再取得する
  createEffect(
    () => refs().join("\n"),
    (key) => {
      const api = untrack(() => props.ctx.src.api);
      if (!key) return void setInfo([]);
      void api.referenceInfo(key.split("\n")).then(setInfo, () => setInfo([]));
    },
  );
  const infoOf = (path: string) => info().find((i) => i.path === path);

  const add = () => {
    const path = cleanReference(fresh());
    if (!path) return setBad(fresh().trim() !== "");
    setBad(false);
    setFresh("");
    setAdding(null);
    if (refs().includes(path) || refs().length >= AI_REFERENCES_MAX) return;
    props.ctx.update((s) => {
      s.aiReferences = [...(s.aiReferences ?? []), path];
    });
  };
  const remove = (path: string) =>
    props.ctx.update((s) => {
      s.aiReferences = (s.aiReferences ?? []).filter((r) => r !== path);
      s.aiReferencesOff = (s.aiReferencesOff ?? []).filter((r) => r !== path);
      if (s.aiReferencesOff.length === 0) delete s.aiReferencesOff;
    });
  const include = (path: string, on: boolean) =>
    props.ctx.update((s) => {
      const rest = (s.aiReferencesOff ?? []).filter((r) => r !== path);
      s.aiReferencesOff = on ? rest : [...rest, path];
      if (s.aiReferencesOff.length === 0) delete s.aiReferencesOff;
    });

  /** AI に送信される前置きの全文プレビューを取得する（相談モードまたは依頼モード、取得失敗時は空文字）。 */
  const readPreface = (kind: "consult" | "task") => {
    setPreface({ kind, text: null });
    const api = props.ctx.src.api;
    void api.preface(kind).then(
      (text) => setPreface((p) => (p && p.kind === kind ? { kind, text } : p)),
      (e: unknown) => {
        setPreface(null);
        props.ctx.src.notify(S.agents.consulting.settings.saveFailed(errorText(e)));
      },
    );
  };
  // 依頼モードへの共通指示添付フラグを切り替えた際、全文プレビューが開いていれば再取得して反映する
  const setInTasks = (on: boolean) => {
    props.ctx.update((s) => {
      if (on) s.aiInstructionsInTasks = true;
      else delete s.aiInstructionsInTasks;
    });
    const p = preface();
    if (p?.kind === "task") window.setTimeout(() => readPreface("task"), 300);
  };

  return (
    <>
      <div class="agents-pgt">
        <h1 class="agents-set-title">{S.agents.set.sections.context}</h1>
      </div>
      <div class="agents-two">
        <section class="agents-col" aria-label={S.agents.set.contextPage.refsTitle}>
          <div class="agents-row">
            <b>{S.agents.set.contextPage.refsTitle}</b>
            <span class="spacer" />
            <button type="button" class="agents-sm" onClick={() => setAdding(adding() === "file" ? null : "file")}>
              <Icon name="plus" />
              {S.agents.set.contextPage.addFile}
            </button>
            <button type="button" class="agents-sm" onClick={() => setAdding(adding() === "dir" ? null : "dir")}>
              <Icon name="folder" />
              {S.agents.set.contextPage.addFolder}
            </button>
          </div>
          <Show when={adding()}>
            <form
              class="agents-reference-add"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <input type="text" class="mono" placeholder={adding() === "dir" ? "data" : S.agents.consulting.settings.referencePlaceholder} value={fresh()} onInput={(e) => setFresh(e.currentTarget.value)} />
              <button type="submit" class="ghost" disabled={!fresh().trim()}>
                {S.agents.consulting.settings.addReference}
              </button>
            </form>
          </Show>
          <Show when={bad()}>
            <p class="agent-error">{S.agents.consulting.settings.badReference}</p>
          </Show>
          <Show when={refs().length > 0} fallback={<p class="agents-note">{S.agents.consulting.settings.noReferences}</p>}>
            <ul class="agents-tbl agents-references">
              <li class="agents-trow h refs">
                <span />
                <span>{S.agents.set.contextPage.colPath}</span>
                <span>{S.agents.set.contextPage.colKind}</span>
                <span>{S.agents.set.contextPage.colSize}</span>
                <span />
              </li>
              <For each={refs()}>
                {(path) => (
                  <li class="agents-trow refs" data-path={path}>
                    <Check on={!off().has(path)} label={S.agents.set.contextPage.include(path)} change={(on) => include(path, on)} />
                    <span class={["mono", "agents-small", { "agents-mut": off().has(path) }]}>{path}</span>
                    <span class="agents-small agents-mut">{S.agents.set.contextPage.kinds[infoOf(path)?.kind ?? "file"]}</span>
                    <span class="agents-small agents-mut agents-tn">{infoOf(path) ? (infoOf(path)!.kind === "dir" ? S.agents.set.contextPage.folderSize(infoOf(path)!.count ?? 0, !!infoOf(path)!.more) : infoOf(path)!.kind === "file" ? sizeText(infoOf(path)!.size) : "") : ""}</span>
                    <button type="button" class="ghost agents-x" aria-label={S.agents.consulting.settings.removeReference} title={S.agents.consulting.settings.removeReference} onClick={() => remove(path)}>
                      <Icon name="close" />
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <div class="agents-row">
            <span class="agents-chip ok square">{S.agents.set.contextPage.passConsult}</span>
            <span class="agents-chip square">{S.agents.set.contextPage.passTask}</span>
          </div>
        </section>

        <section class="agents-col" aria-label={S.agents.set.contextPage.instructionsTitle}>
          <div class="agents-row">
            <b>{S.agents.set.contextPage.instructionsTitle}</b>
            <span class="spacer" />
            <span class="agents-chip ok square">{S.agents.set.contextPage.reaches}</span>
          </div>
          <textarea
            class="agents-prompt agents-instructions"
            rows="10"
            placeholder={S.agents.consulting.settings.instructionsPlaceholder}
            value={st().aiInstructions ?? ""}
            // フォーカスを外したタイミング（onChange）で保存する（入力中のローカル編集状態をタイピングごとに上書きしない）
            onChange={(e) => {
              const text = e.currentTarget.value;
              props.ctx.update((s) => {
                if (text.trim()) s.aiInstructions = text;
                else delete s.aiInstructions;
              });
            }}
          />
          <div class="agents-tbl">
            <div class="agents-trow wide">
              <div class="agents-col">
                <b>{S.agents.set.contextPage.inTasks}</b>
                <span class="agents-note">{S.agents.set.contextPage.inTasksNote}</span>
              </div>
              <Toggle on={st().aiInstructionsInTasks === true} label={S.agents.set.contextPage.inTasks} change={setInTasks} />
            </div>
            <div class="agents-trow wide">
              <div class="agents-col">
                <b>{S.agents.set.contextPage.prefaceTitle}</b>
                <span class="agents-note">{S.agents.set.contextPage.prefaceNote}</span>
              </div>
              <Show
                when={preface()}
                fallback={
                  <button type="button" class="agents-sm" onClick={() => readPreface("consult")}>
                    {S.agents.set.contextPage.prefaceOpen}
                  </button>
                }
              >
                <button type="button" class="agents-sm" onClick={() => setPreface(null)}>
                  {S.agents.set.contextPage.prefaceClose}
                </button>
              </Show>
            </div>
          </div>
          <Show when={preface()}>
            {(p) => (
              <div class="agents-preface">
                <div class="agents-segd" role="group" aria-label={S.agents.set.contextPage.prefaceTitle}>
                  <button type="button" class={["agents-seg", { on: p().kind === "consult" }]} aria-pressed={p().kind === "consult" ? "true" : "false"} onClick={() => readPreface("consult")}>
                    {S.agents.consulting.kindConsult}
                  </button>
                  <button type="button" class={["agents-seg", { on: p().kind === "task" }]} aria-pressed={p().kind === "task" ? "true" : "false"} onClick={() => readPreface("task")}>
                    {S.agents.consulting.kindTask}
                  </button>
                </div>
                <pre class="agents-preface-text">{p().text ?? S.agents.set.contextPage.prefaceLoading}</pre>
              </div>
            )}
          </Show>
        </section>
      </div>
    </>
  );
}
