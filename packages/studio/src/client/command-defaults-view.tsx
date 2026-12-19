import type { CommandDefaults, CommandSpec, ParamSpec } from "@liminalia/lang";
import { createSignal, flush, For, Show, type Accessor } from "solid-js";
import type { Api } from "./api.ts";
import { createPlainState } from "./ui/plain-state.ts";
import { GameSection, useRowHidden } from "./game-view/section.tsx";
import { PartSync } from "./part-sync.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/** パラメータ仕様上のエンジン標準既定値を返す（プロジェクト既定値で上書きされる前の値）。 */
export function standardDefault(p: ParamSpec): string | undefined {
  return p.projectDefault ? p.standardDefault : p.default;
}

/** プロジェクト既定値を設定可能なパラメータ名一覧を返す（必須パラメータは除外）。 */
export function settableParams(spec: CommandSpec): string[] {
  return Object.keys(spec.params).filter((name) => !spec.params[name]!.required);
}

/** 編集中の既定値行リストから保存用オブジェクトを組み立てる（値が空欄の項目および空になったコマンドエントリは除外）。 */
export function savedDefaults(rows: readonly { command: string; param: string; value: string }[]): CommandDefaults {
  const out: CommandDefaults = {};
  for (const r of rows) {
    if (r.value.trim() === "") continue;
    (out[r.command] ??= {})[r.param] = r.value.trim();
  }
  return out;
}

/** 画面上の1行分のコマンド既定値データ（コマンド名・パラメータ名・設定値）。 */
export interface DefaultRow {
  command: string;
  param: string;
  value: string;
}

const rowsOf = (defaults: CommandDefaults): DefaultRow[] => Object.entries(defaults).flatMap(([command, params]) => Object.entries(params).map(([param, value]) => ({ command, param, value: String(value) })));

/** コマンド既定値セクションの状態（コマンド仕様マップと表示行配列）。入力中の値変更は再描画を避けるため行オブジェクトを直接更新する。 */
interface DefaultsState {
  specs: ReadonlyMap<string, CommandSpec>;
  rows: readonly DefaultRow[];
}

/** ゲーム設定画面が保持するコマンド既定値セクションの読み書きモデル（`CommandDefaultsSection` が購読して描画）。 */
export interface CommandDefaultsModel {
  state: Accessor<DefaultsState>;
  load(): Promise<void>;
  /** すべてのカスタム既定値をクリアする（ゲーム設定の「すべて既定に戻す」用）。 */
  reset(): Promise<void>;
  change(row: DefaultRow, value: string): void;
  remove(row: DefaultRow): void;
  add(command: string, param: string): void;
  /** セクションのルート DOM 要素を登録する（再読み込み後や行追加後のフォーカス復元に使用）。 */
  attach(el: HTMLElement): void;
}

/**
 * ゲーム設定の「コマンドの既定値」（`liminalia.json` の `commandDefaults`）管理モデル。コマンドとパラメータを選んで行を追加し、編集内容は即時保存する。
 * 入力欄のプレースホルダーにはエンジン仕様の標準既定値を表示し、空欄にした項目や削除行は設定から除去する。
 * 読み込み時のハッシュ付きで書き込み、外部更新と競合した場合は項目単位でマージして再保存する（`part-sync.ts`）。
 */
export function commandDefaultsModel(o: { api: Api; fail(e: unknown): void; notify?(text: string): void }): CommandDefaultsModel {
  const [state, setState] = createPlainState<DefaultsState>({ specs: new Map(), rows: [] });
  let part: PartSync<CommandDefaults> | null = null;
  let el: HTMLElement | null = null;
  /** 現在の編集行リスト（更新直後の同期読み取り用に描画用 Signal とは別に保持）。 */
  let rows: DefaultRow[] = [];

  const setRows = (next: DefaultRow[]) => {
    rows = next;
    setState((s) => {
      s.rows = next;
    });
  };

  const save = async () => {
    try {
      await part?.save(savedDefaults(rows));
    } catch (e) {
      o.fail(e);
    }
  };

  return {
    state,
    attach(section) {
      el = section;
    },
    change(row, value) {
      row.value = value;
      void save();
    },
    remove(row) {
      setRows(rows.filter((r) => r !== row));
      void save();
    },
    add(command, param) {
      setRows([...rows, { command, param, value: "" }]);
      // 追加した行を同期描画してから入力欄へフォーカスを移す
      flush();
      // 追加された末尾行の入力コントロールへフォーカスする
      el?.querySelectorAll<HTMLInputElement | HTMLSelectElement>(".game-field .game-inline > :first-child")[rows.length - 1]?.focus();
    },
    async load() {
      let specs: Map<string, CommandSpec>;
      let next: DefaultRow[];
      try {
        const [info, defaults] = await Promise.all([o.api.project(), o.api.commandDefaults()]);
        // @define で定義されたマクロの既定値も設定可能にする（組み込み・プラグインコマンドと同名のマクロは除外）
        specs = new Map([...(info.macros ?? []), ...info.commands].map((s) => [s.name, s]));
        // 追加直後でまだ値が未入力のドラフト行は、直前の保存に伴う再読み込みが到着しても消さずに残す
        // （値を入力して保存が走った直後に次の行を追加したケースへの対策）
        const drafts = rows.filter((r) => r.value.trim() === "");
        next = rowsOf(defaults.value);
        for (const d of drafts) if (!next.some((r) => r.command === d.command && r.param === d.param)) next.push(d);
        part = new PartSync<CommandDefaults>(
          {
            name: "liminalia.json",
            write: (value, baseHash) => o.api.setCommandDefaults(value, baseHash),
            describe: (path) => (path.length >= 2 ? `@${path[0]} ${path[1]}` : path.length === 1 ? `@${path[0]}` : S.game.sections.commandDefaults!),
            merged: (value) => {
              setRows(rowsOf(value));
              o.notify?.(S.merge.mergedSaved);
            },
          },
          defaults.value,
          defaults.hash,
        );
      } catch (e) {
        o.fail(e);
        return;
      }
      // 再読み込みで行 DOM が再生成されても、編集していた欄の aria-label を手がかりにフォーカスを復元する
      const active = el?.contains(document.activeElement) ? document.activeElement?.getAttribute("aria-label") : null;
      rows = next;
      setState((s) => {
        s.specs = specs;
        s.rows = next;
      });
      // 再構築された DOM を同期描画してから元の入力欄へフォーカスを戻す
      flush();
      if (active) el?.querySelector<HTMLElement>(`[aria-label="${CSS.escape(active)}"]`)?.focus();
    },
    async reset() {
      if (rows.length === 0) return;
      setRows([]);
      await save();
    },
  };
}

/**
 * 「コマンドの既定値」セクション UI（ゲーム設定の1カテゴリ）。入力変更時は `model.change` で行データを直接更新する。
 * 既存行は行単位で描画し、末尾の追加行は行リストが変化するたびにリセットして選択状態を空に戻す。
 */
export function CommandDefaultsSection(props: { model: CommandDefaultsModel }) {
  const G = S.game;
  const labelOf = (row: DefaultRow) => `@${row.command} ${row.param}`;
  return (
    <GameSection id="commandDefaults" title={G.sections.commandDefaults!} labels={[...props.model.state().rows.map(labelOf), G.cdNew]} sectionRef={(el) => props.model.attach(el)}>
      <For each={props.model.state().rows}>
        {(row) => (
          <DefaultRowView row={row} param={props.model.state().specs.get(row.command)?.params[row.param]} model={props.model} />
        )}
      </For>
      <Show when={props.model.state().rows} keyed>
        {(rows) => <AddDefaultRow specs={props.model.state().specs} rows={rows} add={props.model.add} />}
      </Show>
    </GameSection>
  );
}

function DefaultRowView(props: { row: DefaultRow; param: ParamSpec | undefined; model: CommandDefaultsModel }) {
  const G = S.game;
  const hidden = useRowHidden();
  const label = () => `@${props.row.command} ${props.row.param}`;
  return (
    <div class="game-field" hidden={hidden(label())}>
      <span class="game-label mono">{label()}</span>
      <span class="game-inline">
        <DefaultControl row={props.row} param={props.param} change={props.model.change} />
        <button type="button" class="ghost" aria-label={G.cdRemove(label())} title={G.cdRemove(label())} onClick={() => props.model.remove(props.row)}>
          <Icon name="close" />
        </button>
      </span>
    </div>
  );
}

/** 1項目分の既定値入力コントロール（選択肢付きパラメータは `<select>`、それ以外は `<input>`。初期値のみ設定する非制御入力）。 */
function DefaultControl(props: { row: DefaultRow; param: ParamSpec | undefined; change(row: DefaultRow, value: string): void }) {
  const G = S.game;
  const standard = () => (props.param ? standardDefault(props.param) : undefined);
  const label = () => `@${props.row.command} ${props.row.param}`;
  const values = () => {
    const p = props.param;
    return p && (p.type.kind === "enum" || p.type.kind === "bool") ? (p.type.kind === "enum" ? p.type.values : ["true", "false"]) : null;
  };
  return (
    <Show
      when={values()}
      fallback={
        <input type="text" class="game-text mono" ref={(input) => (input.value = props.row.value)} placeholder={standard() ?? ""} aria-label={label()} onChange={(e) => props.change(props.row, e.currentTarget.value)} />
      }
    >
      {(list) => (
        <select aria-label={label()} onChange={(e) => props.change(props.row, e.currentTarget.value)}>
          <option value="">{standard() === undefined ? G.unset : `${G.unset} ${standard()}`}</option>
          <For each={list()}>
            {(v) => (
              <option value={v} selected={v === props.row.value}>
                {v}
              </option>
            )}
          </For>
        </select>
      )}
    </Show>
  );
}

/** 新しいコマンドとパラメータを選択して既定値行を追加するフッター行。 */
function AddDefaultRow(props: { specs: ReadonlyMap<string, CommandSpec>; rows: readonly DefaultRow[]; add(command: string, param: string): void }) {
  const G = S.game;
  const hidden = useRowHidden();
  const [command, setCommand] = createSignal("");
  const [names, setNames] = createSignal<readonly string[]>([]);
  const [param, setParam] = createSignal("");
  const commands = () => [...props.specs.values()].filter((s) => settableParams(s).length > 0).sort((a, b) => a.name.localeCompare(b.name));
  let paramEl!: HTMLSelectElement;
  return (
    <div class="game-field" hidden={hidden(G.cdNew)}>
      <span class="game-label">{G.cdNew}</span>
      <span class="game-inline">
        <select
          aria-label={G.cdCommand}
          onChange={(e) => {
            const value = e.currentTarget.value;
            const spec = props.specs.get(value);
            const taken = new Set(props.rows.filter((r) => r.command === value).map((r) => r.param));
            setCommand(value);
            setNames(spec ? settableParams(spec).filter((n) => !taken.has(n)) : []);
            setParam("");
            // コマンド切り替えでパラメータ候補リストを更新したら、同期描画後にパラメータ選択を未選択へ戻す
            flush();
            paramEl.value = "";
          }}
        >
          <option value="">{G.cdCommand}</option>
          <For each={commands()}>{(s) => <option value={s.name}>{`@${s.name}`}</option>}</For>
        </select>
        <select aria-label={G.cdParam} disabled={names().length === 0} ref={(el) => (paramEl = el)} onChange={(e) => setParam(e.currentTarget.value)}>
          <option value="">{G.cdParam}</option>
          <For each={names()}>{(n) => <option value={n}>{n}</option>}</For>
        </select>
        <button
          type="button"
          disabled={param() === ""}
          onClick={() => {
            if (!command() || !param()) return;
            if (!props.specs.get(command())?.params[param()]) return;
            props.add(command(), param());
          }}
        >
          {G.cdAdd}
        </button>
      </span>
    </div>
  );
}
