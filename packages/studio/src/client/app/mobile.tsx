import { createMemo, useContext } from "solid-js";
import { redo, undo } from "@codemirror/commands";
import type { IconName } from "../icons.tsx";
import { MobileHead, MobileKeys, MobileMoreSheet, MobileNav, MobileShell, type MobileHost, type MobilePane, type MobileTabBadge } from "../mobile.tsx";
import { checkBadge, countedProblems } from "../model/problems.ts";
import { S } from "../strings.ts";
import { AppContext, ShellContext, type Shell, type StudioApp } from "./context.ts";
import { MOBILE_HIDDEN_VIEWS, cycleTheme, openQuick } from "./quick.ts";
import { exportGame, testPlay } from "./run.ts";

const VIEW_ICONS: Readonly<Record<string, IconName>> = {
  cast: "users",
  assets: "image",
  map: "flow",
  variables: "code",
  game: "sliders",
  screens: "parts",
  project: "folder",
  plugins: "plug",
  timeline: "play",
  reviews: "comment",
  voices: "note",
  "phone-agents": "spark",
  trash: "file",
};

function viewIcon(id: string): IconName {
  return VIEW_ICONS[id] ?? "file";
}

function themeIcon(theme: "auto" | "light" | "dark"): IconName {
  return theme === "auto" ? "themeAuto" : theme === "light" ? "sun" : "moon";
}

/**
 * モバイルタッチ版 UI を初期化する（タッチレイアウト時のみ assemble.ts の末尾で一度だけ実行）。
 * シェル状態の更新はルート Owner の外で行い、Owner 配下では MobileShell のみを生成する。描画前に set コールバックで tools.mobile へ登録する。
 */
export function buildMobile(app: StudioApp, shell: Shell, root: HTMLElement, host: MobileHost, set: (mobile: MobileShell) => void): void {
  const { store, tools } = app;
  const editor = () => tools.script.editor!;
  const surface = () => store.shell.peek().surface;
  // MobileShell がペイン切り替え直後にサイズ計測と inert 制御を行えるよう、シェル状態の変更を即座に同期描画する
  const ui = (fn: Parameters<typeof store.shell.write>[0]) => {
    if (store.shell.write(fn)) tools.paint();
  };
  ui((s) => {
    if (!s.closed.includes("parts")) s.closed = [...s.closed, "parts"];
  });
  editor().view.requestMeasure();
  const mobile = tools.owned(() => new MobileShell({
    root,
    desk: shell.refs.desk!,
    title: store.project.peek()!.title,
    showPane: (pane, miniStage) =>
      ui((s) => {
        s.mobilePane = pane;
        s.miniStage = miniStage;
      }),
    host,
    context: { flush: () => tools.script.flush(), notify: (text) => tools.notify(text) },
    setSurface: (id) => tools.layout.setSurface(id),
    surface,
    aiEnabled: () => !!tools.screens.ai,
    askAi: () => {
      const review = tools.screens.review;
      if (!review) return;
      const view = editor().view;
      const sel = view.state.selection.main;
      const from = view.state.doc.lineAt(sel.from).number;
      const end = sel.empty ? sel.from : Math.max(sel.from, sel.to - 1);
      const to = view.state.doc.lineAt(end).number;
      review.ask({ from, to });
    },
    play: () => testPlay(app),
    screens: () => {
      const s = store.shell.peek();
      const reviewBadge = !s.reviews.hidden && s.reviews.text ? s.reviews.text : "";
      return tools.views.ids
        .filter((id) => !MOBILE_HIDDEN_VIEWS.has(id))
        .map((id) => {
          const badge = id === "reviews" ? reviewBadge || s.tabBadges[id] || "" : s.tabBadges[id] || "";
          return {
            id,
            label: tools.views.title(id),
            icon: viewIcon(id),
            current: surface() === id,
            ...(badge ? { badge } : {}),
            run: () => tools.layout.setSurface(id),
          };
        });
    },
    quickActions: () => [
      { label: S.mobile.play, icon: "play", run: () => testPlay(app) },
      { label: S.top.export, icon: "popout", run: () => exportGame(app) },
      { label: S.mobile.theme, icon: themeIcon(store.shell.peek().theme), run: () => cycleTheme(app) },
    ],
    search: () => openQuick(app),
    undo: () => void undo(editor().view),
    redo: () => void redo(editor().view),
    closeParts: () => {
      if (!store.shell.peek().closed.includes("parts")) tools.layout.togglePanel("parts");
    },
    measure: () => editor().view.requestMeasure(),
    keepInPlace: (point, change) => editor().keepInPlace(point, change),
    revealCursor: () => editor().revealCursor(),
    previewVisible: (shown) => tools.here.setPreviewVisible(shown),
  }));
  set(mobile);
  // 上部バーをモバイル専用ヘッダーに差し替え、下部ナビゲーションバーとキーボード補助バーを配置してから初期ペインを表示する
  shell.parts!.mobile = mobile.chrome;
  ui((s) => {
    s.mobile = true;
  });
  mobile.start();
}

/** モバイルタッチ版の上部ヘッダーバー（MobileShell の状態を購読して通常の上部バーの代わりに表示する）。 */
export function MobileTop() {
  const shell = useContext(ShellContext);
  const parts = shell.parts!;
  const c = parts.mobile!;
  const s = () => shell.state();
  const screenTitle = () => {
    const pane = c.shown().pane;
    if (pane === "toc") return S.mobile.scenes;
    if (pane === "right") return S.mobile.stage;
    if (pane === "ai") return S.top.aiTab;
    if (pane === "check") return S.surfaces.check;
    if (pane === "more") {
      const surface = s().surface;
      if (surface === "project") return S.projectView;
      if (parts.views.has(surface)) return parts.views.title(surface);
    }
    return c.title;
  };
  return (
    <MobileHead
      title={c.title}
      screenTitle={screenTitle()}
      scene={s().scene.name}
      where={s().where.text}
      pane={c.shown().pane}
      miniStage={c.shown().miniStage}
      sync={c.sync}
      close={() => c.close()}
      openScenes={() => c.openScenes()}
      project={() => c.project()}
      play={() => c.play()}
      toggleMini={() => c.toggleMini()}
      search={() => c.search()}
    />
  );
}

/** モバイルタッチ版の下部ペイン切り替えバー、「その他」ボトムシート、およびソフトウェアキーボード上部の入力補助バー。 */
export function MobileBottom() {
  const shell = useContext(ShellContext);
  const { store, tools } = useContext(AppContext);
  const host = tools.env.mobile;
  const c = shell.parts!.mobile!;
  const badges = createMemo<Partial<Record<MobilePane, MobileTabBadge>>>(() => {
    const s = shell.state();
    const out: Partial<Record<MobilePane, MobileTabBadge>> = {};
    const aiBadge = s.tabBadges.agents ?? "";
    if (aiBadge && c.shown().pane !== "ai") out.ai = { text: aiBadge, tone: "accent" };
    const b = checkBadge(
      countedProblems({
        check: store.check.result()?.diagnostics ?? [],
        runtime: [...(store.coverage.result()?.diagnostics ?? []), ...(store.overflow.found() ?? [])],
        testPlay: store.testPlay.list(),
      }),
    );
    if (b) out.check = { text: String(b.count), ...(b.level === "warning" ? { tone: "warning" as const } : {}) };
    const moreBadge = s.tabBadges["phone-agents"] || (!s.reviews.hidden ? s.reviews.text : "");
    if (moreBadge) out.more = { text: moreBadge, tone: "accent" };
    return out;
  });
  return (
    <>
      <MobileNav
        pane={c.shown().pane}
        moreOpen={c.moreOpen()}
        aiEnabled={c.aiEnabled()}
        tap={(id) => c.tap(id)}
        badges={badges()}
      />
      <MobileMoreSheet
        switchProject={host?.switchProject ? () => void host.switchProject!() : undefined}
        open={c.moreOpen()}
        title={c.title}
        screens={() => c.screens()}
        quickActions={() => c.quickActions()}
        project={() => c.project()}
        close={() => c.closeMore()}
      />
      <MobileKeys
        open={c.keysOpen()}
        {...(c.aiEnabled() && c.shown().pane === "script" && c.askAi ? { askAi: () => c.askAi!() } : {})}
        insert={(text, back) => c.insert(text, back)}
        undo={() => c.undo()}
        redo={() => c.redo()}
        done={() => c.done()}
      />
    </>
  );
}
