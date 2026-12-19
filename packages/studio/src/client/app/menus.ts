import { redo, undo } from "@codemirror/commands";
import { siteUrl } from "../../protocol.ts";
import { deleteScene, duplicateScene, moveScene, renameScene, splitFile } from "../editor-actions.ts";
import { errorText } from "../errors.ts";
import { showLanDialog, showLanPlayDialog } from "../lan-dialog.tsx";
import { openMenu, openSite, type MenuItem } from "../menu.tsx";
import { toggleShortcuts } from "../shortcuts.tsx";
import { S, studioLanguage } from "../strings.ts";
import { markTourSeen, tourIndex, type TourStep } from "../tour.tsx";
import { tourPlan, type TourStepId } from "../model/tour.ts";
import { pluginTitle } from "../views.tsx";
import type { StudioApp } from "./context.ts";
import { showStudioSettings } from "./studio-settings.ts";
import { inDesktop } from "./desktop.ts";
import { cycleTheme, keyLabel, keysText, MENU_ONLY, openQuick, screenKeyLabel, screenOrder } from "./quick.ts";
import { clearPlayData, exportGame, playFrom } from "./run.ts";
import * as Ops from "./script-ops.ts";

/**
 * コンテキストメニュー・ドロップダウンメニュー定義および初回ガイドツアー制御。
 * シーン操作、開いているファイル操作、エディタヘッダーの「…」、上部バーの「…」と「その他の画面」メニューを構築する（すべてユーザー操作時に開き、effect 内からは開かない）。
 */

/**
 * シーン共通の操作メニュー項目を生成する（シーン一覧の行・フローチャートのノード・エディタヘッダーメニューで共通利用:
 * シーン名変更、複製、別ファイルへの移動、この位置でのファイル分割、削除）。
 */
export function sceneItems(app: StudioApp, file: string, label: string, x: number, y: number): MenuItem[] {
  const { tools, dispatch } = app;
  const locked = tools.script.locked(file);
  const host = Ops.editorActions(app);
  const editMarks = (l: string | null) => void dispatch({ type: "marks/scene-edit", file, label: l });
  // ファイル先頭の無名シーン（ラベルなし）ではシーン情報とタグ・状態編集のみ提供し、リネーム等はラベル付きシーン限定とする
  const consult = !!tools.screens.ai ? [{ label: S.agents.consultScene, run: () => tools.screens.consultHere({ file, label }) }] : [];
  if (!label)
    return [
      ...consult,
      { label: S.sceneMarks.edit, run: () => editMarks(null) },
      { label: S.sceneInfo.open, run: () => void dispatch({ type: "check/scene-info", file, label: null }) },
    ];
  return [
    ...consult,
    { label: S.sceneMarks.edit, run: () => editMarks(label) },
    { label: S.sceneInfo.open, run: () => void dispatch({ type: "check/scene-info", file, label }) },
    { label: S.scenes.rename, disabled: locked, run: () => void renameScene(host, file, label, x, y) },
    { label: S.scenes.duplicate, disabled: locked, run: () => void duplicateScene(host, file, label) },
    { label: S.scenes.move, disabled: locked, run: () => void moveScene(host, file, label, x, y) },
    { label: S.scenes.split, disabled: locked, run: () => void splitFile(host, file, label, x, y) },
    { label: S.scenes.delete, danger: true, disabled: locked, run: () => void deleteScene(host, file, label) },
  ];
}

/** シーン一覧行のコンテキストメニューを開く（ここからテストプレイ、参照箇所検索、本文コピー、およびシーン編集操作）。 */
export function openSceneMenu(app: StudioApp, file: string, label: string, line: number, x: number, y: number): void {
  openMenu(x, y, [
    { label: S.nav.playFrom, run: () => playFrom(app, file, line) },
    { label: S.nav.incoming, run: () => void Ops.showIncoming(app, file, label || null, x, y) },
    { label: S.copyText.scene, run: () => void Ops.copySceneText(app, file, label) },
    null,
    ...sceneItems(app, file, label, x, y),
  ]);
}

/** ファイルタブのコンテキストメニューを開く（閉じる、他を閉じる、分割表示で開く、フォルダで表示）。 */
export function openTabMenu(app: StudioApp, file: string, x: number, y: number): void {
  const { store, tools, dispatch } = app;
  openMenu(x, y, [
    { label: S.tabs.close, run: () => void dispatch({ type: "file/tab-close", file }) },
    { label: S.tabs.closeOthers, disabled: store.file.peekTabs().length < 2, run: () => void dispatch({ type: "file/tab-others", file }) },
    ...(tools.split ? [null, { label: S.split.open, disabled: file === store.file.peekName(), run: () => void dispatch({ type: "split/open", file }) }] : []),
    ...(tools.env.mobile ? [] : [{ label: S.files.reveal, run: () => revealScenarioFolder(app, file) }]),
  ]);
}

/** OS のファイルマネージャーで該当シナリオファイルの保存フォルダを表示する（デスクトップ版および CLI 版）。 */
export function revealScenarioFolder(app: StudioApp, file: string): void {
  void app.tools.api.revealScenarioFolder(file).catch((e: unknown) => app.tools.notify(errorText(e)));
}

/** エディタヘッダーのファイル名ボタンから現在ファイル用のメニューを開く（目次側のファイルメニューに現在シーン操作とインポートを追加）。 */
export function openCurrentFileMenu(app: StudioApp, x: number, y: number): void {
  const { store, tools } = app;
  const file = store.file.peekName();
  if (!file) return;
  const editor = tools.script.editor!;
  const scene = store.file.here.scene;
  tools.toc.openFileMenu(file, x, y, [
    { label: S.nav.playFromCursor, keys: S.nav.playFromKeys, run: () => playFrom(app, file, editor.cursorLine()) },
    ...(!!tools.screens.ai ? [{ label: S.agents.consult, keys: S.agents.consultKeys, run: () => tools.screens.consultHere() }] : []),
    // 物理キーボードのないタッチ端末でもファイル内検索・置換を開けるようメニュー項目を用意する
    { label: S.palette.findInFile, ...(tools.env.touch ? {} : { keys: keysText("⌘F") }), run: () => void Ops.find(app) },
    { label: S.palette.replaceInFile, disabled: editor.state.readOnly, run: () => Ops.findReplace(app) },
    ...(scene ? [{ label: S.nav.incoming, run: () => void Ops.showIncoming(app, file, scene, x, y) }] : []),
    ...(scene ? sceneItems(app, file, scene, x, y) : []),
    { label: S.copyText.scene, run: () => void Ops.copySceneText(app, file, scene ?? "") },
    { label: S.ruby.add, keys: S.ruby.keys, disabled: editor.state.readOnly, run: () => Ops.addRuby(app) },
    { label: S.ruby.glossary, disabled: editor.state.readOnly, run: () => void Ops.glossaryRubyAll(app) },
    { label: S.format.run, disabled: editor.state.readOnly, run: () => Ops.formatFile(app) },
    { label: S.fold, checked: store.shell.peek().fold, run: () => void app.dispatch({ type: "shell/fold", on: !store.shell.peek().fold }) },
    { label: S.importText.open, run: () => showImportText(app) },
    { label: S.history.open, run: () => void openHistory(app) },
    null,
  ]);
}

/** テキスト・表の一括インポートオーバーレイを同期描画で開き、インデント設定を初期化して入力欄へフォーカスする。 */
export function showImportText(app: StudioApp): void {
  const { store, tools } = app;
  store.file.setImportOpen(true);
  // 非表示状態の要素にはフォーカスできないため、先に同期描画を完了させてから show を呼ぶ
  tools.paint();
  tools.importText?.show();
}

/** エディタ幅が狭いときにヘッダーの「…」へ集約する補助メニューを開く（折りたたみ・文字数・インポート・変更履歴。表示切り替えは style.css の @container script）。 */
export function openToolsMenu(app: StudioApp, anchor: HTMLElement): void {
  const { store, tools, dispatch } = app;
  const box = anchor.getBoundingClientRect();
  const chars = tools.refs.statusChars;
  const charsText = store.file.peekChars().text;
  const shell = store.shell.peek();
  const file = store.file.peekName();
  const editor = tools.script.editor;
  const mobileItems: MenuItem[] = shell.mobile && editor
    ? [
        ...(file ? [{ label: S.nav.playFrom, run: () => playFrom(app, file, editor.cursorLine()) }] : []),
        { label: S.mobile.undo, run: () => void undo(editor.view) },
        { label: S.mobile.redo, run: () => void redo(editor.view) },
        null,
      ]
    : [];
  openMenu(box.right - 220, box.bottom + 4, [
    ...mobileItems,
    { label: S.fold, checked: shell.fold, run: () => void dispatch({ type: "shell/fold", on: !store.shell.peek().fold }) },
    ...(chars && getComputedStyle(chars).display === "none" && charsText ? [{ label: charsText, run: () => tools.popovers.chars.showFrom(anchor) }] : []),
    { label: S.importText.open, run: () => showImportText(app) },
    { label: S.history.open, run: () => void openHistory(app) },
  ]);
}

/** 開いているファイルの変更履歴オーバーレイを開く。過去版の復元時は未保存の編集を先に保存してから内容を置換して保存する。 */
export async function openHistory(app: StudioApp): Promise<void> {
  const { store, tools } = app;
  const file = store.file.peekName();
  if (!file) return;
  const editor = () => tools.script.editor!;
  await store.overlays.history.show({
    file,
    list: () => tools.api.history(file),
    item: (id) => tools.api.historyItem(file, id),
    current: () => editor().text(),
    locked: () => (editor().state.readOnly ? S.history.restoreLocked : null),
    restore: async (text) => {
      if (store.file.peekName() !== file) throw S.history.restoreFailed;
      // 復元直前の未保存編集も先にフラッシュし、履歴上に直前スナップショットとして残るようにする
      await tools.script.flush();
      // エディタ上の編集トランザクションとして全文置換するため、復元後も ⌘Z で元に戻せる
      editor().replaceAll(text);
      await tools.script.flush();
    },
  });
}

/** 上部バーに収まらなかった画面タブおよび常設メニュー画面（タイムライン・コメント等）を並べる「その他の画面」メニューを開く。 */
export function openScreensMenu(app: StudioApp, btn: HTMLElement): void {
  const { store, tools } = app;
  const views = tools.views;
  const box = btn.getBoundingClientRect();
  const order = screenOrder(app);
  const shell = store.shell.peek();
  const item = (id: string): MenuItem => {
    const n = order.indexOf(id);
    const reviews = shell.reviews;
    const open = id === "reviews" && !reviews.hidden ? reviews.text : (shell.tabBadges[id] ?? "");
    return { label: views.title(id), current: shell.surface === id, ...(n >= 0 ? { keys: screenKeyLabel(n + 1) } : {}), ...(open ? { badge: open } : {}), run: () => tools.layout.setSurface(id) };
  };
  const hidden = shell.moreIds.slice(shell.moreShown).map((id) => item(id));
  const always = [...MENU_ONLY].filter((id) => views.has(id)).map(item);
  openMenu(box.left, box.bottom + 4, [...hidden, ...(hidden.length > 0 ? [null] : []), ...always]);
}

/** 上部バー右端の「…」メニューを開く（プロジェクト更新、表示言語、各パネルの表示切り替え、ガイドツアー等）。 */
export function openTopMenu(app: StudioApp, anchor: HTMLElement): void {
  const { store, tools, dispatch } = app;
  const box = anchor.getBoundingClientRect();
  // ウィンドウ幅が狭い状態（1000px 以下）では上部バーから省略される操作（検索・コマンド、書き出し、テーマ切り替え）もこのメニューに含める
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 1000px)").matches && !document.documentElement.classList.contains("is-mobile");
  openMenu(box.right - 200, box.bottom + 4, [
    ...(narrow
      ? [
          { label: S.top.searchMenu, keys: keysText("⌘K"), run: () => openQuick(app) },
          { label: S.top.export, run: () => exportGame(app) },
          { label: S.palette.theme, run: () => cycleTheme(app) },
          null,
        ]
      : []),
    { label: S.reload, keys: keysText("⌘⇧R"), disabled: store.project.peekReloading(), run: () => void dispatch({ type: "studio/reload" }) },
    { label: S.tour.menu, run: () => startTour(app) },
    { label: S.top.siteGuide, run: () => openSite(siteUrl("/guide/", studioLanguage())) },
    { label: S.top.siteHowto, run: () => openSite(siteUrl("/howto/", studioLanguage())) },
    { label: S.shortcuts.title, keys: "?", run: () => toggleShortcuts() },
    null,
    ...(inDesktop() ? [{ label: S.lanPlay.menu, run: () => showLanPlayDialog(() => tools.script.flush()) }, { label: S.lan.menu, run: () => showLanDialog() }, null] : []),
    { label: S.playData.clear, run: () => void clearPlayData(app) },
    null,
    { label: S.language, run: () => void tools.layout.switchLanguage() },
    { label: S.studioSettings.menu, run: () => void showStudioSettings(app) },
    null,
    { label: S.panels.toc, run: () => tools.layout.togglePanel("toc") },
    { label: S.panels.right, run: () => tools.layout.togglePanel("right") },
    { label: S.panels.filmstrip, run: () => tools.layout.togglePanel("filmstrip") },
    ...(tools.plugins.commands.length > 0 ? [null] : []),
    ...tools.plugins.commands.map((c) => ({ label: pluginTitle(c.command), ...(c.command.key ? { keys: keyLabel(c.command.key) } : {}), run: () => void tools.plugins.run(c) })),
  ]);
}

/** 初回ガイドツアーを開始し、表示済みフラグを保存する（初回起動時および「…」メニューから呼ばれる）。 */
export function startTour(app: StudioApp): void {
  const { store, tools } = app;
  if (store.shell.peek().surface !== "desk") tools.layout.setSurface("desk");
  void markTourSeen();
  store.overlays.tour.go(tourIndex(tourSteps(app), 0));
}

/**
 * 初回ガイドツアーのステップ配列を構築する（model/tour.ts の定義に基づき、AI 有効時は 9 ステップ、無効時は AI 関連 2 ステップを除いた 7 ステップ）。
 * 対象要素が画面上に表示されていないステップ（狭幅ウィンドウ時など）では画面中央に説明カードのみ表示する。
 */
export function tourSteps(app: StudioApp): TourStep[] {
  const { tools } = app;
  const t = S.tour.steps;
  const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
  /** AI ワイドモードから開始された場合に通常のシナリオ編集レイアウトへ戻すヘルパー。 */
  const toScript = () => tools.layout.setAiWide(false);
  /** 右ペインが閉じている場合に展開するヘルパー（プレビューおよび AI 案内ステップの事前準備用）。 */
  const openRight = () => {
    if (app.store.shell.peek().closed.includes("right")) tools.layout.togglePanel("right");
  };
  const steps: Record<TourStepId, TourStep> = {
    parts: {
      ...t.parts,
      target: () => q(".blk-palette"),
      before: () => {
        toScript();
        if (app.store.shell.peek().closed.includes("parts")) tools.layout.togglePanel("parts");
      },
    },
    script: { ...t.script, target: () => q(".script .cm-editor"), before: toScript },
    stage: { ...t.stage, target: () => q(".stage-frame"), before: openRight },
    comment: { ...t.comment, target: () => q(".stage-mark"), before: openRight },
    // AI ペインを開き、タブから入力欄までの領域をハイライト対象にする
    ask: {
      ...t.ask,
      targets: () => [q(".right .right-tabs"), q(".right .ai-col")],
      before: () => {
        openRight();
        tools.layout.toggleAi(true);
      },
    },
    // 提案がない状態では差分バーが出ていないため、差分が表示されるシナリオエディタ領域をハイライトする
    review: { ...t.review, target: () => q(".script .cm-editor"), before: toScript },
    play: { ...t.play, target: () => q(".topbar-play") },
    drop: t.drop,
  };
  return tourPlan({ ai: !!tools.screens.ai }).map((id) => steps[id]);
}
