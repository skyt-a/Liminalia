import { themesForScreen, type UiThemePreset } from "@liminalia/lang";
import { createEffect, createMemo, createSignal, flush, For, Show, untrack } from "solid-js";
import type { ScreenInfo, ScreenPreviewReport, ScreenSampleState } from "../protocol.ts";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { partPicker, type PartPicker, type ScreenDraft, type ScreensAi } from "./screen-parts.tsx";
import { affectedScreens, changedSelectors } from "./model/screen-draft.ts";
import type { UiConfig } from "@liminalia/lang";
import { S, studioLanguage } from "./strings.ts";
import { fromGame, gameUrl } from "./game-origin.ts";
import { followChanges } from "./view-sources.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/** 「画面パーツとCSS」ビューが Studio 本体から受け取る依存インターフェース。 */
export interface ScreensSource {
  api: Api;
  notify(text: string): void;
  /** プレビュー背景に使用するアセットパスを返す（該当なしは null となりサンプル背景を表示）。 */
  sampleBackground(): string | null;
  /** ゲーム設定ビューへ戻るコールバック。 */
  openGame?(): void;
  /** AI 連携インターフェースを返す（AI 無効時は null）。 */
  ai?(): ScreensAi | null;
}

/** 選択中の画面およびプレビュー表示条件（次回表示時にも復元する）。 */
export interface ScreensChoice {
  screen: string;
  state: ScreenSampleState;
  /** プロジェクト本来の画面向きと縦横を入れ替えて表示するか。 */
  turned: boolean;
  english: boolean;
  /** 適用する UI テーマ ID（空文字は現在のプロジェクト設定）。 */
  theme: string;
}

const CHOICE_KEY = "liminalia.studio.screens";
const STATES: readonly ScreenSampleState[] = ["filled", "empty", "long"];

/**
 * 画面プレビュー用プレイヤー URL を生成する（@liminalia/web の screen-preview/samples.ts が解釈するクエリ形式）。
 * スクリーンショット撮影ツールからも同じ URL 形式で開ける。screen には縦横反転判定用のプロジェクト解像度を渡す。
 */
export function screenPreviewUrl(choice: ScreensChoice, o: { screen: { width: number; height: number }; bg?: string | null }): string {
  const q = new URLSearchParams({ "ui-preview": "screen", screen: choice.screen });
  if (choice.state !== "filled") q.set("state", choice.state);
  if (choice.turned) q.set("orientation", o.screen.height > o.screen.width ? "landscape" : "portrait");
  if (choice.english) q.set("lang", "en");
  if (choice.theme) q.set("theme", choice.theme);
  if (o.bg) q.set("bg", o.bg);
  return `/?${q}`;
}

function readChoice(): Partial<ScreensChoice> {
  try {
    const v = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as Partial<ScreensChoice>) : {};
  } catch {
    // 読み取れない場合は既定値（タイトル画面・データあり）へフォールバックする
    return {};
  }
}

function writeChoice(choice: ScreensChoice): void {
  try {
    localStorage.setItem(CHOICE_KEY, JSON.stringify(choice));
  } catch {
    // ストレージ書き込み失敗時はメモリ上の状態のみ維持する
  }
}

/**
 * Studio の「画面パーツとCSS」タブを構築する。
 * 標準システム画面（タイトル、セーブ、バックログ、エンディング、おまけ、図鑑など）を左ペインに一覧表示し、
 * サンプルデータ入りのプレビュー（?ui-preview=screen）を中央に開く。データ状態（標準 / 空 / 長文）、画面向き、英語表示、テーマを切替可能。
 * プレイヤーのセーブデータには影響せず、liminalia.json や CSS の保存結果は開発サーバー経由で即座に再適用される。
 * プレビュー上のパーツクリックで右ペインにテーマ設定と CSS 編集欄を開き、このタブの ⌘Z で Undo できる。
 */
export function screensView(src: ScreensSource): BuiltinView {
  const screen: Screen = { component: (p) => <ScreensScreen screen={p} src={src} />, class: ["screens-view"] };
  const view: BuiltinView = {
    id: "screens",
    title: S.screensView,
    screen,
  };
  return view;
}

/** 「画面パーツとCSS」ビューのルートコンポーネント（コンテナは section.view-surface.screens-view、プレビュー状態を data-preview 属性に反映）。 */
export function ScreensScreen(props: { screen: ScreenProps; src: ScreensSource }) {
  const src = props.src;
  const ctx = props.screen;
  const el = props.screen.host;
  const language = studioLanguage();
  const saved = readChoice();
  const choice: ScreensChoice = {
    screen: typeof saved.screen === "string" ? saved.screen : "title",
    state: STATES.includes(saved.state as ScreenSampleState) ? (saved.state as ScreenSampleState) : "filled",
    turned: saved.turned === true,
    english: saved.english === true,
    theme: typeof saved.theme === "string" ? saved.theme : "",
  };
  let screens: ScreenInfo[] = [];
  let themes: readonly UiThemePreset[] = [];
  /** プラグインによって差し替えられている画面 ID からプラグイン名へのマップ（プレビュー側から通知される）。 */
  let replaced: Record<string, string> = {};
  let visible = false;
  let loaded = false;
  const [view, setView] = createSignal<ScreensBar | null>(null);
  const [status, setStatus] = createSignal("");
  /** このビューが現在表示中か（右ペインの AI チャットは表示中のみマウントする）。 */
  const [shown, setShown] = createSignal(false);
  const ai = src.ai?.() ?? null;

  const name = (s: ScreenInfo) => s.name[language];
  const current = () => screens.find((s) => s.id === choice.screen);
  // 同一 URL での不要なリロード防止や option 再構築後の選択維持のため、iframe・オーバーレイ・テーマ select は直接参照で制御する
  let stage!: HTMLElement;
  let theme!: HTMLSelectElement;
  const frame = (<iframe class="game-frame screens-frame" title={S.screens.frame} />) as HTMLIFrameElement;
  const picker: PartPicker = partPicker({ api: src.api, notify: src.notify, frame, current: () => current(), screens: () => screens, replaced: () => replaced, ai, shown });
  // ---- AI 提案ドラフトのプレビュー仮適用（「現在のプロジェクト | 案 A」切替） ----
  /** プレビューに仮適用可能な確認待ち AI 案（CSS または liminalia.json を変更している案。なければ null）。 */
  const draftCase = createMemo(() => ai?.draft() ?? null);
  const [draftOn, setDraftOn] = createSignal(false);
  /** 選択中の AI 案の CSS 変更が影響する他画面の表示名一覧。 */
  const [affected, setAffected] = createSignal<readonly string[]>([]);
  let draftAsked = 0;
  createEffect(
    () => {
      const d = draftCase();
      return d && draftOn() ? `${d.id}\u0001${d.stamp}` : "";
    },
    (key) => {
      const mine = ++draftAsked;
      const d = untrack(draftCase);
      if (key === "" || !d || !ai) {
        picker.previewDraft(null);
        setAffected([]);
        return;
      }
      const file = picker.cssFile();
      void Promise.all([file && d.files.includes(file) ? ai.draftFile(d.id, file) : null, d.files.includes("liminalia.json") ? ai.draftFile(d.id, "liminalia.json") : null]).then(
        ([cssPair, config]) => {
          if (mine !== draftAsked) return;
          let ui: UiConfig | null = null;
          try {
            ui = config?.theirs ? (((JSON.parse(config.theirs) as { ui?: UiConfig }).ui ?? {}) as UiConfig) : null;
          } catch {
            // 案の liminalia.json がパースできない場合は UI 設定のみ現在のプロジェクト値を維持する
            ui = null;
          }
          picker.previewDraft({ ui, css: cssPair?.theirs ?? null });
          const hit = affectedScreens(changedSelectors(cssPair?.base ?? "", cssPair?.theirs ?? ""), screens);
          setAffected(hit.filter((id) => id !== choice.screen).flatMap((id) => screens.find((s) => s.id === id)?.name[language] ?? []));
        },
        (e: unknown) => {
          if (mine !== draftAsked) return;
          src.notify(S.screens.loadFailed(errorText(e)));
          setDraftOn(false);
        },
      );
    },
  );
  // 会話内の確認カードで「CSS で表示」が押されたら選択案のプレビュー表示を有効化する
  ai?.onShowDraft(() => void setDraftOn(true));
  // 案が適用・破棄されるか別タスクへ切り替わったら現在のプロジェクト表示へ戻す
  createEffect(draftCase, (d) => {
    if (!d) setDraftOn(false);
  });
  const page = (
    <ScreensPage
      view={view()}
      status={status()}
      draft={draftCase()}
      draftOn={draftOn()}
      affected={affected()}
      setDraft={(on) => void setDraftOn(on)}
      frame={frame}
      picker={picker}
      stageRef={(e) => (stage = e)}
      themeRef={(e) => (theme = e)}
      pick={(id) => {
        const x = screens.find((s) => s.id === id);
        if (!x?.opens || x.id === choice.screen) return;
        // 「戻る」ナビゲーションで遷移前の画面へ戻れるよう履歴を記録する
        ctx.remember();
        change({ screen: x.id });
      }}
      change={(next) => change(next)}
      turn={() => change({ turned: !choice.turned })}
      english={() => change({ english: !choice.english })}
      openGame={src.openGame ? () => src.openGame?.() : undefined}
    />
  );

  /** 縦横反転設定を反映したプレビュー解像度を返す。 */
  const size = () => {
    const { width, height } = ctx.project().screen;
    return choice.turned ? { width: height, height: width } : { width, height };
  };

  function change(next: Partial<ScreensChoice>): void {
    if (next.screen !== undefined && next.screen !== choice.screen) picker.screenChanged();
    Object.assign(choice, next);
    writeChoice(choice);
    render();
    show();
  }

  /** 選択中の画面をプレビュー iframe に開く（URL が同一かつ force=false なら再読み込みしない）。 */
  function show(force = false): void {
    const s = current();
    if (!s?.opens) return;
    const url = gameUrl(screenPreviewUrl({ ...choice, state: s.states.includes(choice.state as never) ? choice.state : "filled" }, { screen: ctx.project().screen, bg: src.sampleBackground() }));
    const { width, height } = size();
    stage.style.setProperty("--screens-aspect", `${width} / ${height}`);
    stage.style.setProperty("--screens-ratio", String(width / height));
    if (!force && frame.getAttribute("src") === url) return;
    setStatus("");
    frame.setAttribute("src", url);
  }

  /** 画面リスト・サンプル状態・向き・テーマ選択肢の表示データを現在の選択状態で更新する。 */
  function render(): void {
    const s = current();
    const { portrait, other } = themesForScreen(themes, size());
    const option = (t: UiThemePreset) => ({ id: t.id, name: language === "en" ? t.nameEn : t.name });
    const usable = [...portrait, ...other];
    setView({
      // プレビュー可能な画面をカタログ順に並べ、プレビュー不可の画面は理由付きで末尾に配置する
      items: [...screens.filter((x) => x.opens), ...screens.filter((x) => !x.opens)].map((x) => {
        const by = replaced[x.id];
        return { id: x.id, name: name(x), current: x.id === choice.screen, opens: x.opens, by: by ?? null, why: !x.opens && x.why ? x.why[language] : null };
      }),
      states: STATES.map((st) => ({ st, pressed: st === choice.state || (st === "filled" && !s?.states.includes(choice.state as never)), disabled: st !== "filled" && !s?.states.includes(st as never) })),
      turnText: ctx.project().screen.height > ctx.project().screen.width ? S.screens.landscape : S.screens.portrait,
      turned: choice.turned,
      english: choice.english,
      light: usable.filter((t) => t.ui.system?.theme === "light").map(option),
      dark: usable.filter((t) => t.ui.system?.theme !== "light").map(option),
    });
    // テーマ option 要素の DOM 反映をフラッシュしてから現在選択中の value を設定する
    flush();
    theme.value = usable.some((t) => t.id === choice.theme) ? choice.theme : "";
  }

  window.addEventListener("message", (e: MessageEvent<ScreenPreviewReport>) => {
    if (!fromGame(e, frame.contentWindow) || e.data?.type !== "liminalia:screen-preview") return;
    const before = JSON.stringify(replaced);
    replaced = e.data.replaced;
    const issues = e.data.layout?.slice(0, 3).map((issue) => issue.kind === "overlap" ? S.regress.overlap(issue.label, issue.other) : issue.kind === "outside" ? S.regress.outside(issue.label) : S.regress.clipped(issue.label)) ?? [];
    setStatus(e.data.status === "failed" ? S.screens.failed(e.data.problems.join(S.listSep)) : issues.join(S.listSep));
    el.dataset.preview = e.data.status;
    if (JSON.stringify(replaced) !== before) render();
    if (e.data.status === "ready") picker.previewReady(e.data.page);
  });

  async function load(): Promise<void> {
    try {
      const [listed, themed] = await Promise.all([src.api.screens(), src.api.uiThemes()]);
      screens = listed;
      themes = themed;
    } catch (e) {
      src.notify(S.screens.loadFailed(errorText(e)));
      return;
    }
    // 保存されていた画面が存在しないかプレビュー不可であれば、開ける最初の画面を選択する
    if (!current()?.opens) choice.screen = screens.find((s) => s.opens)?.id ?? "";
    loaded = true;
    render();
    picker.screensLoaded();
    show();
  }

  // プロジェクト内テーマ（themes/<id>/theme.json）適用時は外部変更でテーマ一覧を再取得する（liminalia.json と CSS はプレイヤー側が自動更新する）
  followChanges(ctx, el, () => visible, () => {
    void picker.reload();
    void src.api.uiThemes().then((t) => {
      themes = t;
      render();
      if (themes.find((x) => x.id === choice.theme)?.local) show(true);
    }, (e: unknown) => src.notify(S.screens.loadFailed(errorText(e))));
  });

  ctx.handle({
    show: () => {
      visible = true;
      setShown(true);
      picker.show();
      if (!loaded) void load();
      else show();
    },
    hide: () => {
      visible = false;
      setShown(false);
      picker.hide();
    },
    flush: () => picker.flush(),
    // Undo 実行後は巻き戻された liminalia.json と画面情報をペイン側へ再読み込みする
    refresh: () => Promise.all([load(), picker.reload()]).then(() => undefined),
    navState: () => choice.screen,
    restoreNav: (state) => {
      if (typeof state === "string" && state !== choice.screen) change({ screen: state });
    },
  });
  return page;
}

/** 上部ツールバーと左サイドリストの描画データ。 */
interface ScreensBar {
  items: { id: string; name: string; current: boolean; opens: boolean; /** この画面を差し替えているプラグイン名（未差し替え時は null）。 */ by: string | null; why: string | null }[];
  states: { st: ScreenSampleState; pressed: boolean; disabled: boolean }[];
  turnText: string;
  turned: boolean;
  english: boolean;
  light: { id: string; name: string }[];
  dark: { id: string; name: string }[];
}

const SCREEN_GROUPS: { id: string; ids: ReadonlySet<string> }[] = [
  { id: "core", ids: new Set(["title", "message", "name", "glyph", "choice", "menuBar", "indicator"]) },
  { id: "system", ids: new Set(["menu", "saveload", "config", "backlog", "extra", "flowchart", "help", "confirm"]) },
  { id: "story", ids: new Set(["ending", "chapter", "chat", "items", "archive", "investigate", "map-choice", "cutin", "hud", "splash", "warning", "dialog", "input"]) },
];

function groupScreenItems(items: ScreensBar["items"]): { id: string; items: ScreensBar["items"] }[] {
  const placed = new Set<string>();
  const out = SCREEN_GROUPS.map((g) => {
    const matched = items.filter((x) => x.opens && g.ids.has(x.id));
    for (const x of matched) placed.add(x.id);
    return { id: g.id, items: matched };
  });
  out.push({ id: "other", items: items.filter((x) => !placed.has(x.id)) });
  return out.filter((g) => g.items.length > 0);
}

/** 「画面パーツとCSS」ビューのレイアウト（左画面リスト、上部ツールバー、中央プレビュー、右編集ペイン）。 */
export function ScreensPage(props: {
  /** 初回読み込み完了前は null（リストとツールバーを空表示にする）。 */
  view: ScreensBar | null;
  status: string;
  frame: HTMLIFrameElement;
  picker: PartPicker;
  stageRef(el: HTMLElement): void;
  themeRef(el: HTMLSelectElement): void;
  pick(id: string): void;
  change(next: Partial<ScreensChoice>): void;
  turn(): void;
  english(): void;
  openGame: (() => void) | undefined;
  /** 仮適用可能な AI 案（なければ null）、仮適用中フラグ、および案の CSS が影響する他画面名リスト。 */
  draft?: ScreenDraft | null;
  draftOn?: boolean;
  affected?: readonly string[];
  setDraft?(on: boolean): void;
}) {
  return (
    <>
      <nav class="screens-list" aria-label={S.screens.list}>
        <div class="screens-list-title">{S.screens.list}</div>
        <For each={groupScreenItems(props.view?.items ?? [])}>
          {(group) => (
            <div class="screens-group">
              <div class="screens-group-title">{S.screens.groups[group.id]!}</div>
              <For each={group.items}>
                {(x) => (
                  <button type="button" class="screens-item" data-screen={x.id} aria-current={x.current ? "true" : "false"} aria-disabled={x.opens ? undefined : "true"} onClick={() => props.pick(x.id)}>
                    <span class="screens-name">{x.name}</span>
                    {x.by ? (
                      <span class="game-flag" title={S.screens.pluginTitle(x.by)}>
                        {S.game.pluginScreen(x.by)}
                      </span>
                    ) : null}
                    {x.why ? <span class="screens-why">{x.why}</span> : null}
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </nav>
      <div class="game-right screens-right">
        <div class="game-bar screens-bar">
          <div class="segmented" role="group">
            <For each={props.view?.states ?? []}>
              {(st) => (
                <button type="button" class="seg" aria-pressed={st.pressed ? "true" : "false"} disabled={st.disabled} onClick={() => props.change({ state: st.st })}>
                  {S.screens.states[st.st]!}
                </button>
              )}
            </For>
          </div>
          <button type="button" class="ghost toggle screens-turn" aria-pressed={props.view?.turned ? "true" : "false"} onClick={() => props.turn()}>
            {props.view?.turnText ?? ""}
          </button>
          <button type="button" class="ghost toggle screens-english" aria-pressed={props.view?.english ? "true" : "false"} onClick={() => props.english()}>
            {S.screens.english}
          </button>
          <select class="screens-theme" aria-label={S.screens.theme} title={S.screens.theme} ref={(e) => props.themeRef(e)} onChange={(e) => props.change({ theme: e.currentTarget.value })}>
            <Show when={props.view}>
              {(v) => (
                <>
                  <option value="">{S.screens.themeCurrent}</option>
                  <Show when={v().light.length > 0}>
                    <optgroup label={S.screens.light}>
                      <For each={v().light}>{(t) => <option value={t.id}>{t.name}</option>}</For>
                    </optgroup>
                  </Show>
                  <Show when={v().dark.length > 0}>
                    <optgroup label={S.screens.dark}>
                      <For each={v().dark}>{(t) => <option value={t.id}>{t.name}</option>}</For>
                    </optgroup>
                  </Show>
                </>
              )}
            </Show>
          </select>
          {props.picker.toggle}
          <span class="screens-status" role="status">
            {props.status}
          </span>
          {/* 現在のプロジェクト表示と AI 提案ドラフト表示の切替トグル（CSS または UI 設定を変更した確認待ち案がある場合のみ） */}
          <Show when={props.draft}>
            {(d) => (
              <div class="segmented screens-draft" role="group" aria-label={S.screens.draftSwitch} style={{ "--agent-hue": String(d().hue) }}>
                <button type="button" class="seg" data-look="project" aria-pressed={props.draftOn ? "false" : "true"} onClick={() => props.setDraft?.(false)}>
                  {S.screens.draftProject}
                </button>
                <button type="button" class="seg" data-look="draft" aria-pressed={props.draftOn ? "true" : "false"} onClick={() => props.setDraft?.(true)}>
                  <i class="agents-dot" aria-hidden="true" />
                  {d().letter}
                </button>
              </div>
            )}
          </Show>
          {/* ゲーム設定ビューへ戻るリンクボタン（ヘッダーバー右端） */}
          <Show when={props.openGame}>
            {(go) => (
              <button type="button" class="ghost screens-back" onClick={() => go()()}>
                {S.screens.backToGame}
              </button>
            )}
          </Show>
        </div>
        <div class="game-stage screens-stage" ref={(e) => props.stageRef(e)}>
          {props.frame}
          {props.picker.overlay}
        </div>
        <Show when={props.draftOn ? props.draft : null}>
          {(d) => (
            <div class="screens-draft-note" style={{ "--agent-hue": String(d().hue) }}>
              <span class="agents-chip on sm agent">
                <i class="agents-dot" aria-hidden="true" />
                {S.screens.draftShowing(d().letter)}
              </span>
              <Show when={(props.affected?.length ?? 0) > 0}>
                <span>{S.screens.draftAffects((props.affected ?? []).join(S.listSep))}</span>
              </Show>
            </div>
          )}
        </Show>
      </div>
      {props.picker.panel}
    </>
  );
}
