import { createEffect, createSignal, For, Show, type Accessor } from "solid-js";
import type { ProfileReport, ProfileRequest } from "../../protocol.ts";
import { Icon } from "../ui/icon.tsx";
import { S } from "../strings.ts";

/*
 * ProfileView コンポーネント（チェック画面の「パフォーマンス計測」カードの本体）
 *   props:
 *     - state（Accessor<ProfileState>）: 待機中 / 計測中 / 完了結果 / 失敗 / 中止のいずれかの状態
 *     - files（Accessor<ProfileFiles>）: エントリポイント位置と計測対象のシナリオファイル一覧
 *     - run(req): 選択中の開始位置とページ数で計測を開始するコールバック
 *     - cancel(): 実行中の計測を中止するコールバック
 *   開始位置とページ数の入力状態は内部で保持し、選択中ファイルが一覧から消えた場合は「はじめから」にリセットする。
 *   外枠の <section class="check-card profile"> は呼び出し元（app/check.tsx の CheckScreen）が配置する。
 */

/** 計測ページ数のデフォルト値と上限値（CLI の `lim profile` と共通）。 */
export const DEFAULT_PAGES = 30;
const MAX_PAGES = 200;
/** 読み込み時間の長いアセットとして上位表示する最大件数。 */
const SLOWEST = 5;

/** パフォーマンス計測の実行状態（idle / running / done / failed / cancelled）。 */
export type ProfileState =
  | { kind: "idle" }
  | { kind: "running"; page: number; pages: number; at: string }
  | { kind: "done"; report: ProfileReport; folder: string; file?: string }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

type State = ProfileState;

/** 描画が滑らかと判定できるか（最低 FPS が 50 以上、かつ長時間フレームの割合が 1% 以下）。 */
export function profileSmooth(r: ProfileReport): boolean {
  const s = r.summary;
  return (s.fps.min === null || s.fps.min >= 50) && s.frames.long <= Math.max(1, s.frames.count * 0.01);
}

const mb = (n: number | null) => (n === null ? "—" : `${(n / 1024 / 1024).toFixed(1)} MB`);
const kb = (n: number) => (n >= 1024 * 1024 ? mb(n) : `${(n / 1024).toFixed(1)} KB`);

/** 計測開始位置の選択肢データ（エントリポイントとシナリオファイル一覧）。 */
export interface ProfileFiles {
  entry: string;
  files: string[];
}

export interface ProfileViewProps {
  state: Accessor<ProfileState>;
  files: Accessor<ProfileFiles>;
  /** パフォーマンス計測を実行する（pages は計測ページ数、target は開始ファイル名。「はじめから」の場合は target を省略）。 */
  run(req: ProfileRequest): void;
  cancel(): void;
}

/** パフォーマンス計測カード本体。条件入力、進捗表示、計測サマリー（判定・4 指標・低速アセット上位・ページ別詳細）をまとめて描画する。 */
export function ProfileView(props: ProfileViewProps) {
  const c = S.profile;
  // 計測開始ファイル（"" は「はじめから」）とページ数の選択状態
  const [target, setTarget] = createSignal("");
  const [pages, setPages] = createSignal(DEFAULT_PAGES);
  // 選択していた開始ファイルがプロジェクトから削除された場合は「はじめから」へ戻す
  createEffect(
    () => ({ files: props.files().files, target: target() }),
    ({ files, target }) => {
      if (target && !files.includes(target)) setTarget("");
    },
  );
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
  const done = () => {
    const st = state();
    return st.kind === "done" ? st : null;
  };
  const run = () => {
    const t = target();
    props.run({ pages: pages(), ...(t ? { target: t } : {}) });
  };
  return (
    <>
      <header>
        <h3 id="profile-title">{c.title}</h3>
      </header>
      <p class="check-note">{c.intro}</p>
      <div class="profile-form">
        <label class="profile-field" for="profile-from">
          <span>{c.from}</span>
          <select id="profile-from" disabled={running()} onChange={(e) => setTarget(e.currentTarget.value)}>
            <option value="" selected={target() === ""}>
              {c.entry(props.files().entry)}
            </option>
            <For each={props.files().files}>
              {(f) => (
                <option value={f} selected={target() === f}>
                  {`${f}.lim`}
                </option>
              )}
            </For>
          </select>
        </label>
        <label class="profile-field is-narrow" for="profile-pages">
          <span>{c.pages}</span>
          {/* value はリアクティブにバインドしない（進捗更新による再評価で入力途中の数値が上書きされるのを防ぐ） */}
          <input
            id="profile-pages"
            type="number"
            class="mono"
            min={1}
            max={MAX_PAGES}
            step={1}
            ref={(input) => (input.value = String(DEFAULT_PAGES))}
            disabled={running()}
            onChange={(e) => {
              const n = Math.round(Number(e.currentTarget.value));
              const pages = Number.isFinite(n) ? Math.min(MAX_PAGES, Math.max(1, n)) : DEFAULT_PAGES;
              e.currentTarget.value = String(pages);
              setPages(pages);
            }}
          />
        </label>
        <Show
          when={running()}
          fallback={
            <button type="button" class={done() ? "" : "primary"} onClick={run}>
              {done() ? c.again : c.run}
            </button>
          }
        >
          <button type="button" class="ghost" onClick={() => props.cancel()}>
            {c.cancel}
          </button>
        </Show>
      </div>
      <Show when={progress()}>
        {(p) => (
          <div class="profile-progress" role="status">
            <span class="check-bar">
              <span style={{ width: `${p().page === 0 ? 0 : Math.round((p().page / p().pages) * 100)}%` }} />
            </span>
            <p class="check-note">
              <Show when={p().page !== 0} fallback={c.opening}>
                <span class="mono">{c.running(p().page, p().pages)}</span>
              </Show>
              <Show when={p().at}>
                <span class="profile-at mono">{p().at}</span>
              </Show>
            </p>
          </div>
        )}
      </Show>
      <Show when={failed()}>
        {(f) => (
          <p class="profile-message is-bad" role="alert">
            {c.failed(f().message)}
          </p>
        )}
      </Show>
      <Show when={state().kind === "cancelled"}>
        <p class="profile-message" role="status">
          {c.cancelled}
        </p>
      </Show>
      <Show when={done()} keyed>
        {(d) => (
          <>
            {verdict(d)}
            {result(d.report)}
          </>
        )}
      </Show>
    </>
  );
}

/** 計測結果の総合判定行（滑らかさの判定、計測対象・ページ数、レポートファイル出力先）。 */
function verdict(d: Extract<State, { kind: "done" }>) {
  const c = S.profile;
  const smooth = profileSmooth(d.report);
  return (
    <div class={["profile-verdict", smooth ? "is-ok" : "is-warn"]} role="status">
      {smooth ? <Icon name="check" /> : null}
      <div class="profile-verdict-text">
        <b>{smooth ? c.smooth : c.rough}</b>
        <p class="check-note">{c.summary(d.report.target, d.report.pages)}</p>
        <p class="check-note">{c.written(d.file ?? `${d.folder}/計測.md`)}</p>
      </div>
    </div>
  );
}

/** サマリー内の単一メトリクス表示ブロックを生成する。 */
function metric(label: string, value: string, unit: string | null, notes: string[], warn = false) {
  return (
    <div class="profile-metric">
      <span class="profile-metric-label">{label}</span>
      <p class="profile-metric-value">
        <b class={["mono", { "is-warn": warn }]}>{value}</b>
        {unit ? <span>{unit}</span> : null}
      </p>
      {notes.map((n) => (
        <span class="profile-metric-note">{n}</span>
      ))}
    </div>
  );
}

/** 計測結果サマリー（FPS・長時間フレーム・メモリ・アセット容量の 4 指標、低速アセット一覧、折りたたみ式のページ別詳細）を描画する。 */
function result(r: ProfileReport) {
  const c = S.profile;
  const s = r.summary;
  const smooth = profileSmooth(r);
  const cols = c.columns;
  const slow = s.slowest.slice(0, SLOWEST);
  const [memValue, memUnit] = s.memory.max === null ? ["—", null] : [(s.memory.max / 1024 / 1024).toFixed(1), "MB"];
  return (
    <>
      <div class="profile-metrics">
        {metric(c.fps, s.fps.average === null ? "—" : String(s.fps.average), "fps", [c.fpsMin(s.fps.min === null ? "—" : String(s.fps.min))], s.fps.min !== null && s.fps.min < 50)}
        {metric(c.longFrames, s.frames.long.toLocaleString(), null, [c.longLine(s.frames.count, s.frames.longest)], !smooth && s.frames.long > 0)}
        {metric(c.memory, memValue, memUnit, [c.memoryLine(mb(s.memory.start), mb(s.memory.end)), c.dom(s.dom.max)])}
        {metric(c.resources, Object.values(s.resources).reduce((a, x) => a + x.count, 0).toLocaleString(), null, [c.resourcesLine(s.resources.image.count, s.resources.audio.count)])}
      </div>
      <section class="profile-section">
        <h4>{c.slowest}</h4>
        {slow.length === 0 ? (
          <p class="check-note">{c.noSlow}</p>
        ) : (
          <div class="profile-table-wrap">
            <table class="stats-table profile-table">
              <thead>
                <tr>
                  <th>{cols.asset}</th>
                  <th>{cols.time}</th>
                  <th>{cols.size}</th>
                </tr>
              </thead>
              <tbody>
                {slow.map((x) => (
                  <tr>
                    <th scope="row" class="mono">
                      {x.name}
                    </th>
                    <td class="mono">{`${x.ms.toLocaleString()} ms`}</td>
                    <td class="mono">{kb(x.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <details class="profile-pages">
        <summary>{c.perPage}</summary>
        <div class="profile-table-wrap is-scroll">
          <table class="stats-table profile-table">
            <thead>
              <tr>
                {(["page", "at", "fps", "memory", "dom", "resources", "long"] as const).map((k) => (
                  <th class={k === "at" ? "is-text" : undefined}>{cols[k]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.samples.map((x) => (
                <tr>
                  <th scope="row" class="mono">
                    {String(x.page)}
                  </th>
                  <td class="mono is-text">{x.at}</td>
                  <td class="mono">{x.fps === null ? "—" : String(x.fps)}</td>
                  <td class="mono">{mb(x.memory)}</td>
                  <td class="mono">{x.dom.toLocaleString()}</td>
                  <td class="mono">{x.resources.toLocaleString()}</td>
                  <td class="mono">{x.longFrames.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
