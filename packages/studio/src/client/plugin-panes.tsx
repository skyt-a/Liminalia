import type { StudioContext, StudioPane, StudioViewInstance } from "../plugin.ts";
import { createEffect, createSignal, flush, getOwner, runWithOwner, Show, type Accessor, type Owner, type Setter } from "solid-js";
import { mountWithOwner, withOwner } from "./plugin-owner.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { pluginTitle } from "./views.tsx";

/** 展開中のプラグインペイン ID 一覧をプロジェクト横断で保存する `localStorage` キー。 */
const OPEN_KEY = "liminalia.studio.pluginPanes";

/** 右ペインに配置するプラグインペイン 1 件分のスロット状態。 */
export interface PaneSlot {
  pane: StudioPane;
  plugin: string;
  title: string;
  /** ペインが展開されているか（セクションの `collapsed` クラスおよび `aria-expanded` に反映）。 */
  on: Accessor<boolean>;
  /** `mount` 実行時に発生したエラーメッセージ（ペイン本体領域内に表示）。 */
  error: Accessor<string | null>;
  /** セクション見出しクリック時に展開／折りたたみを切り替える。 */
  toggle(): void;
  /** 未マウントかつ展開状態であればプラグインの `mount` を実行する（ボディ要素の DOM 配置後に呼ばれる）。 */
  mount(): void;
  /** プラグインが DOM を構築するボディコンテナ要素（マウント前は `null`）。 */
  body: HTMLElement | null;
  /** ペインセクションの Solid `Owner`（プラグインが生成する `splitter` / `assetField` をこの配下にぶら下げる）。 */
  owner: Owner | null;
  instance: StudioViewInstance | null;
  mounted: boolean;
}

/**
 * プロジェクトのプラグインがシナリオタブ右ペインへ追加する折りたたみペイン群（`StudioPane`）のホスト管理。
 * Studio のリアクティブツリー内に `PluginPanes` として配置し、初回展開時に遅延 `mount` する。
 * 未保存データの `flush` や外部変更時の `refresh` はマウント済みペインへ伝播し、プラグイン側で例外が発生しても Studio 本体は停止させない。
 */
export interface PaneHost {
  /** 右ペインに表示するペインスロット一覧（プラグイン登録順・`panes` 定義順）。 */
  readonly slots: readonly PaneSlot[];
  /** マウント済みペインの未保存変更をすべてフラッシュする。いずれかが失敗した場合はそのエラー理由で reject する。 */
  flush(): Promise<void>;
  /** プロジェクトファイルが外部更新された際（「更新」実行時）、マウント済みペインへ再読み込みを通知する。 */
  refresh(): Promise<void>;
}

/** プラグインペイン群のホストを生成する。`context` はプラグイン名ごとの `StudioContext` ファクトリ。 */
export function createPaneHost(panes: readonly { pane: StudioPane; plugin: string }[], context: (plugin: string) => StudioContext, report: (text: string) => void): PaneHost {
  const open = new Set(readOpen());
  const seen = new Set<string>();
  const slots: (PaneSlot & { setOn: Setter<boolean>; setError: Setter<string | null> })[] = [];

  const call = (p: PaneSlot, fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      report(`${p.title}: ${message(e)}`);
    }
  };

  for (const { pane, plugin } of panes) {
    if (seen.has(pane.id)) {
      report(S.views.duplicate(pane.id));
      continue;
    }
    seen.add(pane.id);
    const [on, setOn] = createSignal(open.has(pane.id));
    const [error, setError] = createSignal<string | null>(null);
    const p: PaneSlot & { setOn: Setter<boolean>; setError: Setter<string | null> } = {
      pane,
      plugin,
      title: pluginTitle(pane),
      on,
      error,
      body: null,
      owner: null,
      instance: null,
      mounted: false,
      setOn,
      setError,
      toggle: () => {
        if (open.has(pane.id)) open.delete(pane.id);
        else open.add(pane.id);
        try {
          localStorage.setItem(OPEN_KEY, JSON.stringify([...open]));
        } catch {
          // `localStorage` への保存に失敗しても展開操作自体は続行する
        }
        const now = open.has(pane.id);
        p.setOn(now);
        // プラグインが可視コンテナのサイズを計測できるよう先に DOM 表示を更新してから `mount` を実行する
        flush();
        p.mount();
        call(p, () => (now ? p.instance?.show?.() : p.instance?.hide?.()));
      },
      mount: () => {
        const body = p.body;
        if (p.mounted || !open.has(pane.id) || !body) return;
        p.mounted = true;
        // `ctx` 経由の UI ヘルパー（`splitter` / `assetField`）がこのペインセクションの `Owner` 配下で生成されるようにする
        const ctx = withOwner(context(plugin), p.owner);
        // プラグインが `mount` 内で Signal 更新を行えるよう、リアクティブトラッキング外（`runWithOwner(null, ...)`）で呼び出す
        runWithOwner(null, () => {
          try {
            p.instance = mountWithOwner(p.owner, () => pane.mount(body, ctx)) ?? null;
          } catch (e) {
            // `mount` 途中で例外が投げられた場合は中途半端に構築された DOM をクリアし、Solid 側のエラーメッセージのみを表示する
            body.textContent = "";
            p.setError(S.views.failed(p.title, message(e)));
          }
        });
      },
    };
    slots.push(p);
  }

  return {
    slots,
    async flush() {
      for (const p of slots) if (p.instance?.flush) await p.instance.flush();
    },
    async refresh() {
      for (const p of slots) {
        if (!p.instance?.refresh) continue;
        try {
          await p.instance.refresh();
        } catch (e) {
          report(`${p.title}: ${message(e)}`);
        }
      }
    },
  };
}

/** 登録されたすべてのプラグインペインを右ペインへ順番に描画する。 */
export function PluginPanes(props: { host: PaneHost }) {
  return <>{props.host.slots.map((p) => <PluginPane slot={p} />)}</>;
}

/** 単一プラグインペインのラッパー（初期展開状態を含め、展開されてボディ要素が配置された時点で `mount` をトリガーする）。 */
function PluginPane(props: { slot: PaneSlot }) {
  const p = props.slot;
  // プラグインが使う UI ヘルパー用の親 `Owner` を記録する
  p.owner = getOwner();
  createEffect(
    () => p.on(),
    (on) => {
      if (on) p.mount();
    },
  );
  return <PluginPaneSection id={p.pane.id} title={p.title} open={p.on()} error={p.error()} toggle={() => p.toggle()} bodyRef={(b) => (p.body = b)} />;
}

/** プラグインペインの折りたたみセクション（見出しクリックで開閉し、`bodyRef` 要素内をプラグインが `mount` で構築する）。 */
export function PluginPaneSection(props: { id: string; title: string; open: boolean; error: string | null; toggle(): void; bodyRef(el: HTMLElement): void }) {
  return (
    <section class={["pane plugin-pane", { collapsed: !props.open }]} data-pane={props.id}>
      <div class="pane-head">
        <button type="button" class="ghost icon-btn pane-toggle" title={props.title} aria-label={props.title} aria-expanded={props.open ? "true" : "false"} onClick={() => props.toggle()}>
          <Icon name="chevron" />
        </button>
        <h5 onClick={() => props.toggle()}>{props.title}</h5>
      </div>
      {/* 通常時はプラグインが `mount` で内部を構築し、例外発生時のみクリアしてエラー文言を表示する */}
      <div class="plugin-pane-body" ref={(el) => props.bodyRef(el)}>
        <Show when={props.error}>{(text) => <p class="view-error">{text()}</p>}</Show>
      </div>
    </section>
  );
}

function readOpen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
