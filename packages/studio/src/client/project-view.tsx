import { DATA_TEXT_PREFIX, expandExtra, LANGUAGE_NAMES, uiTranslationText, type ExtraCg, type ExtraConfig, type TranslationEntry, type TranslationFile } from "@liminalia/lang";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { ProjectSettings, TranslationStatus, TranslationView } from "../protocol.ts";
import type { Api } from "./api.ts";
import { Icon } from "./ui/icon.tsx";
import { settingsGroups, settingsPathLabel, type SettingsPage } from "./project-settings.tsx";
import { PartSync } from "./part-sync.ts";
import { S } from "./strings.ts";
import { errorText } from "./errors.ts";
import { followChanges } from "./view-sources.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";
import { withPathPicker, type PathChoices } from "./path-picker.tsx";
import { ProjectHome, type ProjectHomeData } from "./project-home.tsx";

/** プロジェクトビューが Studio 本体から受け取る依存インターフェース。 */
export interface ProjectSource {
  api: Api;
  notify(text: string): void;
  /** liminalia.json の変更履歴を開き、選択したリビジョンへ戻せるようにする。 */
  history?(): void;
  editConfig?(): void;
  open(file: string, line: number): void;
  /** 種別ごとのアセット候補一覧を返す。 */
  assets(): Record<string, string[]>;
  /** アセットのプレビュー用 URL（CG サムネイルなど）を返す。 */
  assetUrl(kind: string, path: string): string;
  /** ジャンプ先候補（ファイル名および「ファイル#ラベル」）を返す。 */
  targets(): string[];
  /** プロジェクト設定の変更後にサーバー状態を再読み込みする。 */
  reload(): Promise<void>;
  /** プロジェクト設定の保存時にアイコン変更の可能性を通知する。 */
  iconChanged(): void;
  /** 構文チェック・フォーマット設定（check / fmt）の変更時にエディタ診断を再取得する。 */
  checkChanged?(): void;
  /** 多言語翻訳タブを表示するか。minimal 構成では i18n-toolkit プラグイン導入時に有効になる。 */
  i18nEnabled?: boolean;
  /** プロジェクトホーム（概要タブ）のデータと遷移操作。指定時は先頭に「概要」タブを追加し初期表示する。 */
  home?(): ProjectHomeData;
}

/** プロジェクトビューのセクション種別（概要、基本、おまけ、翻訳、書き出し）。 */
export type ProjectSection = "home" | "basic" | "extra" | "i18n" | "build";

/** 指定した設定項目を開くカスタムイベント名。detail には "build.encrypt" などの設定パスを渡す。 */
export const SHOW_SETTING_EVENT = "liminalia:show-setting";

/** プロジェクトビューへ切り替え、指定パスの設定項目までスクロールしてハイライトする。 */
export function openProjectSetting(setSurface: (surface: string) => void, path: string): void {
  setSurface("project");
  setTimeout(() => window.dispatchEvent(new CustomEvent(SHOW_SETTING_EVENT, { detail: path })), 0);
}
const SECTIONS: readonly ProjectSection[] = ["home", "basic", "extra", "i18n", "build"];
const P = S.project;
const PAGE = 100;
/** ジャンプ先候補の datalist 要素 ID。 */
const TARGETS_ID = "proj-targets";

/** 連続入力をデバウンスして保存するためのインターフェース。 */
export interface Saver {
  schedule(): void;
  /** 保留中の保存処理を即座に実行し、完了まで待機する。 */
  flush(): Promise<void>;
}

/** 翻訳一覧のフィルタ・検索クエリ・ページ状態。外部変更による再読み込み時も同一言語なら維持する。 */
export interface TranslationListState {
  lang: string;
  filter: "all" | "todo" | "changed";
  kind: "lines" | "ui";
  query: string;
  page: number;
}

/** 現在表示中のセクションデータ。セクション切替や再読み込みのたびに再構築する。 */
export type ProjectContent =
  | { kind: "home" }
  | { kind: "settings"; page: SettingsPage; settings: ProjectSettings; saver: Saver; targets: string[] }
  | { kind: "extra"; extra: ExtraConfig; shown: string[]; saver: Saver; assets: Record<string, string[]>; targets: string[] }
  | { kind: "i18n"; status: TranslationStatus; lang: string | null };

/** 翻訳セクションで選択中の言語に対応する翻訳データ。 */
export interface TranslationLines {
  lang: string;
  view: TranslationView;
  saver: Saver;
  /** 直前に同じ言語を開いていた際の一覧フィルタ状態。 */
  kept: TranslationListState | null;
}

/**
 * Studio 標準の「プロジェクト」タブを構築する。UI 設定以外のプロジェクト全体の設定を扱う。
 * - 基本・書き出し: liminalia.json のタイトル、ID、解像度、開始位置、セーブ、ディレクトリ構成、ビルド設定。再起動が必要な項目を変更した場合はバナーで案内する。
 * - おまけ: liminalia.json の extra（CG、回想、音楽、実績など）の定義。
 * - 翻訳: languages と lang/<言語>.json の管理。シナリオ更新時は新規行が空訳で追加される。
 * 編集内容は読み込み時のハッシュ付きで即時保存し、外部変更と競合した場合は part-sync.ts の 3-way マージで統合して再読み込みする。
 */
export function projectView(src: ProjectSource): BuiltinView {
  const screen: Screen = { component: (p) => <ProjectScreen screen={p} src={src} />, class: ["proj-view"] };
  const view: BuiltinView = {
    id: "project",
    title: S.projectView,
    screen,
  };
  return view;
}

/** プロジェクトビューのルートコンポーネント（コンテナは section.view-surface.proj-view）。 */
export function ProjectScreen(props: { screen: ScreenProps; src: ProjectSource }) {
  const src = props.src;
  const [section, setSection] = createSignal<ProjectSection>(src.home ? "home" : "basic");
  const [content, setContent] = createSignal<ProjectContent | null>(null);
  const [lines, setLines] = createSignal<TranslationLines | null>(null);
  /** 再起動が必要な設定を変更したか。再読み込みするまでバナーを表示し続ける。 */
  const [needsRestart, setNeedsRestart] = createSignal(false);
  let body: HTMLElement | null = null;
  /** 非同期読み込みの世代番号。読み込み中に別セクションへ切り替わった場合、古い結果を破棄する。 */
  let seq = 0;
  const fail = (e: unknown) => src.notify(P.failed(errorText(e)));

  // ビルド画面などからの遷移要求を受け、該当セクションを開いて対象項目へスクロール・ハイライトする
  const showSetting = (e: Event) => {
    const path = String((e as CustomEvent).detail ?? "");
    show(path.startsWith("build.") ? "build" : "basic");
    let tries = 0;
    const find = () => {
      const field = body?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
      if (!field) {
        if (++tries < 60) requestAnimationFrame(find);
        return;
      }
      // 折りたたまれた「詳細設定」内の項目であれば展開する
      const details = field.closest("details");
      if (details) details.open = true;
      field.scrollIntoView({ block: "center" });
      field.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true });
      field.classList.remove("is-flash");
      void field.offsetWidth;
      field.classList.add("is-flash");
    };
    requestAnimationFrame(find);
  };
  window.addEventListener(SHOW_SETTING_EVENT, showSetting);

  function show(next: ProjectSection): void {
    // セクション切替前に未保存の変更をフラッシュする
    for (const f of flushers) void f();
    flushers = [];
    unchanged = null;
    setSection(next);
    setContent(null);
    setLines(null);
    if (next === "home") {
      setContent({ kind: "home" });
      return;
    }
    if (next === "basic" || next === "build") void settingsSection(next);
    if (next === "extra") void extraSection();
    if (next === "i18n") void i18nSection();
  }

  /** 外部変更とマージして保存した旨を通知し、現在のセクションを再読み込みする。 */
  const reread = () => {
    src.notify(S.merge.mergedSaved);
    setTimeout(() => show(section()), 0);
  };

  /** 連続入力中は待機し、入力が落ち着いた時点で保存関数を実行するデバウンサを生成する。 */
  const debounce = (fn: () => Promise<void>, ms = 400): Saver => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: Promise<void> | null = null;
    const run = () => {
      timer = null;
      pending = fn().catch(fail);
    };
    return {
      schedule: () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(run, ms);
      },
      flush: async () => {
        if (timer) {
          clearTimeout(timer);
          run();
        }
        await pending;
      },
    };
  };
  let flushers: (() => Promise<void>)[] = [];
  /**
   * 表示中セクションのデータがディスク上の最新内容と一致するか判定する関数。
   * 自身が保存した変更も開発サーバーのファイル監視イベント経由で通知されるため、内容が同一なら再描画をスキップして折りたたみ状態やスクロール位置を維持する。
   */
  let unchanged: (() => Promise<boolean>) | null = null;
  /** エクスポートやインポートの前に保留中の保存処理をすべて完了させる。 */
  const flushAll = async () => {
    for (const f of flushers) await f();
  };

  // ---- 基本・書き出し（liminalia.json トップレベル設定） ----

  async function settingsSection(page: SettingsPage): Promise<void> {
    const token = ++seq;
    let read: { settings: ProjectSettings; hash: string; restart?: boolean };
    try {
      read = await src.api.settings();
    } catch (e) {
      return fail(e);
    }
    if (token !== seq) return;
    // Undo 等で起動時の設定値に戻った場合は再起動案内バナーを消す
    if (read.restart !== undefined) setNeedsRestart(read.restart);
    const settings = structuredClone(read.settings);
    let restart: boolean | null = null;
    const part = new PartSync<ProjectSettings>(
      {
        name: "liminalia.json",
        write: async (value, baseHash) => {
          const r = await src.api.setSettings(value, baseHash ?? "");
          if (r.ok) restart = r.restart;
          return r;
        },
        describe: settingsPathLabel,
        merged: () => reread(),
      },
      read.settings,
      read.hash,
    );
    /** 保存前後で構文チェック・フォーマット設定が変化したか判定するためのスナップショット。 */
    let checkWas = JSON.stringify([settings.check, settings.fmt]);
    const saver = debounce(async () => {
      restart = null;
      await part.save(settings);
      src.iconChanged();
      const checkNow = JSON.stringify([settings.check, settings.fmt]);
      if (checkNow !== checkWas) {
        checkWas = checkNow;
        src.checkChanged?.();
      }
      if (restart !== null && restart !== needsRestart()) setNeedsRestart(restart);
    });
    flushers = [saver.flush];
    unchanged = async () => {
      const now = await src.api.settings();
      if (now.hash !== part.known) return false;
      if (now.restart !== undefined) setNeedsRestart(now.restart);
      return true;
    };
    setContent({ kind: "settings", page, settings, saver, targets: src.targets() });
  }

  // ---- おまけ ----

  async function extraSection(): Promise<void> {
    const token = ++seq;
    let extra: ExtraConfig;
    let shown: string[];
    let hash: string;
    try {
      ({ extra, shown, hash } = await src.api.extra());
    } catch (e) {
      return fail(e);
    }
    if (token !== seq) return;
    const part = new PartSync<ExtraConfig>(
      {
        name: "liminalia.json",
        write: (value, baseHash) => src.api.setExtra(value, baseHash ?? ""),
        describe: (path) => P.extraKinds[path[0] ?? ""] ?? P.sections.extra!,
        merged: () => reread(),
      },
      extra,
      hash,
    );
    const saver = debounce(() => part.save(extra));
    flushers = [saver.flush];
    unchanged = async () => (await src.api.extra()).hash === part.known;
    setContent({ kind: "extra", extra, shown, saver, assets: src.assets(), targets: src.targets() });
  }

  // ---- 翻訳 ----

  let currentLang: string | null = null;
  /** 翻訳一覧のフィルタ・検索・ページ状態。外部変更による再読み込み時も同一言語なら引き継ぐ。 */
  let listState: TranslationListState | null = null;

  async function i18nSection(): Promise<void> {
    const token = ++seq;
    let status: TranslationStatus;
    try {
      status = await src.api.translationStatus();
    } catch (e) {
      return fail(e);
    }
    if (token !== seq) return;
    const languages = status.languages.length > 0 ? status.languages : ["ja"];
    const others = languages.slice(1);
    if (!currentLang || !others.includes(currentLang)) currentLang = others[0] ?? null;
    const lang = currentLang;
    setLines(null);
    setContent({ kind: "i18n", status, lang });
    if (!lang) return;
    let view: TranslationView;
    try {
      view = await src.api.translation(lang);
    } catch (e) {
      return fail(e);
    }
    if (token !== seq) return;
    const file: TranslationFile = view.file;
    const where = view.where;
    // シナリオと同期済みの翻訳データは、実際に訳文を編集したときのみ保存する（開いただけで書き込まない）
    const part = new PartSync<TranslationFile>(
      {
        name: `${lang}.json`,
        write: async (value, baseHash) => {
          const r = await src.api.writeTranslation(lang, value, baseHash);
          return r.ok ? r : { ok: false, current: { value: r.current.value.file, hash: r.current.hash } };
        },
        describe: (path) => {
          const [group, key] = path;
          if (group === "lines" && key) {
            const at = where[key];
            return `${at ? `${at.file}:${at.line} ` : ""}${file.lines?.[key]?.source ?? key}`;
          }
          if (group === "speakers" && key) return `${P.speakers} ${key}`;
          if (group === "ui" && key) return `${P.uiTexts} ${key}`;
          return `${lang}.json`;
        },
        merged: () => reread(),
      },
      view.file,
      view.hash,
    );
    const saver = debounce(() => part.save(file));
    flushers = [saver.flush];
    setLines({ lang, view, saver, kept: listState?.lang === lang ? listState : null });
  }

  const setLanguages = async (status: TranslationStatus, change: (list: string[]) => string[]) => {
    try {
      await src.api.updateList((list, hash) => src.api.setLanguages(list, hash), status.languages, status.hash, change);
      await i18nSection();
    } catch (e) {
      fail(e);
    }
  };

  const act: ProjectActions = {
    pick: (s) => {
      if (s !== section()) props.screen.remember();
      show(s);
    },
    bodyRef: (e) => (body = e),
    reload: () => void src.reload(),
    iconUrl: (path) => src.api.iconUrl(path, Date.now()),
    assetUrl: (kind, path) => src.assetUrl(kind, path),
    exportVoiceScript: async () => {
      try {
        const r = await src.api.exportVoiceScript();
        src.notify(P.voiceScriptDone(r.folder, r.lines, r.missing));
      } catch (e) {
        fail(e);
      }
    },
    exportProofScript: async (format) => {
      try {
        const r = await src.api.exportScript(format);
        src.notify(P.proofScriptDone(r.folder, r.files, r.lines));
      } catch (e) {
        fail(e);
      }
    },
    pickLanguage: (l) => {
      currentLang = l;
      void i18nSection();
    },
    addLanguage: (status, add) => {
      const source = status.languages[0] ?? "ja";
      // 言語リストが空の場合は原文言語（デフォルトは ja）を先頭に入れてから追加する
      if (add) void setLanguages(status, (list) => [...(list.length > 0 ? list : [source]), ...(list.includes(add) ? [] : [add])]);
      currentLang = add || currentLang;
    },
    removeLanguage: (status, l) => void setLanguages(status, (list) => list.filter((x) => x !== l)),
    setSource: (status, next) => void setLanguages(status, (list) => [next, ...list.slice(1).filter((l) => l !== next)]),
    exportTranslation: async (lang, format) => {
      try {
        await flushAll();
        const r = await src.api.exportTranslation(lang, format);
        src.notify(P.exported(r.path));
      } catch (e) {
        fail(e);
      }
    },
    importTranslation: async (lang, f) => {
      try {
        await flushAll();
        const r = await src.api.importTranslation(lang, await f.text());
        src.notify(P.imported(r.applied, r.changedSource, r.rejected?.length ?? 0));
        void i18nSection();
      } catch (e) {
        fail(e);
      }
    },
    keepList: (state) => (listState = state),
    open: (file, line) => src.open(file, line),
  };

  const page = (
    <ProjectPage
      section={section()}
      content={content()}
      lines={lines()}
      needsRestart={needsRestart()}
      history={src.history ? () => src.history?.() : undefined}
      editConfig={src.editConfig ? () => src.editConfig?.() : undefined}
      i18nEnabled={src.i18nEnabled}
      home={src.home}
      act={act}
    />
  );

  /** 外部ファイル変更イベント時の処理。保留中の保存をフラッシュし、ディスク内容と差分がある場合のみ再読み込みする。 */
  async function followed(): Promise<void> {
    await flushAll();
    if (!visible) return;
    const shown = section();
    const check = unchanged;
    const token = seq;
    // 確認中にセクション切替や新規読み込みが発生した場合は、遷移先側の読み込みに任せて中断する
    if (check && (await check().catch(() => false))) return;
    if (token !== seq || shown !== section() || !visible) return;
    show(shown);
  }

  /** このビューが表示中かどうか。外部変更による再読み込みは表示中のみ行う。 */
  let visible = false;
  // 別アプリや AI、別ウィンドウで liminalia.json や翻訳ファイルが更新されたら、未保存分をフラッシュして再読み込みする。
  // 古いベースから保存した場合も part-sync.ts で 3-way マージされる
  followChanges(props.screen, props.screen.host, () => visible, () => void followed().catch(fail));

  // 初回読み込みはマウント直後の show コールバックで行う
  props.screen.handle({
    show: () => {
      visible = true;
      show(section());
    },
    hide: () => {
      visible = false;
    },
    flush: async () => {
      for (const f of flushers) await f();
    },
    refresh: () => show(section()),
    // 履歴ナビゲーション（戻る・進む）用に現在のセクションを保存・復元する
    navState: () => ({ section: section() }),
    restoreNav: (state) => {
      const next = (state as { section?: ProjectSection } | null)?.section;
      const allowed = src.i18nEnabled === false ? SECTIONS.filter((s) => s !== "i18n") : SECTIONS;
      if (next && allowed.includes(next)) show(next);
    },
  });
  return page;
}

/** ProjectPage から呼び出されるプロジェクト画面のアクション群。 */
export interface ProjectActions {
  pick(section: ProjectSection): void;
  bodyRef(el: HTMLElement): void;
  /** プロジェクトを再読み込みする。 */
  reload(): void;
  iconUrl(path: string): string;
  assetUrl(kind: string, path: string): string;
  exportVoiceScript(): Promise<void>;
  exportProofScript(format: "text" | "html"): Promise<void>;
  pickLanguage(lang: string): void;
  addLanguage(status: TranslationStatus, lang: string): void;
  removeLanguage(status: TranslationStatus, lang: string): void;
  setSource(status: TranslationStatus, lang: string): void;
  exportTranslation(lang: string, format: "csv" | "xliff"): Promise<void>;
  importTranslation(lang: string, file: File): Promise<void>;
  /** 翻訳一覧のフィルタ・検索状態を記録し、同一言語の再読み込み時に維持する。 */
  keepList(state: TranslationListState): void;
  open(file: string, line: number): void;
}

export interface ProjectPageProps {
  section: ProjectSection;
  /** 読み込み済みのセクションデータ。読み込み完了前は null。 */
  content: ProjectContent | null;
  /** 翻訳セクションで読み込み済みの翻訳データ。 */
  lines: TranslationLines | null;
  needsRestart: boolean;
  history: (() => void) | undefined;
  editConfig: (() => void) | undefined;
  i18nEnabled?: boolean | undefined;
  home?: (() => ProjectHomeData) | undefined;
  act: ProjectActions;
}

/** プロジェクト画面のメインレイアウト（ヘッダーバーと選択中セクション）。 */
export function ProjectPage(props: ProjectPageProps) {
  const sections = () =>
    SECTIONS.filter((s) => (s !== "home" || !!props.home) && (s !== "i18n" || props.i18nEnabled !== false));
  return (
    <>
      <div class="proj-bar">
        <h2 class="page-title">{S.projectView}</h2>
        <div class="segmented" role="group" aria-label={S.projectView}>
          <For each={sections()}>
            {(s) => (
              <button type="button" class="seg" aria-pressed={s === props.section ? "true" : "false"} onClick={() => props.act.pick(s)}>
                {P.sections[s]!}
              </button>
            )}
          </For>
        </div>
        <Show when={props.editConfig}>
          <button type="button" class="ghost config-editor-open" onClick={() => props.editConfig?.()}>
            liminalia.json
          </button>
        </Show>
        <Show when={props.history}>
          <button type="button" class="ghost view-history" title={S.history.openTitle} onClick={() => props.history?.()}>
            {S.history.open}
          </button>
        </Show>
      </div>
      <div class="proj-scroll">
        <div class="proj-body" ref={(e) => props.act.bodyRef(e)}>
          <Show when={props.content} keyed>
            {(c) =>
              c.kind === "home" && props.home ? (
                <ProjectHome data={props.home()} />
              ) : c.kind === "settings" ? (
                <SettingsBody data={c} needsRestart={props.needsRestart} act={props.act} />
              ) : c.kind === "extra" ? (
                <ExtraBody data={c} act={props.act} />
              ) : c.kind === "i18n" ? (
                <>
                  {translationHead(c.status, c.lang, props.act)}
                  {c.lang ? null : <p class="proj-empty">{P.noLanguages}</p>}
                  <Show when={props.lines} keyed>
                    {(l) => <TranslationBody data={l} act={props.act} />}
                  </Show>
                </>
              ) : null
            }
          </Show>
        </div>
      </div>
    </>
  );
}

const targetList = (targets: readonly string[]) => (
  <datalist id={TARGETS_ID}>
    <For each={targets}>{(t) => <option value={t} />}</For>
  </datalist>
);

// ---- 基本・書き出し ----

/** 基本・書き出し設定パネル。各入力要素は初期値で非制御描画し、表示対象フィールドの構成が変わったときのみ全体を再構築する。 */
function SettingsBody(props: { data: Extract<ProjectContent, { kind: "settings" }>; needsRestart: boolean; act: ProjectActions }) {
  const [rev, setRev] = createSignal(0);
  /** 「詳細設定」を展開中か。フィールド構成の変化で再描画しても展開状態を維持する。 */
  let advancedOpen = false;
  /** スクロール位置とフォーカス中の入力要素（フィールド内のインデックス）を保持したままフォームを再構築する。 */
  const rerender = () => {
    const active = document.activeElement;
    const field = active instanceof HTMLElement ? active.closest<HTMLElement>(".proj-field[data-path]") : null;
    const controls = (el: Element) => [...el.querySelectorAll<HTMLElement>("input, select, textarea, button")];
    const at = field ? controls(field).indexOf(active as HTMLElement) : -1;
    const scroller = scrollParent(field ?? document.querySelector(".proj-field"));
    const top = scroller?.scrollTop ?? 0;
    setRev((n) => n + 1);
    const restore = () => {
      if (scroller) scroller.scrollTop = top;
      if (!field || at < 0) return;
      const again = document.querySelector<HTMLElement>(`.proj-field[data-path="${CSS.escape(field.dataset.path!)}"]`);
      if (again) controls(again)[at]?.focus({ preventScroll: true });
    };
    restore();
    requestAnimationFrame(restore);
  };
  const scripts = () =>
    props.data.page === "build"
      ? [
          (
            <section class="proj-section">
              <div class="proj-section-head">
                <h3>{P.voiceScript}</h3>
                <button type="button" onClick={() => void props.act.exportVoiceScript()}>
                  {P.voiceScriptExport}
                </button>
              </div>
            </section>
          ) as HTMLElement,
          (<ProofScript act={props.act} />) as HTMLElement,
        ]
      : undefined;
  const groups = createMemo(() => {
    rev();
    return settingsGroups(props.data.page, {
      settings: props.data.settings,
      changed: () => props.data.saver.schedule(),
      rerender,
      advancedOpen,
      advancedToggled: (open) => (advancedOpen = open),
      targetsId: TARGETS_ID,
      iconUrl: (path) => props.act.iconUrl(path),
      ...(scripts() ? { beforeAdvanced: scripts()! } : {}),
      browse: (kind) => {
        const base = kind === "asset" || kind === "assetdir" ? "assets" : "project";
        const directories = kind === "dir" || kind === "plugin" || kind === "assetdir";
        const source: PathChoices = { base, directories };
        // プロジェクト内ディレクトリをプラグイン指定形式（"./..."）へ整形する
        return kind === "plugin" ? { source, map: (p) => (p === "." ? "." : `./${p}`) } : { source };
      },
    });
  });
  return (
    <>
      {targetList(props.data.targets)}
      <Show when={props.needsRestart}>
        <div class="proj-banner">
          <span>{P.settingsRestart}</span>
          <span class="spacer" />
          <button type="button" class="primary" onClick={() => props.act.reload()}>
            {P.restart}
          </button>
        </div>
      </Show>
      {groups()}
    </>
  );
}

/** 指定要素を内包する縦スクロール可能な親要素を返す。存在しなければ null。 */
function scrollParent(el: Element | null): HTMLElement | null {
  for (let e = el?.parentElement ?? null; e; e = e.parentElement) {
    if (e.scrollHeight > e.clientHeight && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e;
  }
  return null;
}

/** 校正用テキスト・HTML の書き出しセクション。 */
function ProofScript(props: { act: ProjectActions }) {
  let format: HTMLSelectElement | null = null;
  return (
    <section class="proj-section">
      <div class="proj-section-head">
        <h3>{P.proofScript}</h3>
        <select aria-label={P.proofScriptFormat} ref={(e) => (format = e)}>
          <option value="text">{P.proofScriptText}</option>
          <option value="html">{P.proofScriptHtml}</option>
        </select>
        <button type="button" onClick={() => void props.act.exportProofScript(format?.value === "html" ? "html" : "text")}>
          {P.voiceScriptExport}
        </button>
      </div>
    </section>
  );
}

// ---- おまけ ----

/**
 * おまけ設定パネル（フローチャートおよび CG、回想、音楽、章、用語、実績リスト）。
 * 各入力欄は初期値で描画して編集時に extra へ直接書き込み、並び順や表示項目が変わったときのみ全体を再構築する。
 */
type ExtraFilter = "all" | ExtraKind | "flowchart";

function ExtraBody(props: { data: Extract<ProjectContent, { kind: "extra" }>; act: ProjectActions }) {
  const [rev, setRev] = createSignal(0);
  const [filter, setFilter] = createSignal<ExtraFilter>("all");
  const content = createMemo(() => {
    rev();
    return extraContent(props.data, props.act, () => setRev((n) => n + 1), filter(), setFilter);
  });
  return <>{content()}</>;
}

type ExtraKind = "cg" | "replay" | "music" | "chapters" | "glossary" | "achievements";
const EXTRA_KINDS: ExtraKind[] = ["cg", "replay", "music", "chapters", "glossary", "achievements"];
const EAGER_ASSET_OPTIONS = 20;

/** ラベルと入力コントロールを並べた 1 フィールド行を生成する。 */
const field = (label: string, control: JSX.Element) => (
  <label class="proj-field">
    <span class="proj-label">{label}</span>
    {control}
  </label>
);

function extraContent(data: Extract<ProjectContent, { kind: "extra" }>, act: ProjectActions, redraw: () => void, filter: ExtraFilter, setFilter: (next: ExtraFilter) => void): JSX.Element {
  const { extra, shown, saver, assets } = data;
  const select = (folder: string, value: string | undefined, set: (v: string | undefined) => void, allowNone = true, noneLabel: string = P.none) => {
    const files = assets[folder] ?? [];
    const [current, setCurrent] = createSignal(value || (allowNone ? "" : files[0] ?? ""));
    const [focused, setFocused] = createSignal(false);
    // アセット数が多いプロジェクトでは全行に全 option を複製するとタブ切替が数秒ブロックされる。
    // 非フォーカス時は選択中の値のみ描画し、フォーカス時に未検出の既存パスを含む全候補を展開する。
    const choices = () => {
      const selected = current();
      if (files.length > EAGER_ASSET_OPTIONS && !focused()) return selected ? [selected] : [];
      return value && !files.includes(value) ? [value, ...files] : files;
    };
    return withPathPicker(
      <select
        onMouseDown={() => setFocused(true)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          const next = e.currentTarget.value;
          setCurrent(next);
          set(next || undefined);
        }}
      >
        {allowNone ? <option value="">{noneLabel}</option> : null}
        <For each={choices()}>{(f) => <option value={f} selected={f === current()}>{f}</option>}</For>
      </select>,
      { base: "assets", under: folder, paths: () => files },
    );
  };
  const text = (value: string | undefined, set: (v: string | undefined) => void, placeholder = "", list?: string) => (
    <input
      type="text"
      value={value ?? ""}
      placeholder={placeholder}
      list={list}
      onChange={(e) => {
        const v = e.currentTarget.value.trim();
        set(v === "" ? undefined : v);
      }}
    />
  );
  const thumb = (image: string | undefined) => (image ? <img class="proj-thumb" src={act.assetUrl("backgrounds", image)} alt="" loading="lazy" /> : <span class="proj-thumb" />);

  /** CG 自動登録（cgAuto）のディレクトリとサブフォルダ別グループ名の設定欄を描画する。 */
  const autoSettings = () => {
    const auto = extra.cgAuto;
    const setAuto = (next: ExtraConfig["cgAuto"]) => {
      if (next) extra.cgAuto = next;
      else delete extra.cgAuto;
      saver.schedule();
      redraw();
    };
    const images = assets.backgrounds ?? [];
    const folders = [...new Set(images.flatMap((f) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))))].sort();
    const subs = auto ? [...new Set(images.filter((f) => f.startsWith(`${auto.folder}/`)).map((f) => f.slice(auto.folder.length + 1)).filter((f) => f.includes("/")).map((f) => f.slice(0, f.indexOf("/"))))].sort((a, b) => a.localeCompare(b, "en", { numeric: true })) : [];
    const groupText = (sub: string) =>
      text(
        auto?.groups?.[sub],
        (v) => {
          const groups = { ...auto!.groups };
          if (v === undefined) delete groups[sub];
          else groups[sub] = v;
          setAuto({ folder: auto!.folder, ...(Object.keys(groups).length > 0 ? { groups } : {}) });
        },
        sub,
      );
    return (
      <div class="proj-auto">
        {field(
          P.autoFolder,
          withPathPicker(
            <select onChange={(e) => setAuto(e.currentTarget.value ? { ...auto, folder: e.currentTarget.value } : undefined)}>
              <option value="">{P.none}</option>
              {folders.map((f) => (
                <option value={f} selected={f === auto?.folder}>
                  {f}
                </option>
              ))}
            </select>,
            { base: "assets", under: "backgrounds", directories: true, paths: () => folders },
          ),
        )}
        {subs.map((sub) => field(`${P.fields.group} ${sub}`, groupText(sub)))}
      </div>
    );
  };

  // プレイヤー向けフローチャートの有効化と、おまけ画面へのエンディング一覧表示（extra.endings）を切り替える
  const flowToggle = () => (
    <section class="proj-section">
      <div class="proj-section-head">
        <h3>{P.flowchart}</h3>
      </div>
      {field(
        P.flowchartUse,
        <input
          type="checkbox"
          checked={!!extra.flowchart}
          onChange={(e) => {
            if (e.currentTarget.checked) extra.flowchart = typeof extra.flowchart === "object" ? extra.flowchart : true;
            else delete extra.flowchart;
            saver.schedule();
          }}
        />,
      )}
      {field(
        P.endingsTab,
        <input
          type="checkbox"
          checked={extra.endings === true}
          onChange={(e) => {
            if (e.currentTarget.checked) extra.endings = true;
            else delete extra.endings;
            saver.schedule();
          }}
        />,
      )}
    </section>
  );

  const kindSection = (kind: ExtraKind) => {
    const items = (extra[kind] ?? []) as unknown as Record<string, unknown>[];
    const set = (next: Record<string, unknown>[]) => {
      (extra as Record<string, unknown>)[kind] = next;
      saver.schedule();
    };
    const change = (i: number, key: string, value: unknown) => {
      // 再描画前のスナップショットではなく最新の extra 配列から複製し、同一アイテムの連続編集で直前の変更が消えないようにする
      const next = ((extra[kind] ?? []) as unknown as Record<string, unknown>[]).map((x) => ({ ...x }));
      if (value === undefined || value === false) delete next[i]![key];
      else next[i]![key] = value;
      set(next);
    };
    const fields = (item: Record<string, unknown>, i: number): JSX.Element[] => {
      const t = (key: string, required = false, placeholder = "", list?: string) => text(item[key] as string, (v) => change(i, key, required ? (v ?? "") : v), placeholder, list);
      const thumbSelect = () => select("backgrounds", item.thumb as string, (v) => change(i, "thumb", v));
      switch (kind) {
        case "cg": {
          const images = (item.images as string[] | undefined) ?? [];
          const chips = (
            <span class="proj-chips">
              {images.map((img, j) => (
                <span class="proj-chip">
                  {img}
                  <button
                    type="button"
                    class="ghost"
                    aria-label={P.remove}
                    onClick={() => {
                      change(
                        i,
                        "images",
                        images.filter((_, k) => k !== j),
                      );
                      redraw();
                    }}
                  >
                    <Icon name="close" />
                  </button>
                </span>
              ))}
              {select(
                "backgrounds",
                undefined,
                (v) => {
                  if (v) {
                    change(i, "images", [...images, v]);
                    redraw();
                  }
                },
                true,
                `＋ ${P.addImage}`,
              )}
            </span>
          );
          return [field(P.fields.id!, t("id")), field(P.fields.title!, t("title")), field(P.fields.group!, t("group")), field(P.fields.description!, t("description")), field(P.fields.images!, chips), field(P.fields.thumb!, thumbSelect())];
        }
        case "replay":
          return [field(P.fields.id!, t("id")), field(P.fields.title!, t("title")), field(P.fields.target!, t("target", true, "file#label", TARGETS_ID)), field(P.fields.thumb!, thumbSelect())];
        case "music":
          return [
            field(
              P.fields.file!,
              select("bgm", item.file as string, (v) => change(i, "file", v ?? ""), false),
            ),
            field(P.fields.title!, t("title")),
            field(P.fields.artist!, t("artist")),
            field(P.fields.description!, t("description")),
          ];
        case "chapters":
          return [field(P.fields.id!, t("id")), field(P.fields.title!, t("title", true)), field(P.fields.target!, t("target", true, "file#label", TARGETS_ID)), field(P.fields.synopsis!, t("synopsis")), field(P.fields.thumb!, thumbSelect())];
        case "glossary": {
          const aliases = (item.aliases as string[] | undefined) ?? [];
          return [
            field(P.fields.id!, t("id")),
            field(P.fields.term!, t("term", true)),
            field(P.fields.reading!, t("reading")),
            field(
              P.fields.aliases!,
              text(aliases.join(S.listSep), (v) =>
                change(
                  i,
                  "aliases",
                  v
                    ? v
                        .split(/[、,]/)
                        .map((x) => x.trim())
                        .filter((x) => x !== "")
                    : undefined,
                ),
              ),
            ),
            field(P.fields.description!, t("description", true)),
            field(P.fields.group!, t("group")),
            field(P.fields.link!, <input type="checkbox" checked={item.link !== false} onChange={(e) => change(i, "link", e.currentTarget.checked ? undefined : false)} />),
          ];
        }
        case "achievements":
          return [
            field(P.fields.id!, t("id")),
            field(P.fields.title!, t("title", true)),
            field(P.fields.description!, t("description")),
            field(P.fields.hidden!, <input type="checkbox" checked={item.hidden === true} onChange={(e) => change(i, "hidden", e.currentTarget.checked)} />),
            // 進捗カウント型実績（@achieve-progress）の目標値。空欄なら @achieve で即時解放する通常実績になる
            field(
              P.fields.goal!,
              <input
                type="number"
                min="1"
                step="1"
                value={typeof item.goal === "number" ? String(item.goal) : ""}
                onChange={(e) => {
                  const raw = e.currentTarget.value;
                  const n = Number(raw);
                  change(i, "goal", raw.trim() !== "" && Number.isInteger(n) && n >= 1 ? n : undefined);
                }}
              />,
            ),
            field(
              P.fields.icon!,
              select("image", item.icon as string, (v) => change(i, "icon", v)),
            ),
          ];
      }
    };
    const blank = (): Record<string, unknown> => {
      const n = items.length + 1;
      if (kind === "cg") return { id: `cg${n}`, images: [] };
      if (kind === "replay") return { id: `replay${n}`, target: "" };
      if (kind === "music") return { file: assets.bgm?.[0] ?? "" };
      if (kind === "chapters") return { id: `chapter${n}`, title: "", target: "" };
      if (kind === "glossary") return { id: `term${n}`, term: "", description: "" };
      return { id: `achievement${n}`, title: "" };
    };
    const move = (i: number, d: number) => {
      const next = [...items];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      set(next);
      redraw();
    };
    const row = (item: Record<string, unknown>, i: number) => (
      <div class={["proj-item", { "has-thumb": kind === "cg" }]}>
        {kind === "cg" ? thumb((item.thumb as string | undefined) ?? (item.images as string[] | undefined)?.[0]) : null}
        <div class="proj-item-fields">{fields(item, i)}</div>
        <div class="proj-item-tools">
          <button type="button" class="ghost" title={P.moveUp} aria-label={P.moveUp} disabled={i === 0} onClick={() => move(i, -1)}>
            ↑
          </button>
          <button type="button" class="ghost" title={P.moveDown} aria-label={P.moveDown} disabled={i === items.length - 1} onClick={() => move(i, 1)}>
            ↓
          </button>
          <button
            type="button"
            class="ghost danger"
            title={P.remove}
            aria-label={P.remove}
            onClick={() => {
              set(items.filter((_, k) => k !== i));
              redraw();
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      </div>
    );
    // CG 一覧は cgAuto 展開後のリストを表示する。自動検出項目はその場で個別登録するか直前の CG の差分に追加できる
    const list: Record<string, unknown>[] = kind === "cg" ? ((expandExtra(extra, shown)?.cg ?? []) as unknown as Record<string, unknown>[]) : items;
    const autoRow = (c: ExtraCg, at: number) => {
      const image = c.images[0]!;
      // 直前の項目が手動登録済み CG であれば、その差分として追加できるようにする
      const before = list[at - 1];
      const prev = before && !before.auto ? items.indexOf(before) : -1;
      const register = () => {
        const stem = image.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
        const ids = new Set(items.map((x) => x.id));
        let id = `cg_${stem}`;
        for (let n = 2; ids.has(id); n++) id = `cg_${stem}_${n}`;
        const index = list.slice(0, at).filter((x) => !x.auto).length;
        set([...items.slice(0, index), { id, ...(c.group !== undefined ? { group: c.group } : {}), images: [image] }, ...items.slice(index)]);
        redraw();
      };
      const plainField = (label: string, control: JSX.Element) => (
        <div class="proj-field">
          <span class="proj-label">{label}</span>
          {control}
        </div>
      );
      return (
        <div class="proj-item has-thumb is-auto">
          {thumb(image)}
          <div class="proj-item-fields">
            {plainField(
              P.fields.images!,
              <span class="proj-chips">
                <span class="proj-chip">{image}</span>
              </span>,
            )}
            {c.group !== undefined ? plainField(P.fields.group!, <span class="proj-soft">{c.group}</span>) : null}
          </div>
          <div class="proj-item-tools">
            <span class="proj-tag">{P.auto}</span>
            {prev >= 0 ? (
              <button
                type="button"
                onClick={() => {
                  change(prev, "images", [...((items[prev]!.images as string[]) ?? []), image]);
                  redraw();
                }}
              >
                {P.addToPrevious}
              </button>
            ) : null}
            <button type="button" onClick={register}>
              {P.register}
            </button>
          </div>
        </div>
      );
    };
    return (
      <section class="proj-section">
        <div class="proj-section-head">
          <h3>{P.extraKinds[kind]!}</h3>
          <button
            type="button"
            onClick={() => {
              set([...items, blank()]);
              redraw();
            }}
          >
            {`＋ ${P.add}`}
          </button>
        </div>
        {kind === "cg" ? autoSettings() : null}
        {list.length === 0 ? <p class="proj-empty">{P.extraEmpty(P.extraKinds[kind]!)}</p> : <div class="proj-items">{list.map((item, at) => (item.auto ? autoRow(item as unknown as ExtraCg, at) : row(item, items.indexOf(item))))}</div>}
      </section>
    );
  };

  const kindCount = (kind: ExtraKind) => (kind === "cg" ? (expandExtra(extra, shown)?.cg?.length ?? 0) : ((extra[kind] as unknown[] | undefined)?.length ?? 0));
  const shownKinds = filter === "all" ? EXTRA_KINDS : filter === "flowchart" ? [] : [filter];

  return (
    <>
      {targetList(data.targets)}
      <div class="proj-extra-nav" role="group" aria-label={P.sections.extra}>
        <button type="button" class={["check-pill", { on: filter === "all" }]} aria-pressed={filter === "all" ? "true" : "false"} onClick={() => setFilter("all")}>
          {P.extraFilterAll}
        </button>
        {EXTRA_KINDS.map((k) => {
          const n = kindCount(k);
          return (
            <button type="button" class={["check-pill", { on: filter === k }]} aria-pressed={filter === k ? "true" : "false"} onClick={() => setFilter(k)}>
              <span>{P.extraKinds[k]!}</span>
              {n > 0 ? <span class="check-count mono">{String(n)}</span> : null}
            </button>
          );
        })}
        <button type="button" class={["check-pill", { on: filter === "flowchart" }]} aria-pressed={filter === "flowchart" ? "true" : "false"} onClick={() => setFilter("flowchart")}>
          {P.flowchart}
        </button>
      </div>
      {shownKinds.map(kindSection)}
      {filter === "all" || filter === "flowchart" ? flowToggle() : null}
    </>
  );
}

// ---- 翻訳 ----

const languageName = (l: string) => (LANGUAGE_NAMES[l] ? `${LANGUAGE_NAMES[l]}${S.paren(l)}` : l);

/** 翻訳セクション上部（原文言語、対応言語と翻訳進捗、エクスポート・インポート操作）。言語切替時に再読み込みする。 */
function translationHead(status: TranslationStatus, lang: string | null, act: ProjectActions): JSX.Element {
  const languages = status.languages.length > 0 ? status.languages : ["ja"];
  const source = languages[0]!;
  const others = languages.slice(1);
  let picker: HTMLInputElement | null = null;
  return (
    <section class="proj-section">
      <div class="proj-field">
        <span class="proj-label">{P.source}</span>
        <select aria-label={P.source} onChange={(e) => act.setSource(status, e.currentTarget.value)}>
          {Object.keys(LANGUAGE_NAMES).map((l) => (
            <option value={l} selected={l === source}>
              {languageName(l)}
            </option>
          ))}
        </select>
      </div>
      <div class="proj-field">
        <span class="proj-label">{P.languages}</span>
        <div class="proj-langs">
          {others.map((l) => {
            const st = status.status[l];
            const done = st ? st.translated : 0;
            const total = st ? st.total : 0;
            // システム UI 文言を持つ言語では、下部のリスト種別切替と同じ基準でシナリオ行と UI 文言を分けて集計する
            const ui = st?.ui;
            return (
              <span class={["proj-lang", { on: l === lang }]}>
                <button type="button" class="ghost" onClick={() => act.pickLanguage(l)}>
                  {languageName(l)}
                  <span class="proj-progress">
                    <span style={`width: ${total ? Math.round((done / total) * 100) : 0}%`} />
                  </span>
                  <span class="proj-soft">{ui ? P.progressLines(done, total) : P.progress(done, total)}</span>
                  {ui ? <span class="proj-soft">{P.progressUi(ui.translated, ui.total)}</span> : null}
                </button>
                <button type="button" class="ghost" title={P.removeLanguage} aria-label={P.removeLanguage} onClick={() => act.removeLanguage(status, l)}>
                  <Icon name="close" />
                </button>
              </span>
            );
          })}
          <select aria-label={P.addLanguage} onChange={(e) => act.addLanguage(status, e.currentTarget.value)}>
            <option value="">{`＋ ${P.addLanguage}`}</option>
            {Object.keys(LANGUAGE_NAMES)
              .filter((l) => !languages.includes(l))
              .map((l) => (
                <option value={l}>{languageName(l)}</option>
              ))}
          </select>
        </div>
      </div>
      {/* 外部翻訳用の CSV / XLIFF エクスポートと翻訳済みファイルのインポート */}
      {lang ? (
        <div class="proj-field">
          <span class="proj-label">{P.exchange}</span>
          <span class="proj-langs">
            <button type="button" onClick={() => void act.exportTranslation(lang, "csv")}>
              {P.exportCsv}
            </button>
            <button type="button" onClick={() => void act.exportTranslation(lang, "xliff")}>
              {P.exportXliff}
            </button>
            <button type="button" onClick={() => picker?.click()}>
              {P.importTable}
            </button>
            <input
              type="file"
              accept=".csv,.xlf,.xliff,.xml"
              hidden
              ref={(e) => (picker = e)}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                if (f) void act.importTranslation(lang, f);
              }}
            />
          </span>
        </div>
      ) : null}
    </section>
  );
}

type Row = { kind: "line"; key: string; e: TranslationEntry } | { kind: "ui"; key: string };

const rowText = (file: TranslationFile, r: Row) => {
  if (r.kind === "line") return { source: r.e.source, text: r.e.text, from: r.e.translatedFrom };
  const v = file.ui![r.key];
  return { source: typeof v === "string" ? "" : (v?.source ?? ""), text: uiTranslationText(v), from: typeof v === "string" ? undefined : v?.translatedFrom };
};
const allRows = (file: TranslationFile): Row[] => [...Object.entries(file.lines ?? {}).map(([key, e]): Row => ({ kind: "line", key, e })), ...Object.keys(file.ui ?? {}).map((key): Row => ({ kind: "ui", key }))];

/**
 * 話者名翻訳と翻訳エントリ一覧（フィルタ、検索、ページネーション）。
 * テキスト入力はその場で file オブジェクトへ反映し、フィルタ・検索・ページ変更時や「この訳のまま」押下時に一覧を再描画する。
 */
function TranslationBody(props: { data: TranslationLines; act: ProjectActions }) {
  const [filter, setFilter] = createSignal<TranslationListState["filter"]>(() => props.data.kept?.filter ?? "todo");
  // シナリオ訳とシステム UI 文言をタブで切り替える（UI 文言を持たない言語ではシナリオのみ表示）
  const hasUi = createMemo(() => Object.keys(props.data.view.file.ui ?? {}).length > 0);
  const [kind, setKind] = createSignal<TranslationListState["kind"]>(() => (hasUi() ? (props.data.kept?.kind ?? "lines") : "lines"));
  const [query, setQuery] = createSignal(() => props.data.kept?.query ?? "");
  const [page, setPage] = createSignal(() => props.data.kept?.page ?? 0);
  /** 原文変更マーカーの解除後などに一覧を再評価するためのリビジョンカウンタ。 */
  const [rev, setRev] = createSignal(0);
  // 原文変更済みエントリが存在する場合のみ、該当フィルタボタンを表示する
  const changedCount = createMemo(() => {
    const file = props.data.view.file;
    return allRows(file).filter((r) => {
      const t = rowText(file, r);
      return t.from !== undefined && t.text !== "";
    }).length;
  });
  const result = createMemo(() => {
    rev();
    const file = props.data.view.file;
    const q = query().toLowerCase();
    const f = filter();
    const k = kind();
    const entries = allRows(file)
      .filter((r) => (k === "ui" ? r.kind === "ui" : r.kind === "line"))
      .filter((r) => {
        const t = rowText(file, r);
        const keep = f === "all" || (f === "todo" ? t.text === "" : t.from !== undefined && t.text !== "");
        return keep && (q === "" || t.source.toLowerCase().includes(q) || t.text.toLowerCase().includes(q) || (r.kind === "ui" && r.key.toLowerCase().includes(q)));
      });
    const max = Math.max(0, Math.ceil(entries.length / PAGE) - 1);
    const at = Math.min(page(), max);
    props.act.keepList({ lang: props.data.lang, filter: f, kind: k, query: query(), page: at });
    return { total: entries.length, max, page: at, shown: entries.slice(at * PAGE, at * PAGE + PAGE) };
  });
  const redraw = () => setRev((n) => n + 1);
  const speakers = createMemo(() => Object.keys(props.data.view.file.speakers ?? {}));
  return (
    <>
      <Show when={speakers().length > 0}>
        <section class="proj-section">
          <h3>{P.speakers}</h3>
          <div class="proj-speakers">
            <For each={speakers()}>
              {(s) => (
                <label class="proj-field">
                  <span class="proj-label">{s}</span>
                  <input
                    type="text"
                    value={props.data.view.file.speakers![s] ?? ""}
                    placeholder={s}
                    onInput={(e) => {
                      props.data.view.file.speakers![s] = e.currentTarget.value;
                      props.data.saver.schedule();
                    }}
                  />
                </label>
              )}
            </For>
          </div>
        </section>
      </Show>
      <section class="proj-section">
        <div class="proj-section-head">
          <Show when={hasUi()}>
            <div class="segmented proj-kinds" role="group" aria-label={P.translationKinds}>
              <For each={["lines", "ui"] as const}>
                {(k) => (
                  <button
                    type="button"
                    class="seg"
                    aria-pressed={k === kind() ? "true" : "false"}
                    onClick={() => {
                      setKind(k);
                      setPage(0);
                    }}
                  >
                    {k === "ui" ? P.kindUi : P.kindLines}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <div class="segmented" role="group">
            <For each={changedCount() > 0 ? (["todo", "changed", "all"] as const) : (["todo", "all"] as const)}>
              {(f) => (
                <button
                  type="button"
                  class="seg"
                  aria-pressed={f === filter() ? "true" : "false"}
                  onClick={() => {
                    setFilter(f);
                    setPage(0);
                  }}
                >
                  {f === "all" ? P.filterAll : f === "changed" ? P.filterChanged(changedCount()) : P.filterTodo}
                </button>
              )}
            </For>
          </div>
          <input
            type="search"
            class="proj-search"
            placeholder={P.search}
            // 入力中の文字列が再描画で消えないよう初期値は ref で一度だけ設定する
            ref={(input) => (input.value = props.data.kept?.query ?? "")}
            onInput={(e) => {
              setQuery(e.currentTarget.value.trim());
              setPage(0);
            }}
          />
          <span class="spacer" />
          <div class="proj-pager">
            <span class="proj-soft">{result().total ? P.page(result().page * PAGE + 1, Math.min(result().total, result().page * PAGE + PAGE), result().total) : "0"}</span>
            <button type="button" class="ghost" disabled={result().page === 0} onClick={() => setPage(result().page - 1)}>
              {P.prev}
            </button>
            <button type="button" class="ghost" disabled={result().page >= result().max} onClick={() => setPage(result().page + 1)}>
              {P.next}
            </button>
          </div>
        </div>
        <div class="proj-lines">
          <For each={result().shown}>{(row) => (row.kind === "ui" ? uiRow(props.data, row.key, redraw) : lineRow(props.data, row.key, row.e, props.act, redraw))}</For>
        </div>
      </section>
    </>
  );
}

/**
 * 翻訳後に原文が変更されたエントリ（translatedFrom）の旧原文表示バー。
 * 訳文を更新するか「この訳のまま」を押すと変更マーカーを解除する（lim i18n と同じ挙動）。
 */
const changedSource = (from: string, keep: () => void) => (
  <div class="proj-previous">
    <span class="proj-soft">{P.changedSource}</span>
    <span>{from}</span>
    <button type="button" class="ghost" onClick={keep}>
      {P.keepTranslation}
    </button>
  </div>
);

/** システム UI 文言の翻訳行（日本語・英語以外の言語向けに英語原文を併記して表示）。 */
function uiRow(data: TranslationLines, key: string, redraw: () => void): JSX.Element {
  const file = data.view.file;
  const value = file.ui![key]!;
  const source = typeof value === "string" ? "" : value.source;
  const text = uiTranslationText(value);
  const from = typeof value === "string" ? undefined : value.translatedFrom;
  const write = (next: string) => {
    const now = file.ui![key]!;
    if (typeof now === "string") file.ui![key] = next;
    else {
      now.text = next;
      delete now.translatedFrom;
    }
    data.saver.schedule();
  };
  return (
    <div class={["proj-line", { "is-todo": text === "" }]}>
      <div class="proj-line-head">
        <span class="proj-soft mono">{key}</span>
        <span class="proj-soft">{P.uiTexts}</span>
      </div>
      {source ? <div class="proj-source">{source}</div> : ""}
      {from && text !== ""
        ? changedSource(from, () => {
            write(uiTranslationText(file.ui![key]));
            redraw();
          })
        : ""}
      <textarea class="proj-translation" rows={1} value={text} placeholder={source} aria-label={`${P.uiTexts} ${key}`} onInput={(e) => write(e.currentTarget.value)} />
    </div>
  );
}

/** 本文・選択肢・話者名・プロジェクト設定・データファイル文字列の翻訳行を描画する。 */
function lineRow(data: TranslationLines, key: string, e: TranslationEntry, act: ProjectActions, redraw: () => void): JSX.Element {
  const where = data.view.where[key];
  // データファイル由来キー（data/archive.json:t...）から対象ファイルパスを取り出す
  const dataFile = key.startsWith(DATA_TEXT_PREFIX) ? key.slice(0, key.indexOf(":")) : null;
  let input: HTMLTextAreaElement | null = null;
  return (
    <div class={["proj-line", { "is-todo": e.text === "" }]}>
      <div class="proj-line-head">
        {where ? (
          <button type="button" class="ghost mono" onClick={() => act.open(where.file, where.line)}>
            {`${where.file}:${where.line}`}
          </button>
        ) : (
          <span class="proj-soft mono">{dataFile ?? (e.note ? "liminalia.json" : "")}</span>
        )}
        {/* コマンド文字列（@layer-text 等）、プロジェクト設定（extra.cg 等）、データファイルの出現箇所ラベル */}
        <span class="proj-soft">{e.speaker === "choice" ? S.project.choiceRow : dataFile && e.note?.startsWith(`${dataFile} `) ? e.note.slice(dataFile.length + 1) : (e.speaker ?? e.note ?? "")}</span>
      </div>
      <div class="proj-source">{e.source}</div>
      {/* 原文変更前の旧訳（未入力時のみ表示）。クリックで翻訳欄へコピーする */}
      {e.previous && e.text === "" ? (
        <div class="proj-previous" title={e.previous.source}>
          <span class="proj-soft">{P.previous}</span>
          <span>{e.previous.text}</span>
          <button
            type="button"
            class="ghost"
            onClick={() => {
              e.text = e.previous!.text;
              if (input) input.value = e.text;
              data.saver.schedule();
              input?.focus();
            }}
          >
            {P.usePrevious}
          </button>
        </div>
      ) : (
        ""
      )}
      {e.translatedFrom !== undefined && e.text !== ""
        ? changedSource(e.translatedFrom, () => {
            delete e.translatedFrom;
            data.saver.schedule();
            redraw();
          })
        : ""}
      <textarea
        class="proj-translation"
        rows={1}
        value={e.text}
        placeholder={e.source}
        ref={(el) => (input = el)}
        onInput={(ev) => {
          e.text = ev.currentTarget.value;
          delete e.translatedFrom;
          data.saver.schedule();
        }}
      />
      {/* シーン別コンテキスト訳（同一原文が複数シーンに出現する場合）。空欄時は共通訳が使われる */}
      {Object.keys(e.contexts ?? {}).map((label) => (
        <div class="proj-context">
          <span class="proj-soft mono">{`#${label}`}</span>
          <textarea
            class="proj-translation"
            rows={1}
            value={e.contexts![label] ?? ""}
            placeholder={e.text || e.source}
            aria-label={P.sceneTranslation(label)}
            onInput={(ev) => {
              e.contexts![label] = ev.currentTarget.value;
              data.saver.schedule();
            }}
          />
        </div>
      ))}
    </div>
  );
}
