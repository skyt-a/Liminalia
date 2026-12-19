import { createSignal, For, Show, untrack } from "solid-js";
import { AgentSettingsPage, createAgentSettings } from "./agent-settings.tsx";
import { SETTINGS_SECTIONS, type AgentSettingsSource, type SettingsSection } from "./agent-settings-shared.ts";
import { closeOnOutside, openDialog } from "./confirm-dialog.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * Studio 設定ダイアログ（「…」メニューの「Studio 設定」から開くモーダル。左ペインにカテゴリ一覧、右ペインに選択中カテゴリを表示）。
 * ゲーム出力には含まれないローカル環境専用の設定（.liminalia/studio.json およびブラウザ保存値）と、AI エージェント設定（agent-settings.tsx）を一元管理する。
 * 保存ボタンは設けず、各入力欄からのフォーカス離脱時や選択変更時に即時反映し、上部バーのテーマ切替や他画面の既存入力とも双方向に同期する。
 * 「AI を使う」トグルは左カテゴリ一覧内に配置し、オフの間は AI 関連カテゴリを非表示にする。
 */

/** Studio 設定ダイアログのセクション識別子（AI 関連セクションは agent-settings-shared.ts の SettingsSection）。 */
export type StudioSection = "display" | "editor" | "reviewer" | SettingsSection;
const BASE_SECTIONS = ["display", "editor", "reviewer"] as const;
const isAiSection = (id: StudioSection): id is SettingsSection => (SETTINGS_SECTIONS as readonly string[]).includes(id);

type ThemeName = "auto" | "light" | "dark";
const THEMES: readonly ThemeName[] = ["auto", "light", "dark"];

/** ダイアログオープン時の現在値と更新コールバック群（app/studio-settings.ts で構築。set は正規化・再読み込み後の値を返す）。 */
export interface StudioSettingsSource {
  /** 設定の保存または再読み込みに失敗した際のエラー通知コールバック。 */
  failed(e: unknown): void;
  /** Studio の配色テーマ設定（上部バーのテーマ切替ボタンと連動）。 */
  theme: { value(): ThemeName; set(theme: ThemeName): void };
  /** Studio の表示言語設定。switch() で反対側の言語へ切り替えて画面をリロードする（「…」メニューの言語切替と同等）。 */
  language: { value: "ja" | "en"; switch(): Promise<void> };
  /**
   * 「AI を使う」の有効・無効設定。制限モードやブラウザ単体版など利用不可の環境では null となり、トグルと AI セクションを非表示にする。
   * set() は反映後に画面をリロードし、書き込み失敗時は reject する。settings は AI セクション用のデータソース（オフ時は null）。
   */
  ai: { enabled: boolean; set(enabled: boolean): Promise<void>; failed(e: unknown): void; settings: AgentSettingsSource | null } | null;
  /** レビューコメントの投稿者名（未設定時は OS または git のユーザー名）。 */
  reviewer: { value: string; set(name: string): Promise<string> };
  /** 目標文字数の入力値（未設定時は空文字）。 */
  goal: { value: string; set(text: string): Promise<string> };
  /** TODO コメントとして検出するキーワード一覧の文字列。 */
  todoWords: { value: string; set(text: string): Promise<string> };
}

/** Studio 設定ダイアログを開く（section は初期表示カテゴリ。AI 無効時に AI カテゴリが指定された場合は先頭カテゴリへフォールバックする）。 */
export function openStudioSettings(src: StudioSettingsSource, section?: StudioSection): Promise<void> {
  return openDialog<void>((_answer, cancel) => <StudioSettingsDialog src={src} section={section} close={cancel} />, {
    fallback: undefined,
    back: true,
    // スペースキー押下でトグルスイッチが誤作動してリロードされないよう、初期フォーカスは選択中カテゴリ項目に当てる
    focus: (dialog) => dialog.querySelector<HTMLElement>(".agents-set-item.on"),
  });
}

export function StudioSettingsDialog(props: { src: StudioSettingsSource; section?: StudioSection | undefined; close(): void }) {
  const T = S.studioSettings;
  const src = untrack(() => props.src);
  const ai = src.ai;
  // ダイアログを開いた時点で AI 設定の状態を初期化する（AI 無効時は生成しない）
  const settings = ai?.settings ? createAgentSettings(ai.settings) : null;
  const first = untrack(() => props.section) ?? "display";
  const [section, setSection] = createSignal<StudioSection>(isAiSection(first) && !settings ? "display" : first);
  let page: HTMLElement | undefined;
  /** 表示カテゴリを切り替え、右ペインのスクロール位置を先頭へ戻す。 */
  const show = (id: StudioSection) => {
    setSection(id);
    if (page) page.scrollTop = 0;
  };
  const [reviewer, setReviewer] = createSignal(src.reviewer.value);
  const [goal, setGoal] = createSignal(src.goal.value);
  const [words, setWords] = createSignal(src.todoWords.value);
  const [switching, setSwitching] = createSignal(false);
  /** 「AI を使う」トグルの表示状態（楽観的に即時反映し、保存失敗時は元の値へ戻す）。 */
  const [aiOn, setAiOn] = createSignal(ai?.enabled ?? false);
  /** フィールド変更を保存し、正規化済みの返却値を入力欄へ反映するヘルパー。 */
  const save = (write: () => Promise<string>, put: (value: string) => void) => void write().then(put, (e: unknown) => src.failed(e));
  const toggleAi = (box: HTMLInputElement) => {
    if (!ai) return;
    const on = box.checked;
    setAiOn(on);
    setSwitching(true);
    // AI の有効・無効切替時は画面全体をリロードする（保存失敗時はトグルを元に戻してエラーを通知）
    ai.set(on).catch((e: unknown) => {
      setAiOn(!on);
      setSwitching(false);
      ai.failed(e);
    });
  };
  const switchLanguage = (select: HTMLSelectElement) => {
    if (select.value === src.language.value) return;
    setSwitching(true);
    // 表示言語の切替時は画面全体をリロードする（失敗時は select の選択値を元に戻してエラーを通知）
    src.language.switch().catch((e: unknown) => {
      select.value = src.language.value;
      setSwitching(false);
      src.failed(e);
    });
  };
  const title = (id: StudioSection) => (isAiSection(id) ? S.agents.set.sections[id]! : T.sections[id]);
  const Item = (p: { id: StudioSection; sub?: boolean }) => (
    <button type="button" class={["agents-set-item", { on: section() === p.id, sub: !!p.sub }]} data-section={p.id} aria-current={section() === p.id ? "true" : "false"} onClick={() => show(p.id)}>
      <span>{title(p.id)}</span>
      <Show when={isAiSection(p.id) && settings && settings.count(p.id) > 0}>
        <span class="agents-set-count">{isAiSection(p.id) && settings ? settings.count(p.id) : 0}</span>
      </Show>
    </button>
  );
  /** ローカル専用セクションの見出し行（「ローカル設定」バッジを添える）。 */
  const Head = (p: { id: StudioSection }) => (
    <div class="agents-pgt">
      <h1 class="agents-set-title">{title(p.id)}</h1>
      <span class="spacer" />
      <span class="agents-small agents-mut studio-settings-local" title={T.note}>
        {T.local}
      </span>
    </div>
  );
  return (
    <dialog
      class="dialog studio-settings"
      aria-labelledby="studio-settings-title"
      onMouseDown={closeOnOutside}
      // Esc で閉じる際に入力中フィールドの blur を発火させ、未確定の change イベントを保存させる
      onCancel={(e) => (e.currentTarget.querySelector<HTMLElement>(":focus") ?? undefined)?.blur()}
    >
      <aside class="agents-pane list agents-set-toc">
        <div class="agents-phd">
          <span class="agents-phd-title" id="studio-settings-title">
            {T.title}
          </span>
        </div>
        <nav class="agents-set-nav" aria-label={T.title}>
          <For each={BASE_SECTIONS}>{(id) => <Item id={id} />}</For>
          <Show when={ai}>
            <hr class="agents-hr" />
            <label class={["agents-set-use", "agent-ai-switch", { on: aiOn() }]} title={S.agents.useTitle}>
              <Icon name="spark" />
              <b>{T.ai}</b>
              <input type="checkbox" role="switch" class="agents-tg-input" checked={aiOn()} disabled={switching()} onChange={(e) => toggleAi(e.currentTarget)} />
            </label>
            <Show when={settings}>
              <For each={SETTINGS_SECTIONS.filter((id) => id !== "storage" || !settings?.ctx.src.api.phoneLan)}>{(id) => <Item id={id} sub />}</For>
            </Show>
          </Show>
        </nav>
      </aside>
      <main class="agents-pane mid agents-set-page" aria-label={title(section())}>
        <button type="button" class="ghost icon-btn studio-settings-close" title={T.close} aria-label={T.close} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
        <div class="agents-pg" data-section={section()} ref={(el) => (page = el)}>
          <Show when={section() === "display"}>
            <Head id="display" />
            <section class="proj-section is-settings">
              <label class="proj-field">
                <span class="proj-label">{T.theme}</span>
                <select class="studio-settings-theme" value={src.theme.value()} onChange={(e) => src.theme.set(e.currentTarget.value as ThemeName)}>
                  <For each={THEMES}>{(v) => <option value={v}>{S.theme[v]}</option>}</For>
                </select>
              </label>
              <label class="proj-field">
                <span class="proj-label">{T.language}</span>
                <select class="studio-settings-language" value={src.language.value} disabled={switching()} onChange={(e) => switchLanguage(e.currentTarget)}>
                  <option value="ja">{T.languages.ja}</option>
                  <option value="en">{T.languages.en}</option>
                </select>
              </label>
            </section>
          </Show>
          <Show when={section() === "editor"}>
            <Head id="editor" />
            <section class="proj-section is-settings">
              <label class="proj-field">
                <span class="proj-label">{T.goal}</span>
                <input
                  type="number"
                  class="mono"
                  min={1}
                  step={1000}
                  placeholder={T.goalNone}
                  value={goal()}
                  onInput={(e) => setGoal(e.currentTarget.value)}
                  onChange={(e) => save(() => src.goal.set(e.currentTarget.value), setGoal)}
                />
              </label>
              <label class="proj-field">
                <span class="proj-label">{T.todoWords}</span>
                <input type="text" class="mono" value={words()} onInput={(e) => setWords(e.currentTarget.value)} onChange={(e) => save(() => src.todoWords.set(e.currentTarget.value), setWords)} />
              </label>
            </section>
          </Show>
          <Show when={section() === "reviewer"}>
            <Head id="reviewer" />
            <section class="proj-section is-settings">
              <label class="proj-field">
                <span class="proj-label">{T.reviewer}</span>
                <input
                  type="text"
                  maxlength={100}
                  value={reviewer()}
                  onInput={(e) => setReviewer(e.currentTarget.value)}
                  onChange={(e) => save(() => src.reviewer.set(e.currentTarget.value.trim()), setReviewer)}
                />
              </label>
            </section>
          </Show>
          <Show when={settings}>
            {(made) => (
              <Show when={isAiSection(section())}>
                <AgentSettingsPage settings={made()} section={section() as SettingsSection} />
              </Show>
            )}
          </Show>
        </div>
      </main>
    </dialog>
  );
}
