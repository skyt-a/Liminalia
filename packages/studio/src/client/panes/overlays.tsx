import { createEffect, createMemo, createSignal, flush, For, Show, type Accessor } from "solid-js";
import { conflictContext, type MergeResult, type Resolution } from "../model/merge3.ts";
import { closeOnBackIfMobile } from "../mobile-back.ts";
import { middleTruncated } from "../dom.ts";
import { foldText, fuzzyScore, itemScore, parseQuickQuery, QuickHistory, type QuickCategory } from "../quick-search.ts";
import { Icon } from "../ui/icon.tsx";
import { S } from "../strings.ts";
import { createQuickAudio, QuickPreviewPane, type QuickAudioController, type QuickPreview, type QuickStageComposite, type QuickStageLayer } from "./quick-preview.tsx";

export { foldText, fuzzyScore, itemScore };
export type { QuickCategory, QuickPreview, QuickStageComposite, QuickStageLayer };

/** ⌘K パレットのサブアクション（Tab キーで切り替えて実行できる副次操作）。 */
export interface QuickSubAction {
  label: string;
  keys?: string;
  /** 選択時にパレットを閉じず次のサブステップへ遷移する定義。 */
  step?: QuickStep;
  run(): void;
}

/** ⌘K パレットのサブステップ定義（選択時にパレットを閉じず次の候補一覧へ進み、パンくずリストや空欄 Backspace で前の段へ戻れる）。 */
export interface QuickStep {
  title: string;
  placeholder?: string;
  items: readonly QuickItem[] | (() => readonly QuickItem[]);
}

/** ⌘K パレットの候補項目。kind は右端の種別ラベル、keys はショートカット表記、icon は左端のアイコン（キャラクター顔など）。 */
export interface QuickItem {
  /** Frecency 履歴に記録するための安定した項目 ID。 */
  id?: string;
  label: string;
  detail: string;
  kind?: string;
  /** 種別プレフィックス（#, @, !, $, >）による絞り込みカテゴリ。 */
  category?: QuickCategory;
  /** 空クエリ時に上位へ引き上げるコンテキスト優先度（値が大きいほど上位に表示）。 */
  priority?: number;
  keys?: string;
  /** 検索照合専用のキーワード（読み仮名や英語名など。画面には表示しない）。 */
  words?: string;
  /** ラベルの後ろに薄く添える補足テキスト（シーンのフローチャートタイトルや冒頭本文）。 */
  note?: string;
  /** 連続部分一致でのみ照合するテキスト（シーン冒頭本文、タイトル、タグなど。長文に対して飛び飛びの文字一致で誤ヒットしないようにする）。 */
  phrase?: string;
  icon?: () => HTMLElement;
  /** フッターに表示する主アクションの短いラベル（省略時は「開く」または「実行」）。 */
  actionLabel?: string;
  /** Tab キーで展開・実行できるサブアクション一覧。 */
  actions?: readonly QuickSubAction[];
  /** 選択時にパレットを閉じず次のサブステップへ遷移する定義。 */
  step?: QuickStep;
  /** 右ペインに表示するライブプレビュー情報。 */
  preview?: QuickPreview;
  run(): void;
}

/** パレットに一度に表示する最大候補件数。 */
const QUICK_LIMIT = 80;

export interface QuickFallbackOptions {
  aiOnly?: boolean;
}

/**
 * クエリ文字列で絞り込んだ候補一覧（コンテキスト優先度・Frecency・マッチスコア順、クエリ入力時は末尾にフォールバック候補を追加）と、
 * 通常候補に 1 件以上ヒットしたかのフラグを返す。
 */
export function quickShown(
  items: readonly QuickItem[],
  query: string,
  fallback: ((query: string, opts?: QuickFallbackOptions) => QuickItem[]) | null,
  opts?: { category?: QuickCategory | null; history?: QuickHistory | null; now?: number; isRoot?: boolean },
): { shown: QuickItem[]; found: boolean; parsedCategory: QuickCategory | null; aiOnly: boolean } {
  const isRoot = opts?.isRoot ?? true;
  const parsed = isRoot ? parseQuickQuery(query) : { category: null, aiOnly: false, text: query.trim() };
  const activeCat = parsed.category ?? (isRoot ? (opts?.category ?? null) : null);

  if (parsed.aiOnly && fallback) {
    const aiItems = fallback(parsed.text, { aiOnly: true });
    return { shown: aiItems, found: aiItems.length > 0, parsedCategory: null, aiOnly: true };
  }

  const q = parsed.text;
  const history = opts?.history ?? null;
  const now = opts?.now ?? Date.now();
  const pool = activeCat ? items.filter((it) => it.category === activeCat) : items;

  let shown: QuickItem[];
  if (q === "") {
    shown = pool
      .map((it, i) => {
        const priority = it.priority ?? 0;
        const frecency = history ? history.score(it.id, now) : 0;
        // 強いコンテキスト一致（現在選択中・話者一致など priority >= 25）を最優先グループとし、
        // それ以外は利用履歴スコア（frecency）とベース優先度（priority）の合算で並べる
        const strong = priority >= 25 ? priority : 0;
        const rank = priority + frecency;
        return { it, i, strong, rank };
      })
      .sort((a, b) => {
        if (a.strong !== b.strong) return b.strong - a.strong;
        if (a.rank !== b.rank) return b.rank - a.rank;
        return a.i - b.i;
      })
      .slice(0, QUICK_LIMIT)
      .map((x) => x.it);
  } else {
    shown = pool
      .map((it, i) => {
        const score = itemScore(q, it);
        if (score === null) return null;
        const bonus = history ? Math.min(history.score(it.id, now) * 0.15, 25) : 0;
        return { it, i, score: score - bonus };
      })
      .filter((x): x is { it: QuickItem; i: number; score: number } => x !== null)
      .sort((a, b) => a.score - b.score || a.i - b.i)
      .slice(0, QUICK_LIMIT)
      .map((x) => x.it);
  }

  const found = shown.length > 0;
  if (q !== "" && fallback && isRoot) shown.push(...fallback(q, { aiOnly: false }));
  return { shown, found, parsedCategory: parsed.category, aiOnly: false };
}

interface FilterTab {
  category: QuickCategory | null;
  prefix: string;
  label: string;
}

/*
 * QuickOverlay コンポーネント（⌘K コマンドパレット: 外枠の div.overlay まで）
 *   props:
 *     - items（Accessor<readonly QuickItem[] | null>）: 候補配列（null の間は非表示。開いたまま非同期候補を追加する場合は末尾に追加した新配列を渡す）
 *     - fallback（任意）: クエリ未ヒット時などに提示するフォールバックアクション生成関数
 *     - history（任意）: Frecency 利用履歴ストア
 *     - close(): Escape、閉じるボタン、背景クリック、および候補実行時に呼ばれるクローズコールバック
 *   表示時にクエリをリセットして入力欄へフォーカスし、クローズ時は元のフォーカス要素へ戻す（モバイル環境ではブラウザ戻る操作でも閉じる）。
 *   候補確定時はフォーカス復元 → close() → item.run() の順で同期実行する（ルビ挿入などエディタのカーソル位置に作用する操作のため）。
 *   step を持つ候補ではパレットを閉じずにステップを積み、パンくずクリックや空欄 Backspace で 1 段戻れる。
 */

/** ⌘K コマンドパレット（外枠の div.overlay まで）。 */
export function QuickOverlay(props: {
  items: Accessor<readonly QuickItem[] | null>;
  fallback?: (query: string, opts?: QuickFallbackOptions) => QuickItem[];
  history?: Accessor<QuickHistory | null>;
  close(): void;
}) {
  let overlay!: HTMLDivElement;
  let input!: HTMLInputElement;
  /** パレットを開く直前にフォーカスしていた要素（クローズ時にここへフォーカスを戻す）。 */
  let before: HTMLElement | null = null;
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  const [steps, setSteps] = createSignal<readonly QuickStep[]>([]);
  const [selectedCategory, setSelectedCategory] = createSignal<QuickCategory | null>(null);
  const [actionsOpen, setActionsOpen] = createSignal(false);
  const [actionIndex, setActionIndex] = createSignal(0);
  const audio = createQuickAudio();

  const opened = createMemo(() => props.items() !== null);
  const activeItems = createMemo<readonly QuickItem[]>(() => {
    const st = steps();
    if (st.length > 0) {
      const top = st[st.length - 1]!;
      return typeof top.items === "function" ? top.items() : top.items;
    }
    return props.items() ?? [];
  });
  const isRoot = createMemo(() => steps().length === 0);
  const hasCategories = createMemo(() => isRoot() && activeItems().some((it) => it.category !== undefined));

  const result = createMemo(() =>
    quickShown(activeItems(), query(), props.fallback ?? null, {
      category: selectedCategory(),
      history: props.history?.() ?? null,
      isRoot: isRoot(),
    }),
  );

  const selectedItem = createMemo<QuickItem | undefined>(() => result().shown[index()]);
  const selectedActions = createMemo<readonly QuickSubAction[]>(() => {
    const it = selectedItem();
    if (!it) return [];
    const primary: QuickSubAction = {
      label: it.actionLabel ?? (it.step ? S.palette.openStep : S.palette.runAction),
      keys: "Enter",
      run: () => pick(it),
    };
    return it.actions && it.actions.length > 0 ? [primary, ...it.actions] : [];
  });

  /** 現在選択中の候補参照（パレットを開いたまま非同期候補が追加された際、同じ項目を選択し続けるために保持）。 */
  let picked: QuickItem | undefined;
  let releaseBack: (() => void) | null = null;

  const restoreFocus = () => {
    const el = before;
    before = null;
    if (el && el.isConnected) el.focus();
  };

  const runAndClose = (fn: () => void, recordId?: string) => {
    if (recordId) props.history?.()?.record(recordId);
    audio.stop();
    restoreFocus();
    props.close();
    fn();
  };

  const pushStep = (step: QuickStep) => {
    setSteps((prev) => [...prev, step]);
    setQuery("");
    setIndex(0);
    setActionsOpen(false);
    setActionIndex(0);
    if (input) {
      input.value = "";
      input.focus();
    }
  };

  const popStepTo = (depth: number) => {
    setSteps((prev) => prev.slice(0, depth));
    setQuery("");
    setIndex(0);
    setActionsOpen(false);
    setActionIndex(0);
    if (input) {
      input.value = "";
      input.focus();
    }
  };

  /** 候補を確定して実行する（step があれば次ステップへ遷移し、無ければパレットを閉じて run を呼ぶ）。 */
  const pick = (item: QuickItem) => {
    if (item.step) {
      if (item.id) props.history?.()?.record(item.id);
      pushStep(item.step);
      return;
    }
    runAndClose(() => item.run(), item.id);
  };

  /** サブアクションを実行する（step があれば次ステップへ遷移し、無ければパレットを閉じて run を呼ぶ）。 */
  const runSubAction = (act: QuickSubAction) => {
    const it = selectedItem();
    if (act.step) {
      if (it?.id) props.history?.()?.record(it.id);
      pushStep(act.step);
      return;
    }
    runAndClose(act.run, it?.id);
  };


  // パレットの開閉および候補リストの更新に追従する
  createEffect(
    () => ({ items: props.items(), shown: result().shown, current: index() }),
    (now, prev) => {
      const wasOpen = !!prev?.items;
      if (now.items && !wasOpen) {
        before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        picked = undefined;
        setSteps([]);
        setSelectedCategory(null);
        setActionsOpen(false);
        setActionIndex(0);
        setQuery("");
        setIndex(0);
        input.value = "";
        input.focus();
        releaseBack = closeOnBackIfMobile(() => props.close());
      } else if (!now.items && wasOpen) {
        releaseBack?.();
        releaseBack = null;
        picked = undefined;
        audio.stop();
        setSteps([]);
        setSelectedCategory(null);
        setActionsOpen(false);
        restoreFocus();
      } else if (now.items && prev?.items && now.items !== prev.items && picked && isRoot()) {
        // パレットを開いたまま候補が追加された場合（変数一覧の非同期取得完了など）は、直前に選択していた項目のインデックスへ合わせる
        const at = now.shown.indexOf(picked);
        if (at >= 0 && at !== now.current) {
          setIndex(at);
          return;
        }
      }
      picked = now.shown[now.current];
      // 選択中の項目が可視範囲に入るようスクロールする（表示時、入力時、移動時、候補追加時）
      if (now.items) overlay.querySelector(".quick-list .on")?.scrollIntoView({ block: "nearest" });
    },
  );

  // 選択項目が切り替わったら展開中のサブアクションメニューを閉じる
  createEffect(
    () => selectedItem(),
    () => {
      setActionsOpen(false);
      setActionIndex(0);
    },
  );

  const keydown = (e: KeyboardEvent) => {
    const sub = selectedActions();
    if (actionsOpen() && sub.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActionIndex((actionIndex() + (e.key === "ArrowDown" ? 1 : -1) + sub.length) % sub.length);
        return;
      }
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        const act = sub[actionIndex()];
        if (act) {
          if (actionIndex() === 0) {
            const it = selectedItem();
            if (it) pick(it);
          } else {
            runSubAction(act);
          }
        }
        return;
      }
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        setActionsOpen(false);
        return;
      }
    }

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = result().shown.length;
      setIndex((index() + (e.key === "ArrowDown" ? 1 : -1) + n) % Math.max(n, 1));
    } else if (e.key === "Tab" && !e.isComposing) {
      if (sub.length > 1) {
        e.preventDefault();
        setActionsOpen((v) => !v);
        setActionIndex(1);
      }
    } else if (e.key === " " && !e.isComposing && selectedItem()?.preview?.type === "audio" && (query() === "" || e.shiftKey || e.ctrlKey)) {
      e.preventDefault();
      audio.toggle();
    } else if (e.key === "Backspace" && !e.isComposing && query() === "" && steps().length > 0) {
      e.preventDefault();
      popStepTo(steps().length - 1);
    } else if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      const item = result().shown[index()];
      if (item) pick(item);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (steps().length > 0) popStepTo(steps().length - 1);
      else props.close();
    }
  };

  const placeholder = createMemo(() => {
    const st = steps();
    if (st.length > 0) return st[st.length - 1]!.placeholder ?? S.palette.stepPlaceholder;
    return S.quickOpenPlaceholder;
  });

  const activeCategory = createMemo(() => result().parsedCategory ?? selectedCategory());

  const selectCategory = (cat: QuickCategory | null) => {
    setSelectedCategory(cat);
    // プレフィックス記号を入力中だった場合は、カテゴリチップ切り替え時に先頭記号を取り除く
    if (result().parsedCategory !== null) {
      const stripped = parseQuickQuery(query()).text;
      setQuery(stripped);
      if (input) input.value = stripped;
    }
    setIndex(0);
    input?.focus();
  };

  return (
    <div class="overlay" hidden={props.items() === null} ref={(el) => (overlay = el)} onMouseDown={(e) => e.target === e.currentTarget && props.close()}>
      <QuickView
        opened={opened()}
        shown={result().shown}
        found={result().found}
        index={index()}
        selected={selectedItem()}
        steps={steps()}
        placeholder={placeholder()}
        showFilters={hasCategories()}
        activeCategory={activeCategory()}
        actions={selectedActions()}
        actionsOpen={actionsOpen()}
        actionIndex={actionIndex()}
        audio={audio}
        audioKeyHint={query() === "" ? "Space" : "Shift+Space"}
        inputRef={(el) => (input = el)}
        typed={(text) => {
          setQuery(text);
          setIndex(0);
        }}
        keydown={keydown}
        pick={pick}
        selectIndex={(i) => setIndex(i)}
        popStepTo={popStepTo}
        selectCategory={selectCategory}
        toggleActions={() => {
          setActionsOpen((v) => !v);
          setActionIndex(1);
        }}
        runSubAction={runSubAction}
        runAndClose={(fn) => runAndClose(fn, selectedItem()?.id)}
        close={() => props.close()}
      />
    </div>
  );
}

interface QuickViewProps {
  opened: boolean;
  shown: QuickItem[];
  found: boolean;
  index: number;
  selected: QuickItem | undefined;
  steps: readonly QuickStep[];
  placeholder: string;
  showFilters: boolean;
  activeCategory: QuickCategory | null;
  actions: readonly QuickSubAction[];
  actionsOpen: boolean;
  actionIndex: number;
  audio: QuickAudioController;
  audioKeyHint: string;
  inputRef(el: HTMLInputElement): void;
  /** クエリ入力欄のテキスト変更コールバック。 */
  typed(text: string): void;
  keydown(e: KeyboardEvent): void;
  pick(item: QuickItem): void;
  selectIndex(index: number): void;
  popStepTo(depth: number): void;
  selectCategory(cat: QuickCategory | null): void;
  toggleActions(): void;
  runSubAction(act: QuickSubAction): void;
  runAndClose(fn: () => void): void;
  close(): void;
}

const ASSET_KINDS = new Set(Object.values(S.assets.kinds));
const isFileLabel = (it: QuickItem) => it.kind === S.palette.kinds.file || (it.kind !== undefined && ASSET_KINDS.has(it.kind));
const isFileDetail = (it: QuickItem) => it.kind === S.palette.kinds.scene || it.kind === S.palette.kinds.bookmark;

export function QuickView(props: QuickViewProps) {
  const labelSiblings = createMemo(() => props.shown.filter(isFileLabel).map((it) => it.label));
  const detailSiblings = createMemo(() => props.shown.filter(isFileDetail).map((it) => it.detail));
  const hasPreview = createMemo(() => !!props.selected?.preview);

  const filterTabs = createMemo<readonly FilterTab[]>(() => [
    { category: null, prefix: "", label: S.palette.filters.all },
    { category: "scene", prefix: "#", label: S.palette.filters.scene },
    { category: "cast", prefix: "@", label: S.palette.filters.cast },
    { category: "asset", prefix: "!", label: S.palette.filters.asset },
    { category: "variable", prefix: "$", label: S.palette.filters.variable },
    { category: "action", prefix: ">", label: S.palette.filters.action },
  ]);

  return (
    <div class={["quick", { "quick-wide": hasPreview() }]}>
      <div class="quick-head">
        <Show when={props.steps.length > 0}>
          <div class="quick-crumbs" role="navigation" aria-label={S.quickOpen}>
            <button
              type="button"
              class="quick-crumb"
              onMouseDown={(e) => {
                e.preventDefault();
                props.popStepTo(0);
              }}
            >
              {S.quickOpen}
            </button>
            <For each={props.steps}>
              {(st, i) => (
                <>
                  <span class="quick-crumb-sep" aria-hidden="true">/</span>
                  <button
                    type="button"
                    class={["quick-crumb", { current: i() === props.steps.length - 1 }]}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      props.popStepTo(i() + 1);
                    }}
                  >
                    {st.title}
                  </button>
                </>
              )}
            </For>
          </div>
        </Show>
        <input
          type="text"
          class="quick-input"
          placeholder={props.placeholder}
          aria-label={S.quickOpen}
          ref={(el) => props.inputRef(el)}
          onInput={(e) => props.typed(e.currentTarget.value)}
          onKeyDown={(e) => props.keydown(e)}
        />
        <Show when={props.showFilters}>
          <div class="quick-filters" role="tablist" aria-label={S.palette.filterLabel}>
            <For each={filterTabs()}>
              {(tab) => (
                <button
                  type="button"
                  role="tab"
                  class={["quick-filter", { on: props.activeCategory === tab.category }]}
                  aria-selected={props.activeCategory === tab.category ? "true" : "false"}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    props.selectCategory(tab.category);
                  }}
                >
                  {tab.prefix ? <span class="quick-filter-key">{tab.prefix}</span> : null}
                  <span>{tab.label}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div class="quick-body">
        <ul class="quick-list" role="listbox">
          <Show when={props.opened}>
            <Show
              when={props.shown.length > 0}
              fallback={
                <li class="quick-empty" role="presentation">
                  {S.palette.empty}
                </li>
              }
            >
              {/* 通常候補にヒットしなかった場合は未検出メッセージとフォールバック操作（全ファイル検索・AI に相談など）を表示する */}
              <Show when={!props.found}>
                <li class="quick-empty" role="presentation">
                  {S.palette.empty}
                </li>
              </Show>
              <For each={props.shown}>
                {(it, i) => (
                  <li
                    class={{ on: i() === props.index }}
                    role="option"
                    aria-selected={i() === props.index ? "true" : "false"}
                    title={[it.label, it.note ?? "", it.detail].filter(Boolean).join(S.gap)}
                    onMouseMove={() => {
                      if (i() !== props.index) props.selectIndex(i());
                    }}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      props.pick(it);
                    }}
                  >
                    {it.icon ? it.icon() : null}
                    <span class="quick-label">
                      {isFileLabel(it) ? middleTruncated(it.label, labelSiblings()) : it.label}
                      {it.note ? <span class="quick-note">{it.note}</span> : null}
                    </span>
                    {it.detail ? <small>{isFileDetail(it) ? middleTruncated(it.detail, detailSiblings()) : it.detail}</small> : null}
                    {it.keys ? <kbd>{it.keys}</kbd> : null}
                    {it.step ? <span class="quick-step-mark" aria-hidden="true">›</span> : null}
                    {it.kind ? <span class="quick-kind">{it.kind}</span> : null}
                  </li>
                )}
              </For>
            </Show>
          </Show>
        </ul>
        <QuickPreviewPane preview={props.selected?.preview} audio={props.audio} audioKeyHint={props.audioKeyHint} runAndClose={props.runAndClose} />
      </div>
      <Show when={props.actionsOpen && props.actions.length > 1}>
        <div class="quick-actions-pop" role="menu">
          <For each={props.actions}>
            {(act, i) => (
              <button
                type="button"
                role="menuitem"
                class={["quick-action-item", { on: i() === props.actionIndex }]}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (i() === 0 && props.selected) props.pick(props.selected);
                  else props.runSubAction(act);
                }}
              >
                <span>{act.label}</span>
                {act.keys ? <kbd>{act.keys}</kbd> : null}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.selected}>
        {(sel) => (
          <div class="quick-foot">
            <span class="quick-foot-primary">
              <kbd>Enter</kbd>
              <span>{sel().actionLabel ?? (sel().step ? S.palette.openStep : S.palette.runAction)}</span>
            </span>
            <Show when={props.actions.length > 1}>
              <button
                type="button"
                class={["quick-foot-btn", { on: props.actionsOpen }]}
                onMouseDown={(e) => {
                  e.preventDefault();
                  props.toggleActions();
                }}
              >
                <kbd>Tab</kbd>
                <span>{S.palette.otherActions}</span>
              </button>
            </Show>
            <Show when={sel().preview?.type === "audio"}>
              <span class="quick-foot-hint">
                <kbd>{props.audioKeyHint}</kbd>
                <span>{props.audio.playing() ? S.palette.stopPreview : S.palette.playPreview}</span>
              </span>
            </Show>
            <Show when={props.steps.length > 0}>
              <span class="quick-foot-hint">
                <kbd>Backspace</kbd>
                <span>{S.palette.backStep}</span>
              </span>
            </Show>
          </div>
        )}
      </Show>
      <button type="button" class="quick-close" title={S.mobile.done} aria-label={S.mobile.done} onClick={() => props.close()}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** 競合マージダイアログの表示オプション（both が false なら「両方残す」を非表示にし、labels で選択肢のラベル文言を上書きする）。 */
export interface MergeOptions {
  both?: boolean;
  labels?: { ours: string; theirs: string; both: string };
}

/** 競合マージダイアログへの表示リクエスト。 */
export interface MergeRequest {
  file: string;
  result: MergeResult;
  options: MergeOptions;
  /** キャンセルを許可するか（false の場合はモバイルの戻る操作でも閉じずに維持する）。 */
  cancelable: boolean;
}

/*
 * MergeOverlay コンポーネント（3-way マージ競合解決ダイアログ: 外枠の div.overlay まで）
 *   props:
 *     - shown（Accessor<MergeRequest | null>）: 表示中のマージリクエスト（null の間は非表示）
 *     - finish(value): 解決確定時のコールバック（キャンセル時は null）
 *   新規リクエストごとにフォームを再構築し、クローズ後も次回表示まで直前の DOM を保持する（hidden で非表示化）。
 *   モバイルの戻る操作時は、cancelable なら finish(null) でキャンセルし、不可なら Studio から離脱しないよう履歴エントリを積み直して維持する。
 *   Studio では app/shell.tsx が配置し、store.overlays.merge と連携する。
 */

/** 競合マージ解決オーバーレイ（外枠の div.overlay まで）。 */
export function MergeOverlay(props: { shown: Accessor<MergeRequest | null>; finish(value: Resolution[] | null): void }) {
  /** 直近に表示したマージリクエスト（閉じた後も次回表示まで DOM 内容を維持する）。 */
  const last = createMemo<MergeRequest | null>((prev) => props.shown() ?? prev ?? null);
  // モバイルの戻る操作: cancelable ならキャンセルし、不可なら開いたまま履歴エントリを積み直す
  createEffect(
    () => props.shown(),
    (request) => {
      if (!request) return;
      let release: () => void = () => undefined;
      const onBack = () => {
        if (request.cancelable) props.finish(null);
        else release = closeOnBackIfMobile(onBack);
      };
      release = closeOnBackIfMobile(onBack);
      return () => release();
    },
  );
  return (
    <div class="overlay" hidden={props.shown() === null}>
      <Show when={last()} keyed>
        {(s) => mergeView(s.file, s.result, s.options, s.cancelable, (value) => props.finish(value))}
      </Show>
    </div>
  );
}

/** 競合マージ解決フォームの本体（リクエストごとに新規生成し、各競合チャンクの選択状態を内部で管理する）。 */
function mergeView(file: string, result: MergeResult, options: MergeOptions, cancelable: boolean, finish: (value: Resolution[] | null) => void) {
  const conflicts = result.chunks.filter((c) => c.kind === "conflict");
  const [choices, setChoices] = createSignal<(Resolution | null)[]>(conflicts.map(() => null));
  const names = options.labels ?? { ours: S.merge.ours, theirs: S.merge.theirs, both: S.merge.both };
  const left = () => choices().filter((c) => c === null).length;
  const lines = (ls: string[]) => <pre>{ls.length ? ls.join("\n") : S.merge.empty}</pre>;
  const context = (ls: string[]) => (ls.length > 0 ? <pre class="merge-context">{ls.join("\n")}</pre> : null);
  // 行単位のマージ（シナリオなど both が有効な対象）では手動編集による解決も許可し、前後のコンテキスト行とシーン名を添える
  const manual = options.both !== false;
  const blocks = conflicts.map((c, i) => {
    if (c.kind !== "conflict") return <div />;
    const [textHidden, setTextHidden] = createSignal(true);
    let text!: HTMLTextAreaElement;
    const pick = (r: Resolution) => {
      setChoices((prev) => prev.map((x, j) => (j === i ? r : x)));
      if (typeof r !== "object") setTextHidden(true);
    };
    const writeByHand = () => {
      setTextHidden(false);
      pick({ manual: text.value.split("\n") });
      // 非表示状態の textarea にはフォーカスできないため、flush で DOM 表示を反映してからフォーカスする
      flush();
      text.focus();
    };
    const choice = () => {
      const r = choices()[i];
      return r === null || r === undefined ? undefined : typeof r === "object" ? "manual" : r;
    };
    const around = manual ? conflictContext(result, i) : null;
    return (
      <div class="merge-block" data-choice={choice()}>
        {c.label ? <p class="merge-label">{c.label}</p> : around?.scene ? <p class="merge-label">{`#${around.scene}`}</p> : null}
        {around ? context(around.before) : null}
        <div class="merge-side ours">
          <h6>{names.ours}</h6>
          {lines(c.ours)}
          <button type="button" onClick={() => pick("ours")}>
            {S.merge.takeOurs}
          </button>
        </div>
        <div class="merge-side theirs">
          <h6>{names.theirs}</h6>
          {lines(c.theirs)}
          <button type="button" onClick={() => pick("theirs")}>
            {S.merge.takeTheirs}
          </button>
        </div>
        {options.both === false && !manual ? null : (
          <div class="merge-ways">
            {options.both === false ? null : (
              <button type="button" class="merge-both" onClick={() => pick("both")}>
                {names.both}
              </button>
            )}
            {manual ? (
              <button type="button" class="merge-manual" onClick={writeByHand}>
                {S.merge.manual}
              </button>
            ) : null}
          </div>
        )}
        {/* value はリアクティブにバインドしない（選択肢の切り替えで再評価された際、手入力したテキストが初期値で上書きされるのを防ぐ） */}
        {manual ? (
          <textarea
            class="merge-text"
            hidden={textHidden()}
            rows={Math.min(12, c.ours.length + c.theirs.length + 1)}
            aria-label={S.merge.manual}
            ref={(el) => {
              text = el;
              el.value = [...c.ours, ...c.theirs].join("\n");
            }}
            onInput={() => pick({ manual: text.value.split("\n") })}
          />
        ) : null}
        {around ? context(around.after) : null}
      </div>
    );
  });
  return (
    <div class="dialog merge" role="dialog" aria-modal="true">
      <h3>{S.merge.title}</h3>
      <p class="mono muted">{file}</p>
      <p>{manual ? S.merge.noteManual : S.merge.note}</p>
      <div class="merge-list">{blocks}</div>
      <footer>
        <span class="muted">{S.merge.remaining(left())}</span>
        {cancelable ? (
          <button type="button" class="ghost" onClick={() => finish(null)}>
            {S.confirm.cancel}
          </button>
        ) : null}
        <button type="button" class="primary" disabled={left() > 0} onClick={() => finish(choices().map((c) => c ?? "ours"))}>
          {S.merge.apply}
        </button>
      </footer>
    </div>
  );
}
