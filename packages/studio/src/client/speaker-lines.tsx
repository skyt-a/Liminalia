import { createMemo, createSignal, For, Show } from "solid-js";
import type { SpeakerLine } from "../protocol.ts";
import { errorText } from "./errors.ts";
import { filterSpeakerLines, groupByFile } from "./model/speaker-lines.ts";
import { S } from "./strings.ts";

/** 台詞一覧パネルの状態。drawn は初回取得完了フラグ（完了前は件数・本文を非表示）、failed は取得失敗時のエラーメッセージ。 */
interface SpeakerLinesState {
  lines: readonly SpeakerLine[];
  several: boolean;
  drawn: boolean;
  failed: string | null;
}

/**
 * キャラクター画面の「台詞」パネル用データソース。
 * 選択したキャラクターの台詞をファイル順に一覧表示し、キーワード絞り込みと該当シナリオ行へのジャンプを提供する（読み取り専用）。
 * キャラクター切替や表示モード変更をまたいで検索文字列を保持できるよう、状態はキャラクター画面側で単一インスタンスとして管理する。
 */
export interface SpeakerLinesSource {
  state(): SpeakerLinesState;
  query(): string;
  /** 入力済みの検索クエリ（非リアクティブな保持値。パネル再マウント時の初期値復元に使用）。 */
  typed(): string;
  search(q: string): void;
  /** 指定した話者名リスト（speakers）の台詞一覧をサーバーから再取得して表示する。 */
  show(speakers: string[]): Promise<void>;
  open(file: string, line: number): void;
}

export function speakerLinesSource(actions: { load(speakers: string[]): Promise<SpeakerLine[]>; open(file: string, line: number): void }): SpeakerLinesSource {
  const [state, setState] = createSignal<SpeakerLinesState>({ lines: [], several: false, drawn: false, failed: null });
  const [query, setQuery] = createSignal("");
  /** 非同期取得の世代番号（遅れて返った古いレスポンスによる上書きを防ぐ）。 */
  let asked = 0;
  let typed = "";
  return {
    state,
    query,
    typed: () => typed,
    search(q) {
      // 検索クエリ変更時は前回のエラー表示をクリアして現在の台詞リストを絞り込む
      typed = q;
      setQuery(q);
      setState((s) => ({ ...s, drawn: true, failed: null }));
    },
    async show(speakers) {
      const mine = ++asked;
      if (speakers.length === 0) {
        setState({ lines: [], several: false, drawn: true, failed: null });
        return;
      }
      try {
        const lines = await actions.load(speakers);
        if (mine !== asked) return;
        setState({ lines, several: new Set(lines.map((l) => l.speaker)).size > 1, drawn: true, failed: null });
      } catch (e) {
        if (mine !== asked) return;
        const failed = errorText(e);
        setState((s) => ({ ...s, failed }));
      }
    },
    open: actions.open,
  };
}

/** キャラクターの台詞一覧パネル（div.says）。 */
export function SpeakerLinesBox(props: { src: SpeakerLinesSource }) {
  return (
    <div class="says">
      <SpeakerLines {...props.src.state()} query={props.src.query()} typed={props.src.typed()} onSearch={(q) => props.src.search(q)} open={(file, line) => props.src.open(file, line)} />
    </div>
  );
}

export function SpeakerLines(props: SpeakerLinesState & { query: string; typed?: string; onSearch(q: string): void; open(file: string, line: number): void }) {
  const shown = createMemo(() => filterSpeakerLines(props.lines, props.query));
  const filtering = () => props.query.trim() !== "";
  return (
    <>
      <div class="says-bar">
        <input type="search" class="says-search" placeholder={S.cast.saysSearch} aria-label={S.cast.saysSearch}
          // IME 変換中の入力が再描画で巻き戻らないよう、初期値はバインディングではなく ref でマウント時のみ設定する
          ref={(el) => (el.value = props.typed ?? "")}
          onInput={(e) => props.onSearch(e.currentTarget.value)} />
        <span class="says-count">{!props.drawn ? "" : filtering() ? S.cast.saysFiltered(shown().length, props.lines.length) : S.cast.sayCount(props.lines.length)}</span>
      </div>
      <div class="says-body">
        <Show when={props.failed === null} fallback={<p class="says-empty">{S.cast.saysFailed(props.failed ?? "")}</p>}>
          <Show when={props.drawn}>
            <Show when={shown().length > 0} fallback={<p class="says-empty">{filtering() ? S.cast.saysNoHit : S.cast.saysEmpty}</p>}>
              <For each={groupByFile(shown())}>
                {(group) => (
                  <section class="says-file">
                    <h3 class="says-file-name mono">{`${group.file}.lim`}</h3>
                    <For each={group.lines}>
                      {(l) => (
                        <button type="button" class="says-row" title={S.cast.saysOpen(group.file, l.line)} onClick={() => props.open(l.file, l.line)}>
                          <span class="says-line mono">{String(l.line)}</span>
                          <Show when={props.several}>
                            <span class="says-who">{l.speaker}</span>
                          </Show>
                          <span class="says-text">{l.text}</span>
                        </button>
                      )}
                    </For>
                  </section>
                )}
              </For>
            </Show>
          </Show>
        </Show>
      </div>
    </>
  );
}
