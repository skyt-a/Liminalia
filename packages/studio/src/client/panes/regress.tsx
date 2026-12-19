import { For, Match, Show, Switch, type Accessor } from "solid-js";
import type { RegressResult } from "../../protocol.ts";
import { S } from "../strings.ts";

/*
 * Regress コンポーネント（チェック画面のビジュアルリグレッションテストカードの本体）
 *   props:
 *     - state（Accessor<RegressState>）: 待機中 / 実行進捗 / 完了結果 / 失敗 / 中止の状態
 *     - run(update): テスト実行コールバック（update が true なら現在の描画結果を新しいベースラインとして保存する）
 *     - cancel(): 実行中止コールバック
 *     - diffUrl(name): 差分画像の URL を返す関数
 *     - openScene(id): 該当シーンを開くコールバック
 *   外枠の <section class="check-card regress"> は呼び出し元（app/check.tsx の CheckScreen）が配置する。
 */

/** ビジュアルリグレッションテストの実行状態（idle / running / done / failed / cancelled）。 */
export type RegressState = { kind: "idle" } | { kind: "running"; done: number; total: number; scene: string } | { kind: "done"; result: RegressResult } | { kind: "failed"; message: string } | { kind: "cancelled" };

/** 差分が検出されたシーンをカード内に一覧表示する最大件数。 */
const SHOW = 24;

export interface RegressProps {
  state: Accessor<RegressState>;
  /** ビジュアルリグレッションテストを実行する（update が true なら比較せず現在の画面をベースラインとして更新する）。 */
  run(update: boolean): void;
  cancel(): void;
  diffUrl(name: string): string;
  /** 指定したシーン（`ファイル#ラベル`）をエディタで開く。 */
  openScene(id: string): void;
}

export function Regress(props: RegressProps) {
  const c = S.regress;
  const state = () => props.state();
  const running = () => state().kind === "running";
  const progress = () => {
    const st = state();
    return st.kind === "running" ? st : null;
  };
  const failed = () => {
    const st = state();
    return st.kind === "failed" ? st : null;
  };
  const result = () => {
    const st = state();
    return st.kind === "done" ? st.result : null;
  };
  return (
    <>
      <header>
        <h3 id="regress-title">{c.title}</h3>
      </header>
      <div class="check-actions">
        <Show
          when={!running()}
          fallback={
            <button type="button" class="ghost" onClick={() => props.cancel()}>
              {c.cancel}
            </button>
          }
        >
          <button type="button" class={state().kind === "done" ? "" : "primary"} onClick={() => props.run(false)}>
            {state().kind === "done" ? c.again : c.run}
          </button>
          <button type="button" class="ghost" title={c.updateTitle} onClick={() => props.run(true)}>
            {c.update}
          </button>
        </Show>
      </div>
      <Switch>
        <Match when={progress()}>
          {(st) => (
            <>
              <span class="check-bar">
                <span style={{ width: `${st().total === 0 ? 0 : Math.round((st().done / st().total) * 100)}%` }} />
              </span>
              <p class="check-note mono">{st().total === 0 ? c.opening : c.running(st().done, st().total, st().scene)}</p>
            </>
          )}
        </Match>
        <Match when={failed()}>{(st) => <p class="check-note is-bad">{c.failed(st().message)}</p>}</Match>
        <Match when={state().kind === "cancelled"}>
          <p class="check-note">{c.cancelled}</p>
        </Match>
        <Match when={result()}>{(r) => <RegressResultView result={r()} diffUrl={props.diffUrl} openScene={props.openScene} />}</Match>
      </Switch>
    </>
  );
}

function RegressResultView(props: { result: RegressResult; diffUrl(name: string): string; openScene(id: string): void }) {
  const c = S.regress;
  const r = () => props.result;
  return (
    <>
      <p class={["check-note", { "is-ok": r().changed.length === 0 && r().failed.length === 0 && !r().layout?.length }]}>{r().updated ? c.updated(r().scenes) : r().changed.length === 0 ? c.same(r().scenes, r().added.length) : c.changed(r().scenes, r().changed.length)}</p>
      <Show when={r().changed.length > 0}>
        <div class="regress-list">
          <For each={r().changed.slice(0, SHOW)}>
            {(x) => (
              <button type="button" class="regress-item" title={c.openTitle} onClick={() => props.openScene(x.scene)}>
                <img src={props.diffUrl(x.file)} alt="" loading="lazy" />
                <span class="regress-name mono">{x.scene}</span>
                <span class="regress-ratio mono">{`${(x.ratio * 100).toFixed(2)}%`}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={r().changed.length > SHOW}>
          <p class="check-note">{c.more(r().changed.length - SHOW)}</p>
        </Show>
      </Show>
      <For each={r().layout}>{(entry) => (
        <div class="regress-list">
          <button type="button" class="ghost" onClick={() => props.openScene(entry.scene)}>{entry.scene}</button>
          <For each={entry.issues}>{(issue) => <p class="check-note is-bad">{issue.kind === "overlap" ? c.overlap(issue.label, issue.other) : issue.kind === "outside" ? c.outside(issue.label) : c.clipped(issue.label)}</p>}</For>
        </div>
      )}</For>
      <For each={r().failed}>{(f) => <p class="check-note is-bad mono">{c.sceneFailed(f.scene, f.error)}</p>}</For>
    </>
  );
}
