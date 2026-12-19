import { createEffect, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { cleanReference } from "../model/ai-references.ts";
import { AI_REFERENCES_MAX, type ReferenceInfo } from "../protocol.ts";
import { Check } from "./agent-settings-parts.tsx";
import { sizeText } from "./agent-settings-shared.ts";
import type { Draft } from "./agents-draft.ts";
import { aiPrefs, setAiPrefs } from "./agents-memory.ts";
import { closeOnOutside } from "./agents-popup.ts";
import type { AgentsPane } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { AROUND_CHOICES, passedRefs } from "./model/agent-scope.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 入力欄の「読み取り範囲」および「書き込み先」表示バー。AI が参照・変更できる範囲を常時明示する。
 * - 相談モード（ScopeRow）: 読み取り対象は選択行と参照資料。チップをクリックするとポップアップが開き、前後コンテキスト行数・未保存バッファの使用・参照資料ごとの送信有無を切り替えられる。
 *   設定は入力欄ごとのドラフト（`Draft.scope`）に保持され、書き込み先は常に「なし」（提案を返すのみ）。
 * - 依頼モード（TaskPermRow）: 読み取り対象はプロジェクト全体、書き込み先は隔離された作業コピー。ポップアップから選択行本文のプロンプト添付有無を切り替えられる。
 */

export function ScopeRow(props: { draft: Draft; pane: AgentsPane; /** 送信対象のシナリオ行数（選択範囲またはカーソル行の行数、行範囲がない場合は 0）。 */ lines: number }) {
  const d = () => props.draft;
  const src = () => props.pane.src;
  const [open, setOpen] = createSignal(false);
  const [info, setInfo] = createSignal<ReferenceInfo[]>([]);
  const [adding, setAdding] = createSignal(false);
  const [fresh, setFresh] = createSignal("");
  const [bad, setBad] = createSignal(false);
  let root: HTMLDivElement | undefined;
  closeOnOutside(() => root, open, () => setOpen(false));

  /** AI 設定の「資料と指示」で登録されている参照資料パス一覧。 */
  const refs = () => aiPrefs().references;
  const passed = () => passedRefs(d().scope(), refs());
  const infoOf = (path: string) => info().find((i) => i.path === path);
  // ポップアップ展開時および参照資料リスト変更時に各ファイルの種別とサイズを取得する
  createEffect(
    () => (open() ? refs().join("\n") : ""),
    (key) => {
      if (!key) return;
      void src().api.referenceInfo(key.split("\n")).then(setInfo, () => setInfo([]));
    },
  );

  const sizeOf = (path: string): string => {
    const i = infoOf(path);
    if (!i) return "";
    return i.kind === "dir" ? S.agents.set.contextPage.folderSize(i.count ?? 0, !!i.more) : i.kind === "file" ? sizeText(i.size) : "";
  };
  const setRef = (path: string, on: boolean) => {
    const off = d().scope().refsOff.filter((r) => r !== path);
    d().setScope({ refsOff: on ? off : [...off, path] });
  };
  /** 新しい参照資料パスを追加する（AI 設定画面の参照資料リストと共通の設定に保存される）。 */
  const addRef = async () => {
    const path = cleanReference(fresh());
    if (!path) return setBad(fresh().trim() !== "");
    setBad(false);
    if (refs().includes(path)) return setFresh("");
    if (refs().length >= AI_REFERENCES_MAX) return src().notify(S.agents.scope.full(AI_REFERENCES_MAX));
    try {
      await src().addReference(path);
      setAiPrefs({ ...aiPrefs(), references: [...refs(), path] });
      setFresh("");
      setAdding(false);
    } catch (e) {
      src().notify(S.agents.consulting.settings.saveFailed(errorText(e)));
    }
  };

  /** クリックで読み取り範囲の設定ポップアップを開閉するトリガーチップ。 */
  const Chip = (p: { cls: string; children: JSX.Element }) => (
    <button type="button" class={["agents-chip square sm agents-scope-chip", p.cls]} aria-haspopup="dialog" aria-expanded={open() ? "true" : "false"} title={S.agents.scope.title} onClick={() => setOpen(!open())}>
      {p.children}
    </button>
  );

  return (
    <div class="agents-perm agents-scope-wrap" ref={(el) => (root = el)}>
      <span class="agents-lbl">{S.agents.pane.read}</span>
      <Show when={props.lines > 0}>
        <Chip cls="is-selected">{S.agents.pane.readSelected(props.lines)}</Chip>
      </Show>
      <Show when={refs().length > 0}>
        <Chip cls="is-refs">{passed().length > 0 ? S.agents.pane.readReferences(passed().length) : S.agents.scope.chipRefsNone}</Chip>
      </Show>
      <Show when={d().problems().length > 0}>
        <span class="agents-chip square sm agents-problems-chip">{S.check.ask.read}</span>
      </Show>
      {/* アセット・キャラクター・画面パーツが対象に含まれる間は対象情報チップを表示（シナリオ行対象がない場合はこれと参照資料のみを読み取る） */}
      <Show when={d().thing()}>
        <span class="agents-chip square sm agents-thing-chip">{S.agents.pane.readThing}</span>
      </Show>
      <span class="agents-lbl write">{S.agents.pane.write}</span>
      <span class="agents-chip square sm">{S.agents.pane.writeNone}</span>
      <Show when={open()}>
        <div class="agents-pop agents-scope-pop" role="dialog" aria-label={S.agents.scope.title}>
          <p class="agents-pop-group">{S.agents.scope.read}</p>
          {/* 行範囲を持たない相談（アセットや画面パーツ単体など）では選択行・前後行の設定項目を表示しない */}
          <Show when={props.lines > 0}>
            <div class="agents-scope-item">
              <Check on={true} label={S.agents.pane.readSelected(props.lines)} disabled={true} change={() => undefined} />
              <span>{S.agents.pane.readSelected(props.lines)}</span>
              <span class="agents-pop-count">{S.agents.scope.selectedAlways}</span>
            </div>
            <div class="agents-scope-item" data-scope="around">
              <Check on={d().scope().aroundOn} label={S.agents.scope.around} change={(on) => d().setScope({ aroundOn: on })} />
              <span>{S.agents.scope.around}</span>
              <select
                class="agents-sel agents-pop-count"
                aria-label={S.agents.scope.around}
                disabled={!d().scope().aroundOn}
                value={d().scope().around === null ? "" : String(d().scope().around)}
                onChange={(e) => d().setScope({ around: e.currentTarget.value === "" ? null : Number(e.currentTarget.value) })}
              >
                <option value="">{S.agents.scope.aroundWide}</option>
                <For each={AROUND_CHOICES}>{(n) => <option value={String(n)}>{S.agents.scope.aroundLines(n)}</option>}</For>
              </select>
            </div>
          </Show>
          <div class="agents-scope-item" data-scope="unsaved">
            <Check on={d().scope().unsaved} label={S.agents.scope.unsaved} change={(on) => d().setScope({ unsaved: on })} />
            <span>{S.agents.scope.unsaved}</span>
            <span class="agents-pop-count">{S.agents.scope.unsavedNote}</span>
          </div>
          <p class="agents-pop-group">{S.agents.scope.refs}</p>
          <Show when={refs().length > 0} fallback={<p class="agents-note agents-pop-note">{S.agents.scope.refsNone}</p>}>
            <For each={refs()}>
              {(path) => (
                <div class="agents-scope-item" data-path={path}>
                  <Check on={!d().scope().refsOff.includes(path)} label={path} change={(on) => setRef(path, on)} />
                  <span class="mono">{path}</span>
                  <span class="agents-pop-count">{sizeOf(path)}</span>
                </div>
              )}
            </For>
          </Show>
          <Show
            when={adding()}
            fallback={
              <div class="agents-row">
                <button type="button" class="ghost agents-scope-add" onClick={() => setAdding(true)}>
                  <Icon name="plus" />
                  {S.agents.scope.addRef}
                </button>
                <span class="spacer" />
                <button type="button" class="ghost agents-scope-settings" onClick={() => (setOpen(false), src().openSettings("context"))}>
                  {S.agents.scope.inSettings}
                </button>
              </div>
            }
          >
            <form
              class="agents-reference-add"
              onSubmit={(e) => {
                e.preventDefault();
                void addRef();
              }}
            >
              <input type="text" class="mono" placeholder={S.agents.scope.addRefPlaceholder} aria-label={S.agents.scope.addRef} value={fresh()} onInput={(e) => setFresh(e.currentTarget.value)} />
              <button type="submit" class="ghost" disabled={!fresh().trim()}>
                {S.agents.scope.addRefSubmit}
              </button>
            </form>
            <Show when={bad()}>
              <p class="agent-error">{S.agents.scope.badRef}</p>
            </Show>
          </Show>
          <p class="agents-pop-group">{S.agents.scope.write}</p>
          <div class="agents-scope-item">
            <span class="agents-chip square">{S.agents.pane.writeNone}</span>
            <span class="agents-note">{S.agents.scope.writeNote}</span>
          </div>
        </div>
      </Show>
    </div>
  );
}

/** 依頼モード用の読み取り範囲・書き込み先表示バー。`lines` は対象シナリオ行数（0 の場合は選択行本文の添付オプションを出さない）。 */
export function TaskPermRow(props: { draft: Draft; lines: number }) {
  const d = () => props.draft;
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  closeOnOutside(() => root, open, () => setOpen(false));
  return (
    <div class="agents-perm agents-scope-wrap" ref={(el) => (root = el)}>
      <span class="agents-lbl">{S.agents.pane.read}</span>
      <button type="button" class="agents-chip square sm agents-scope-chip is-project" aria-haspopup="dialog" aria-expanded={open() ? "true" : "false"} title={S.agents.scope.title} onClick={() => setOpen(!open())}>
        {S.agents.pane.readProject}
      </button>
      {/* レビューコメント起点の依頼でスクリーンショット添付が有効な場合の枚数チップ */}
      <Show when={d().commentShots() > 0}>
        <span class="agents-chip square sm agents-shots-chip">{S.reviews.ask.shots(d().commentShots())}</span>
      </Show>
      <Show when={d().problems().length > 0}>
        <span class="agents-chip square sm agents-problems-chip">{S.check.ask.read}</span>
      </Show>
      <span class="agents-lbl write">{S.agents.pane.write}</span>
      <span class="agents-chip square sm wr">{S.agents.pane.writeCopy}</span>
      <Show when={open()}>
        <div class="agents-pop agents-scope-pop" role="dialog" aria-label={S.agents.scope.title}>
          <p class="agents-pop-group">{S.agents.scope.read}</p>
          <div class="agents-scope-item">
            <Check on={true} label={S.agents.pane.readProject} disabled={true} change={() => undefined} />
            <span>{S.agents.pane.readProject}</span>
            <span class="agents-pop-count">{S.agents.scope.taskRead}</span>
          </div>
          <Show when={props.lines > 0}>
            <div class="agents-scope-item" data-scope="attach">
              <Check on={d().attach()} label={S.agents.pane.attachLines(props.lines)} change={(on) => d().setAttach(on)} />
              <span>{S.agents.pane.attachLines(props.lines)}</span>
            </div>
          </Show>
          <p class="agents-pop-group">{S.agents.scope.write}</p>
          <div class="agents-scope-item">
            <span class="agents-chip square sm wr">{S.agents.pane.writeCopy}</span>
            <span class="agents-note">{S.agents.scope.taskWrite}</span>
          </div>
        </div>
      </Show>
    </div>
  );
}
