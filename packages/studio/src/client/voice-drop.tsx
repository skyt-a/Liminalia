import { voiceRowKey } from "@liminalia/lang";
import { createMemo, createSignal, createStore, For, onSettled, Show, type Accessor } from "solid-js";
import type { VoiceRow } from "../protocol.ts";
import { assignInOrder, matchVoiceFiles, voiceStatus, type VoiceTarget } from "./model/voice-assign.ts";
import { S } from "./strings.ts";

/** 一括ドロップ確認ダイアログの確定結果（`uploads`: アップロードする音声ファイル群、`assigns`: `@voice` を書き込む対象行群）。 */
export interface VoiceDropPlan {
  uploads: { file: File; target: VoiceTarget; overwrite: boolean }[];
  assigns: { row: VoiceRow; target: VoiceTarget }[];
}

export interface VoiceDropOptions {
  files: File[];
  /** プロジェクト内の全ボイス対象台詞行（収録ファイル名との照合母集団）。 */
  rows: readonly VoiceRow[];
  /** 現在画面で絞り込み表示中の台詞行（ファイル名不一致時の手動割当候補）。 */
  candidates: readonly VoiceRow[];
  /** `voice/` フォルダにすでに存在する音声ファイルパス集合。 */
  existing: ReadonlySet<string>;
}

/** ファイル名不一致時の割当先セレクトに並べる最大候補行数。 */
const TARGET_LIMIT = 300;

type Matched = ReturnType<typeof matchVoiceFiles>["matched"][number];
type Missed = ReturnType<typeof matchVoiceFiles>["missed"][number];

/** 一括ドロップ確認ダイアログの初期計算データ（ドロップされたファイル群と台詞一覧からオープン時に1度構築）。 */
export interface VoiceDropData {
  byName: ReadonlyMap<string, File>;
  matched: readonly Matched[];
  missed: readonly Missed[];
  /** 現在の絞り込み範囲内にあるボイス未設定の台詞行一覧。 */
  unset: readonly VoiceRow[];
  /** 不一致ファイルの割当先ドロップダウンに表示する台詞行候補。 */
  options: readonly VoiceRow[];
  existing: ReadonlySet<string>;
}

/*
 * コンポーネント `VoiceDropOverlay`: ドロップされた複数ボイスファイルの割当確認モーダル（外枠 `div.overlay` を含む）。
 * - `data` が更新されるたびにフォームを再構築し、オープン直後に「確定」ボタンへ初期フォーカスを移す。
 * - ボイス画面（`voice-view.tsx`）の末尾に配置され、`data` が非 `null` の間のみ表示される。
 */

/** ドロップされたファイル群と台詞行リストを照合し、確認モーダル用の `VoiceDropData` を構築する。 */
export function voiceDropData(o: VoiceDropOptions): VoiceDropData {
  const byName = new Map(o.files.map((f) => [f.name, f]));
  const { matched, missed } = matchVoiceFiles(o.rows, [...byName.keys()]);
  const unset = o.candidates.filter((r) => voiceStatus(r) === "unset");
  return { byName, matched, missed, unset, options: unset.slice(0, TARGET_LIMIT), existing: o.existing };
}

/**
 * 複数音声ファイルドロップ時の割当確認モーダル。収録用の台本ファイル名と自動照合して対応行を提示し、
 * 不一致ファイルについては手動での行選択または未設定行へのファイル名順一括割当を選ばせる（確定するまで書き込みは行わない）。
 */
/** ボイス一括ドロップ確認オーバーレイ（外側クリックまたは Esc でキャンセル）。 */
export function VoiceDropOverlay(props: { data: Accessor<VoiceDropData | null>; apply(plan: VoiceDropPlan): Promise<void>; close(): void }) {
  return (
    <div
      class="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && props.close()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          props.close();
        }
      }}
    >
      <Show when={props.data()} keyed>
        {(data) => <VoiceDrop data={data} apply={(plan) => props.apply(plan)} close={() => props.close()} />}
      </Show>
    </div>
  );
}

export function VoiceDrop(props: { data: VoiceDropData; apply(plan: VoiceDropPlan): Promise<void>; close(): void }) {
  const T = S.voices;
  /** ファイル名ごとの上書き許可フラグ（`over`）と、不一致ファイルの手動割当先行キー（`pick`、空文字は未割当）。 */
  const [state, setState] = createStore<{ over: Record<string, boolean>; pick: Record<string, string> }>({ over: {}, pick: {} });
  const [running, setRunning] = createSignal(false);
  const audioMissed = createMemo(() => props.data.missed.filter((m) => m.reason !== "not-audio"));
  const rowByKey = createMemo(() => new Map(props.data.options.map((r) => [voiceRowKey(r), r])));
  const label = (r: VoiceRow) => `${r.speaker} ${r.text.length > 24 ? `${r.text.slice(0, 24)}…` : r.text} ${r.file}:${r.line}`;
  /** 不一致ファイルのうち手動で行割当可能な音声ファイル判定、および既存同名ファイルとの上書き選択要否判定。 */
  const selectable = (m: Missed) => m.reason !== "not-audio";
  const missBox = (m: Missed) => selectable(m) && props.data.existing.has(m.name);

  const plan = createMemo<VoiceDropPlan>(() => {
    const uploads: VoiceDropPlan["uploads"] = [];
    const assigns: VoiceDropPlan["assigns"] = [];
    for (const m of props.data.matched) {
      const over = state.over[m.name] === true;
      if (m.exists && !over) continue;
      uploads.push({ file: props.data.byName.get(m.name)!, target: m.target, overwrite: over });
    }
    for (const m of props.data.missed) {
      const key = selectable(m) ? state.pick[m.name] : undefined;
      const row = key ? rowByKey().get(key) : undefined;
      if (!row) continue;
      const target = { folder: "voice", path: m.name };
      assigns.push({ row, target });
      // 同名ファイルが既存で上書きチェックを外している場合はアップロードを省き、既存ファイルへの @voice 割当のみ行う
      const over = state.over[m.name] === true;
      if (!missBox(m) || over) uploads.push({ file: props.data.byName.get(m.name)!, target, overwrite: over });
    }
    return { uploads, assigns };
  });

  const setOver = (name: string, on: boolean) =>
    setState((s) => {
      s.over[name] = on;
    });
  /** 複数の不一致ファイルに対して同じ台詞行が選択された場合、先に選んでいた側の割当を解除して重複を防ぐ。 */
  const choose = (name: string, key: string) =>
    setState((s) => {
      if (key) for (const other of Object.keys(s.pick)) if (other !== name && s.pick[other] === key) s.pick[other] = "";
      s.pick[name] = key;
    });
  const inOrder = () => {
    const assigned = assignInOrder(
      audioMissed().map((m) => m.name),
      props.data.options,
    );
    setState((s) => {
      for (const m of props.data.missed) {
        if (!selectable(m)) continue;
        const row = assigned.get(m.name);
        s.pick[m.name] = row ? voiceRowKey(row) : "";
      }
    });
  };
  const confirmed = async () => {
    setRunning(true);
    await props.apply(plan());
    props.close();
  };

  let run: HTMLButtonElement | undefined;
  onSettled(() => run?.focus());

  return (
    <div class="dialog voice-drop" role="dialog" aria-modal="true" aria-label={T.dropTitle}>
      <h3>{T.dropTitle}</h3>
      <p class="muted">{T.dropIntro}</p>
      <Show when={props.data.matched.length > 0}>
        <section class="voice-drop-matched">
          <h4>{T.dropMatched(props.data.matched.length)}</h4>
          <ul class="voice-drop-list">
            <For each={props.data.matched}>
              {(m) => (
                <li class="voice-drop-row">
                  <span class="mono">{m.name}</span>
                  <span class="voice-drop-to mono">{`→ ${m.target.folder}/${m.target.path}`}</span>
                  <span class="voice-drop-meta">{`${m.rows[0]!.speaker}${S.listSep}${T.dropLines(m.rows.length)}`}</span>
                  <Show when={m.exists}>
                    <label class="voice-drop-over">
                      <input type="checkbox" onChange={(e) => setOver(m.name, e.currentTarget.checked)} />
                      {T.dropOverwrite}
                    </label>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
      <Show when={props.data.missed.length > 0}>
        <section class="voice-drop-missed">
          <h4>{T.dropMissed(props.data.missed.length)}</h4>
          <ul class="voice-drop-list">
            <For each={props.data.missed}>
              {(m) => (
                <li class="voice-drop-row">
                  <span class="mono">{m.name}</span>
                  <span class="voice-drop-meta is-warn">{T.dropReason[m.reason]!}</span>
                  <Show when={selectable(m)}>
                    <select aria-label={m.name} value={state.pick[m.name] ?? ""} onChange={(e) => choose(m.name, e.currentTarget.value)}>
                      <option value="">{T.dropNone}</option>
                      <For each={props.data.options}>{(r) => <option value={voiceRowKey(r)}>{label(r)}</option>}</For>
                    </select>
                  </Show>
                  <Show when={missBox(m)}>
                    <label class="voice-drop-over" title={T.dropKeep}>
                      <input type="checkbox" onChange={(e) => setOver(m.name, e.currentTarget.checked)} />
                      {T.dropOverwrite}
                    </label>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <Show when={audioMissed().length > 0 && props.data.unset.length > 0}>
            <button type="button" class="ghost" onClick={inOrder}>
              {T.dropInOrder}
            </button>
          </Show>
        </section>
      </Show>
      <footer>
        <span class="voice-drop-summary">{T.dropSummary(plan().uploads.length, plan().assigns.length)}</span>
        <span class="spacer" />
        <button type="button" class="ghost" onClick={() => props.close()}>
          {T.dropCancel}
        </button>
        <button type="button" class="primary" ref={(el) => (run = el)} disabled={running() || (plan().uploads.length === 0 && plan().assigns.length === 0)} onClick={() => void confirmed()}>
          {running() ? T.dropRunning : T.dropRun}
        </button>
      </footer>
    </div>
  );
}
