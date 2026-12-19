import { createEffect, createMemo, For, Show, untrack } from "solid-js";
import type { PlaytestReaction, PlaytestRunView, PlaytestSummary } from "@liminalia/editor/playtest-types";
import type { PlaytestStore } from "./agent-playtest-state.ts";
import { personaLabel, playtestAskItem, reactionLabel } from "./agent-playtest-view.tsx";
import { reactionMarks, reactionsAt, type ReactionMark } from "./editor/reactions.tsx";
import type { ScriptEditor } from "./editor/editor.ts";
import type { ProblemAskItem } from "./model/problem-ask.ts";
import { isFinding, lineReactions, listTimeOf, reactionPill, type LineReactions } from "./model/playtest-view.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/** シナリオ行ガターに表示する反応マーカーの表示文字・色トーン・ツールチップ説明。 */
export interface ReactionGlyph {
  text: string;
  tone: "warn" | "ac" | "ok";
  title: string;
}

/**
 * シナリオ上の AI テストプレイ反応マーカー表示。
 * 選択した AI テストプレイ記録の反応データを、CodeMirror の行番号横ガター、シナリオヘッダーのチップ、右ペインの詳細セクションに表示する。
 * マーカーの行位置は CodeMirror の StateField（`editor/reactions.tsx`）で追跡し、編集中も行の挿入・削除に追従させる。
 */

const P = () => S.agents.playtest;
const M = () => S.agents.playtest.marks;

/** シナリオ上の反応マーカー表示に必要な依存インターフェース（`app/views-wiring.ts` から注入）。 */
export interface PlaytestMarksHost {
  store: PlaytestStore;
  /** シナリオの CodeMirror エディタインスタンス（未初期化時は `null`）。 */
  editor(): ScriptEditor | null;
  /** 現在開いているファイル名、カーソル行番号、およびマーカー再配置リビジョン（いずれもリアクティブアクセサ）。 */
  file(): string | null;
  cursor(): number | null;
  marksRev(): number;
  /** ガター上の反応マーカー配置が更新されたことを通知する。 */
  lineChanged(): void;
  /** 指定行へエディタのカーソルを移動する。 */
  select(line: number): void;
  /** 右ペインの行詳細セクションを表示状態にする。 */
  showDetail(): void;
  /** チェック画面の「AI でテストプレイ」ビューを開く。 */
  showRecord(): void;
  /** 選択した反応をターゲットとして AI 入力欄へセットする（送信はユーザーが行う）。 */
  ask(items: readonly ProblemAskItem[], kind: "task" | "consult"): void;
}

/** シナリオヘッダーチップおよび右ペイン詳細セクションが参照する反応マーカー操作モデル。 */
export interface PlaytestMarksSource {
  /** 現在マーカー表示中のテストプレイ記録サマリー（非表示時は `null`）。 */
  summary(): PlaytestSummary | null;
  /** 現在開いているファイルに対して反応マーカーを再配置する（ファイル切り替え時などに呼ぶ）。 */
  place(): void;
  /** 現在のカーソル行に紐づく反応一覧（プレイ順）。 */
  here(): PlaytestReaction[];
  /** ヘッダーチップに表示する対象ラベルと、右ペインに表示する実行時刻文字列。 */
  target(): string;
  time(): string;
  /** 反応の発生ページ番号とペルソナ名を整形した文字列（例: 「13 ページ、ときどき遊ぶ人」）を返す。 */
  pageOf(r: PlaytestReaction): string;
  off(): void;
  /** ガターの反応マーカーがクリックされた際、該当行を選択して右ペインの反応詳細へスクロールする。 */
  reveal(line: number): void;
  ask(r: PlaytestReaction, kind: "task" | "consult"): void;
  ignore(r: PlaytestReaction): void;
  /** チェック画面のテストプレイ記録ビューを開き、該当する反応箇所を表示する。 */
  showInRecord(r: PlaytestReaction): void;
}

/** 1 行分の反応データからガターマーカーの表示文字と説明を生成する（1 件なら種別記号、複数件なら件数と種別内訳）。 */
export function lineGlyph(m: Pick<LineReactions, "reactions" | "counts" | "tone">): ReactionGlyph {
  const n = m.reactions.length;
  const first = m.reactions[0];
  const text = n === 1 && first ? (M().letters[first.kind] ?? "") : String(n);
  const title = m.counts.map((c) => M().each(P().reactions[c.kind] ?? c.kind, c.n)).join(S.listSep);
  return { text, tone: m.tone, title };
}

export function createPlaytestMarks(host: PlaytestMarksHost): PlaytestMarksSource {
  const store = host.store;
  const summary = createMemo<PlaytestSummary | null>(() => {
    const id = store.marks();
    return id ? (store.runs().find((r) => r.id === id) ?? null) : null;
  });
  const view = (): PlaytestRunView | null => {
    const id = store.marks();
    return id ? store.view(id) : null;
  };
  const lines = createMemo(() => {
    const v = view();
    return v ? lineReactions(v, store.ignored()) : [];
  });
  const marksOf = (all: readonly LineReactions[], file: string): ReactionMark[] =>
    all.filter((m) => m.file === file).map((m) => ({ line: m.line, ids: m.reactions.map((r) => r.id), kinds: m.counts.map((c) => c.kind), ...lineGlyph(m) }));
  /**
   * 開いているファイルへ現在の反応マーカーを再配置する。CodeMirror トランザクション更新の途中から呼ばれても競合しないよう、
   * マイクロタスクでバッチ化して最新の記録・ファイル状態に対して適用する。
   */
  let placing = false;
  const place = (): void => {
    if (placing) return;
    placing = true;
    queueMicrotask(() => {
      placing = false;
      const ed = host.editor();
      if (!ed) return;
      const f = untrack(() => host.file());
      ed.setReactionMarks(f ? marksOf(untrack(() => lines()), f) : []);
      host.lineChanged();
    });
  };
  // 表示対象の記録変更、再読み込み完了（保存後）、または個別反応の非表示操作時にマーカーを再配置する
  createEffect(
    () => lines(),
    () => {
      place();
    },
  );
  // マーカー表示対象として記憶されているテストプレイ記録の詳細データをバックグラウンドでロードする
  createEffect(
    () => store.marks(),
    (id) => {
      if (id && !untrack(() => store.view(id))) void store.read(id);
    },
  );
  const time = createMemo(() => {
    const s = summary();
    if (!s) return "";
    const t = listTimeOf(Date.parse(s.at), Date.now());
    return t.kind === "today" ? t.time : t.kind === "yesterday" ? P().yesterday : P().date(t.month, t.day);
  });
  const here = createMemo<PlaytestReaction[]>(() => {
    const v = view();
    const f = host.file();
    const line = host.cursor();
    host.marksRev();
    const ed = host.editor();
    if (!v || !f || line === null || !ed) return [];
    const ids = new Set(reactionsAt(ed.state, line));
    return v.reactions.filter((r) => ids.has(r.id)).sort((a, b) => a.page - b.page);
  });
  /** 指定した反応の現在行番号を取得する（編集中にずれた場合はエディタのマーカー位置を優先し、なければ記録時の行番号を返す）。 */
  const lineOf = (r: PlaytestReaction): number => {
    const ed = host.editor();
    const at = ed ? reactionMarks(ed.state).find((m) => m.ids.includes(r.id)) : undefined;
    return at?.line ?? untrack(() => view())?.moved[r.id] ?? r.line;
  };
  return {
    summary,
    place,
    here,
    time,
    target: () => {
      const s = summary();
      if (!s) return "";
      return listTimeOf(Date.parse(s.at), Date.now()).kind === "yesterday" ? M().targetYesterday : M().target(time());
    },
    pageOf: (r) => {
      const v = view();
      return M().pageOf(r.page, v ? personaLabel(v) : "");
    },
    off: () => store.setMarks(null),
    reveal: (line) => {
      host.select(line);
      host.showDetail();
      // 右ペインの反応セクションは行状態プレビューの下にあって画面外になりやすいため、カーソル移動による描画完了を待ってスクロール表示する。
      // 上部のプレビュー画像読み込みで後からレイアウトが押し下げられた場合にも数フレーム追従してスクロール位置を補正する
      let frames = 0;
      const show = () => {
        const el = document.querySelector<HTMLElement>(".right .pt-here");
        const box = el?.parentElement?.getBoundingClientRect();
        const at = el?.getBoundingClientRect();
        if (el && box && at && (at.top < box.top || at.bottom > box.bottom)) el.scrollIntoView({ block: "nearest" });
        if (++frames < 40) requestAnimationFrame(show);
      };
      requestAnimationFrame(show);
    },
    ask: (r, kind) => {
      const v = view();
      if (v) host.ask([playtestAskItem(v, r, lineOf(r))], kind);
    },
    ignore: (r) => void store.ignore(r.id, true),
    showInRecord: (r) => {
      const id = store.marks();
      if (!id) return;
      store.select(id);
      store.setFocus(r.id);
      host.showRecord();
    },
  };
}

/** シナリオヘッダーに表示する「（時刻）のテストプレイの反応 ×」チップ（クリックでマーカー表示を解除）。 */
export function PlaytestMarksChip(props: { marks: PlaytestMarksSource }) {
  return (
    <Show when={props.marks.summary()}>
      <span class="pt-marks-chip" title={props.marks.target()}>
        <span class="pt-marks-name">{props.marks.target()}</span>
        <button type="button" class="ghost icon-btn" title={M().off} aria-label={M().off} onClick={() => props.marks.off()}>
          <Icon name="close" />
        </button>
      </span>
    </Show>
  );
}

/** 右ペインの行詳細内に表示する「AI でテストプレイの反応」セクション（カーソル行に反応がある場合のみ表示）。 */
export function PlaytestLineSection(props: { marks: PlaytestMarksSource }) {
  const m = props.marks;
  return (
    <Show when={m.here().length > 0}>
      <section class="pane pt-here" aria-label={M().section}>
        <div class="pt-row">
          <b>{M().section}</b>
          <span class="pt-sp" />
          <span class="pt-s pt-mut pt-tn">{m.time()}</span>
        </div>
        <For each={m.here()} keyed={(r) => r.id}>
          {(r) => (
            <article class="pt-card is-flat" data-reaction={r().id}>
              <div class="pt-row">
                <span class={["pt-pill", `is-${reactionPill(r().kind)}`]}>{reactionLabel(r().kind, r().hit)}</span>
                <span class="pt-s pt-mut">{m.pageOf(r())}</span>
              </div>
              <span>{r().text}</span>
              <div class="pt-row">
                <Show when={isFinding(r().kind)}>
                  <button type="button" class="primary pt-btn sm pt-fix" onClick={() => m.ask(r(), "task")}>
                    {P().fix}
                  </button>
                  <button type="button" class="pt-btn sm pt-consult" onClick={() => m.ask(r(), "consult")}>
                    {P().consult}
                  </button>
                </Show>
                <span class="pt-sp" />
                <button type="button" class="ghost pt-btn sm pt-record" onClick={() => m.showInRecord(r())}>
                  {M().showInRecord}
                </button>
                <Show when={isFinding(r().kind)}>
                  <button type="button" class="ghost pt-btn sm pt-ignore" onClick={() => m.ignore(r())}>
                    {P().ignore}
                  </button>
                </Show>
              </div>
            </article>
          )}
        </For>
      </section>
    </Show>
  );
}
