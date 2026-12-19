import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { TrashEntry, TrashItem } from "../protocol.ts";
import type { Api } from "./api.ts";
import { middleTruncated } from "./dom.ts";
import { errorText } from "./errors.ts";
import { when } from "./panes/history.tsx";
import { S } from "./strings.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/** ごみ箱画面が Studio 本体から受け取る依存オブジェクト。 */
export interface TrashSource {
  api: Api;
  notify(text: string): void;
  /** アイテム復元完了後のコールバック（シナリオファイルや素材一覧を再取得させる）。 */
  restored(): Promise<void>;
}

/** ごみ箱アイテムの種別表示名を返す（シナリオ・テーマ・各素材カテゴリ）。 */
function kindLabel(kind: string): string {
  return S.trash.kinds[kind] ?? S.assets.kinds[kind] ?? kind;
}

/** アイテムの表示名を整形する（シナリオは `.lim` を除き、フォルダには末尾 `/` を付与）。 */
function itemName(item: TrashItem): string {
  if (item.kind === "@scenario") return item.path.replace(/\.lim$/, "");
  if (item.kind === "@themes") return item.name ?? item.path;
  return item.folder ? `${item.path}/` : item.path;
}

/** ごみ箱一覧の読み込み状態（未取得 `null`・取得失敗・取得済みエントリ配列）。 */
export type TrashState = { entries: readonly TrashEntry[] } | { failed: string } | null;

/**
 * Studio 標準の「ごみ箱」画面。ごみ箱へ移動されたシナリオファイル・素材・UI テーマを削除日時が新しい順に一覧表示し、
 * 「元に戻す」で元の場所へ復元できるようにする（`.liminalia/trash`、`GET /trash`）。通知トーストが消えた後でもここから復元できる。
 */
export function trashView(src: TrashSource): BuiltinView {
  const screen: Screen = { component: (p) => <TrashScreen screen={p} src={src} />, class: ["trash-view"] };
  const view: BuiltinView = {
    id: "trash",
    title: S.trash.title,
    screen,
  };
  return view;
}

/** ごみ箱画面のルートコンポーネント（`section.view-surface.trash-view`、画面表示時および「更新」ボタン押下時に再取得）。 */
export function TrashScreen(props: { screen: ScreenProps; src: TrashSource }) {
  const [state, setState] = createSignal<TrashState>(null);
  let seq = 0;

  async function load(): Promise<void> {
    const n = ++seq;
    let entries: TrashEntry[];
    try {
      entries = await props.src.api.trash();
    } catch (e) {
      if (n === seq) {
        setState({ failed: errorText(e) });
      }
      return;
    }
    if (n !== seq) return;
    setState({ entries });
  }

  async function restoreEntry(entry: TrashEntry): Promise<void> {
    try {
      await props.src.api.restoreAsset(entry.id);
      await props.src.restored();
      props.src.notify(S.assets.restored);
    } catch (e) {
      props.src.notify(S.trash.failed(errorText(e)));
    }
    await load();
  }

  props.screen.handle({ show: () => void load(), refresh: () => void load() });
  return <TrashList state={state()} restore={restoreEntry} />;
}

export function TrashList(props: { state: TrashState; restore(entry: TrashEntry): Promise<void> }) {
  const failed = () => (props.state && "failed" in props.state ? props.state.failed : null);
  const entries = () => (props.state && "entries" in props.state ? props.state.entries : null);
  const siblings = createMemo(() => (entries() ?? []).map((entry) => entry.items.map(itemName).join(S.listSep)));
  return (
    <>
      <div class="trash-bar">
        <h2 class="page-title">{S.trash.title}</h2>
      </div>
      <div class="trash-scroll">
        <ul class="trash-list" aria-label={S.trash.title}>
          <Switch>
            <Match when={failed()}>{(text) => <li class="trash-empty">{S.trash.loadFailed(text())}</li>}</Match>
            <Match when={entries()}>
              {(list) => (
                <For each={list()} fallback={<li class="trash-empty">{S.trash.empty}</li>}>
                  {(entry) => <TrashRow entry={entry} siblings={siblings()} restore={props.restore} />}
                </For>
              )}
            </Match>
          </Switch>
        </ul>
      </div>
    </>
  );
}

function TrashRow(props: { entry: TrashEntry; siblings: readonly string[]; restore(entry: TrashEntry): Promise<void> }) {
  const [busy, setBusy] = createSignal(false);
  const names = () => props.entry.items.map(itemName).join(S.listSep);
  const more = () => props.entry.total - props.entry.items.length;
  return (
    <li class="trash-row" data-id={props.entry.id}>
      <span class="trash-kind">{[...new Set(props.entry.items.map((i) => kindLabel(i.kind)))].join(S.listSep)}</span>
      <span class="trash-names" title={names()}>
        <span class="mono">{middleTruncated(names(), props.siblings)}</span>
        <Show when={more() > 0}>
          <span class="trash-more">{S.trash.more(more())}</span>
        </Show>
      </span>
      <span class="trash-when">{when(props.entry.time)}</span>
      <button
        type="button"
        class="ghost trash-restore"
        disabled={busy()}
        onClick={() => {
          setBusy(true);
          void props.restore(props.entry);
        }}
      >
        {S.trash.restore}
      </button>
    </li>
  );
}
