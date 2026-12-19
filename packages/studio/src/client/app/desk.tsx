import { createEffect, createMemo, createSignal, For, Show, useContext } from "solid-js";
import type { JSX } from "@solidjs/web";
import { S } from "../strings.ts";
import { keysText } from "./quick.ts";
import { middleTruncated } from "../dom.ts";
import { Icon } from "../ui/icon.tsx";
import type { IconName } from "../icons.tsx";
import { PickControl } from "../pick-control.tsx";
import { CameraGizmoOverlay } from "../camera-gizmo.tsx";
import { OpenReviews, StageMarkButton, StageMarkCard, StageMarkOverlay } from "../stage-mark.tsx";
import { AppContext, ShellContext, type PanelSplitterOptions, type Shell, type StudioApp } from "./context.ts";
import type { Panel, PanelName, RoutePart, RouteView } from "./state.ts";
import { CheckScreen } from "./check.tsx";
import { FactsSection, FilmSection, FlowSection } from "./file.tsx";
import { PlaytestLineSection, PlaytestMarksChip } from "../playtest-marks.tsx";
import { InspectorSection, ReviewSection } from "./right.tsx";
import { TocSection } from "./toc.tsx";
import { FileTabBar } from "../file-tabs.tsx";
import { SplitPaneSection, type SplitPaneParts } from "../split-pane.tsx";
import { StatusPopoverPanel } from "../status-popover.tsx";
import { BreakpointButton, BreakpointPopup, BreakpointStepButton, type BreakpointActions } from "../breakpoint-list.tsx";
import { CharsDetails, ProblemDetails } from "./details.tsx";
import { LargeButton, StagePanel } from "../panes/stage.tsx";
import { PanelSplitter, StageHeightSplitter } from "../splitter.tsx";
import { PluginPanes } from "../plugin-panes.tsx";
import { HostedSurfaces } from "../views.tsx";
import { PaneClose } from "../mobile.tsx";
import { ScriptParts } from "../parts-pane.tsx";
import { AiColumn } from "../ai-column.tsx";
import { createAiPaneDrop } from "../agents-composer.tsx";
import { AiOverlays, AiWideList, AiWideMain, AiWideSide, wideSide } from "../agents-view.tsx";
import { DraftPreviewChip, DraftPreviewSwitch, InlineMemoBar, InlineReviewBar } from "../agents-inline.tsx";
import type { AgentsSession } from "../agents-session.tsx";
import type { SideTab } from "../agents-shared.ts";
import { openMenu } from "../menu.tsx";

type RouteShown = Extract<RouteView, { kind: "route" }>;

/** ペイン共通のヘッダー（ペイン名と閉じるボタン）。ペイン自体にクローズ操作を持たせる。 */
export function PanelHead(props: { id: PanelName; /** ペイン名の直後に並べる補助要素（プレビューの「案を表示中」バッジなど）。 */ lead?: JSX.Element; children?: JSX.Element }) {
  const shell = useContext(ShellContext);
  const name = () => S.panelNames[props.id];
  return (
    <div class="panel-head" data-panel={props.id}>
      <span class="panel-title">{name()}</span>
      {props.lead}
      <span class="spacer" />
      {props.children}
      <button type="button" class="ghost icon-btn panel-close" title={S.panelClose(name())} aria-label={S.panelClose(name())} onClick={() => shell.act.togglePanel(props.id)}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** 折りたたまれたペインの端に残す縦レール。クリックすると元の位置にペインを再展開する。 */
export function PanelRail(props: { id: PanelName }) {
  const shell = useContext(ShellContext);
  const name = () => S.panelNames[props.id];
  return (
    <button type="button" class="panel-rail" data-panel={props.id} title={S.panelOpen(name())} aria-label={S.panelOpen(name())} onClick={() => shell.act.togglePanel(props.id)}>
      <span class="panel-rail-name">{name()}</span>
    </button>
  );
}

/**
 * 各ペインのブリッジコンポーネントへ渡す外枠スロット群。
 * ブリッジは StudioRoot の Owner 配下で生成されるため外枠と同じ Context を参照でき、外枠からの DOM 差し込みではなく自身の JSX 内に直接配置する。
 */
export const deskSlots = {
  /** シーン一覧ペイン先頭のヘッダー要素。 */
  tocHead: () => <PanelHead id="toc" />,
  /** プレビュー操作バーに並べる下書き切り替え・言語選択・ブレークポイント操作ボタン群。 */
  stageControls: (actions: BreakpointActions) => [<DraftSwitch />, <PreviewLanguage />, <BreakpointControls actions={actions} />, <PickControl />, <StageMarkButton />],
  /** プレビュー画面上に重ねるカメラ範囲調整ギズモとコメントピン用オーバーレイ層（AI 無効時も配置する）。 */
  stageOverlay: () => (
    <>
      <CameraGizmoOverlay />
      <StageMarkOverlay />
    </>
  ),
  /** パーツ挿入ペインのヘッダーと折りたたみレール。モバイル版で close が渡された場合は末尾に閉じるボタンを追加する。 */
  partsChrome: (close: (() => void) | null) => ({
    head: (<PanelHead id="parts" />) as HTMLElement,
    rail: (<PanelRail id="parts" />) as HTMLElement,
    ...(close ? { close: (<PaneClose class="mb-parts-close" close={close} />) as HTMLElement } : {}),
  }),
};

/** プレビューの「現在のプロジェクト／AI 提案」切り替えスイッチ（AI が有効でプレビュー可能な提案がある間のみ表示）。 */
function DraftSwitch() {
  const review = useContext(AppContext).tools.screens.review;
  return review ? <DraftPreviewSwitch review={review} /> : null;
}

/** ブレークポイント一覧ポップオーバーの開閉ボタンとステップ実行ボタン（状態は store.overlays.breakpoints を参照）。 */
function BreakpointControls(props: { actions: BreakpointActions }) {
  const bp = useContext(AppContext).store.marks.breakpoints;
  const button = (<BreakpointButton marks={bp.marks} lost={bp.lost} open={bp.open} toggle={() => bp.toggle()} />) as HTMLButtonElement;
  return (
    <>
      {button}
      <BreakpointStepButton stopped={bp.stopped} step={() => props.actions.step()} />
      <BreakpointPopup
        open={bp.open}
        anchor={() => button}
        marks={bp.marks}
        lost={bp.lost}
        goto={(file, line) => props.actions.goto(file, line)}
        remove={(m) => props.actions.remove(m)}
        setCond={(m, cond) => props.actions.setCond(m, cond)}
        clear={() => props.actions.clear()}
        close={() => bp.close()}
      />
    </>
  );
}

/** 各ペインの表示・非表示を切り替えるトグルボタン（開いている間は押下状態になる）。 */
function PanelToggle(props: { id: Panel; icon: IconName; title: string }) {
  const shell = useContext(ShellContext);
  return (
    <button
      type="button"
      class="ghost icon-btn"
      title={props.title}
      aria-label={props.title}
      aria-pressed={shell.state().closed.includes(props.id) ? "false" : "true"}
      onClick={() => shell.act.togglePanel(props.id)}
    >
      <Icon name={props.icon} />
    </button>
  );
}

/** シナリオエディタ上部のツールバー（ペイン開閉、現在ファイル名、表示モード切り替え、折りたたみ、コメント、文字数・問題数・保存状態）。 */
function ScriptTools() {
  const shell = useContext(ShellContext);
  const app = useContext(AppContext);
  const file = app.store.file;
  const s = () => shell.state();
  const act = shell.act;
  const status = shell.parts!.status;
  // ポップオーバーのアンカーボタン Signal（マウント時に StatusPopover 側が ARIA 属性とイベントを設定する）
  const [charsButton, setCharsButton] = createSignal<HTMLButtonElement | null>(null, { ownedWrite: true });
  const [problemsButton, setProblemsButton] = createSignal<HTMLButtonElement | null>(null, { ownedWrite: true });
  /** 開いているファイルの診断リスト（行・列順でソート済み）。 */
  const problems = createMemo(() => [...file.diagnostics()].sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0)));
  const fileSiblings = createMemo(() => (app.store.project.info()?.files ?? []).map((f) => f.file));
  return (
    <div class="script-tools">
      <span class="panel-toggles">
        <Show when={!s().mobile}>
          <PanelToggle id="toc" icon="sidebarLeft" title={S.panels.toc} />
        </Show>
        <Show when={!!app.tools.screens.ai && !s().mobile}>
          <button
            type="button"
            class="ghost icon-btn ai-dock-toggle"
            title={`${S.top.aiTab} (${keysText(S.aiCol.toggleKeys)})`}
            aria-label={S.top.aiTab}
            aria-pressed={!s().aiWide && s().rightTab === "ai" ? "true" : "false"}
            onClick={() => act.toggleAi()}
          >
            <Icon name="spark" />
          </button>
        </Show>
        <PanelToggle id="parts" icon="parts" title={S.panels.parts} />
        <Show when={!s().mobile}>
          <PanelToggle id="filmstrip" icon="image" title={S.panelNames.filmstrip} />
          <PanelToggle id="right" icon="sidebarRight" title={S.panelNames.right} />
        </Show>
      </span>
      {/* シナリオ見出しのファイル名ボタン。クリックでそのファイルに対する操作メニュー（目次ペインと同じメニュー）を開く */}
      <button type="button" class="ghost ed-title" title={S.objectMenu.current} aria-haspopup="menu" onClick={(e) => act.fileMenu(e.currentTarget)}>
        <span class="ed-scene mono" title={s().scene.title ?? undefined}>
          {middleTruncated(s().scene.name, fileSiblings())}
        </span>
        <span class="ed-where" title={s().where.title ?? undefined}>
          {middleTruncated(s().where.text)}
        </span>
        <Icon name="chevron" />
      </button>
      {/* AI テストプレイの反応マーカーを表示中であることを示すチップ（クリックでマーカー表示を終了） */}
      {app.tools.screens.playtestMarks ? <PlaytestMarksChip marks={app.tools.screens.playtestMarks} /> : null}
      {/* エディタ幅が狭く文字数等が収まらない場合に補助操作を集約するメニューボタン（表示切り替えは style.css の @container script） */}
      <button type="button" class="ghost icon-btn ed-more" title={S.scriptMore} aria-label={S.scriptMore} aria-haspopup="menu" onClick={(e) => act.toolsMenu(e.currentTarget)}>
        <Icon name="more" />
      </button>
      <Show when={!!app.tools.screens.ai}>
        <button
          type="button"
          class={["ghost", s().mobile ? "mb-consult-btn" : "icon-btn", "consult-open", { "has-selection": file.hasSelection() }]}
          title={`${S.agents.consultTitle} (${keysText(S.agents.consultKeys)})`}
          aria-label={S.agents.consultTitle}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => act.consultAgents()}
        >
          <Icon name="spark" />
          <Show when={s().mobile}>
            <span>{S.agents.consult}</span>
          </Show>
        </button>
      </Show>
      <button type="button" class="ghost icon-btn review-open" title={S.reviews.addTitle} aria-label={S.reviews.addTitle} onClick={() => act.composeReview()}>
        <Icon name="comment" />
      </button>
      <span class="ed-status">
        <button
          type="button"
          class="ed-status-button ed-chars"
          ref={(el) => {
            shell.refs.statusChars = el;
            setCharsButton(el);
          }}
        >
          {file.chars().text}
        </button>
        <button
          type="button"
          class={["ed-status-button ed-problems", { warn: (file.problems() ?? 0) > 0 }]}
          ref={(el) => {
            shell.refs.statusProblems = el;
            setProblemsButton(el);
          }}
        >
          {file.problems() === null ? "" : S.problems(file.problems()!)}
        </button>
        <span class="save-status" data-status={file.save() ?? undefined}>
          {file.save() === null ? "" : S.save[file.save()!]}
        </span>
      </span>
      <StatusPopoverPanel button={problemsButton} title={S.statusProblems.title} content={() => <ProblemDetails problems={problems()} open={(d) => status.openProblem(d)} />} handle={(h) => status.problems(h)} />
      <StatusPopoverPanel button={charsButton} title={S.chars.title} content={() => <CharsDetails lines={file.chars().details} />} handle={(h) => status.chars(h)} />
    </div>
  );
}

/** インポート管理下のシナリオに表示するバナー（再インポート・編集ロック解除）と再インポート結果表示。 */
function ImportBanner() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const store = app.store;
  const s = () => shell.state();
  /**
   * インポート管理下のプロジェクトか・現在ファイルが読み取り専用かを判定する。
   * テスト等でプロジェクト設定が動的に書き換わる場合にも対応できるよう、ファイル切り替え・プロジェクト再読み込み・ロック解除のたびに再評価する。
   */
  const banner = createMemo(() => {
    const file = store.file.name();
    const info = store.project.info();
    const unlocked = store.project.unlocked();
    if (file === null) return { shown: false, locked: true };
    const managed = !!info?.importManaged;
    return { shown: managed, locked: managed && !unlocked.has(file) };
  });
  return (
    <div class="import-banner" hidden={!banner().shown}>
      <div class="import-row">
        <span>{S.importBanner}</span>
        <button type="button" title={S.reimportTitle} disabled={s().reimport.running} onClick={() => shell.act.reimport()}>
          {s().reimport.running ? S.reimportRunning : S.reimport}
        </button>
        <button type="button" class="ghost" hidden={!banner().locked} onClick={() => shell.act.unlock()}>
          {S.importUnlock}
        </button>
      </div>
      <div class="import-result" hidden={s().reimport.hidden}>
        <Show when={s().reimport.failed !== null}>
          <p>{S.reimportFailed(s().reimport.failed!)}</p>
        </Show>
        <Show when={s().reimport.problems}>
          {(p) => (
            <>
              <div class="import-row">
                <span>{S.reimportProblems(p().count)}</span>
                <Show when={app.tools.screens.ai !== null}>
                  <button type="button" onClick={() => void app.tools.screens.fixImport({ count: p().count, items: p().shown })}>
                    {S.reimportFixWithAi}
                  </button>
                </Show>
              </div>
              <ul>
                <For each={p().shown}>{(line) => <li class="mono">{line}</li>}</For>
              </ul>
              <Show when={p().count > p().shown.length}>
                <p>
                  {S.reimportMore(p().count - p().shown.length)}
                  <span class="mono">{p().report}</span>
                </p>
              </Show>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}

/** 現在行までの到達ルート表示欄（見出し、選択肢経路、全件展開トグル、ヘルプポップオーバー）。store.file.route を購読する。 */
function Route() {
  const app = useContext(AppContext);
  const file = app.store.file;
  const r = () => file.route();
  const part = (p: RoutePart) =>
    p.kind === "gap" ? (
      "…"
    ) : p.kind === "text" ? (
      p.text
    ) : p.kind === "none" ? (
      <b class="none">{S.routeNone}</b>
    ) : (
      <a
        href="#"
        class={p.played ? "route-step route-played" : "route-step"}
        title={p.title}
        onClick={(e) => {
          e.preventDefault();
          void app.dispatch({ type: "file/open", file: p.file, line: p.line });
        }}
      >
        {p.text}
      </a>
    );
  return (
    <p class="route">
      <Show when={r().kind === "loading"}>
        {S.route}
        {": "}
        <span class="muted">{S.routeLoading}</span>
      </Show>
      <Show when={r().kind === "route" ? (r() as RouteShown) : null}>
        {(v) => (
          <Show when={v().count > 0 || v().note !== null || v().parts.some((p) => p.kind === "none")}>
            <span class="route-line">
              {v().label}
              {": "}
              {v().count === 0 ? (
                <For each={v().parts}>{(p) => part(p)}</For>
              ) : (
                <b>
                  <For each={v().parts}>
                    {(p, i) => (
                      <>
                        {i() > 0 ? " → " : null}
                        {part(p)}
                      </>
                    )}
                  </For>
                </b>
              )}
              {" "}
              <Show when={v().count > 5}>
                <button type="button" class="route-toggle" aria-expanded={file.routeOpen() ? "true" : "false"} onClick={() => file.toggleRoute()}>
                  {file.routeOpen() ? S.routeCollapse : S.routeExpand(v().count)}
                </button>
              </Show>
              <button type="button" class="route-help-btn" title={S.routeHelpTitle} aria-label={S.routeHelpTitle} aria-expanded={file.routeHelpOpen() ? "true" : "false"} onClick={() => file.toggleRouteHelp()}>
                ?
              </button>
            </span>
            <Show when={file.routeHelpOpen()}>
              <span class="route-help">
                <For each={[...(v().note ? [v().note!] : []), ...S.routeHelp]}>{(t) => <span>{t}</span>}</For>
              </span>
            </Show>
          </Show>
        )}
      </Show>
    </p>
  );
}

/** プレビュー言語セレクタ（利用可能な言語が 2 つ以上ある場合のみ表示し、"" は原文を表す）。 */
function PreviewLanguage() {
  const shell = useContext(ShellContext);
  const preview = useContext(AppContext).store.preview;
  const p = createMemo(() => ({ languages: preview.languages(), value: preview.value() }));
  return (
    <select class="stage-lang" title={S.previewLanguage} aria-label={S.previewLanguage} hidden={p().languages.length < 2} value={p().value} onChange={(e) => shell.act.previewLanguage(e.currentTarget.value)}>
      <Show when={p().languages.length >= 2}>
        <option value="">{S.previewOriginal(p().languages[0]!)}</option>
        <For each={p().languages.slice(1)}>{(l) => <option value={l}>{l}</option>}</For>
      </Show>
    </select>
  );
}

/** 演出フロー欄のヘッダー（折りたたみアイコンとタイムライン画面起動ボタンで h5 見出しをラップする）。 */
export function FlowHead(props: { heading: HTMLElement }) {
  const shell = useContext(ShellContext);
  return (
    <div class="pane-head">
      <button
        type="button"
        class="ghost icon-btn pane-toggle"
        title={S.panels.flow}
        aria-label={S.panels.flow}
        aria-expanded={shell.state().closed.includes("flow") ? "false" : "true"}
        onClick={() => shell.act.togglePanel("flow")}
      >
        <Icon name="chevron" />
      </button>
      {props.heading}
      <span class="spacer" />
      <button type="button" class="ghost pane-open" title={S.timeline.openTitle} onClick={() => shell.act.setSurface("timeline")}>
        {S.timeline.open}
      </button>
    </div>
  );
}

/** 左側常設 AI ドックのヘッダー（スレッド一覧へ戻る・検索・設定・ワイド表示・閉じるボタンを内包する）。 */
function AiDockHead(props: { ses: AgentsSession }) {
  const shell = useContext(ShellContext);
  const ses = props.ses;
  const view = () => (ses.inboxOpen() ? null : ses.inThread() ? "thread" : ses.searching() ? null : "list");
  const threadMenu = (el: HTMLElement) => {
    const th = ses.thread();
    if (!th) return;
    const r = el.getBoundingClientRect();
    openMenu(
      Math.round(r.left),
      Math.round(r.bottom + 4),
      ses.threadMenu(th, shell.state().mobile ? [] : [{ label: S.aiCol.expand, run: () => shell.act.setAiWide(true) }]),
    );
  };
  return (
    <div class="panel-head ai-dock-head">
      <Show
        when={view() === "thread"}
        fallback={
          <span class="ai-dock-title">
            <Icon name="spark" />
            <span>{S.top.aiTab}</span>
          </span>
        }
      >
        <button type="button" class="ghost ai-dock-back" title={S.aiCol.listTitle} onClick={() => ses.newRequest()}>
          <Icon name="back" />
          <span>{S.aiCol.list}</span>
        </button>
      </Show>
      <span class="spacer" />
      <Show when={view() === "list"}>
        <button type="button" class="ghost icon-btn" title={S.aiCol.search} aria-label={S.aiCol.search} onClick={() => ses.setSearching(true)}>
          <Icon name="search" />
        </button>
        <button type="button" class="ghost icon-btn" title={S.aiCol.settings} aria-label={S.aiCol.settings} onClick={() => ses.src.openSettings()}>
          <Icon name="sliders" />
        </button>
      </Show>
      <Show when={view() === "thread" && ses.thread()}>
        <button type="button" class="ghost icon-btn" title={S.aiCol.threadMenu} aria-label={S.aiCol.threadMenu} aria-haspopup="menu" onClick={(e) => threadMenu(e.currentTarget)}>
          <Icon name="more" />
        </button>
      </Show>
      <button type="button" class="ghost icon-btn ai-dock-expand" title={S.aiCol.expand} aria-label={S.aiCol.expand} onClick={() => shell.act.setAiWide(true)}>
        <Icon name="popout" />
      </button>
      <button type="button" class="ghost icon-btn panel-close ai-dock-close" title={S.panelClose(S.top.aiTab)} aria-label={S.panelClose(S.top.aiTab)} onClick={() => shell.act.toggleAi()}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** 分割エディタペインのラッパー（CodeMirror インスタンスと保存制御は SplitPane 側が手続き型で管理する）。 */
function SplitSection(props: { split: SplitPaneParts }) {
  return (
    <SplitPaneSection
      open={props.split.open}
      name={props.split.name}
      status={props.split.status}
      swap={() => props.split.swap()}
      close={() => props.split.close()}
      editorRef={(el) => props.split.editorRef(el)}
      gutterMenu={(e) => props.split.gutterMenu(e)}
    />
  );
}

/** タブバー非表示時（モバイルタッチ版）用の空配列定数。 */
const NO_TABS: readonly string[] = [];

/** 開いているファイルのタブバー（2 ファイル以上のときのみ表示）。タブ順とアクティブファイルは store.file、問題件数は store.toc.problems を参照する。 */
function FileTabsSection() {
  const shell = useContext(ShellContext);
  const store = useContext(AppContext).store;
  const t = shell.parts!.desk.fileTabs;
  return <FileTabBar tabs={() => (t.shown ? store.file.tabs() : NO_TABS)} current={store.file.name} problems={() => store.toc.problems().counts} actions={t.actions} />;
}

/**
 * シナリオ領域コンテナ（ScriptParts: パーツ挿入ペイン＋コードエディタ）。
 * 操作系は assemble.ts から渡される parts.desk.parts を使い、パーツペインの開閉状態のみ memo 化して不要な通知を抑える。
 */
function ScriptPartsPane() {
  const shell = useContext(ShellContext);
  const parts = shell.parts!.desk.parts;
  const partsClosed = createMemo(() => shell.state().closed.includes("parts"));
  return <ScriptParts {...parts} partsClosed={partsClosed} />;
}

/** 編集画面左右ペイン（シーン一覧・右ペイン）の幅調整スプリッター設定を生成する。各列の実幅はグリッドが制約する。 */
function deskSplitters(shell: Shell, app: StudioApp): PanelSplitterOptions[] {
  const measure = () => app.tools.script.editor?.view.requestMeasure();
  const key = (v: string) => `liminalia.studio.width${v}`;
  const handle = (h: { restore(): void }) => void (shell.refs.widths ??= []).push(h);
  return [
    { side: "left", variable: () => "--toc-w", min: 160, max: () => 480, storageKey: key, onChange: measure, handle },
    {
      side: "right",
      variable: () => (app.store.stage.controls.large ? "--right-w-large" : "--right-w"),
      min: 280,
      max: (w) => w - 320,
      storageKey: key,
      onChange: measure,
      handle,
    },
  ];
}

/** 編集画面（Desk）本体: AI ドック、シーン一覧、シナリオエディタ、右ペイン（プレビュー・詳細）、フィルムストリップ、折りたたみレールで構成する。 */
export function Desk() {
  const shell = useContext(ShellContext);
  const app = useContext(AppContext);
  const inspector = app.store.inspector;
  const s = () => shell.state();
  const d = shell.parts!.desk;
  const row = d.splitters.row;
  const splitters = deskSplitters(shell, app);
  const closed = (id: Panel) => s().closed.includes(id);
  /** AI セッション状態（AI 無効時は null。初期化時に確定し以後変化しない）。 */
  const ai = app.tools.screens.ai;
  /** シナリオ内インライン差分レビューの状態（AI 無効時は null）。 */
  const review = app.tools.screens.review;
  /** 「AI」ワイド表示モードか（左に依頼一覧、中央に対話、右にシナリオまたはプレビューを配置するレイアウト）。 */
  const aiWide = () => !!ai && s().aiWide && s().surface === "desk";
  /** 右ペイン下部で選択中の詳細対象（新規コメント作成中またはコマンド編集対象があれば自動選択し、以後タブで切り替え可能）。 */
  const detail = createMemo(() => app.store.reviews.composing() ?? inspector.target());
  const [detailSelected, setDetailSelected] = createSignal(false);
  createEffect(
    () => (aiWide() ? detail() : null),
    (target) => void setDetailSelected(target !== null),
  );
  const aiSide = (): SideTab => (detail() && detailSelected() ? "detail" : wideSide(ai!));
  const setAiSide = (tab: SideTab) => {
    setDetailSelected(tab === "detail");
    if (tab !== "detail") ai!.setSide(tab);
  };
  /** 左側の AI ドック（PC）またはモバイルの AI ペインが開いているか。 */
  const aiOpen = () => !!ai && !s().aiWide && s().surface === "desk" && (s().mobile ? s().mobilePane === "ai" : s().rightTab === "ai");
  const aiDockOpen = () => aiOpen() && !s().mobile;
  /** AI 対話ペインは一度開いたら DOM を保持し、表示切り替え時の再マウントや再フェッチを避ける。 */
  const [aiMounted, setAiMounted] = createSignal(false);
  createEffect(aiOpen, (open) => {
    if (open) setAiMounted(true);
  });
  /** 右ペイン下部の表示タブ（AI は左側ドックへ分離されたため、右ペインは常にプレビューと詳細表示に専念する）。 */
  const rightTab = () => "detail";
  const aiDockDrop = ai ? createAiPaneDrop(ai) : null;
  let rightEl: HTMLElement | undefined;
  return (
    <section
      class={["desk", { "ai-wide": aiWide(), "has-ai-dock": aiDockOpen(), "toc-closed": closed("toc"), "right-closed": closed("right"), "stage-folded": closed("stage"), "filmstrip-closed": closed("filmstrip"), "stage-large": s().stageLarge, "has-split": s().split, inspecting: inspector.open(), "toc-searching": s().tocSearching, "mb-mini-stage": s().miniStage }]}
      hidden={s().surface !== "desk"}
      data-pane={s().mobilePane ?? undefined}
      data-ai-side={aiWide() ? aiSide() : undefined}
      ref={(el) => (shell.refs.desk = el)}
    >
      <TocSection />
      {/* 左側の常設 AI パートナー対話ドック（PC は左ドック、モバイルは AI タブで全画面表示） */}
      <Show when={ai && aiMounted() && !aiWide()}>
        <aside class="ai-dock" hidden={!aiOpen()} onDragOver={aiDockDrop?.onDragOver} onDragLeave={aiDockDrop?.onDragLeave} onDrop={aiDockDrop?.onDrop}>
          <AiDockHead ses={ai!} />
          <AiColumn ses={ai!} where="right" visible={aiOpen} />
        </aside>
      </Show>
      <Show when={aiDockOpen()}>
        <PanelSplitter
          options={{
            side: "left",
            class: "splitter-ai-dock",
            gridPane: ".ai-dock",
            variable: () => "--ai-dock-w",
            min: 260,
            max: (w) => Math.max(340, Math.floor(w * 0.42)),
            storageKey: (v) => `liminalia.studio.width.${v}`,
            onChange: () => app.tools.script.editor?.view.requestMeasure(),
          }}
          host={() => shell.refs.desk!}
        />
      </Show>
      {/* 「AI」ワイドモード時の依頼一覧・対話・右側ヘッダー。シナリオとプレビュー本体は下の既存 DOM を CSS（.desk.ai-wide）で右カラムに配置する */}
      <Show when={aiWide()}>
        <AiWideList ses={ai!} />
        <AiWideMain ses={ai!} />
        <AiWideSide ses={ai!} detail={detail() !== null} tab={aiSide()} setTab={setAiSide} where={{ name: s().scene.name, text: s().where.text }} openScript={() => shell.act.setAiWide(false)} />
        <PanelSplitter
          options={{
            side: "left",
            class: "splitter-ai",
            variable: () => "--agents-list",
            min: 180,
            max: (w) => Math.max(240, Math.floor(w * 0.4)),
            storageKey: (v) => `liminalia.studio.width.${v}`,
          }}
          host={() => shell.refs.desk!}
        />
        <PanelSplitter
          options={{
            side: "right",
            class: "splitter-ai",
            variable: () => "--ai-side",
            min: 280,
            max: (w) => Math.max(360, Math.floor(w * 0.65)),
            storageKey: (v) => `liminalia.studio.width.${v}`,
          }}
          host={() => shell.refs.desk!}
        />
      </Show>
      <Show when={ai && s().surface === "desk"}>
        <AiOverlays ses={ai!} />
      </Show>
      <section class="script">
        <FileTabsSection />
        <ScriptTools />
        {/* AI 提案のインライン差分レビューバー（ワイドモードの右カラム内では案の切り替えと適用ボタンのみに簡略化） */}
        {review ? <InlineReviewBar review={review} compact={aiWide()} /> : null}
        {/* 書き溜めたインラインメモの一括送信バー */}
        {review ? <InlineMemoBar review={review} /> : null}
        <ImportBanner />
        <div class="editor-row" ref={(el) => (shell.refs.editorRow = el)}>
          <div class="editor-host" ref={(el) => (shell.refs.editorHost = el)}>
            {/* パーツ挿入ペインとコードエディタ（内部に CodeMirror を保持するため keyed 境界の中には置かない） */}
            <ScriptPartsPane />
          </div>
          {d.split ? <SplitSection split={d.split} /> : null}
          {row ? <PanelSplitter options={row} host={() => shell.refs.editorRow!} /> : null}
        </div>
      </section>
      <aside class="right" data-tab={rightTab()} ref={(el) => (rightEl = el)}>
        <PanelHead id="right" lead={review ? <DraftPreviewChip review={review} /> : null}>
          <LargeButton large={app.store.stage.large} action={() => void app.dispatch({ type: "stage/act", action: "large" })} />
          {/* プレビューの折りたたみトグル（下部の詳細欄を広く使うためのもので、折りたたみ中もプレイヤーは稼働を維持） */}
          <button
            type="button"
            class="ghost icon-btn stage-fold"
            title={closed("stage") ? S.aiCol.unfoldStage : S.aiCol.foldStage}
            aria-label={closed("stage") ? S.aiCol.unfoldStage : S.aiCol.foldStage}
            aria-expanded={closed("stage") ? "false" : "true"}
            onClick={() => shell.act.togglePanel("stage")}
          >
            <Icon name="chevron" />
          </button>
        </PanelHead>
        <div class="right-stage">
          {/* プレビュー用 iframe が再生成されないよう keyed 境界の外に常設する */}
          <StagePanel
            stage={app.store.stage}
            action={(action) => void app.dispatch({ type: "stage/act", action })}
            received={(msg) => void app.dispatch({ type: "stage/received", msg })}
            key={(e) => d.stage.key(e)}
            controls={d.stage.controls}
            overlay={d.stage.overlay}
          />
          {/* プレビュー上へのコメント追加カードと未解決コメント一覧 */}
          <StageMarkCard />
          <OpenReviews />
        </div>
        {/* プレビュー領域と下部詳細欄の境界を上下ドラッグして高さを調整するスプリッター */}
        <StageHeightSplitter
          host={() => rightEl}
          folded={() => closed("stage")}
          setFolded={(on) => {
            if (on !== closed("stage")) shell.act.togglePanel("stage");
          }}
        />
        <div class="right-body">
          <Route />
          <InspectorSection />
          <ReviewSection />
          <PluginPanes host={d.panes} />
          <FactsSection />
          {app.tools.screens.playtestMarks ? <PlaytestLineSection marks={app.tools.screens.playtestMarks} /> : null}
          <FlowSection />
        </div>
      </aside>
      <FilmSection />
      <PanelRail id="toc" />
      <PanelRail id="right" />
      <PanelRail id="filmstrip" />
      <button type="button" class="ghost icon-btn film-close" title={S.panelClose(S.panelNames.filmstrip)} aria-label={S.panelClose(S.panelNames.filmstrip)} onClick={() => shell.act.togglePanel("filmstrip")}>
        <Icon name="close" />
      </button>
      {/* 左右ペイン幅調整スプリッター（マウント前に保存幅を適用し、マウント後にウィンドウ幅へ収まるよう順序どおり調整する） */}
      <For each={splitters}>{(o) => <PanelSplitter options={{ ...o, gridPane: o.side === "left" ? ".toc" : ".right" }} host={() => shell.refs.desk!} />}</For>
    </section>
  );
}

/** 全画面サーフェスのコンテナ（編集画面 Desk、チェック画面、および各機能タブ画面を保持する）。 */
export function Surfaces() {
  const shell = useContext(ShellContext);
  const parts = shell.parts!;
  return (
    <main class="surfaces">
      <Desk />
      <CheckScreen />
      <HostedSurfaces host={parts.views} />
    </main>
  );
}
