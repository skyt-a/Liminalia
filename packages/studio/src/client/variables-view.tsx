import type { Value } from "@liminalia/runtime";
import { createMemo, createSignal, flush, For, Show } from "solid-js";
import type { VariableInfo } from "../protocol.ts";
import type { Api } from "./api.ts";
import { S } from "./strings.ts";
import { errorText } from "./errors.ts";
import { lazyRows } from "./ui/lazy-rows.ts";
import { followChanges } from "./view-sources.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/** 変数管理画面が Studio 本体から受け取る依存オブジェクト。 */
export interface VariablesSource {
  api: Api;
  open(file: string, line: number): void;
  notify(text: string): void;
  /** `liminalia.json` の変更履歴モーダルを開く（選択した世代へ復元可能）。 */
  history?(): void;
}

const PATH = /^(game|system|temp)\.[\p{ID_Start}_][\p{ID_Continue}_]*$/u;
const SCOPES = ["all", "game", "system", "temp"];

/** 変数初期値を表示用文字列に変換する（文字列値は JSON と同じく二重引用符で囲む）。 */
const show = (v: Value) => JSON.stringify(v);

/** 入力文字列を変数初期値へパースする（有効な JSON リテラルならその値、それ以外は文字列として扱う）。 */
function parseValue(text: string): Value {
  try {
    return JSON.parse(text) as Value;
  } catch {
    return text;
  }
}

/**
 * Studio 標準の「変数」タブ。全シナリオ内で使用されている変数（`game`・`system`・`temp`）と、`liminalia.json` の初期値定義（`variables`）を一覧表で統合管理する。
 * - 初期値欄を編集すると即時保存（空欄で初期値削除）され、次回の「はじめから」およびプレビュー状態スイープに反映される。
 * - 行を展開すると代入箇所・参照箇所の一覧が表示され、クリックで該当シナリオ行へジャンプできる。変数名変更時は全シナリオと初期値定義を一括更新する。
 * - 初期値も代入箇所もないのに参照されている変数や、代入されているのにどこからも参照されていない変数に警告バッジを表示する。
 */
export function variablesView(src: VariablesSource): BuiltinView {
  const screen: Screen = { component: (p) => <VariablesScreen screen={p} src={src} />, class: ["vars-view"] };
  const view: BuiltinView = {
    id: "variables",
    title: S.variablesView,
    screen,
  };
  return view;
}

/** 変数管理画面のルートコンポーネント（`section.view-surface.vars-view`）。 */
export function VariablesScreen(props: { screen: ScreenProps; src: VariablesSource }) {
  const src = props.src;
  const [list, setList] = createSignal<VariableInfo[] | null>(null);
  const [scope, setScope] = createSignal("all");
  const [query, setQuery] = createSignal("");
  const [openPath, setOpenPath] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  let visible = false;
  /** リネーム入力欄および新規変数追加行の名前入力欄参照（同期描画後のフォーカス移動用）。 */
  let renameInput: HTMLInputElement | null = null;
  let addPath: HTMLInputElement | null = null;

  const fail = (e: unknown) => src.notify(S.variables.failed(errorText(e)));

  async function load(): Promise<void> {
    if (!list()) {
      setLoading(true);
    }
    let next: VariableInfo[];
    try {
      next = await src.api.variables();
    } catch (e) {
      fail(e);
      return;
    }
    setList(next);
  }

  async function saveInitial(v: VariableInfo, text: string): Promise<void> {
    try {
      // 初期値の保存・削除は通知トーストの「元に戻す」および ⌘Z で巻き戻せるよう記録する
      await src.api.undoGroup("variables", text === "" ? S.variables.removed : S.variables.saved, () => src.api.setVariable(v.path, text === "" ? undefined : parseValue(text)));
      await load();
    } catch (e) {
      fail(e);
    }
  }

  // 入力欄のクローズに伴う blur / focusout イベントでの二重終了を防ぐ
  function stopRename(): void {
    if (renaming() === null) return;
    setRenaming(null);
  }

  function startRename(v: VariableInfo): void {
    setRenaming(v.path);
    // リネーム入力欄を同期描画してからフォーカスし、変数名本体部分を選択状態にする
    flush();
    renameInput?.focus();
    renameInput?.setSelectionRange(v.scope.length + 1, v.path.length);
  }

  async function commitRename(v: VariableInfo, to: string): Promise<void> {
    if (to === v.path) return stopRename();
    if (!PATH.test(to)) {
      src.notify(S.variables.badPath(to));
      return stopRename();
    }
    try {
      const r = await src.api.renameVariable(v.path, to);
      src.notify(S.variables.renamed(r.files.length));
      setOpenPath(to);
      await load();
    } catch (e) {
      fail(e);
    }
    stopRename();
  }

  function startAdd(): void {
    setAdding(true);
    // 新規追加行を同期描画してから変数名入力欄へフォーカスを移す
    flush();
    addPath?.focus();
  }

  function stopAdd(): void {
    if (!adding()) return;
    setAdding(false);
  }

  async function commitAdd(p: string, value: string): Promise<void> {
    if (!PATH.test(p) || p.startsWith("temp.")) {
      src.notify(S.variables.badPath(p));
      return;
    }
    if (list()?.some((v) => v.path === p && v.initial !== undefined)) {
      src.notify(S.variables.hasInitial(p));
      return;
    }
    try {
      await src.api.setVariable(p, parseValue(value === "" ? "0" : value), true);
      setOpenPath(p);
      await load();
      stopAdd();
    } catch (e) {
      fail(e);
    }
  }

  const page = (
    <VariablesPage
      list={list()}
      scope={scope()}
      query={query()}
      openPath={openPath()}
      loading={loading()}
      adding={adding()}
      renaming={renaming()}
      history={src.history ? () => src.history?.() : undefined}
      pickScope={(s) => {
        if (s !== scope()) props.screen.remember();
        setScope(s);
      }}
      search={(q) => {
        setQuery(q);
      }}
      toggle={(path) => {
        setOpenPath(openPath() === path ? null : path);
      }}
      open={(file, line) => src.open(file, line)}
      saveInitial={(v, text) => void saveInitial(v, text)}
      startRename={startRename}
      commitRename={(v, to) => void commitRename(v, to)}
      stopRename={stopRename}
      renameRef={(input) => (renameInput = input)}
      startAdd={startAdd}
      commitAdd={(p, value) => void commitAdd(p, value)}
      stopAdd={stopAdd}
      addRef={(input) => (addPath = input)}
    />
  );

  // 外部変更（別アプリ・AI・別ウィンドウ）を検知したら表示中のみ再読み込みする（入力中の場合はフォーカスが外れてから実行）
  followChanges(props.screen, props.screen.host, () => visible, () => void load());

  props.screen.handle({
    // シナリオ編集によって変数の参照・代入行が変化するため、画面を表示するたびに最新一覧を取得する
    show: () => {
      visible = true;
      void load();
    },
    hide: () => {
      visible = false;
    },
    refresh: () => load(),
    // 戻る・進む履歴用の状態（スコープ絞り込みと展開中の変数パス）
    navState: () => ({ scope: scope(), openPath: openPath() }),
    restoreNav: (state) => {
      const s = state as { scope?: string; openPath?: string | null } | null;
      if (!s?.scope) return;
      setScope(s.scope);
      setOpenPath(s.openPath ?? null);
    },
  });
  return page;
}

export interface VariablesPageProps {
  /** 取得済みの全変数一覧データ（初回読み込み完了前は `null`）。 */
  list: VariableInfo[] | null;
  scope: string;
  query: string;
  /** 現在詳細（代入・参照箇所）を展開表示している変数パス。 */
  openPath: string | null;
  /** 初回データの読み込み中か。 */
  loading: boolean;
  /** 新規変数追加行を表示中か。 */
  adding: boolean;
  /** 現在名前変更中の変数パス。 */
  renaming: string | null;
  history: (() => void) | undefined;
  pickScope(scope: string): void;
  search(query: string): void;
  toggle(path: string): void;
  open(file: string, line: number): void;
  saveInitial(v: VariableInfo, text: string): void;
  startRename(v: VariableInfo): void;
  commitRename(v: VariableInfo, to: string): void;
  stopRename(): void;
  renameRef(el: HTMLInputElement): void;
  startAdd(): void;
  commitAdd(path: string, value: string): void;
  stopAdd(): void;
  addRef(el: HTMLInputElement): void;
}

/** 変数画面のメインビュー（ヘッダーフィルタバーと変数テーブル）。 */
export function VariablesPage(props: VariablesPageProps) {
  const shown = createMemo(() => {
    const list = props.list;
    if (!list) return null;
    const q = props.query.toLowerCase();
    return list.filter((v) => (props.scope === "all" || v.scope === props.scope) && (q === "" || v.path.toLowerCase().includes(q)));
  });
  /** 現在展開中の変数の行インデックス（リスト再構築時にその位置まで遅延行を先行生成するために保持）。 */
  let openIndex = -1;
  // 行の展開・折りたたみで行構成が変わるたびに描画行リストを再構築する
  const rows = createMemo(() => {
    const list = shown() ?? [];
    const open = props.openPath;
    openIndex = open === null ? -1 : list.findIndex((v) => v.path === open);
    return list.map((v) => ({ v, open: v.path === open }));
  });
  return (
    <>
      <div class="vars-bar">
        <h2 class="page-title">{S.variablesView}</h2>
        <div class="segmented" role="group" aria-label={S.variablesView}>
          <For each={SCOPES}>
            {(s) => (
              <button type="button" class="seg" aria-pressed={s === props.scope ? "true" : "false"} title={S.variables.scopeNote[s] ?? ""} onClick={() => props.pickScope(s)}>
                {S.variables.scopes[s]!}
                <Show when={s !== "all" && props.list}>{(list) => <span class="vars-count">{String(list().filter((v) => v.scope === s).length)}</span>}</Show>
              </button>
            )}
          </For>
        </div>
        <input type="search" class="vars-search" placeholder={S.variables.search} aria-label={S.variables.search} onInput={(e) => props.search(e.currentTarget.value.trim())} />
        <button type="button" class="primary" onClick={() => props.startAdd()}>
          {`＋ ${S.variables.add}`}
        </button>
        <Show when={props.history}>
          <button type="button" class="ghost view-history" title={S.history.openTitle} onClick={() => props.history?.()}>
            {S.history.open}
          </button>
        </Show>
      </div>
      <div class="vars-scroll">
        <div class="vars-body">
          <Show when={props.adding}>
            <AddRow commit={props.commitAdd} stop={props.stopAdd} pathRef={props.addRef} />
          </Show>
          <Show when={shown()} fallback={<Show when={props.loading}>{<p class="vars-empty">{S.variables.loading}</p>}</Show>}>
            {(list) => (
              <Show when={list().length > 0} fallback={<p class="vars-empty">{props.list?.length === 0 ? S.variables.empty : S.variables.noHits}</p>}>
                {/* 変数が数千件に及ぶプロジェクトでも軽快に動作するよう lazy-list.ts で段階描画し、展開中の変数があればその行まで先行描画する */}
                <div
                  class="vars-table"
                  role="table"
                  ref={lazyRows(rows, (r) => varRow(r.v, r.open, props), (lazy) => {
                    if (lazy && openIndex >= 0) lazy.ensure(openIndex);
                  })}
                >
                  <div class="vars-row vars-head" role="row">
                    <span>{S.variables.name}</span>
                    <span>{S.variables.initial}</span>
                    <span>{S.variables.writes}</span>
                    <span>{S.variables.reads}</span>
                  </div>
                </div>
              </Show>
            )}
          </Show>
        </div>
      </div>
    </>
  );
}

/**
 * 変数1件分の行ノード群（展開時は直下に代入・参照箇所一覧を含む）を生成する。
 * 変数名リネーム入力欄のみ `props.renaming` をリアクティブに購読して切り替える。
 */
function varRow(v: VariableInfo, open: boolean, props: VariablesPageProps): Node[] {
  const missing = v.reads.length > 0 && v.writes.length === 0 && v.initial === undefined;
  const unread = v.writes.length > 0 && v.reads.length === 0;
  const initialText = v.initial === undefined ? "" : show(v.initial);
  const count = (n: number, warn: boolean, title: string) => (
    <span class={warn ? "vars-num is-warn" : "vars-num"} title={warn ? title : ""}>
      {n === 0 ? S.variables.none : String(n)}
    </span>
  );
  const head = (
    <div
      class={open ? "vars-row on" : "vars-row"}
      role="row"
      tabindex="0"
      onClick={() => props.toggle(v.path)}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
          e.preventDefault();
          e.currentTarget.click();
        }
      }}
    >
      <span class="vars-path mono" title={v.path}>
        <span class="vars-scope">{`${v.scope}.`}</span>
        {v.path.slice(v.scope.length + 1)}
      </span>
      {v.scope === "temp" ? (
        <span class="vars-soft">—</span>
      ) : (
        <input
          type="text"
          class="vars-initial mono"
          value={initialText}
          placeholder={S.variables.noInitial}
          aria-label={`${v.path} ${S.variables.initial}`}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = initialText;
              e.currentTarget.blur();
            }
          }}
          onChange={(e) => props.saveInitial(v, e.currentTarget.value.trim())}
        />
      )}
      {count(v.writes.length, missing, S.variables.noWrites)}
      {count(v.reads.length, unread, S.variables.noReads)}
    </div>
  ) as HTMLElement;
  if (!open) return [head];
  const lines = (items: { file: string; line: number }[]) =>
    items.length === 0 ? (
      <span class="vars-soft">{S.variables.none}</span>
    ) : (
      <div class="vars-lines">
        {items.map((x) => (
          <button type="button" class="ghost mono" onClick={() => props.open(x.file, x.line)}>
            {`${x.file}:${x.line}`}
          </button>
        ))}
      </div>
    );
  const detail = (
    <div class="vars-detail">
      {missing ? <p class="vars-warn">{S.variables.noWrites}</p> : null}
      {unread ? <p class="vars-soft">{S.variables.noReads}</p> : null}
      <div class="vars-detail-row">
        <span class="vars-label">{S.variables.writes}</span>
        {lines(v.writes)}
      </div>
      <div class="vars-detail-row">
        <span class="vars-label">{S.variables.reads}</span>
        {lines(v.reads)}
      </div>
      <div class="vars-actions">
        <Show
          when={props.renaming === v.path}
          fallback={
            <button type="button" onClick={() => props.startRename(v)}>
              {S.variables.rename}
            </button>
          }
        >
          <RenameInput v={v} commit={props.commitRename} stop={props.stopRename} inputRef={props.renameRef} />
        </Show>
        {v.initial !== undefined ? (
          <button type="button" class="ghost" onClick={() => props.saveInitial(v, "")}>
            {S.variables.removeInitial}
          </button>
        ) : null}
      </div>
    </div>
  ) as HTMLElement;
  return [head, detail];
}

/** 変数名のインライン変更入力欄（Enter で確定、Esc またはフォーカスアウトでキャンセル）。 */
function RenameInput(props: { v: VariableInfo; commit(v: VariableInfo, to: string): void; stop(): void; inputRef(el: HTMLInputElement): void }) {
  let done = false;
  return (
    <input
      type="text"
      class="vars-name mono"
      value={props.v.path}
      aria-label={S.variables.rename}
      ref={(el) => props.inputRef(el)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.isComposing) {
          done = true;
          props.commit(props.v, e.currentTarget.value.trim());
        }
        if (e.key === "Escape") {
          done = true;
          props.stop();
        }
      }}
      onBlur={() => {
        if (!done) props.stop();
      }}
    />
  );
}

/** 新規変数の追加行（変数名と初期値を入力し、Enter で次欄移動・確定、Esc または外側フォーカス移動でキャンセル）。 */
function AddRow(props: { commit(path: string, value: string): void; stop(): void; pathRef(el: HTMLInputElement): void }) {
  let path!: HTMLInputElement;
  let value!: HTMLInputElement;
  const keydown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      if (e.currentTarget === path) value.focus();
      else props.commit(path.value.trim(), value.value.trim());
    }
    if (e.key === "Escape") props.stop();
  };
  return (
    <div
      class="vars-add"
      onFocusOut={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) props.stop();
      }}
    >
      <input
        type="text"
        class="vars-name mono"
        value="game."
        placeholder={S.variables.addPath}
        aria-label={S.variables.name}
        ref={(el) => {
          path = el;
          props.pathRef(el);
        }}
        onKeyDown={keydown}
      />
      <input type="text" class="vars-initial mono" placeholder={S.variables.initial} aria-label={S.variables.initial} ref={(el) => (value = el)} onKeyDown={keydown} />
    </div>
  );
}
