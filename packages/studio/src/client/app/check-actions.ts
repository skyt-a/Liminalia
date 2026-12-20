import { parse, suppressDiagnostics, type Diagnostic, type Expr, type Script, type VariantGroup } from "@liminalia/lang";
import type { CheckResult, ProfileRequest, TestPlayDiagnostic } from "../../protocol.ts";
import { askSceneInfo } from "../confirm-dialog.tsx";
import { openConfigEditor } from "../config-editor.tsx";
import { ignoreLines } from "../editor-actions.ts";
import { errorText } from "../errors.ts";
import { S } from "../strings.ts";
import { estimateValue, overflowDiagnostic, pagesOf, translatedPages, type OverflowDiagnostic } from "../model/overflow.ts";
import { DEFAULT_TODO_WORDS, parseTodoWords } from "../model/todos.ts";
import { overflowScopeOf } from "../panes/check.tsx";
import { totalChars } from "../panes/stats.tsx";
import { DEFAULT_PAGES, type ProfileState } from "../panes/profile.tsx";
import type { RegressState } from "../panes/regress.tsx";
import type { CheckViewHandle } from "../panes/check.tsx";
import { reload, type Dispatch } from "./actions.ts";
import { editorActions } from "./script-ops.ts";
import type { StudioStore } from "./store.ts";
import type { CheckTools, StudioTools } from "./tools.ts";

/** チェック画面の状態更新アクション（actions.ts の Action のうちチェック機能に関するもの）。 */
export type CheckAction =
  /**
   * 構文チェックを再実行する（保存 API が返した全体チェック結果 given があれば再取得を省く）。
   * later 指定時はデバウンスして最後の 1 回だけ実行する（Promise は即座に解決する）。完了後、エディタの波線・問題バッジへ反映し、チェック画面表示中なら文字数・TODO・マップも更新する。
   */
  | { type: "check/run"; given?: CheckResult; later?: boolean }
  /** チェック画面を開いた際の初期化（大容量素材、文字数、TODO、エンディング数を再取得する）。 */
  | { type: "check/open" }
  /** 全ルートテストを実行（実行中は無視）または停止する。 */
  | { type: "coverage/run" }
  | { type: "coverage/stop" }
  /** 保存済みの全ルートテスト結果を読み込む（first は起動時の初回読み込み。現セッションの結果がある場合や実行中はスキップ）。 */
  | { type: "coverage/load"; first?: boolean }
  /** メッセージウィンドウのテキストあふれ検査を実行する（実行中は無視）。 */
  | { type: "overflow/run" }
  /** テストプレイからの通知（新規セッション開始と実行時エラー診断の受信）。 */
  | { type: "testPlay/start"; session: string }
  | { type: "testPlay/diagnostic"; session: string; diagnostic: TestPlayDiagnostic }
  /** 文字数・表記ゆれを再集計して当日の文字数を記録する。表記ゆれグループの除外・解除、目標文字数の設定（null で解除）も含む。 */
  | { type: "stats/load" }
  | { type: "stats/ignore"; group: VariantGroup }
  | { type: "stats/unignore"; id: string; label: string }
  | { type: "stats/saveGoal"; goal: number | null }
  /** TODO コメントを再検索する。saveWords は対象キーワード（読点・カンマ区切り、空欄で既定値）を保存してから再検索する。 */
  | { type: "todos/load" }
  | { type: "todos/saveWords"; text: string }
  /** パフォーマンス計測を実行（計測中は無視）または中止する。 */
  | { type: "profile/run"; request: ProfileRequest }
  | { type: "profile/cancel" }
  /** ビジュアルリグレッションテストを実行（update 指定時は現在の描画を基準画像として更新。実行中は無視）または中止する。 */
  | { type: "regress/run"; update: boolean }
  | { type: "regress/cancel" }
  /** 大容量素材の一覧を再集計する。 */
  | { type: "heavyAssets/load" }
  /** テキストあふれが検出された行を該当言語のプレビューで開く（右ペインが閉じていれば開き、完了後に解決する）。 */
  | { type: "check/open-overflow"; diagnostic: OverflowDiagnostic }
  /**
   * 指定した診断コードを非表示にする（liminalia.json の check.severity に off を書き込み、プロジェクトと構文チェックを再実行する）。
   * 単一の Undo 操作として記録され、通知バーの「元に戻す」から復元できる。
   */
  | { type: "check/ignore-code"; code: string }
  /** 該当行の診断を抑制する（対象行に ignore コメントを挿入する）。 */
  | { type: "check/ignore-line"; diagnostic: Diagnostic }
  /** liminalia.json の編集ダイアログを開く（line 指定時は該当行へ移動し、diagnostic があれば問題内容を表示）。保存時に再チェックし、閉じた時点で解決する。 */
  | { type: "check/edit-config"; line?: number; diagnostic?: Diagnostic }
  /** シーン情報（視点人物・作中日付・場所）の入力ダイアログを開き、liminalia.json の scenes に保存する（label が null ならファイル先頭シーン）。 */
  | { type: "check/scene-info"; file: string; label: string | null };

/** 言語別プレイヤーでページあふれを計測するインターフェース（現在の端末サイズ・ゲーム設定・テーマで計測する）。 */
type OverflowMeasurer = Awaited<ReturnType<StudioStore["stage"]["openMeasurer"]>>;

/** チェック機能群が参照する StudioTools 型。 */
type Tools = StudioTools;

/** 構文チェックのデバウンス待機時間（ms。連続保存時に 1 回へまとめる）。 */
const CHECK_DELAY = 400;

/**
 * チェック機能のツール群を構築する。各 usecase、エディタ波線への反映処理、チェック画面リストの制御ハンドル、AbortController、多重実行防止カウンタを保持する。
 * 古い非同期レスポンスの破棄は Solid 側のリアクティブ制御に委ねる。
 */
export function checkTools(store: StudioStore, tools: Tools, dispatch: Dispatch): CheckTools {
  /** チェック画面の問題リストのスクロール位置制御ハンドル（CheckView マウント時に登録される）。 */
  let view: CheckViewHandle | null = null;
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  /** 実行中の構文チェックリクエスト数（並列・連続実行時もすべて完了するまで「実行中」状態を維持する）。 */
  let checking = 0;
  let checkRevision = 0;
  let coverageAbort: AbortController | null = null;
  let overflowBusy = false;
  let profileAbort: AbortController | null = null;
  let regressAbort: AbortController | null = null;
  let statsLoading = 0;

  /** 指定ファイルのテキストを取得する（エディタで開いている場合は未保存の編集中テキストを返す）。 */
  async function text(file: string): Promise<string> {
    const script = tools.script;
    return file === script.file && script.editor ? script.editor.text() : (await tools.api.file(file)).text;
  }

  async function runCheck(revision: number, given?: CheckResult): Promise<void> {
    // シナリオが参照するシステム変数一覧を更新する（取得失敗時は直前の値を維持）
    void dispatch({ type: "project/variables" });
    const c = store.check;
    if (given) c.set(given);
    else {
      checking++;
      c.setRunning(true);
      c.start();
      const r = await reload(c.data);
      if (--checking === 0) c.setRunning(false);
      // 新しい保存や再検査を受け付けた後に、古い行番号の波線を上書きしない。
      if (revision !== checkRevision || !r) return;
      c.set(r);
    }
    applyToEditors();
    if (store.shell.peek().surface === "check") {
      void loadStats();
      void loadTodos();
      // チェック画面のエンディング数はストーリーマップの slice から算出するためマップも再取得する
      void dispatch({ type: "map/reload" });
    }
  }

  async function runCoverage(): Promise<void> {
    if (coverageAbort) return;
    const abort = new AbortController();
    coverageAbort = abort;
    const cov = store.coverage;
    cov.setRun({ progress: null, running: true });
    try {
      await tools.script.flush();
      if (abort.signal.aborted) return;
      for await (const e of tools.api.coverageStream(abort.signal)) {
        if (e.kind === "progress") cov.setRun({ progress: e });
        else cov.set(e.result);
      }
      cov.setRun({ failure: null });
    } catch (e) {
      if (!abort.signal.aborted) {
        const text = errorText(e);
        cov.setRun({ failure: text });
        tools.notify(S.check.coverageFailed(text));
      }
    } finally {
      coverageAbort = null;
      cov.setRun({ progress: null, running: false });
    }
  }

  /** 旧バージョンのエンジンや変更前の設定で実行されたカバレッジ結果には、開発サーバー側で outdated フラグが付与される。 */
  async function loadCoverage(first: boolean): Promise<void> {
    const cov = store.coverage;
    if (coverageAbort || (first && cov.peek()) || (!first && !cov.peek())) return;
    // 取得失敗時は直前の結果を維持する（次回の外部変更または再実行時に更新）
    const r = await tools.api.lastCoverage().catch(() => undefined);
    if (r === undefined || coverageAbort) return;
    if (first && (!r || cov.peek())) return;
    cov.set(r);
  }

  /**
   * メッセージウィンドウからテキストがあふれるページを検査する（model/overflow.ts）。
   * 全シナリオの本文ページ（編集中ファイルは未保存の内容）をプレビュー用プレイヤーで現在の画面サイズ・設定・テーマに従って計測し、あふれた箇所を警告として一覧表示する。
   * 原文および選択された翻訳言語（既定は全言語）を言語別プレイヤーで計測し、翻訳側の警告には言語コードを付与する。
   */
  async function runOverflow(): Promise<void> {
    const project = store.project.peek();
    if (overflowBusy || !project) return;
    overflowBusy = true;
    const o = store.overflow;
    const files = project.files.map((f) => f.file);
    const found: OverflowDiagnostic[] = [];
    let measurer: OverflowMeasurer | null = null;
    try {
      o.setRunning({ done: 0, total: files.length });
      let languages: string[] = [];
      try {
        languages = (await tools.api.translationStatus()).languages;
      } catch {
        // 翻訳一覧を取得できない場合は原文のみ計測する
      }
      o.setLanguages(languages);
      const scope = overflowScopeOf(languages);
      const [original = "", ...others] = languages;
      const targets = scope === "*" ? [original, ...others] : [scope];
      // 埋め込み式の文字列初期値が判明している場合はその文字列長で計測する
      const initial = new Map<string, unknown>();
      try {
        for (const v of await tools.api.variables()) if (v.initial !== undefined) initial.set(v.path, v.initial);
      } catch {
        // 変数情報を取得できない場合はフォールバック文字列で計測する
      }
      const options = { value: (expr: Expr) => estimateValue(expr, (path) => initial.get(path)) };
      const label = (speaker: string) => speaker;
      const scripts = new Map<string, Script>();
      for (const language of targets) {
        const translated = language !== original;
        const translation = translated ? (await tools.api.translation(language)).file : null;
        measurer?.close();
        measurer = await store.stage.openMeasurer(language);
        for (const [i, file] of files.entries()) {
          o.setRunning({ done: i, total: files.length, ...(translated ? { language } : {}) });
          let script = scripts.get(file);
          if (!script) {
            script = parse(await text(file), file, { speakers: project.speakers });
            scripts.set(file, script);
          }
          const pages = translation ? translatedPages(script, translation, label, options) : pagesOf(script, label, options);
          const message = translated ? (lines: number, fits: number) => S.overflow.messageIn(language, lines, fits) : S.overflow.message;
          for (let at = 0; at < pages.length; at += 200) {
            const chunk = pages.slice(at, at + 200);
            const results = await measurer.measure(chunk.map(({ speaker, label, parts }) => ({ speaker, ...(label ? { label } : {}), parts })));
            results.forEach((r, k) => {
              if (r.overflow) found.push(overflowDiagnostic(chunk[k]!, r.lines, r.fits, message, S.overflow.hint, translated ? language : ""));
            });
          }
        }
      }
      o.setFound(suppressDiagnostics(found, { scripts, severity: store.project.peek()?.severity ?? project.severity }) as OverflowDiagnostic[]);
    } catch (e) {
      tools.notify(S.overflow.failed(errorText(e)));
    } finally {
      measurer?.close();
      overflowBusy = false;
    }
    o.setRunning(null);
  }

  async function loadStats(): Promise<void> {
    const st = store.stats;
    statsLoading++;
    st.setLoading(true);
    st.start();
    const v = await reload(st.data);
    if (--statsLoading === 0) st.setLoading(false);
    const report = v?.report ?? st.peek()?.report ?? null;
    if (!report) return;
    try {
      st.setProgress(await tools.state.recordText(totalChars(report)));
    } catch (e) {
      tools.notify(S.textProgress.failed(errorText(e)));
    }
  }

  async function changeStats(run: () => Promise<void>, done: string): Promise<void> {
    try {
      await run();
      tools.notify(done);
      await loadStats();
    } catch (e) {
      tools.notify(S.stats.failed(errorText(e)));
    }
  }

  async function saveGoal(goal: number | null): Promise<void> {
    try {
      store.stats.setProgress(await tools.state.setTextGoal(goal));
    } catch (e) {
      tools.notify(S.textProgress.failed(errorText(e)));
    }
  }

  async function loadTodos(): Promise<void> {
    store.todos.start();
    await reload(store.todos.data);
  }

  async function saveTodoWords(text: string): Promise<void> {
    const words = parseTodoWords(text);
    const same = words.length === DEFAULT_TODO_WORDS.length && words.every((w, i) => w === DEFAULT_TODO_WORDS[i]);
    try {
      const todoWords = same ? null : words;
      await tools.state.update((state) => {
        if (todoWords) state.todoWords = todoWords;
        else delete state.todoWords;
      });
    } catch (e) {
      tools.notify(S.todos.saveFailed(errorText(e)));
      return;
    }
    await loadTodos();
  }

  async function runProfile(req: ProfileRequest): Promise<void> {
    if (profileAbort) return;
    const abort = new AbortController();
    profileAbort = abort;
    const p = store.profile;
    let st: ProfileState = { kind: "running", page: 0, pages: req.pages ?? DEFAULT_PAGES, at: "" };
    p.set(st);
    try {
      await tools.script.flush();
      abort.signal.throwIfAborted();
      for await (const e of tools.api.profile(req, abort.signal)) {
        st = e.type === "progress" ? { kind: "running", page: e.page, pages: e.pages, at: e.at } : { kind: "done", report: e.report, folder: e.folder, ...(e.file ? { file: e.file } : {}) };
        p.set(st);
      }
    } catch (e) {
      st = abort.signal.aborted ? { kind: "cancelled" } : { kind: "failed", message: errorText(e) };
    }
    if (st.kind === "running") st = abort.signal.aborted ? { kind: "cancelled" } : { kind: "idle" };
    profileAbort = null;
    p.set(st);
  }

  async function runRegress(update: boolean): Promise<void> {
    if (regressAbort) return;
    const abort = new AbortController();
    regressAbort = abort;
    const r = store.regress;
    let st: RegressState = { kind: "running", done: 0, total: 0, scene: "" };
    r.set(st);
    try {
      await tools.script.flush();
      abort.signal.throwIfAborted();
      for await (const e of tools.api.regress({ update }, abort.signal)) {
        st = e.type === "progress" ? { kind: "running", done: e.done, total: e.total, scene: e.scene } : { kind: "done", result: e.result };
        r.set(st);
      }
    } catch (e) {
      st = abort.signal.aborted ? { kind: "cancelled" } : { kind: "failed", message: errorText(e) };
    }
    if (st.kind === "running") st = abort.signal.aborted ? { kind: "cancelled" } : { kind: "idle" };
    regressAbort = null;
    r.set(st);
  }

  async function loadHeavy(): Promise<void> {
    store.heavyAssets.start();
    await reload(store.heavyAssets.data);
  }

  /**
   * 構文チェック結果をメインエディタおよび分割エディタの波線（setSavedDiagnostics）へ反映し、インクリメンタル検査も再実行する。
   * これによりエディタヘッダーの問題数とファイル一覧のバッジが同期される。未保存の変更があるファイルは行ずれを防ぐため保存時まで反映を見送る。
   */
  function applyToEditors(): void {
    const result = store.check.peek();
    if (!result) return;
    const script = tools.script;
    const file = script.file;
    const sync = script.sync;
    if (file && sync && sync.file === file && script.editor!.text() === sync.base.text) script.editor!.setSavedDiagnostics(result.diagnostics.filter((d) => d.file === file));
    tools.split?.applyCheck(result.diagnostics);
  }

  /** 診断結果の言語に切り替えて該当行を開き、プレビューペインを表示する。 */
  async function openOverflow(d: OverflowDiagnostic): Promise<void> {
    await dispatch({ type: "preview/choose", language: d.previewLanguage });
    if (store.shell.peek().closed.includes("right")) tools.layout.togglePanel("right");
    await tools.script.open(d.file, d.line);
  }

  async function ignoreCode(code: string): Promise<void> {
    try {
      await tools.api.undoGroup("check", S.check.ignoredCode(code), () => tools.api.setCheckSeverity(code, "off"));
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "check/run" });
      if (code === "text-overflow" && store.overflow.peek()) void dispatch({ type: "overflow/run" });
    } catch (e) {
      tools.notify(errorText(e));
    }
  }

  async function ignoreLine(d: Diagnostic): Promise<void> {
    await ignoreLines(editorActions({ store, tools, dispatch }), [{ file: d.file, line: d.line, code: d.code }]);
    if (d.code === "text-overflow" && store.overflow.peek()) await dispatch({ type: "overflow/run" });
  }

  async function editConfig(line = 1, diagnostic?: Diagnostic): Promise<void> {
    try {
      await openConfigEditor(
        tools.api,
        (restart) => {
          void dispatch({ type: "project/reload" }).then(() => dispatch({ type: "check/run" }));
          tools.notify(restart ? S.project.settingsRestart : S.game.saved);
        },
        line,
        diagnostic,
      );
    } catch (e) {
      tools.notify(errorText(e));
    }
  }

  async function sceneInfo(file: string, label: string | null): Promise<void> {
    const key = label ? `${file}#${label}` : file;
    try {
      const scenes = await tools.api.scenes();
      const info = scenes[key] ?? {};
      const text = (v: unknown) => (typeof v === "string" ? v : "");
      const project = store.project.peek()!;
      const people = [...new Set([...Object.keys(project.cast), ...project.speakers])];
      const answer = await askSceneInfo(S.sceneInfo.title(label ? `#${label}` : `${file}.lim`), { pov: text(info.pov), date: text(info.date), place: text(info.place) }, people);
      if (!answer) return;
      await tools.api.setSceneInfo(key, answer);
      tools.notify(S.sceneInfo.saved(label ? `#${label}` : `${file}.lim`));
      void dispatch({ type: "check/run" });
    } catch (e) {
      tools.notify(errorText(e));
    }
  }

  const run = async (action: CheckAction): Promise<void> => {
    switch (action.type) {
      case "check/run": {
        const revision = ++checkRevision;
        if (checkTimer) clearTimeout(checkTimer);
        checkTimer = null;
        if (!action.later) return runCheck(revision, action.given);
        const given = action.given;
        checkTimer = setTimeout(() => {
          checkTimer = null;
          void runCheck(revision, given);
        }, CHECK_DELAY);
        return;
      }
      case "check/open":
        void loadHeavy();
        void loadStats();
        void loadTodos();
        // チェック画面のエンディング数はストーリーマップの slice から算出するためマップも再取得する
        void dispatch({ type: "map/reload" });
        return;
      case "coverage/run":
        return runCoverage();
      case "coverage/stop":
        coverageAbort?.abort();
        return;
      case "coverage/load":
        return loadCoverage(action.first ?? false);
      case "overflow/run":
        return runOverflow();
      case "testPlay/start":
        store.testPlay.begin(action.session);
        return;
      case "testPlay/diagnostic":
        store.testPlay.add(action.session, action.diagnostic);
        return;
      case "stats/load":
        return loadStats();
      case "stats/ignore": {
        const g = action.group;
        return changeStats(() => tools.api.ignoreVariant(g.id), S.stats.ignored(g.forms.map((f) => f.label).join("／")));
      }
      case "stats/unignore":
        return changeStats(() => tools.api.unignoreVariant(action.id), S.stats.unignored(action.label));
      case "stats/saveGoal":
        return saveGoal(action.goal);
      case "todos/load":
        return loadTodos();
      case "todos/saveWords":
        return saveTodoWords(action.text);
      case "profile/run":
        return runProfile(action.request);
      case "profile/cancel":
        profileAbort?.abort();
        return;
      case "regress/run":
        return runRegress(action.update);
      case "regress/cancel":
        regressAbort?.abort();
        return;
      case "heavyAssets/load":
        return loadHeavy();
      case "check/open-overflow":
        return openOverflow(action.diagnostic);
      case "check/ignore-code":
        return ignoreCode(action.code);
      case "check/ignore-line":
        return ignoreLine(action.diagnostic);
      case "check/edit-config":
        return editConfig(action.line, action.diagnostic);
      case "check/scene-info":
        return sceneInfo(action.file, action.label);
    }
  };

  return {
    run,
    applyToEditors,
    view: () => view,
    setView: (handle) => {
      view = handle;
    },
  };
}
