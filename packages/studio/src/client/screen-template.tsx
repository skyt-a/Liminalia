import { autocompletion, completionKeymap, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StreamParser } from "@codemirror/language";
import { linter, lintKeymap, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { Annotation, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { createMemo, createSignal, For, Show } from "solid-js";
import { checkScreenTemplates, readScreenTemplate, type Diagnostic, type ScreenTemplateRules } from "@liminalia/lang";
import { STUDIO_DESKTOP_GLOBAL, type ScreenDiffInfo, type ScreenFiles, type ScreenOverride, type StudioDesktopApi } from "../protocol.ts";
import type { Api } from "./api.ts";
import { diagnosticText } from "./diagnostic-text.ts";
import { errorText } from "./errors.ts";
import { textChanges } from "./model/diff.ts";
import { toFile, toLf } from "./model/eol.ts";
import { COMMIT_DELAY } from "./screen-css.tsx";
import { EDITOR_PHRASES, S } from "./strings.ts";

/**
 * 「画面パーツとCSS」ビューのテンプレートエディタペイン。
 * カスタムテンプレート対応画面（GET /screens/rules、@liminalia/web の STANDARD_SCREENS）をプロジェクト側へコピーして
 * ui.templates に登録し（lim screens copy 相当）、プレビュー横で HTML / JS を編集する。
 *
 * - 未登録時は「この画面を自分で作る」とコピー範囲（画面全体または個別パーツ）を表示する。プラグインの screens.* 等で上書き済みの場合はその旨を警告する。
 * - 編集中は保存前でも liminalia:screen-draft の template 経由でプレビューへ即時反映し、デバウンス後に PUT /screens/file で保存する。
 * - data-role / data-field / data-text / data-part / data-item / data-setting 属性値を画面ルールから補完する。
 * - checkScreenTemplates による HTML / JS 診断（template-* / template-script-*）を波線表示する。
 * - エンジン側の標準テンプレートが更新されたパーツ（template-outdated）を通知バーで知らせ、標準との差分（lim screens diff 相当）を表示できる。
 * - 画面スクリプトの追加（lim screens js 相当）および標準テンプレートへのリセット（lim screens reset 相当、既存ファイルはリネーム退避）に対応する。
 */

// ---- シンタックスハイライト（テンプレート HTML と画面スクリプト用の軽量トークナイザ） ----

interface HtmlState {
  inTag: boolean;
  quote: string | null;
  comment: boolean;
}

const htmlParser: StreamParser<HtmlState> = {
  startState: () => ({ inTag: false, quote: null, comment: false }),
  token: function htmlToken(stream, s): string | null {
    if (s.comment) {
      if (stream.skipTo("-->")) {
        stream.pos += 3;
        s.comment = false;
      } else stream.skipToEnd();
      return "comment";
    }
    if (s.quote) {
      while (!stream.eol()) if (stream.next() === s.quote) {
        s.quote = null;
        break;
      }
      return "string";
    }
    if (s.inTag) {
      if (stream.eatSpace()) return null;
      if (stream.match(/^\/?>/)) {
        s.inTag = false;
        return "angleBracket";
      }
      const q = stream.peek();
      if (q === '"' || q === "'") {
        stream.next();
        s.quote = q;
        return htmlToken(stream, s);
      }
      if (stream.match(/^[^\s"'>/=]+/)) return "attributeName";
      stream.next();
      return null;
    }
    if (stream.match("<!--")) {
      s.comment = true;
      return "comment";
    }
    if (stream.match(/^<\/?[a-zA-Z][\w-]*/)) {
      s.inTag = true;
      return "tagName";
    }
    stream.next();
    while (!stream.eol() && stream.peek() !== "<") stream.next();
    return null;
  },
  copyState: (s) => ({ ...s }),
};

interface JsState {
  comment: boolean;
}

const JS_WORDS = /^(?:export|default|function|return|const|let|var|if|else|for|of|in|while|new|this|import|from|async|await|true|false|null|undefined|class|extends)\b/;

const jsParser: StreamParser<JsState> = {
  startState: () => ({ comment: false }),
  token: function jsToken(stream, s): string | null {
    if (s.comment) {
      if (stream.skipTo("*/")) {
        stream.pos += 2;
        s.comment = false;
      } else stream.skipToEnd();
      return "comment";
    }
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      s.comment = true;
      return jsToken(stream, s);
    }
    const q = stream.peek();
    if (q === '"' || q === "'" || q === "`") {
      stream.next();
      let escaped = false;
      while (!stream.eol()) {
        const c = stream.next();
        if (c === q && !escaped) break;
        escaped = !escaped && c === "\\";
      }
      return "string";
    }
    if (stream.match(JS_WORDS)) return "keyword";
    if (stream.match(/^[\w$]+/)) return null;
    stream.next();
    return null;
  },
  copyState: (s) => ({ ...s }),
};

const HTML = StreamLanguage.define(htmlParser);
const JS = StreamLanguage.define(jsParser);

const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.comment, class: "lim-t-comment" },
    { tag: tags.tagName, class: "lim-t-label" },
    { tag: tags.attributeName, class: "lim-t-param" },
    { tag: tags.string, class: "lim-t-option" },
    { tag: tags.keyword, class: "lim-t-command" },
  ]),
);

// ---- 補完 ----

/** 画面テンプレートのルール定義に基づき、指定 data-* 属性に対する補完候補を返す。 */
export function attributeValues(rules: ScreenTemplateRules, screen: string, attr: string): Completion[] {
  const std = rules.screens[screen];
  if (!std) return [];
  const list = (names: readonly string[], type: string, detail?: string): Completion[] => names.map((label) => ({ label, type, ...(detail ? { detail } : {}) }));
  switch (attr) {
    case "role":
      return list(std.roles, "keyword");
    case "field":
      return list(std.fields, "variable");
    case "setting":
      return list(std.settings ?? [], "property");
    case "part":
    case "item":
      return list(readScreenTemplate(std.template).parts.flatMap((p) => (p.name ? [p.name] : [])), "class");
    case "text":
      // 現在編集中の画面に属する文言キーを優先表示する
      return rules.textKeys.map((label) => ({ label, type: "text", boost: label.startsWith(`${screen}.`) ? 10 : 0 }));
    default:
      return [];
  }
}

function completionSource(input: () => { rules: ScreenTemplateRules | null; screen: string }) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\bdata-(role|field|text|part|item|setting)\s*=\s*["'][^"'\s>]*$/);
    if (!m) return null;
    const { rules, screen } = input();
    if (!rules) return null;
    const attr = /data-(\w+)/.exec(m.text)![1]!;
    const typed = /["']([^"'\s>]*)$/.exec(m.text)![1]!;
    return { from: m.to - typed.length, options: attributeValues(rules, screen, attr), validFor: /^[^"'\s>]*$/ };
  };
}

// ---- テンプレート診断 ----

/** 編集中のテンプレート HTML および画面スクリプトを checkScreenTemplates（lim check と同一ロジック）で検証する。 */
export function templateProblems(rules: ScreenTemplateRules, screen: string, files: { template: string; script: string; registered: boolean }, texts: { template: string | null; script: string | null }): Diagnostic[] {
  const read = (f: string) => (f === files.template ? texts.template : f === files.script ? texts.script : null);
  return checkScreenTemplates({ templates: files.registered ? { [screen]: files.template } : {}, rules, read }).filter((d) => d.file === files.template || d.file === files.script);
}

/** 診断結果から標準テンプレートが更新されたパーツ名（template-outdated）を抽出する。 */
export function outdatedParts(problems: readonly Diagnostic[]): string[] {
  return problems.filter((d) => d.code === "template-outdated").flatMap((d) => /(?:部品|パーツ) (\S+)/.exec(d.message)?.[1] ?? []);
}

/** 標準テンプレートとの差分情報を表示用の行リストへ整形する（lim screens diff と同内容）。 */
export function screenDiffLines(d: ScreenDiffInfo): string[] {
  const T = S.screens;
  const lines: string[] = [T.diffAuthor];
  for (const p of d.parts) {
    if (p.standardVersion === undefined) lines.push(T.diffNotStandard(p.part));
    else if (p.authorDiff === "") lines.push(T.diffSame(p.part));
    else lines.push(T.diffPart(p.part), p.authorDiff.trimEnd());
  }
  lines.push("", T.diffStandard);
  for (const p of d.parts) {
    const c = p.standardChange;
    if (p.standardVersion === undefined) continue;
    if (!c) lines.push(T.diffUnchanged(p.part, p.standardVersion));
    else if ("missingOriginal" in c) lines.push(T.diffMissingOriginal(p.part, c.from ?? 0, c.now));
    else lines.push(T.diffChanged(p.part, c.from ?? 0, c.now), c.diff.trimEnd());
  }
  return lines;
}

/** この画面を優先して上書きしているプラグイン名とフック名の説明文を返す。 */
export function overrideText(by: ScreenOverride): string {
  return by.theme ? S.screens.overriddenTheme(by.plugin, by.theme, by.hook) : S.screens.overriddenBy(by.plugin, by.hook);
}

// ---- テンプレートエディタペイン ----

/** ディスクからの外部同期トランザクションを示すアノテーション（自動保存をトリガーしない）。 */
const fromOutside = Annotation.define<boolean>();

type Kind = "template" | "script";

export interface TemplatePaneOptions {
  api: Api;
  notify(text: string): void;
  rules(): ScreenTemplateRules | null;
  /** 未保存の HTML テンプレートをプレビューへ反映するコールバック（解除時は null）。 */
  draft(template: { screen: string; html: string } | null): void;
}

export interface TemplatePane {
  el: HTMLElement;
  /** 対象画面を切り替える（別画面であればファイルを読み込み直す）。 */
  open(screen: string): void;
  /** 保留中の変更を保存したうえで、外部変更や Undo 後のファイルを再読み込みする。 */
  reload(): Promise<void>;
  flush(): Promise<void>;
  shown(): void;
  hidden(): void;
}

const desktopApi = () => (globalThis as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL] ?? null;

export function templatePane(o: TemplatePaneOptions): TemplatePane {
  let screen = "";
  let files: ScreenFiles | null = null;
  let kind: Kind = "template";
  /** ディスク上の保存済みテキスト（元の改行コードを保持し、保存 API の競合検知用 before として渡す）。 */
  const base: Record<Kind, string> = { template: "", script: "" };
  /** エディタ非表示中や非アクティブ側タブ（HTML / JS）のテキストバッファ（内部は LF に統一し、保存時に元の改行コードへ戻す）。 */
  const text: Record<Kind, string> = { template: "", script: "" };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  let visible = false;
  let view: EditorView | null = null;
  /** 非同期読み込みの世代番号（遅れて完了した古いレスポンスを破棄する）。 */
  let seq = 0;

  /** ペイン上部ツールバーの描画状態（未読み込み時は null）。 */
  const [bar, setBar] = createSignal<TemplateBar | null>(null);
  /** エディタ内容・読み込みファイル・対象画面の変化を通知する更新カウンタ（template-outdated の再集計用）。 */
  const [changed, setChanged] = createSignal(0);
  const touched = () => setChanged((n) => n + 1);
  /** 標準テンプレートが更新されたパーツ名リスト（プレーン変数 text の更新を changed カウンタ経由でリアクティブに再評価する）。 */
  const note = createMemo(
    () => {
      changed();
      return files?.registered ? outdatedParts(problems()) : [];
    },
    { equals: (a, b) => a.join("\n") === b.join("\n") },
  );
  /** 標準テンプレートとの差分行リスト（閉じた後もキャッシュを保持）とその表示状態。 */
  const [diff, setDiff] = createSignal<string[] | null>(null);
  const [diffShown, setDiffShown] = createSignal(false);
  const [hostHidden, setHostHidden] = createSignal(false);
  let host!: HTMLElement;
  const actions: TemplateBarActions = {
    copy: (parts) => void copy(parts),
    switchTo: (k) => switchTo(k),
    addScript: () => void addScript(),
    reveal: () => {
      const desktop = desktopApi();
      if (files && typeof desktop?.showFile === "function") void desktop.showFile(files.path).catch(fail);
    },
    reset: () => void reset(),
    showDiff: () => void showDiff(),
    closeDiff: () => setDiffShown(false),
  };
  // リアクティブオーナーは呼び出し元（画面ビュー）。CodeMirror はテンプレートコピー済みかつペイン表示中のみ host 要素にマウントする
  const el = (<TemplatePaneView bar={bar()} note={note()} diff={diff()} diffShown={diffShown()} hostHidden={hostHidden()} host={(e) => (host = e)} actions={actions} />) as HTMLElement;

  const fail = (e: unknown) => o.notify(S.game.failed(errorText(e)));
  const current = (): string => (view ? view.state.doc.toString() : text[kind]);
  const fileOf = (k: Kind) => (k === "template" ? files!.template.file : files!.script.file);

  function problems(): Diagnostic[] {
    const rules = o.rules();
    if (!rules || !files) return [];
    const now = { ...text, [kind]: current() };
    return templateProblems(rules, screen, { template: files.template.file, script: files.script.file, registered: files.registered }, { template: now.template, script: files.script.text === null && now.script === "" ? null : now.script });
  }

  function lintSource(view: EditorView): CmDiagnostic[] {
    if (!files) return [];
    const file = fileOf(kind);
    const { doc } = view.state;
    return problems()
      .filter((d) => d.file === file)
      .map((d) => {
        const line = doc.line(Math.min(Math.max(1, d.line ?? 1), doc.lines));
        const from = line.from + (line.text.length - line.text.trimStart().length);
        const t = diagnosticText(d);
        return { from, to: Math.max(line.to, Math.min(from + 1, doc.length)), severity: d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "info", message: t.hint ? `${t.message}\n${t.hint}` : t.message };
      });
  }

  const extensions = (k: Kind): Extension[] => [
    EditorState.phrases.of(EDITOR_PHRASES),
    history(),
    k === "template" ? HTML : JS,
    ...(k === "template" ? [HTML.data.of({ autocomplete: completionSource(() => ({ rules: o.rules(), screen })) }), autocompletion({ activateOnTyping: true, icons: false })] : []),
    highlight,
    linter(lintSource, { delay: 250 }),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": k === "template" ? S.screens.templateEditor : S.screens.scriptEditor, spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
    keymap.of([...defaultKeymap, ...historyKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      text[kind] = u.state.doc.toString();
      if (kind === "template") o.draft({ screen, html: text.template });
      // CodeMirror の updateListener 内からの通知であるため同期フラッシュは待たない
      touched();
      if (!u.transactions.some((t) => t.annotation(fromOutside))) later();
    }),
  ];

  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void save(), COMMIT_DELAY);
  };

  async function save(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    await saving;
    if (!files?.registered) return;
    const run = async () => {
      for (const k of ["template", "script"] as const) {
        // 読み込み時の改行コードへ戻して比較し、未変更のファイルは書き込まない
        const next = toFile(k === kind ? current() : text[k], base[k]);
        if (next === base[k] || (k === "script" && files!.script.text === null && next === "")) continue;
        const r = await o.api.writeScreenFile(screen, k, next, base[k]);
        if (!r.ok) {
          // 外部でファイルが更新されていた場合は最新内容でエディタを上書きして通知する
          o.notify(S.screens.cssChanged(r.file));
          base[k] = r.text;
          setText(k, toLf(r.text));
          continue;
        }
        base[k] = r.text;
        if (k === "script") files = { ...files!, script: { ...files!.script, text: r.text } };
        else files = { ...files!, template: { ...files!.template, text: r.text } };
      }
    };
    saving = run().catch(fail);
    await saving;
    saving = null;
  }

  /** 指定種別（template / script）のテキストを更新する（表示中であれば Undo 履歴を保ったまま外部同期トランザクションで反映する）。 */
  function setText(k: Kind, next: string): void {
    text[k] = next;
    if (k !== kind || !view) return;
    const changes = textChanges(view.state.doc.toString(), next);
    if (changes.length > 0) view.dispatch({ changes, annotations: [fromOutside.of(true)] });
  }

  function mountEditor(): void {
    if (view) {
      view.destroy();
      view = null;
    }
    if (!visible || !files?.registered) return;
    view = new EditorView({ parent: host, state: EditorState.create({ doc: text[kind], extensions: extensions(kind) }) });
  }

  function switchTo(k: Kind): void {
    if (k === kind) return;
    text[kind] = current();
    kind = k;
    mountEditor();
    render();
  }

  async function load(): Promise<void> {
    const mine = ++seq;
    const want = screen;
    let next: ScreenFiles;
    try {
      next = await o.api.screenFiles(want);
    } catch (e) {
      fail(e);
      return;
    }
    if (mine !== seq || want !== screen) return;
    const before = files;
    files = next;
    base.template = next.template.text ?? "";
    base.script = next.script.text ?? "";
    if (!next.script.text && kind === "script") kind = "template";
    // 再読み込み完了時は未保存ドラフトを解除し、プレビュー側に保存済みファイルを読ませる
    o.draft(null);
    const remount = !view || !before || before.registered !== next.registered || before.screen !== next.screen;
    text.template = toLf(base.template);
    text.script = toLf(base.script);
    if (remount) mountEditor();
    else setText(kind, text[kind]);
    setDiffShown(false);
    render();
  }

  async function copy(parts: string[]): Promise<void> {
    try {
      // コピー後の再読み込みで入力中の変更が失われないよう、保留中の保存を先に完了させる
      await flush();
      await o.api.copyScreen(screen, parts);
      await load();
      // デスクトップ版ではコピー後にテンプレートファイルの保存先フォルダも Finder / エクスプローラーで表示する
      const desktop = desktopApi();
      if (files && typeof desktop?.showFile === "function") void desktop.showFile(files.path).catch(fail);
    } catch (e) {
      fail(e);
    }
  }

  async function addScript(): Promise<void> {
    try {
      await flush();
      const r = await o.api.addScreenScript(screen);
      files = { ...files!, script: { file: r.file, text: r.text } };
      base.script = r.text;
      text.script = toLf(r.text);
      text[kind] = current();
      kind = "script";
      mountEditor();
      render();
    } catch (e) {
      fail(e);
    }
  }

  async function reset(): Promise<void> {
    try {
      await flush();
      const r = await o.api.resetScreen(screen);
      for (const m of r.moved) o.notify(S.screens.moved(m.from, m.to));
      await load();
    } catch (e) {
      fail(e);
    }
  }

  async function showDiff(): Promise<void> {
    try {
      await flush();
      const d = await o.api.screenDiff(screen);
      setDiff(screenDiffLines(d));
      setDiffShown(true);
    } catch (e) {
      fail(e);
    }
  }

  function render(): void {
    touched();
    if (!files) {
      setBar(null);
      return;
    }
    const over = files.overriddenBy ? S.screens.overridden(overrideText(files.overriddenBy)) : null;
    const rules = o.rules();
    const std = rules?.screens[screen];
    const stdParts = std ? readScreenTemplate(std.template).parts.flatMap((p) => (p.name ? [p.name] : [])) : [];
    if (!files.registered) {
      // ui.templates に無効なパスが登録されている場合は警告を出しつつ未登録状態として扱う（コピー実行時に正規パスで再登録される）
      setBar({ registered: false, over, wrong: files.misregistered ? S.screens.misregistered(screen, files.misregistered) : null, stdParts });
      setHostHidden(true);
      return;
    }
    setHostHidden(false);
    // 現在のカスタムテンプレートに含まれていない標準パーツは、後からパーツ単位で追加コピーできる
    const mine = new Set(readScreenTemplate(text.template).parts.flatMap((p) => (p.name ? [p.name] : [])));
    setBar({
      registered: true,
      over,
      head: kind === "template" ? S.screens.templateHead(files.template.file) : S.screens.scriptHead(files.script.file),
      hasScript: files.script.text !== null,
      kind,
      missing: stdParts.filter((p) => !mine.has(p)),
      reveal: typeof desktopApi()?.showFile === "function",
    });
  }

  async function flush(): Promise<void> {
    if (timer) await save();
    await saving;
  }

  return {
    el,
    open(next) {
      if (next === screen) return;
      void flush().then(() => {
        screen = next;
        files = null;
        kind = "template";
        text.template = text.script = "";
        if (view) {
          view.destroy();
          view = null;
        }
        setDiffShown(false);
        render();
        void load();
      });
    },
    async reload() {
      if (!screen) return;
      await flush();
      await load();
    },
    flush,
    shown() {
      visible = true;
      if (view) view.requestMeasure();
      else mountEditor();
    },
    hidden() {
      visible = false;
      if (!view) return;
      text[kind] = view.state.doc.toString();
      view.destroy();
      view = null;
    },
  };
}

/** テンプレートペイン上部バーの描画データ。 */
type TemplateBar =
  /** 未登録状態（「この画面を自分で作る」および画面全体・個別パーツのコピー選択を表示）。 */
  | { registered: false; over: string | null; wrong: string | null; stdParts: string[] }
  /** コピー済み状態（編集中のファイルパス、HTML/JS 切替または JS 追加、未コピーパーツの追加、フォルダ表示、標準へ戻す操作を表示）。 */
  | { registered: true; over: string | null; head: string; hasScript: boolean; kind: Kind; missing: string[]; reveal: boolean };

interface TemplateBarActions {
  copy(parts: string[]): void;
  switchTo(kind: Kind): void;
  addScript(): void;
  reveal(): void;
  reset(): void;
  showDiff(): void;
  closeDiff(): void;
}

/** テンプレートペインのシェルコンポーネント（上部バー、標準更新通知、差分ビュー、CodeMirror マウント用コンテナ）。 */
export function TemplatePaneView(props: {
  bar: TemplateBar | null;
  note: readonly string[];
  diff: readonly string[] | null;
  diffShown: boolean;
  hostHidden: boolean;
  host(el: HTMLElement): void;
  actions: TemplateBarActions;
}) {
  return (
    <div class="screens-template">
      <div class="screens-template-bar">
        <Show when={props.bar} keyed>
          {(b) => templateBar(b, props.actions)}
        </Show>
      </div>
      <div class="screens-template-note">
        <Show when={props.note.length > 0}>
          <button type="button" class="screens-template-outdated" onClick={() => props.actions.showDiff()}>
            {S.screens.outdated(props.note.join(S.listSep))}
          </button>
        </Show>
      </div>
      <div class="screens-template-diffbox" hidden={!props.diffShown}>
        <Show when={props.diff}>
          {(lines) => (
            <>
              <div class="screens-template-diffhead">
                <span>{S.screens.diffTitle}</span>
                <button type="button" class="ghost" onClick={() => props.actions.closeDiff()}>
                  {S.screens.diffClose}
                </button>
              </div>
              <pre class="screens-template-diff">{lines().join("\n")}</pre>
            </>
          )}
        </Show>
      </div>
      <div class="screens-template-editor" hidden={props.hostHidden} ref={(e) => props.host(e)} />
    </div>
  );
}

/** テンプレートペイン上部バーの内容を描画する。 */
function templateBar(b: TemplateBar, a: TemplateBarActions) {
  const over = b.over ? (
    <p class="screens-template-overridden" role="note">
      {b.over}
    </p>
  ) : null;
  if (!b.registered) {
    let range!: HTMLSelectElement;
    return (
      <>
        {over}
        {b.wrong ? (
          <p class="screens-template-overridden" role="note">
            {b.wrong}
          </p>
        ) : null}
        <div class="screens-template-own-row">
          <select class="screens-template-part" aria-label={S.screens.ownRange} ref={(e) => (range = e)}>
            <option value="">{S.screens.ownWhole}</option>
            <For each={b.stdParts}>{(p) => <option value={p}>{S.screens.ownPart(p)}</option>}</For>
          </select>
          <button type="button" class="screens-template-own" onClick={() => a.copy(range.value ? [range.value] : [])}>
            {S.screens.own}
          </button>
        </div>
      </>
    );
  }
  const seg = (k: Kind, label: string) => (
    <button type="button" class="seg" data-file={k} aria-pressed={k === b.kind ? "true" : "false"} onClick={() => a.switchTo(k)}>
      {label}
    </button>
  );
  return (
    <>
      {over}
      <p class="screens-template-head">{b.head}</p>
      <div class="screens-template-actions">
        {b.hasScript ? (
          <div class="segmented screens-template-files" role="group">
            {seg("template", S.screens.files.template!)}
            {seg("script", S.screens.files.script!)}
          </div>
        ) : (
          <button type="button" class="ghost screens-template-js" onClick={() => a.addScript()}>
            {S.screens.addJs}
          </button>
        )}
        {b.missing.length > 0 ? (
          <select class="screens-template-addpart" aria-label={S.screens.ownRange} onChange={(e) => a.copy([e.currentTarget.value])}>
            <option value="">{S.screens.addPart}</option>
            <For each={b.missing}>{(p) => <option value={p}>{S.screens.ownPart(p)}</option>}</For>
          </select>
        ) : null}
        {b.reveal ? (
          <button type="button" class="ghost screens-template-reveal" onClick={() => a.reveal()}>
            {S.screens.reveal}
          </button>
        ) : null}
        <button type="button" class="ghost screens-template-reset" onClick={() => a.reset()}>
          {S.screens.reset}
        </button>
      </div>
    </>
  );
}
