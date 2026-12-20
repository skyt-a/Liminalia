import { createMemo, createSignal, flush, onSettled, Show, useContext } from "solid-js";
import { S } from "../strings.ts";
import { desktopApi } from "./desktop.ts";
import { errorText } from "../errors.ts";
import { openMenu } from "../menu.tsx";
import { Icon } from "../ui/icon.tsx";
import { AppContext, ShellContext } from "./context.ts";
import { HostedTab } from "../views.tsx";
import { checkBadge, countedProblems } from "../model/problems.ts";
import type { Theme } from "./state.ts";

export function nextTheme(theme: Theme): Theme {
  return theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";
}

/** タブのツールチップ文字列（ショートカットキーがあれば併記する）。 */
function withKey(label: string, key: string | null): string {
  return key ? S.top.withKey(label, key) : label;
}

/**
 * 上部バー: プロジェクト切替ボタン、戻る・進む、主要タブ（シナリオ・フローチャート・チェック、および AI 有効時は「AI」）、
 * サブ画面タブ群、ズーム・検索・書き出し・テストプレイ・テーマ切替・「…」メニューを配置する（エディタとエージェントのモード切替は設けない: `docs/design/ai-mode.md`）。
 * 「AI」タブには承認待ち件数と未確認の完了依頼数のバッジを表示する。
 * バー幅に収まるよう、溢れたサブ画面タブは末尾から「その他の画面」メニューへ折りたたむ（`fit`。幅が広がれば戻す）。
 * ウィンドウ幅・バッジ数・ズーム・プロジェクト名・フォント読み込み完了などで要素サイズが変わるたびに再計測する。
 */
export function Topbar() {
  const shell = useContext(ShellContext);
  const { store, tools } = useContext(AppContext);
  const s = () => shell.state();
  const parts = shell.parts!;
  const act = shell.act;
  const host = tools.env.mobile;
  const switchProject = host?.switchProject?.bind(host) ?? desktopApi()?.showProjectPicker;
  const projectSettings = () => act.setSurface("project");
  const projectMenu = (anchor: HTMLButtonElement) => {
    if (!switchProject) return projectSettings();
    const box = anchor.getBoundingClientRect();
    openMenu(box.left, box.bottom + 4, [
      { label: S.top.switchProject, icon: "folder", run: () => void switchProject().catch((error: unknown) => tools.notify(errorText(error))) },
      { label: S.projectView, icon: "sliders", run: projectSettings },
    ]);
  };
  const on = (id: string) => s().surface === id;
  // AI 機能が有効か。AI 画面の有無は起動時の組み立てで決まるため実行中は不変（設定変更時は画面をリロードする）
  const ai = !!tools.screens.ai;
  /** 「AI」タブ（会話を広く表示するレイアウト）が選択中か。シナリオ画面のペイン配分切り替えであるため、「シナリオ」タブと排他的に選択される。 */
  const wide = () => s().surface === "desk" && s().aiWide;
  /**
   * チェックタブのバッジ件数。チェック画面の「問題」と同じ集計（エラーと警告のみ。全ルートテスト等の検出分も合算し、同一ファイル・行・code は重複除外。
   * スタイル提案は除外。`model/problems.ts`）。エラーがあれば赤、警告のみなら黄色で表示する。
   */
  const badge = createMemo(() => {
    const b = checkBadge(countedProblems({ check: store.check.result()?.diagnostics ?? [], runtime: [...(store.coverage.result()?.diagnostics ?? []), ...(store.overflow.found() ?? [])], testPlay: store.testPlay.list() }));
    return { text: String(b?.count ?? 0), hidden: b === null, warning: b?.level === "warning" };
  });
  /** プロジェクトボタンの `min-width`（`""` なら縮小許可、未計測時は `null`）。`fit` が更新する。 */
  const [projMinWidth, setProjMinWidth] = createSignal<string | null>(null, { ownedWrite: true });
  let bar!: HTMLElement;
  let proj!: HTMLButtonElement;
  let main!: HTMLElement;
  let more!: HTMLElement;
  /** バー幅に収まるよう末尾のタブから順に折りたたむ（隠すたびに同期描画して幅を再計測する。リサイズ観測後に呼ばれ、effect 内からは呼ばない）。 */
  const fit = () => {
    if (!bar.isConnected) return;
    // プロジェクト名は最大7文字分まで縮小を防ぐ（それより短い名前は実幅）。計測前に一旦解除して描画する
    const title = proj.querySelector<HTMLElement>(".proj-title");
    setProjMinWidth("");
    flush();
    if (title) {
      const em = parseFloat(getComputedStyle(title).fontSize) || 14;
      const rest = proj.getBoundingClientRect().width - title.getBoundingClientRect().width;
      setProjMinWidth(`${Math.ceil(rest + Math.min(title.scrollWidth, 7 * em))}px`);
      // 直後にバー全体の溢れを計測するため、プロジェクト名の幅更新を先に同期描画する
      flush();
    }
    // いったん全タブを表示してから、溢れている間は末尾から1つずつメニューへ移す（その都度同期描画して再計測）
    let shown = parts.moreIds.length;
    act.showTabs(shown);
    while (shown > 0 && bar.scrollWidth > bar.clientWidth + 1) act.showTabs(--shown);
    // 全サブタブを折りたたんでなお溢れる場合は、プロジェクト名を表紙サムネイルのみまで縮小可能にする
    if (bar.scrollWidth > bar.clientWidth + 1) setProjMinWidth("");
  };
  onSettled(() => {
    let frame: number | undefined;
    let disposed = false;
    const scheduleFit = () => {
      if (disposed || frame !== undefined) return;
      // fit 自身が監視対象の要素幅を変更するため、ResizeObserver コールバックの外（次フレーム）で1回だけ再計測する
      frame = requestAnimationFrame(() => {
        frame = undefined;
        fit();
      });
    };
    const ro = new ResizeObserver(scheduleFit);
    for (const el of [bar, proj, main, more]) ro.observe(el);
    void document.fonts?.ready.then(scheduleFit);
    return () => {
      disposed = true;
      ro.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  });
  // 現在の画面がメニュー項目（常時メニュー配置の画面、または幅不足で折りたたまれたタブ）なら「その他の画面」ボタンを選択状態にする
  const screensOn = () => parts.menuOnly.has(s().surface) || s().moreIds.some((id, i) => id === s().surface && i >= s().moreShown);
  /** 折りたたまれたタブに付いているバッジ合計値（AI の承認待ち件数など）。隠れている間は「その他の画面」ボタンに合算表示する。 */
  const movedBadge = () => {
    const n = s().moreIds.reduce((sum, id, i) => sum + (i >= s().moreShown ? Number(s().tabBadges[id] ?? 0) || 0 : 0), 0);
    return n > 0 ? String(n) : "";
  };
  return (
    <header
      class="topbar"
      ref={(el) => {
        bar = el;
        shell.refs.topbar = el;
      }}
    >
      <button
        type="button"
        class={["proj", { on: on("project") }]}
        aria-current={on("project") ? "page" : undefined}
        aria-haspopup={switchProject ? "menu" : undefined}
        title={switchProject ? S.top.projectMenu : withKey(S.top.projectTitle, parts.keyOf("project"))}
        style={projMinWidth() === null ? undefined : { "min-width": projMinWidth() || undefined }}
        ref={(el) => (proj = el)}
        onClick={(e) => projectMenu(e.currentTarget)}
      >
        <span class={["proj-cover", { "is-icon": s().cover.icon }]} style={s().cover.image ? { "background-image": s().cover.image } : undefined} />
        <span class="proj-title">{s().title}</span>
        <span class="proj-gear">
          <Icon name={switchProject ? "chevron" : "sliders"} />
        </span>
      </button>
      <span class="topbar-nav">
        <button type="button" class="ghost icon-btn" title={S.top.back} aria-label={S.top.back} disabled={!s().canBack} onClick={() => act.navigate(-1)}>
          <Icon name="back" />
        </button>
        <button type="button" class="ghost icon-btn" title={S.top.forward} aria-label={S.top.forward} disabled={!s().canForward} onClick={() => act.navigate(1)}>
          <Icon name="forward" />
        </button>
      </span>
      <nav class="tabs-main" aria-label={S.top.screens} ref={(el) => (main = el)} hidden>
        <button type="button" class={["tab", { on: on("desk") && !wide() }]} aria-current={on("desk") && !wide() ? "page" : undefined} title={withKey(S.surfaces.desk, parts.keyOf("desk"))} onClick={() => act.setAiWide(false)}>
          {S.surfaces.desk}
        </button>
        <HostedTab host={parts.views} id="map" />
        <button type="button" class={["tab", { on: on("check") }]} aria-current={on("check") ? "page" : undefined} title={withKey(S.surfaces.check, parts.keyOf("check"))} onClick={() => act.setSurface("check")}>
          {S.surfaces.check}
          <span class={["badge", { "is-warning": badge().warning }]} hidden={badge().hidden}>
            {badge().text}
          </span>
          {/* AI テストプレイ実行中はバッジ横に実行中ドットを表示する */}
          <Show when={tools.screens.playtests?.store.running()}>
            <i class="agents-dot is-ready" role="img" title={S.agents.playtest.tabRunning} aria-label={S.agents.playtest.tabRunning} />
          </Show>
        </button>
        {/* 「AI」タブ（会話を広く表示するレイアウト）。AI 有効時のみ表示し、承認待ちと未確認の完了依頼数をバッジ表示する */}
        <Show when={ai}>
          <button type="button" class={["tab tab-ai", { on: wide() }]} aria-current={wide() ? "page" : undefined} title={S.aiCol.tabTitle} onClick={() => act.setAiWide(true)}>
            {S.top.aiTab}
            <span class="badge is-accent" hidden={wide() || !(s().tabBadges.agents ?? "")}>
              {s().tabBadges.agents ?? ""}
            </span>
          </button>
        </Show>
      </nav>
      <nav class="tabs-more" aria-label={S.top.otherScreens} ref={(el) => (more = el)} hidden>
        {parts.moreIds.map((id) => (
          <HostedTab host={parts.views} id={id} />
        ))}
        <button
          type="button"
          class={["ghost topbar-screens", { on: screensOn() }]}
          aria-current={screensOn() ? "page" : undefined}
          title={S.top.screensMenuTitle}
          aria-haspopup="menu"
          onClick={(e) => act.screensMenu(e.currentTarget)}
        >
          <span>{S.top.screensMenu}</span>
          <span class="badge" hidden={s().reviews.hidden} title={s().reviews.title ?? undefined}>
            {s().reviews.text}
          </span>
          <span class="badge is-accent" hidden={!movedBadge()}>
            {movedBadge()}
          </span>
          <Icon name="chevron" />
        </button>
      </nav>
      <span class="topbar-context">
        <span class="topbar-surface-name">
          {wide()
            ? S.top.aiTab
            : s().surface === "desk"
              ? S.surfaces.desk
              : s().surface === "check"
                ? S.surfaces.check
                : s().surface === "project"
                  ? S.projectView
                  : parts.views.has(s().surface)
                    ? parts.views.title(s().surface)
                    : ""}
        </span>
      </span>
      <span class="spacer" />
      <button type="button" class="ghost" title={S.zoomTitle} hidden={Math.abs(s().zoom - 1) < 0.001} onClick={() => act.setZoom(1)}>
        {S.zoom(Math.round(s().zoom * 100))}
      </button>
      <button type="button" class="topbar-search" title={S.top.searchTitle} onClick={() => act.openQuick()}>
        {S.top.search}
      </button>
      <button type="button" class="ghost topbar-export" title={tools.env.mobile?.exportWeb ? S.top.exportWebTitle : S.top.exportTitle} onClick={() => act.exportGame()}>
        {S.top.export}
      </button>
      <Show when={parts.desktop}>
        <button type="button" class="ghost icon-btn topbar-video" title={S.top.videoTitle} aria-label={S.top.videoTitle} onClick={() => act.recordVideo()}>
          <Icon name="video" />
        </button>
      </Show>
      <button type="button" class="topbar-play" title={S.top.playTitle} onClick={() => act.testPlay()}>
        <Icon name="play" />
        <span class="topbar-play-text">{S.top.play}</span>
      </button>
      <ThemeButton />
      {parts.sync}
      <button type="button" class="ghost icon-btn topbar-more" title={S.top.more} aria-label={S.top.more} onClick={(e) => act.topMenu(e.currentTarget)}>
        <Icon name="more" />
      </button>
    </header>
  );
}

/** テーマ切替ボタン（現在の配色アイコンと次の切り替え先ラベルを表示）。 */
function ThemeButton() {
  const shell = useContext(ShellContext);
  const theme = () => shell.state().theme;
  const title = () => S.themeTitle(S.theme[theme()], S.theme[nextTheme(theme())]);
  return (
    <button type="button" class="ghost icon-btn topbar-theme" title={title()} aria-label={title()} onClick={() => shell.act.cycleTheme()}>
      <Icon name={theme() === "auto" ? "themeAuto" : theme() === "light" ? "sun" : "moon"} />
    </button>
  );
}
