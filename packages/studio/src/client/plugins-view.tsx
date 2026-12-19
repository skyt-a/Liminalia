import { createMemo, createSignal, flush, For, Loading, refresh, resolve, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { StudioViewInstance } from "../plugin.ts";
import { STUDIO_DESKTOP_GLOBAL, type CatalogPluginInfo, type PluginCategory, type PluginInfo, type PluginList, type PluginPart, type PluginScope, type PluginTemplate, type StudioDesktopApi } from "../protocol.ts";
import { filterCatalogPlugins, PLUGIN_CATEGORIES } from "../plugin-search.ts";
import type { Api } from "./api.ts";
import { Icon } from "./ui/icon.tsx";
import { S, studioLanguage } from "./strings.ts";
import { HostedSurfaces, HostedTab, type BuiltinView, type HostedPlugin, type Screen, type ScreenProps, type ViewHost } from "./views.tsx";
import { errorText } from "./errors.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { followChanges } from "./view-sources.ts";
import { catalogPreview } from "./plugin-catalog-previews.ts";
import type { GuideText, PluginGuideSummary } from "../plugin-guide.ts";
import { DetailPage, GuidePage, type GuideHost, type GuidePlace, type GuidePluginInfo } from "./plugin-guide-view.tsx";
import { TourOverlay, tourIndex, type TourStep } from "./tour.tsx";

/** 「プラグイン」画面が Studio 本体から受け取る依存インターフェース。 */
export interface PluginsSource {
  api: Api;
  officialPlugins?: boolean;
  /** トースト通知を表示する（`action` 指定時は通知内にアクションボタンを添える）。 */
  notify(text: string, action?: { label: string; run(): void }): void;
  /** プロジェクトを再読み込みする（プラグイン構成変更後用。デスクトップ版 Studio では開発サーバーを再起動する）。 */
  reload(): Promise<void>;
  /** プロジェクトの Studio 拡張プラグイン一覧（`./studio` エントリ。左サイドバーにプラグイン別ビューとして並べる）。 */
  plugins: readonly HostedPlugin[];
  /** プラグイン提供ビューのホスト管理（タブ項目は左サイドバーへ、ビューコンテナは右ペインへ配置）。 */
  host: ViewHost;
  /** セットアップガイドから呼び出すホスト操作（ビュー遷移、シナリオ挿入、UI ハイライト）。未指定時はガイド操作ボタンを非表示。 */
  guide?: Pick<GuideHost, "hasView" | "viewTitle" | "openView" | "insertLines" | "characters">;
}

const P = S.plugins;
const MANAGE = "";
/** セットアップガイドページ（`"guide:<プラグイン指定>"`）および公式プラグイン詳細ページ（`"detail:<id>"`）のプレフィックス。 */
const GUIDE = "guide:";
const DETAIL = "detail:";
const isOwnPage = (id: string) => id.startsWith(GUIDE) || id.startsWith(DETAIL);
/** 公式プラグイン導入時の `liminalia.json` 上の指定パス形式。 */
const catalogSpec = (id: string) => `./plugins/${id}`;
const tx = (t: GuideText | undefined) => (t ? (studioLanguage() === "en" ? t.en : t.ja) : "");
const PAGE_KEY = "liminalia.studio.pluginPage";
const PARTS: PluginPart[] = ["commands", "web", "studio"];

/** 「プラグイン」タブから再起動を実行したことを記録する `sessionStorage` キー（リロード後に同タブへ復帰するためタイムスタンプを保存）。 */
const RETURN_KEY = "liminalia.studio.pluginsReturn";
/** 再起動復帰フラグの有効期間（ミリ秒。再起動に時間がかかっても復帰でき、かつ次回別セッション起動時には失効する長さ）。 */
const RETURN_MS = 10 * 60_000;

function markReturn(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(RETURN_KEY, String(Date.now()));
    else sessionStorage.removeItem(RETURN_KEY);
  } catch {
    // `sessionStorage` 書き込み不可の環境ではリロード後はデフォルトのシナリオ画面へ戻る
  }
}

/** 「プラグイン」タブからの再起動復帰フラグが有効か確認する（フラグは消去しない。デスクトップ版のリロード先クエリ構築時にも参照）。 */
export function pluginsReturnMarked(): boolean {
  try {
    const at = Number(sessionStorage.getItem(RETURN_KEY));
    return at > 0 && Date.now() - at < RETURN_MS;
  } catch {
    // `sessionStorage` 読み取り不可の環境ではシナリオ画面へ戻る
    return false;
  }
}

/** リロード先 URL クエリで「プラグイン」タブ復帰を表すパラメータ値（`?surface=plugins`）。 */
export const PLUGINS_RETURN_QUERY = "plugins";

/**
 * 「プラグイン」タブからの再起動直後か判定し、フラグを消費してクリアする（Studio 初期化後に 1 度呼ぶ）。
 * デスクトップ版では URL クエリの `surface=plugins` でも判定できるようにしている。
 */
export function takePluginsReturn(query: URLSearchParams = new URLSearchParams(location.search)): boolean {
  const marked = pluginsReturnMarked();
  markReturn(false);
  return marked || query.get("surface") === PLUGINS_RETURN_QUERY;
}

/**
 * 再起動後の「プラグイン」タブ復帰フラグを記録したうえで `reload()` を呼び出す。
 * リロードまたは手動再起動案内が完了するまでフラグを維持し、古いフラグは `RETURN_MS` で自然失効させる。
 */
async function restartFromPlugins(src: PluginsSource): Promise<void> {
  markReturn(true);
  await src.reload();
}

function storedPage(): string {
  try {
    return localStorage.getItem(PAGE_KEY) ?? MANAGE;
  } catch {
    return MANAGE;
  }
}

/**
 * Studio 標準の「プラグイン」タブビュー。左サイドバーに「一覧」と各プラグイン提供ビューを並べ、右ペインに表示する。
 * 「一覧」ではプロジェクトのプラグイン（`liminalia.json` の `plugins`）の追加・新規作成・メタ情報編集・フォルダ表示・順序変更・削除を行う（変更は再起動後に反映）。
 */
export function pluginsView(src: PluginsSource): BuiltinView & { select(id: string): void } {
  let page = storedPage();
  let shown = false;
  let mounted = false;
  /** 現在右ペインに表示中のページ ID（初回表示前は `null` とし、不要な初期フェッチや選択ハイライトを行わない）。 */
  const [shownPage, setShownPage] = createSignal<string | null>(null);
  /** ページ切り替えカウンタ（ガイドや詳細ページを開くたび最新状態を再取得させるために使用）。 */
  const [visit, setVisit] = createSignal(0);
  /** 管理一覧データの再取得関数（`PluginsScreen` マウント時に登録）。 */
  let reloadManage: (() => Promise<void>) | null = null;
  /** ナビゲーション履歴へ現在のページを積むコールバック（マウント時に登録）。 */
  let remember = () => {};

  /** 左サイドバーの項目を選択する（`MANAGE` は管理一覧、その他はガイド・詳細・プラグインビュー ID。ユーザー操作時は遷移前ページを履歴に記録）。 */
  function select(id: string, byUser = true): void {
    const next = id === MANAGE || isOwnPage(id) || src.host.has(id) ? id : MANAGE;
    if (byUser && shown && next !== page) remember();
    page = next;
    try {
      localStorage.setItem(PAGE_KEY, page);
    } catch {
      // `localStorage` 保存失敗時も画面遷移自体は続行する
    }
    if (!shown || !mounted) return;
    setShownPage(page);
    setVisit((n) => n + 1);
    // コンテナ表示を DOM に反映してからプラグインビューをアクティブ化する（可視サイズで `mount` できるようにする）
    flush();
    const own = page === MANAGE || isOwnPage(page);
    src.host.show(own ? null : page);
    // ガイドや詳細ページでも管理一覧側の情報（名称、バージョン、カタログ、進捗）を参照するため再取得する
    if (own) void reloadManage?.();
  }

  const screen: Screen = {
    component: (p) => (
      <PluginsScreen
        screen={p}
        src={src}
        page={() => shownPage()}
        visit={() => visit()}
        pick={(id = MANAGE) => select(id)}
        placed={(o) => {
          remember = () => p.remember();
          reloadManage = o.reload;
          mounted = true;
        }}
        handle={() => ({
          show() {
            shown = true;
            select(page, false);
          },
          hide() {
            shown = false;
            src.host.show(null);
          },
          refresh: () => (page === MANAGE || isOwnPage(page) ? reloadManage?.() : undefined),
          // 現在開いているページ ID と、プラグインビュー内部のナビゲーション状態をまとめて保存する
          navState: () => ({ page, inner: page === MANAGE || isOwnPage(page) ? undefined : src.host.navState(page) }),
          restoreNav: (state) => {
            const s = state as { page?: string; inner?: unknown } | null;
            if (!s?.page) return;
            select(s.page, false);
            if (s.inner !== undefined) src.host.restoreNav(s.page, s.inner);
          },
        })}
        followed={() => shown && page === MANAGE}
      />
    ),
    class: ["plg-view"],
  };
  const view: BuiltinView & { select(id: string): void } = {
    id: "plugins",
    title: P.view,
    screen,
    select,
  };
  return view;
}

/**
 * 「プラグイン」タブの画面コンポーネント（`section.view-surface.plg-view`）。左サイドバーに管理項目と各プラグインのビュータブ（`HostedTab`）を並べ、
 * 右ペインに管理ページまたはプラグインビューのコンテナを表示する（ページ選択状態は外側の `pluginsView` が保持）。
 */
export function PluginsScreen(props: {
  screen: ScreenProps;
  src: PluginsSource;
  /** 現在表示中のページ ID（`MANAGE` は管理一覧、未表示時は `null`）。 */
  page(): string | null;
  /** ページ表示の更新カウンタ。 */
  visit(): number;
  /** 左サイドバーの項目（一覧・ガイド・詳細・プラグインビュー）を選択する（省略時は管理一覧）。 */
  pick(id?: string): void;
  /** コンポーネント初期化完了時に管理データの再取得ハンドルを親へ渡すコールバック。 */
  placed(o: { reload(): Promise<void> }): void;
  /** ビューのライフサイクルハンドル（`show` / `hide` 等）を返す。 */
  handle(): StudioViewInstance;
  /** 外部ファイル変更時に管理一覧を自動再取得すべき状態か（タブ表示中かつ管理系ページを開いている場合）。 */
  followed(): boolean;
}) {
  const src = props.src;
  // 登録済みビューを持つプラグインごとに左サイドバーのナビゲーショングループを構築する
  const groups = src.plugins
    .filter((p) => (p.views ?? []).some((v) => src.host.has(v.id)))
    .map((p) => ({
      name: p.name,
      ids: (p.views ?? []).filter((v) => src.host.has(v.id)).map((v) => v.id),
    }));
  const manage = manageState(src);
  const language = studioLanguage();
  /** 公式カタログのうち、指定パス（`./plugins/<id>`）として導入済みのエントリを検索する。 */
  const catalogEntry = (spec: string): CatalogPluginInfo | undefined => {
    const c = manage.catalog();
    return Array.isArray(c) ? c.find((e) => catalogSpec(e.id) === spec && e.installed !== null) : undefined;
  };
  /** ガイド／詳細ページの見出しに表示する名称・メタ情報・サムネイルを構築する。 */
  const info = (spec: string): GuidePluginInfo => {
    const entry = catalogEntry(spec);
    // 非同期リソース本体は直接購読せず、解決済みのガイド進捗一覧と公式カタログ情報から組み立てる
    const summary = manage.guides().find((g) => g.spec === spec);
    const title = entry ? (language === "en" ? entry.nameEn : entry.name) : summary?.title ? tx(summary.title) : (summary?.name ?? spec);
    const meta = [entry?.scope ? P.scopes[entry.scope] : "", entry?.category ? P.categories[entry.category] : "", summary?.version || entry?.installed || ""].filter(Boolean).join("\u3000");
    return { title, meta, thumbnail: entry ? catalogPreview(entry.id, language).thumbnail : undefined, catalogId: entry && src.officialPlugins !== false ? entry.id : undefined };
  };
  // 「場所を表示」のハイライト案内ツアー状態（初回オンボーディングと同じ `TourOverlay` を使用）
  const [placeSteps, setPlaceSteps] = createSignal<TourStep[] | null>(null);
  const [placeIndex, setPlaceIndex] = createSignal<number | null>(null);
  /** ガイドからビューを開くためのラッパー（「プラグイン」タブ内のビューは左サイドバー選択に切り替え、トップレベルビューはそのまま開く）。 */
  const views = src.guide
    ? {
        ...src.guide,
        hasView: (id: string) => src.host.has(id) || src.guide!.hasView(id),
        viewTitle: (id: string) => (src.host.has(id) ? src.host.title(id) : src.guide!.viewTitle(id)),
        openView: (id: string) => (src.host.has(id) ? props.pick(id) : src.guide!.openView(id)),
      }
    : null;
  const showPlace = (place: GuidePlace) => {
    const steps = views ? placeTour(place, views, (id) => src.host.has(id)) : [];
    if (steps.length === 0) return;
    setPlaceSteps(steps);
    setPlaceIndex(tourIndex(steps, 0));
  };
  const guideHost = (): GuideHost | null =>
    views
      ? {
          ...views,
          api: src.api,
          notify: (text) => src.notify(text),
          restart: () => void restartFromPlugins(src),
          showPlace,
          changed: () => void manage.reloadGuides(),
        }
      : null;
  const install = (c: CatalogPluginInfo) =>
    void manage.control.run(async () => {
      await src.api.installPlugin(c.id);
      src.notify(P.installDone(language === "en" ? c.nameEn : c.name), { label: P.restart, run: () => void restartFromPlugins(src) });
    }).then(() => {
      // セットアップガイドを持つプラグインはインストール完了直後にガイドを開く（最初のステップで再起動を案内し、再起動後も同ページへ復帰する）
      if (manage.guides().some((g) => g.spec === catalogSpec(c.id))) props.pick(GUIDE + catalogSpec(c.id));
    });
  const guideSpec = () => {
    const p = props.page();
    return p?.startsWith(GUIDE) ? p.slice(GUIDE.length) : null;
  };
  const detailId = () => {
    const p = props.page();
    return p?.startsWith(DETAIL) ? p.slice(DETAIL.length) : null;
  };
  const page = (
    <PluginsPage groups={groups} guides={manage.guides()} title={(spec) => info(spec).title} page={props.page()} host={src.host} pick={(id) => props.pick(id)}>
      <Show when={placeSteps()} keyed>
        {(steps) => (
          <TourOverlay
            steps={steps}
            index={placeIndex}
            go={(i) => setPlaceIndex(tourIndex(steps, i))}
            close={() => {
              setPlaceIndex(null);
              setPlaceSteps(null);
            }}
            doneLabel={P.guide.close}
          />
        )}
      </Show>
      <ManagePage data={manage.data()} src={src} control={manage.control} pick={(id) => props.pick(id)} install={install} hidden={props.page() !== null && props.page() !== MANAGE} />
      <Show when={guideHost() && guideSpec() !== null ? `${guideSpec()}#${props.visit()}` : null} keyed>
        {(key: string) => {
          const spec = key.slice(0, key.lastIndexOf("#"));
          return (
            <div class="plg-page proj-view">
              <GuidePage spec={spec} host={guideHost()!} info={() => info(spec)} openDetail={(id) => props.pick(DETAIL + id)} />
            </div>
          );
        }}
      </Show>
      <Show when={detailId() !== null ? `${detailId()}#${props.visit()}` : null} keyed>
        {(key: string) => {
          const id = key.slice(0, key.lastIndexOf("#"));
          const preview = catalogPreview(id, language);
          return (
            <div class="plg-page proj-view">
              <DetailPage
                id={id}
                host={{ api: src.api, notify: (text) => src.notify(text) }}
                entry={() => {
                  const c = manage.catalog();
                  return Array.isArray(c) ? c.find((e) => e.id === id) : undefined;
                }}
                thumbnail={preview.thumbnail}
                caption={preview.caption}
                back={() => props.pick(MANAGE)}
                install={install}
                openGuide={(spec) => props.pick(GUIDE + spec)}
              />
            </div>
          );
        }}
      </Show>
    </PluginsPage>
  );
  props.placed({ reload: manage.reload });
  // 外部エディタや AI タスク等で `liminalia.json` の `plugins` が更新された場合に一覧を再取得する。
  // 競合時は読み取り時のハッシュ検証と `api.updateList` の自動リトライで最新リストに対して変更を適用する
  followChanges(props.screen, props.screen.host, () => props.followed(), () => void manage.reload());
  props.screen.handle(props.handle());
  return page;
}

/** 要素が画面上に表示されているか（`hidden` や `display: none` でないか）判定する。 */
function visible(el: Element | null | undefined): el is HTMLElement {
  return !!el && el instanceof HTMLElement && el.getClientRects().length > 0;
}

/**
 * 「場所を表示」のハイライト案内ステップを構築する。
 * 対象ビューが上部タブバーにあればそのタブを、なければ「その他の画面」ボタンと開いたメニュー項目を順に指し、シナリオ対象ならシナリオエディタ領域を指す。
 */
function placeTour(place: GuidePlace, host: NonNullable<PluginsSource["guide"]>, inTab: (id: string) => boolean): TourStep[] {
  const G = P.guide;
  if (place.kind === "scenario") {
    return [
      {
        title: G.placeScenario,
        body: G.placeScenarioBody,
        before: () => host.openView("desk"),
        target: () => [...document.querySelectorAll(".cm-editor")].find(visible) ?? null,
      },
    ];
  }
  const title = host.viewTitle(place.view);
  // 「プラグイン」タブ左サイドバー内に配置されているプラグインビュー（「データ」の「調べる場所」など）
  if (inTab(place.view)) {
    return [{ title, body: G.placeView(title), target: () => [...document.querySelectorAll(".plg-side .plg-nav")].find((el): el is HTMLElement => visible(el) && el.firstChild?.textContent?.trim() === title) ?? null }];
  }
  const tab = () => [...document.querySelectorAll(".tabs-more .tab")].find((el): el is HTMLElement => visible(el) && el.firstChild?.textContent?.trim() === title) ?? null;
  const view: TourStep = { title, body: G.placeView(title), target: () => [...document.querySelectorAll(".ctx-menu .ctx-item")].find((el): el is HTMLElement => visible(el) && !!el.textContent?.includes(title)) ?? tab() };
  if (tab()) return [{ ...view, target: tab }];
  const button = () => document.querySelector<HTMLButtonElement>(".topbar-screens");
  return [
    { title: G.placeMenu, body: G.placeMenuBody(title), target: button },
    {
      ...view,
      before: () => {
        // 次へボタンの `pointerdown` で既存メニューが閉じた後に改めてメニューを開き直す
        if (!document.querySelector(".ctx-menu")) button()?.click();
      },
    },
  ];
}

/** 「プラグイン」タブのレイアウト枠（左サイドバー＋右メインペイン）。右ペインには管理ページ群（`children`）とプラグインビューコンテナを配置する。 */
export function PluginsPage(props: {
  /** 左サイドバーに表示するプラグイン別のビュー ID グループ一覧。 */
  groups: { name: string; ids: string[] }[];
  /** セットアップガイドを持つ導入済みプラグインの進捗サマリー一覧（左サイドバーに進捗バッジ付きで表示）。 */
  guides?: readonly PluginGuideSummary[];
  /** ガイド項目の表示タイトル解決関数。 */
  title?(spec: string): string;
  /** 現在表示中のページ ID（`MANAGE` は管理一覧、未表示時は `null`）。 */
  page: string | null;
  /** プラグイン提供ビューのホスト（`HostedTab` と `HostedBodies` が参照）。 */
  host: ViewHost;
  pick(id: string): void;
  children: JSX.Element;
}) {
  return (
    <>
      <nav class="plg-side" aria-label={P.view}>
        <button type="button" class={["plg-nav", "plg-manage", { on: props.page === MANAGE || !!props.page?.startsWith(DETAIL) }]} onClick={() => props.pick(MANAGE)}>
          {P.manage}
        </button>
        <For each={props.guides ?? []}>
          {(g) => (
            <div class="plg-group">
              <span class="plg-group-name">{props.title?.(g.spec) ?? g.name}</span>
              <button type="button" class={["plg-nav", "plg-guide-nav", { on: props.page === GUIDE + g.spec }]} aria-current={props.page === GUIDE + g.spec ? "page" : undefined} onClick={() => props.pick(GUIDE + g.spec)}>
                <span class="plg-nav-name">{P.guide.start}</span>
                {g.done >= g.total ? (
                  <span class="plg-nav-done" aria-label={P.guide.complete}>
                    <Icon name="check" />
                  </span>
                ) : (
                  <span class="plg-pill">{P.guide.count(g.done, g.total)}</span>
                )}
              </button>
            </div>
          )}
        </For>
        <For each={props.groups}>
          {(g) => (
            <div class="plg-group">
              <span class="plg-group-name">{g.name}</span>
              {g.ids.map((id) => (
                <HostedTab host={props.host} id={id} class="plg-nav" />
              ))}
            </div>
          )}
        </For>
      </nav>
      <div class="plg-main">
        {props.children}
        <HostedSurfaces host={props.host} />
      </div>
    </>
  );
}

/** 管理ページの描画データスナップショット（再取得ごとに再生成され、フォーム入力状態もリセットされる）。 */
interface ManageData {
  list: PluginList;
  /** 公式プラグインカタログ一覧（取得失敗時はエラーメッセージ文字列、未取得時は `null`）。 */
  catalog(): CatalogPluginInfo[] | string | null;
  /** セットアップガイド付きプラグインの進捗一覧。 */
  guides(): PluginGuideSummary[];
  /** プラグイン構成が変更され再起動待ちの状態か。 */
  changed: boolean;
  /** 現在 `package.json` の名前・説明をインライン編集中のプラグイン指定子。 */
  editing: string | null;
}

interface ManageControl {
  /** 更新処理 `work` を実行して一覧を再取得する。`alters: true` の場合は再起動案内バナーを表示状態にする。 */
  run(work: () => Promise<unknown>, alters?: boolean): Promise<void>;
  /** 名前・説明の編集対象プラグインを設定する（`redraw: true` なら即時反映、それ以外は次回再取得完了時に反映）。 */
  edit(spec: string | null, redraw?: boolean): void;
}

/**
 * プラグイン管理一覧の状態モデル。プラグイン一覧は初回 `reload` 呼び出しまで遅延取得する非同期 Memo で管理し、
 * 再起動待ちフラグと編集中対象は Signal で管理する。取得失敗時はトースト通知して直前の表示を維持する。
 */
function manageState(src: PluginsSource): {
  data: () => ManageData | null;
  reload(): Promise<void>;
  control: ManageControl;
  catalog(): CatalogPluginInfo[] | string | null;
  guides(): PluginGuideSummary[];
  reloadGuides(): Promise<void>;
} {
  const [changed, setChanged] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);
  /** 一覧取得が要求されたか（管理ページを開くまで初期フェッチを行わない）。 */
  const [asked, setAsked] = createSignal(false);
  const [catalog, setCatalog] = createSignal<CatalogPluginInfo[] | string | null>(null);
  /** セットアップガイド付きプラグインの進捗サマリー一覧。 */
  const [guides, setGuides] = createSignal<PluginGuideSummary[]>([]);
  let catalogRequest = 0;
  let guidesRequest = 0;

  async function reloadGuides(): Promise<void> {
    const request = ++guidesRequest;
    // 取得失敗時は前回の進捗表示を維持する（ガイドページ自体を開いた際はそちらでエラー理由を表示する）
    const result = await src.api.pluginGuides().catch(() => null);
    if (result && request === guidesRequest) setGuides(result);
  }

  async function loadCatalog(): Promise<void> {
    const request = ++catalogRequest;
    const result = await src.api.catalogPlugins().catch((e: unknown) => errorText(e));
    if (request === catalogRequest) setCatalog(result);
  }
  /** 次回の一覧再取得完了時に編集モードへ切り替えるプラグイン指定子（変更なしの場合は `undefined`）。 */
  let editingAfterLoad: string | null | undefined;
  const fail = (e: unknown) => src.notify(P.failed(errorText(e)));

  const loaded = createMemo(async (prev?: PluginList | null): Promise<PluginList | null> => {
    if (!asked()) return prev ?? null;
    try {
      return await src.api.plugins();
    } catch (e) {
      // 取得失敗時はエラーを通知して直前のデータを維持する
      fail(e);
      return prev ?? null;
    }
  });
  // 再取得ごとに新しいオブジェクトを生成し、`<Show keyed>` でフォーム状態を初期化する
  const data = createMemo((): ManageData | null => {
    const l = loaded();
    return l ? { list: l, catalog, guides, changed: changed(), editing: editing() } : null;
  });

  async function reload(): Promise<void> {
    if (src.officialPlugins !== false) void loadCatalog();
    void reloadGuides();
    if (editingAfterLoad !== undefined) {
      setEditing(editingAfterLoad);
      editingAfterLoad = undefined;
    }
    if (!untrack(asked)) {
      setAsked(true);
      // 同一ティック内で `resolve` すると更新前の値を拾うため、`flush()` で反映してから解決を待つ
      flush();
      await resolve(loaded);
      return;
    }
    await refresh(loaded);
  }

  const control: ManageControl = {
    run: async (work, alters = true) => {
      try {
        await work();
        if (alters) setChanged(true);
        await reload();
      } catch (e) {
        fail(e);
      }
    },
    edit: (spec, redraw = true) => {
      if (redraw) setEditing(spec);
      else editingAfterLoad = spec;
    },
  };
  return { data, reload, control, catalog, guides, reloadGuides };
}

/** プラグイン管理一覧ページ（データ再取得ごとに `<Show keyed>` で全体を再構築し、入力途中の欄もリセットする）。 */
export function ManagePage(props: { data: ManageData | null; src: PluginsSource; control: ManageControl; pick?(id: string): void; install?(c: CatalogPluginInfo): void; hidden?: boolean }) {
  return (
    <div class="plg-page proj-view" hidden={props.hidden ?? false}>
      <div class="proj-bar">
        <h2 class="page-title">{P.view}</h2>
      </div>
      <div class="proj-scroll">
        <div class="proj-body">
          {/* ページ初回表示時にフェッチを開始し、再取得中も直前の一覧表示を維持する */}
          <Loading>
            <Show when={props.data} keyed>
              {(d) => manageBody(d, props.src, props.control, props.pick, props.install)}
            </Show>
          </Loading>
        </div>
      </div>
    </div>
  );
}

/** 管理一覧ページの本体（導入済みプラグイン、公式カタログ、新規作成、既存追加の各セクションを構築）。 */
function manageBody(d: ManageData, src: PluginsSource, control: ManageControl, pick?: (id: string) => void, installOf?: (c: CatalogPluginInfo) => void): JSX.Element {
  const { list } = d;
  const plugins = list.plugins;
  const specs = plugins.map((p) => p.spec);
  const language = studioLanguage();
  const en = language === "en";
  const installedCatalog = createMemo(() => {
    const catalog = d.catalog();
    const bySpec = new Map<string, CatalogPluginInfo>();
    if (Array.isArray(catalog)) {
      for (const entry of catalog) {
        if (entry.added && entry.installed !== null) bySpec.set(`./plugins/${entry.id}`, entry);
      }
    }
    return bySpec;
  });
  const run = control.run;
  /** `plugins` 配列に `change` を適用して保存する（外部変更との競合時は最新リストに対して同じ変更を再適用する）。 */
  const set = (change: (list: string[]) => string[]) => run(() => src.api.updateList((next, hash) => src.api.setPlugins(next, hash), specs, list.hash, change));
  /** 指定プラグイン `spec` の並び順を 1 つ前（`-1`）または後ろ（`+1`）へ移動する配列変換関数を返す。 */
  const move = (spec: string, by: -1 | 1) => (l: string[]) => {
    const i = l.indexOf(spec);
    const j = i + by;
    if (i < 0 || j < 0 || j >= l.length) return l;
    [l[i], l[j]] = [l[j]!, l[i]!];
    return l;
  };

  const item = (p: PluginInfo, i: number) => {
    const catalogEntry = () => installedCatalog().get(p.spec);
    const name = () => {
      const entry = catalogEntry();
      return entry ? (en ? entry.nameEn : entry.name) : p.name;
    };
    const thumbnail = () => {
      const id = catalogEntry()?.id;
      return id ? catalogPreview(id, language).thumbnail : undefined;
    };
    const editing = d.editing === p.spec;
    const guide = () => d.guides().find((g) => g.spec === p.spec);
    const tools = (
      <div class="proj-item-tools">
        <Show when={pick && guide()}>
          {(g) => (
            <button type="button" class={["small", { ghost: g().done >= g().total }]} onClick={() => pick!(GUIDE + p.spec)}>
              {P.guide.start}
              {g().done >= g().total ? null : <span class="plg-btn-count">{P.guide.count(g().done, g().total)}</span>}
            </button>
          )}
        </Show>
        {p.local ? (
          <button type="button" class="ghost" onClick={() => control.edit(p.spec)}>
            {P.edit}
          </button>
        ) : null}
        {p.local ? (
          <button type="button" class="ghost" onClick={() => void run(() => src.api.revealPlugin(p.spec), false)}>
            {P.reveal}
          </button>
        ) : null}
        <button type="button" class="ghost" title={P.moveUp} aria-label={P.moveUp} disabled={i === 0} onClick={() => void set(move(p.spec, -1))}>
          ↑
        </button>
        <button type="button" class="ghost" title={P.moveDown} aria-label={P.moveDown} disabled={i === specs.length - 1} onClick={() => void set(move(p.spec, 1))}>
          ↓
        </button>
        <button
          type="button"
          class="ghost danger"
          title={P.remove}
          aria-label={P.remove}
          onClick={async () => {
            if (await askConfirm(P.removeConfirm(name()))) void set((l) => l.filter((x) => x !== p.spec));
          }}
        >
          <Icon name="close" />
        </button>
      </div>
    );
    const fields =
      editing ? (
        editForm(p)
      ) : (
        <div class="proj-item-fields">
          <div class="proj-plugin-head">
            <b>{name()}</b>
            {p.version ? <span class="proj-soft">{p.version}</span> : null}
            {name() !== p.name ? <span class="proj-soft mono">{p.name}</span> : null}
            <span class="proj-soft mono">{p.spec}</span>
          </div>
          {p.error ? <p class="proj-error">{S.pluginTrouble.reason(p.error)}</p> : p.description ? <p class="proj-soft">{p.description}</p> : null}
          <div class="proj-chips">
            {p.entries.map((e) => (
              <span class="proj-chip">{P.entries[e] ?? e}</span>
            ))}
            {p.commands.map((c) => (
              <span class="proj-chip mono">{`@${c}`}</span>
            ))}
            {!p.loaded && !p.error ? <span class="proj-chip is-warn">{P.notLoaded}</span> : null}
            <For each={guide()?.missing ?? []}>{(label) => <span class="proj-chip is-warn">{P.guide.missingThing(tx(label))}</span>}</For>
          </div>
        </div>
      );
    return (
      <div class={["proj-item", "plg-installed-item", { "has-plugin-thumb": !editing && !!thumbnail() }]}>
        <Show when={!editing && thumbnail()} keyed>
          {(url) => <img class="plg-thumbnail" src={url} alt="" loading="lazy" decoding="async" />}
        </Show>
        {fields}
        {editing ? null : tools}
      </div>
    );
  };

  /** 公式プラグインカタログ 1 件分のカード要素（導入・再導入・更新・ガイド起動ボタンを含む）。 */
  const official = (c: CatalogPluginInfo) => {
    const name = en ? c.nameEn : c.name;
    const description = en ? c.descriptionEn : c.description;
    const { thumbnail, caption } = catalogPreview(c.id, language);
    const install = () =>
      installOf
        ? installOf(c)
        : void run(async () => {
            await src.api.installPlugin(c.id);
            src.notify(P.installDone(name));
          });
    const current = c.installed !== null;
    const guide = () => (c.added && !c.update ? d.guides().find((g) => g.spec === catalogSpec(c.id)) : undefined);
    const reinstall = (
      <button type="button" class="ghost" onClick={async () => (await askConfirm(P.reinstallConfirm(name))) && install()}>
        {P.reinstall}
      </button>
    );
    const button = c.error ? null : !current || !c.added ? (
      <button type="button" class="primary" onClick={install}>
        {current ? P.reinstall : P.install}
      </button>
    ) : c.update ? (
      <button type="button" class="primary" onClick={install}>
        {P.updateTo(c.version)}
      </button>
    ) : pick ? (
      // セットアップガイドを持つ導入済みプラグインには「はじめに」ボタンを表示する
      <Show when={guide()} fallback={reinstall}>
        <button type="button" onClick={() => pick(GUIDE + catalogSpec(c.id))}>
          {P.guide.start}
        </button>
      </Show>
    ) : (
      reinstall
    );
    return (
      <article class="plg-catalog-card">
        <header class="plg-card-header">
          <h4>{name}</h4>
          <div class="plg-card-meta">
            {c.scope ? <span>{P.scopes[c.scope] ?? c.scope}</span> : null}
            {c.category ? <span>{P.categories[c.category] ?? c.category}</span> : null}
          </div>
        </header>
        {thumbnail ? <img class="plg-thumbnail" src={thumbnail} alt="" loading="lazy" decoding="async" /> : null}
        {caption ? <p class="plg-card-caption">{caption}</p> : description ? <p class="plg-card-description">{description}</p> : null}
        {current ? (
          <div class="proj-chips">
            {c.added && !c.update ? <span class="proj-chip">{P.installed}</span> : <span class="proj-chip">{P.installedVersion(c.installed!)}</span>}
            {!c.added ? <span class="proj-chip is-warn">{P.notAdded}</span> : null}
          </div>
        ) : null}
        {c.error ? <p class="proj-error">{c.error}</p> : null}
        <div class="plg-card-footer">
          {pick ? (
            <button type="button" class="ghost plg-card-detail-btn" onClick={() => pick(DETAIL + c.id)}>
              {P.details}
            </button>
          ) : (
            <details class="plg-card-details">
              <summary>{P.details}</summary>
              {caption && description ? <p>{description}</p> : null}
              <div class="proj-chips">
                <span class="proj-chip mono">{c.id}</span>
                {c.version ? <span class="proj-chip mono">{c.version}</span> : null}
                {c.entries.map((e) => (
                  <span class="proj-chip">{P.entries[e] ?? e}</span>
                ))}
                {c.commands?.map((cmd) => (
                  <span class="proj-chip mono">{cmd}</span>
                ))}
              </div>
            </details>
          )}
          {button}
        </div>
      </article>
    );
  };

  /** ローカルプラグインの名前・説明（`package.json`）を編集するインラインフォーム。 */
  const editForm = (p: PluginInfo) => {
    let name!: HTMLInputElement;
    let description!: HTMLInputElement;
    const save = () =>
      void run(async () => {
        await src.api.updatePlugin(p.spec, { name: name.value, description: description.value });
        control.edit(null, false);
      }, name.value.trim() !== p.name);
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.isComposing) save();
      if (e.key === "Escape") control.edit(null);
    };
    return (
      <div class="proj-item-fields plg-edit">
        <label class="plg-field">
          <span class="proj-soft">{P.editName}</span>
          <input
            type="text"
            class="mono"
            value={p.name}
            aria-label={P.editName}
            ref={(el) => {
              name = el;
              // DOM 配置完了後にフォーカスを当てる
              queueMicrotask(() => el.focus());
            }}
            onKeyDown={keydown}
          />
        </label>
        <label class="plg-field">
          <span class="proj-soft">{P.editDescription}</span>
          <input type="text" value={p.description} aria-label={P.editDescription} placeholder={P.editDescription} ref={(el) => (description = el)} onKeyDown={keydown} />
        </label>
        <div class="plg-edit-tools">
          <button type="button" class="primary" onClick={save}>
            {P.save}
          </button>
          <button type="button" class="ghost" onClick={() => control.edit(null)}>
            {P.cancel}
          </button>
        </div>
      </div>
    );
  };

  // 既存のローカルパスまたは npm パッケージ名を指定して追加する欄
  let spec!: HTMLInputElement;
  const addExisting = () => {
    const v = spec.value.trim();
    if (v) void set((l) => (l.includes(v) ? l : [...l, v]));
  };
  // デスクトップ版 Studio では OS のフォルダ選択ダイアログから直接プラグインディレクトリを選んで追加できる
  const desktop = (window as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL];
  // テンプレートから `plugins/<名前>` に新規プラグインを作成する欄
  let newName!: HTMLInputElement;
  const [newTemplate, setNewTemplate] = createSignal<PluginTemplate>("basic");
  const templates: PluginTemplate[] = ["basic", "minigame"];
  const boxes = new Map<PluginPart, HTMLInputElement>();
  const create = () => {
    const v = newName.value.trim();
    if (!v) return;
    const tpl = newTemplate();
    void run(async () => {
      const created = await src.api.createPlugin(
        v,
        PARTS.filter((part) => (tpl === "minigame" && part === "web") || boxes.get(part)?.checked),
        tpl,
      );
      src.notify(P.created(created));
    });
  };

  return (
    <>
      {d.changed ? (
        <div class="proj-banner">
          <span>{P.changed}</span>
          <button type="button" class="primary" onClick={() => void restartFromPlugins(src)}>
            {P.restart}
          </button>
        </div>
      ) : null}
      <section class="proj-section plg-installed">
        <div class="proj-section-head">
          <h3>{P.projectPlugins}</h3>
        </div>
        {plugins.length === 0 ? <p class="proj-empty">{P.none}</p> : <div class="proj-items">{plugins.map(item)}</div>}
      </section>
      {src.officialPlugins === false ? null : (
        <OfficialCatalogSection catalog={d.catalog} renderItem={official} />
      )}
      <section class="proj-section">
        <div class="proj-section-head">
          <h3>{P.create}</h3>
        </div>
        <div class="proj-add">
          <input
            type="text"
            class="proj-spec mono"
            placeholder={P.createName}
            aria-label={P.createName}
            ref={(el) => (newName = el)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.isComposing) create();
            }}
          />
          <select
            aria-label={P.createTemplate}
            value={newTemplate()}
            onChange={(e) => {
              const next = e.currentTarget.value as PluginTemplate;
              setNewTemplate(next);
              if (next === "minigame") {
                const webBox = boxes.get("web");
                if (webBox) webBox.checked = true;
              }
            }}
          >
            {templates.map((tpl) => (
              <option value={tpl}>{P.templates[tpl]!}</option>
            ))}
          </select>
          <button type="button" onClick={create}>
            {P.createButton}
          </button>
        </div>
        <div class="plg-parts">
          {PARTS.map((part) => (
            <label class="plg-part">
              <input
                type="checkbox"
                checked={true}
                disabled={part === "commands" || (part === "web" && newTemplate() === "minigame")}
                ref={(el) => boxes.set(part, el)}
              />
              {P.parts[part]!}
            </label>
          ))}
        </div>
      </section>
      <section class="proj-section">
        <div class="proj-section-head">
          <h3>{P.addExisting}</h3>
        </div>
        <div class="proj-add">
          <span class="path-input">
            <input
              type="text"
              class="proj-spec mono"
              placeholder={P.spec}
              aria-label={P.spec}
              ref={(el) => (spec = el)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.isComposing) addExisting();
              }}
            />
          </span>
          {desktop ? (
            <button
              type="button"
              class="ghost"
              onClick={async () => {
                const folder = await desktop.pickPluginFolder().catch((e: unknown) => (src.notify(e instanceof Error ? e.message : String(e)), null));
                if (!folder) return;
                spec.value = folder;
                addExisting();
              }}
            >
              {P.pickFolder}
            </button>
          ) : null}
          <button type="button" onClick={addExisting}>
            {P.add}
          </button>
        </div>
      </section>
    </>
  );
}

/** 公式プラグインの一覧と検索・絞り込み欄。検索語・分類・適用範囲で即座に絞り込む。 */
function OfficialCatalogSection(props: { catalog: () => CatalogPluginInfo[] | string | null; renderItem: (item: CatalogPluginInfo) => JSX.Element }) {
  const [query, setQuery] = createSignal("");
  const [category, setCategory] = createSignal<PluginCategory | "all">("all");
  const [scope, setScope] = createSignal<PluginScope | "all">("all");

  const items = createMemo(() => {
    const c = props.catalog();
    return Array.isArray(c) ? c : null;
  });

  const availableCategories = createMemo(() => {
    const list = items();
    if (!list) return [];
    const present = new Set(list.map((i) => i.category).filter((x): x is PluginCategory => !!x));
    return PLUGIN_CATEGORIES.filter((cat) => present.has(cat));
  });

  const hasScopes = createMemo(() => {
    const list = items();
    if (!list) return false;
    return list.some((i) => i.scope === "project") && list.some((i) => i.scope === "tool");
  });

  const filtered = createMemo(() => {
    const list = items();
    if (!list) return [];
    return filterCatalogPlugins(list, { query: query(), category: category(), scope: scope() });
  });

  const hasActiveFilter = () => query().trim() !== "" || category() !== "all" || scope() !== "all";
  const resetFilters = () => {
    setQuery("");
    setCategory("all");
    setScope("all");
  };

  return (
    <section class="proj-section">
      <div class="proj-section-head">
        <h3>{P.official}</h3>
        <Show when={items() && items()!.length > 0}>
          <span class="plg-search-count">{P.searchCount(filtered().length, items()!.length)}</span>
        </Show>
      </div>
      <Show when={items() && items()!.length > 0}>
        <div class="plg-search-bar">
          <div class="plg-search-row">
            <span class="plg-search-input-wrap">
              <input
                type="search"
                class="plg-search-input"
                placeholder={P.searchPlaceholder}
                aria-label={P.searchPlaceholder}
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
              <Show when={query().length > 0}>
                <button type="button" class="plg-search-clear" title={P.searchClear} aria-label={P.searchClear} onClick={() => setQuery("")}>
                  <Icon name="close" />
                </button>
              </Show>
            </span>
            <Show when={hasScopes()}>
              <div class="segmented" role="group" aria-label={P.scopes.all}>
                {(["all", "project", "tool"] as const).map((s) => (
                  <button type="button" class="seg" aria-pressed={scope() === s ? "true" : "false"} onClick={() => setScope(s)}>
                    {P.scopes[s]!}
                  </button>
                ))}
              </div>
            </Show>
          </div>
          <Show when={availableCategories().length > 0}>
            <div class="plg-filter-chips" role="group" aria-label={P.categories.all}>
              <button type="button" class={["plg-filter-chip", { on: category() === "all" }]} aria-pressed={category() === "all" ? "true" : "false"} onClick={() => setCategory("all")}>
                {P.categories.all}
              </button>
              <For each={availableCategories()}>
                {(cat) => (
                  <button type="button" class={["plg-filter-chip", { on: category() === cat }]} aria-pressed={category() === cat ? "true" : "false"} onClick={() => setCategory(cat)}>
                    {P.categories[cat] ?? cat}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
      {(() => {
        const catalog = props.catalog();
        if (catalog === null) return <p class="proj-empty">{P.officialLoading}</p>;
        if (typeof catalog === "string") return <p class="proj-error">{catalog}</p>;
        if (catalog.length === 0) return <p class="proj-empty">{P.officialNone}</p>;
        const list = filtered();
        if (list.length === 0) {
          return (
            <div class="plg-empty-search">
              <p class="proj-empty">{P.searchEmpty}</p>
              <Show when={hasActiveFilter()}>
                <button type="button" class="ghost" onClick={resetFilters}>
                  {P.searchReset}
                </button>
              </Show>
            </div>
          );
        }
        return <div class="plg-catalog-grid">{list.map((c) => props.renderItem(c))}</div>;
      })()}
    </section>
  );
}
