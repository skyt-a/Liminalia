import { CONSULT_ACTIONS } from "@liminalia/editor/agent-types";
import { castSides } from "@liminalia/lang";
import { stagePositions } from "../../stage-positions.ts";
import { analysisField, nearestState } from "../editor/context.ts";
import { spriteImage } from "../model/peek.ts";
import type { VariableInfo } from "../../protocol.ts";
import { isText } from "../model/lines.ts";
import { markWords } from "../model/scene-marks.ts";
import { castSpriteStep, paletteItems, variableItems } from "../palette.ts";
import type { QuickItem, QuickStageComposite, QuickStageLayer } from "../panes/overlays.tsx";
import { QuickHistory } from "../quick-search.ts";
import { isMac, S } from "../strings.ts";
import { pluginTitle } from "../views.tsx";
import { renameMacro } from "../editor-actions.ts";
import type { StudioApp } from "./context.ts";
import { IN_BROWSER } from "./desktop.ts";
import { plainText } from "./here-actions.ts";
import { clearPlayData, exportGame, playFrom, testPlay } from "./run.ts";
import { openHistory, showImportText, startTour } from "./menus.ts";
import * as Ops from "./script-ops.ts";
import { showStudioSettings } from "./studio-settings.ts";
import { showCharacterKnowledge } from "../character-knowledge.tsx";
import { showLoreHarvest } from "../lore-harvest.tsx";

/**
 * ⌘K クイックパレット（ファイル・シーン・画面・キャラクター・素材・変数・コマンド操作の横断検索）および上部バーの画面タブ順序・ショートカット表記を管理する。
 */

/** モバイル版で非表示にする画面 ID（プラグインの追加・作成は PC 環境で行うため除外）。 */
export const MOBILE_HIDDEN_VIEWS: ReadonlySet<string> = new Set(["plugins"]);
/** 上部バーにはタブを置かず常に「その他の画面」メニューから開く画面 ID（画面パーツ・CSS はゲーム設定から、タイムラインは右ペインからも起動可能）。 */
export const MENU_ONLY: ReadonlySet<string> = new Set(["screens", "timeline", "reviews", "voices", "trash"]);
/** 上部バーに配置するが ⌘ 数字ショートカットは割り当てない画面 ID（既存の ⌘8 プラグイン・⌘9 プロジェクトの番号を維持するため）。 */
const UNNUMBERED_VIEWS: ReadonlySet<string> = new Set(["screens"]);

const quickHistories = new Map<string, QuickHistory>();

/** プロジェクト識別子に対応する ⌘K 利用履歴（Frecency）インスタンスを返す。 */
export function quickHistoryFor(projectKey: string): QuickHistory {
  const key = projectKey || "default";
  let h = quickHistories.get(key);
  if (!h) {
    h = new QuickHistory(key);
    quickHistories.set(key, h);
  }
  return h;
}

/** 画面切り替えショートカットの表示ラベル（n は 1〜9）を返す。デスクトップ版は ⌘n / Ctrl+n、ブラウザ版は Mac で ⌃n、その他で Ctrl+Shift+n。 */
export function screenKeyLabel(n: number): string {
  if (isMac) return IN_BROWSER ? `⌃${n}` : `⌘${n}`;
  return IN_BROWSER ? `Ctrl+Shift+${n}` : `Ctrl+${n}`;
}

/** Mac 形式のショートカット表記（⌘⇧F 等）を非 Mac 環境向けに Ctrl 表記へ変換する（strings.ts の plainKeys と同等）。 */
export function keysText(keys: string): string {
  return isMac ? keys : keys.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘⌥/g, "Ctrl+Alt+").replace(/⌘/g, "Ctrl+").replace(/⇧/g, "Shift+").replace(/⌥/g, "Alt+");
}

/** CodeMirror 形式のキーバインド文字列（"Mod-Shift-j" 等）をメニュー表示用（"⌘⇧J" 等）に変換する。 */
export function keyLabel(key: string): string {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const names: Record<string, string> = mac ? { Mod: "⌘", Cmd: "⌘", Meta: "⌘", Ctrl: "⌃", Shift: "⇧", Alt: "⌥" } : { Mod: "Ctrl+", Cmd: "Ctrl+", Meta: "Win+", Ctrl: "Ctrl+", Shift: "Shift+", Alt: "Alt+" };
  const parts = key.split("-");
  const last = parts.pop() ?? "";
  return parts.map((p) => names[p] ?? `${p}+`).join("") + (last.length === 1 ? last.toUpperCase() : last);
}

/** 上部バーで「その他の画面」メニューの手前に並べる追加画面タブ ID 配列を決定する（横幅不足時は末尾からメニューへ折りたたまれる）。 */
export function moreScreens(app: StudioApp): string[] {
  const { tools } = app;
  // 「AI」タブは独立サーフェスではなく編集画面のレイアウト切り替えのため除外する
  return tools.views.ids.filter((id) => !MENU_ONLY.has(id) && id !== "map" && id !== "project" && !(tools.env.mobile && MOBILE_HIDDEN_VIEWS.has(id)));
}

/**
 * ⌘ 数字ショートカットの割り当て順（上部バーの表示順: シナリオ・フローチャート・チェック・追加タブ群・プロジェクト）を返す。
 * more 省略時は store.shell の moreIds を使用する。
 */
export function screenOrder(app: StudioApp, more: readonly string[] = app.store.shell.peek().moreIds): string[] {
  return ["desk", "map", "check", ...more.filter((id) => !UNNUMBERED_VIEWS.has(id)), "project"].slice(0, 9);
}

/** 各機能画面タブのツールチップ文字列（画面名＋ショートカットキー）を生成する。 */
export function screenTips(app: StudioApp, more?: readonly string[]): Record<string, string> {
  const views = app.tools.views;
  const tips: Record<string, string> = {};
  if (app.tools.env.touch) return tips;
  screenOrder(app, more).forEach((id, i) => {
    if (views.has(id)) tips[id] = `${views.title(id)} (${screenKeyLabel(i + 1)})`;
  });
  return tips;
}

/** 開いているファイルのカーソル行（または直近の台詞行）から現在の話者名を推定する。 */
function detectActiveSpeaker(app: StudioApp): string | null {
  const { store, tools } = app;
  const file = store.file.peekName();
  if (!file || store.shell.peek().surface !== "desk") return null;
  const editor = tools.script.editor;
  if (!editor) return null;
  const line = editor.cursorLine();
  const { table } = editor.state.field(analysisField);
  for (let i = line - 1; i >= Math.max(0, line - 6); i--) {
    const info = table[i];
    if (!info) continue;
    if (info.kind === "label") break;
    if (info.kind === "say" && info.name) return info.name;
  }
  return null;
}

/** ⌘K クイックパレットを開き、ファイル・シーン・画面・キャラクター・素材・各種アクションを一覧表示する（変数候補は非同期取得後に追記する）。 */
export function openQuick(app: StudioApp): void {
  const { store, tools, dispatch } = app;
  const quick = store.overlays.quick;
  if (quick.isOpen()) return;
  const project = store.project.peek()!;
  const file = store.file.peekName();
  const editor = tools.script.editor!;
  const views = tools.views;
  const surface = store.shell.peek().surface;
  const ro = editor.state.readOnly;
  const canInsert = !!file && !ro && surface === "desk";
  const insert = (lines: string[], cursorOffset?: number) => {
    tools.layout.setSurface("desk");
    tools.parts.insertAfterSelection(lines, cursorOffset);
  };
  const assetUrl = (kind: string, path: string) => tools.script.ctx.assetUrl(kind, path);
  const activeSpeaker = detectActiveSpeaker(app);

  // 現在のカーソル行のステージ状態（背景＋立ち絵）を取得し、パレット右側の立ち絵合成プレビューに使用する
  const stageState = store.stage.base?.view.stage ?? (file && surface === "desk" ? nearestState(editor.state, editor.cursorLine())?.state.stage : undefined);
  let stageContext: QuickStageComposite | undefined;
  if (stageState) {
    const sprites: QuickStageLayer[] = [];
    const positions = stagePositions(stageState.sprites, { rules: project.autoLayout, side: castSides(project.cast) }, project.cast);
    for (const [who, sp] of Object.entries(stageState.sprites)) {
      const img = spriteImage(project.cast, who, sp.appearance ?? "", sp.variant);
      if (!img) continue;
      const at = positions.get(who);
      const pos = at === "left" || at === "right" ? at : "center";
      sprites.push({ url: assetUrl("characters", img.path), pos });
    }
    const bgUrl = stageState.background ? assetUrl("backgrounds", stageState.background) : undefined;
    const bgColor = stageState.backgroundColor ?? undefined;
    if (bgUrl || bgColor || sprites.length > 0) {
      stageContext = { ...(bgUrl ? { bgUrl } : {}), ...(bgColor ? { bgColor } : {}), sprites };
    }
  }

  const order = screenOrder(app);
  const screenIds = ["desk", "map", "check", ...views.ids.filter((id) => id !== "map" && !(tools.env.mobile && MOBILE_HIDDEN_VIEWS.has(id)))];
  const screens = screenIds.map((id) => {
    const n = order.indexOf(id);
    return { id, title: id === "desk" ? S.surfaces.desk : id === "check" ? S.surfaces.check : views.title(id), ...(n >= 0 && !tools.env.touch ? { keys: screenKeyLabel(n + 1) } : {}) };
  });

  const sceneExcerpt = (targetFile: string, line: number): readonly string[] => {
    if (targetFile !== file) return [];
    const doc = editor.state.doc;
    const start = Math.max(1, line);
    const end = Math.min(doc.lines, start + 7);
    const out: string[] = [];
    for (let ln = start; ln <= end; ln++) out.push(doc.line(ln).text);
    return out;
  };

  // 別ファイルのシーン冒頭抜粋をファイル単位のキャッシュ付きで非同期取得する
  const fileCache = new Map<string, Promise<string[]>>();
  const loadSceneExcerpt = async (targetFile: string, line: number): Promise<readonly string[]> => {
    let task = fileCache.get(targetFile);
    if (!task) {
      task = tools.api.file(targetFile).then((res) => res.text.split(/\r?\n/));
      fileCache.set(targetFile, task);
    }
    const lines = await task;
    const start = Math.max(0, line - 1);
    return lines.slice(start, start + 8);
  };

  quick.open(
    paletteItems({
      files: project.files,
      current: file ? { file, labels: editor.state.field(analysisField).table.flatMap((info, i) => (info.kind === "label" && info.name ? [{ name: info.name, line: i + 1 }] : [])) } : null,
      screens,
      cast: project.cast,
      look: tools.look,
      assets: project.assets,
      assetKind: (kind) => S.assets.kinds[kind] ?? kind,
      bookmarks: tools.marks.bookmarkList(),
      scene: paletteScenes(app),
      sceneExcerpt,
      loadSceneExcerpt,
      ...(stageContext ? { stageContext } : {}),
      actions: paletteActions(app, { canInsert, insert, assetUrl, activeSpeaker, ...(stageContext ? { stageContext } : {}) }),
      canInsert,
      insert,
      assetUrl,
      playFromScene: (f, line) => playFrom(app, f, line),
      activeSpeaker,
      open: (f, line) => void tools.script.open(f, line),
      setSurface: (id) => tools.layout.setSurface(id),
      openCast: (who) => tools.screens.selectCast(who),
      openAsset: (kind, path) => Ops.openAsset(app, kind, path),
    }),
  );
  const openVariable = (v: VariableInfo) => Ops.openVariable(app, v.path);
  const varOpts = { openAt: (f: string, line: number) => void tools.script.open(f, line), canInsert, insert };
  const vars = store.project.variables;
  const shown = vars.peek();
  if (shown) quick.add(variableItems(shown, openVariable, varOpts));
  // 設定画面での変更に追従できるよう、次回パレット表示用にフローチャートのシーンタイトル定義をバックグラウンド更新する
  void dispatch({ type: "project/extra" });
  // シナリオ編集による参照行の変化を反映するため変数一覧を再取得する（取得済みの前回一覧があれば先に表示しておく）
  // 変数一覧の取得に失敗した場合は変数候補なしでそのまま表示を続ける
  void dispatch({ type: "project/variables" }).then(() => {
    const list = vars.peek();
    if (!shown && list) quick.add(variableItems(list, openVariable, varOpts));
  });
}

/**
 * ⌘K パレットでのシーン検索用メタデータ（フローチャート上のタイトル、冒頭本文、タグ・ステータス）を返す関数を生成する。
 * 冒頭本文はストーリーマップから引き、現在開いているファイルのみ未保存の最新ドキュメントから抽出する。
 */
function paletteScenes(app: StudioApp): (id: string) => { title?: string; text?: string; marks?: string } | undefined {
  const { store, tools } = app;
  const file = store.file.peekName();
  const texts = new Map((store.map.peek()?.nodes ?? []).map((n) => [n.id, n.text] as const));
  if (file) {
    const { lines, table } = tools.script.editor!.state.field(analysisField);
    let id: string | null = file;
    for (const [k] of [...texts]) if (k === file || k.startsWith(`${file}#`)) texts.delete(k);
    table.forEach((info, i) => {
      if (info.kind === "label" && info.name && !info.inDefine) id = `${file}#${info.name}`;
      else if (id && isText(info) && !info.inDefine) {
        texts.set(id, plainText(lines[i]!, info).slice(0, 80));
        id = null;
      }
    });
  }
  return (id) => {
    const title = store.project.extra.flowTitles()[id];
    const text = texts.get(id);
    const marks = markWords(store.toc.peekMarks()[id], (s) => S.sceneMarks.statuses[s] ?? s);
    return title || text || marks ? { ...(title ? { title } : {}), ...(text ? { text } : {}), ...(marks ? { marks } : {}) } : undefined;
  };
}

/** ⌘K パレットに登録する操作コマンド項目（どの画面からでも実行可能なメニューアクション群）を構築する。 */
function paletteActions(
  app: StudioApp,
  ctx: { canInsert: boolean; insert: (lines: string[], cursorOffset?: number) => void; assetUrl: (kind: string, path: string) => string; activeSpeaker: string | null; stageContext?: QuickStageComposite },
): QuickItem[] {
  const { store, tools, dispatch } = app;
  const P = S.palette;
  const touch = tools.env.touch;
  const out: QuickItem[] = [];
  const add = (label: string, run: () => void, keys?: string, enabled = true, extra?: Partial<QuickItem>) => {
    if (enabled) out.push({ label, detail: "", ...(keys && !touch ? { keys: keysText(keys) } : {}), ...extra, run });
  };
  const project = store.project.peek()!;
  const editor = tools.script.editor!;
  const split = tools.split;
  const shell = store.shell.peek();
  const surface = shell.surface;
  const setSurface = (id: string) => tools.layout.setSurface(id);
  const file = store.file.peekName();
  const ro = editor.state.readOnly;
  const hasSelection = !!file && surface === "desk" && !editor.state.selection.main.empty;

  // コンテキスト優先候補: カーソル行の話者と一致するキャラクターがいれば、その表情差分挿入ステップを最上位に出す
  if (ctx.canInsert && ctx.activeSpeaker) {
    const matched = Object.entries(project.cast).find(([who, entry]) => who === ctx.activeSpeaker || entry.speaker === ctx.activeSpeaker);
    if (matched) {
      const [who, entry] = matched;
      out.push({
        id: `action:sprite-here:${who}`,
        label: P.insertSpriteFor(who),
        detail: S.palette.kinds.cast!,
        words: `tachie sprite chara ${who}`,
        priority: 38,
        icon: () => tools.look.face(who, "face-20"),
        actionLabel: P.openStep,
        step: castSpriteStep(who, entry, ctx.insert, ctx.assetUrl, ctx.stageContext),
        run: () => undefined,
      });
    }
  }

  // マルチステップ操作: 立ち絵を挿入（キャラクター選択 → 表情差分 → 立ち位置 / 挿入）
  const castEntries = Object.entries(project.cast);
  if (ctx.canInsert && castEntries.length > 0) {
    out.push({
      id: "action:insert-sprite",
      label: P.insertSpriteStep,
      detail: "@chara",
      words: "tachie sprite chara insert",
      priority: 14,
      actionLabel: P.openStep,
      step: {
        title: P.insertSpriteStep,
        placeholder: P.characterPlaceholder,
        items: () =>
          castEntries.map(([who, entry]) => ({
            id: `sprite-pick:${who}`,
            label: who,
            detail: entry.speaker && entry.speaker !== who ? entry.speaker : "",
            kind: P.kinds.cast!,
            icon: () => tools.look.face(who, "face-20"),
            actionLabel: P.openStep,
            step: castSpriteStep(who, entry, ctx.insert, ctx.assetUrl, ctx.stageContext),
            run: () => undefined,
          })),
      },
      run: () => undefined,
    });
  }

  // マルチステップ操作: ジャンプを挿入（遷移先シーン選択 → @jump コマンド挿入）
  if (ctx.canInsert) {
    out.push({
      id: "action:insert-jump",
      label: P.insertJumpStep,
      detail: "@jump",
      words: "jump goto branch bunki",
      priority: 12,
      actionLabel: P.openStep,
      step: {
        title: P.insertJumpStep,
        placeholder: P.scenePlaceholder,
        items: () => {
          const list: QuickItem[] = [];
          const currentLabels = file ? editor.state.field(analysisField).table.flatMap((info, i) => (info.kind === "label" && info.name ? [{ name: info.name, line: i + 1 }] : [])) : [];
          for (const f of project.files) {
            const labels = f.file === file ? currentLabels : f.labels;
            for (const l of labels) {
              const target = f.file === file ? `#${l.name}` : `${f.file}#${l.name}`;
              const cmd = `@jump ${target}`;
              list.push({
                id: `jump-pick:${f.file}#${l.name}`,
                label: `# ${l.name}`,
                detail: `${f.file}.lim ${l.line}`,
                kind: P.kinds.scene!,
                actionLabel: P.insertAction,
                preview: { type: "text", title: `${f.file}.lim ${l.line}`, code: cmd },
                run: () => ctx.insert([cmd]),
              });
            }
          }
          return list;
        },
      },
      run: () => undefined,
    });
  }

  add(S.top.play, () => testPlay(app), undefined, true, { words: "play test preview saisei" });
  add(S.nav.playFromCursor, () => file && playFrom(app, file, editor.cursorLine()), S.nav.playFromKeys, !!file, { words: "play cursor test koko", ...(ctx.canInsert ? { priority: 11 } : {}) });
  add(S.agents.consult, () => tools.screens.consultHere(), S.agents.consultKeys, !!file && surface === "desk" && !!tools.screens.ai, { words: "ai ask consult soudan", ...(hasSelection ? { priority: 45 } : {}) });
  if (file && surface === "desk" && tools.screens.rehearse && !ro) {
    add(
      S.agents.rehearsal.here,
      () => {
        const sel = editor.state.selection.main;
        const doc = editor.state.doc;
        const from = doc.lineAt(sel.from).number;
        const to = doc.lineAt(Math.max(sel.from, sel.to - (sel.to > sel.from && doc.lineAt(sel.to).from === sel.to ? 1 : 0))).number;
        tools.screens.rehearse?.(file, from, to);
      },
      undefined,
      true,
      { words: "rehearsal rihasaru", ...(hasSelection ? { priority: 35 } : {}) },
    );
  }
  // AI クイック相談アクション（選択行または現在行を対象に送信し、AI ペインで回答を表示する）
  if (file && surface === "desk" && tools.screens.ai) {
    for (const id of CONSULT_ACTIONS) {
      out.push({
        id: `action:consult:${id}`,
        label: S.agents.consulting.actions[id]!,
        detail: S.agents.consult,
        words: `ai consult ${id}`,
        ...(hasSelection ? { priority: 30 } : {}),
        run: () => tools.screens.operateHere(id),
      });
    }
    if (!tools.env.mobile) {
      add(
        S.agents.knowledge.title,
        () =>
          showCharacterKnowledge({
            api: tools.api,
            at: { file, line: editor.cursorLine() },
            name: (id) => store.project.peek()?.cast[id]?.speaker ?? id,
            open: ({ file: source, line }) => {
              void tools.script.open(source, line);
            },
            ask: (item, mode) => tools.screens.askProblems([item], mode),
          }),
        undefined,
        true,
        { words: "knowledge chishiki memory", ...(ctx.activeSpeaker ? { priority: 32 } : {}) },
      );
    }
  }
  add(
    S.agents.loreHarvest.title,
    () =>
      showLoreHarvest({
        api: tools.api,
        at: file && surface === "desk" ? { file, line: editor.cursorLine() } : null,
        name: (id) => store.project.peek()?.cast[id]?.speaker ?? id,
        open: (source, line) => {
          void tools.script.open(source, line);
        },
        queueWrite: (write) => tools.state.queueWrite(write),
      }),
    undefined,
    !IN_BROWSER && !tools.env.mobile && !!tools.screens.ai && tools.state.aiEnabled,
  );
  add(S.top.aiTab, () => tools.layout.setAiWide(true), undefined, !!tools.screens.ai);
  // 定期実行および AI テストプレイはチェック画面内のサブタブとして開く（AI 有効時のみ）
  add(S.agents.routinesTitle, () => tools.screens.showCheck("routines"), undefined, !!tools.screens.routines);
  add(S.check.tabs.playtest, () => tools.screens.showCheck("playtest"), undefined, !!tools.screens.playtests);
  const playtest = tools.screens.playtests;
  if (file && surface === "desk" && playtest && !tools.env.mobile) {
    add(S.agents.playtest.prior.readHere, () => {
      const here = store.file.here.scene;
      playtest.store.setDraft({ start: here ? `${file}#${here}` : file, showPrior: true });
      playtest.store.select("new");
      tools.screens.showCheck("playtest");
    });
  }
  add(S.top.export, () => exportGame(app), undefined, true, { words: "export build kakidashi" });
  add(P.findInFile, () => (setSurface("desk"), Ops.find(app)), "⌘F", !!file, { words: "find search kensaku" });
  add(P.replaceInFile, () => (setSurface("desk"), Ops.findReplace(app)), undefined, !!file && !ro, { words: "replace chikan" });
  add(P.searchAll, () => (setSurface("desk"), tools.toc.focusSearch()), "⌘⇧F", true, { words: "search grep kensaku" });
  add(P.replaceAll, () => (setSurface("desk"), tools.toc.openReplace()), undefined, true, { words: "replace all chikan" });
  // マルチステップ操作: シナリオパーツを選択してカーソル行の直後へ挿入する
  if (!!file && !ro) {
    out.push({
      id: "action:insert-part",
      label: P.insertPart,
      detail: "",
      words: "part block command insert sounyu",
      priority: 13,
      actionLabel: P.openStep,
      step: {
        title: P.insertPart,
        placeholder: P.partPlaceholder,
        items: () => tools.parts.insertItems(),
      },
      run: () => undefined,
    });
  }
  add(P.checkRun, () => (setSurface("check"), void dispatch({ type: "check/run" })), undefined, true, { words: "check lint kensa" });
  add(P.coverageRun, () => (setSurface("check"), void dispatch({ type: "coverage/run" })), undefined, true, { words: "coverage route test" });
  add(S.fold, () => (setSurface("desk"), void dispatch({ type: "shell/fold", on: !store.shell.peek().fold })));
  add(S.reviews.addTitle, () => (setSurface("desk"), void dispatch({ type: "reviews/compose" })), "⌘⌥M", !!file);
  add(S.ruby.add, () => Ops.addRuby(app), "⌘⌥R", !!file && !ro && surface === "desk", { words: "ruby furigana", ...(hasSelection ? { priority: 40 } : {}) });
  add(S.ruby.glossary, () => void Ops.glossaryRubyAll(app), undefined, !!file && !ro, { words: "ruby glossary" });
  add(S.format.run, () => Ops.formatFile(app), undefined, !!file && !ro, { words: "format seikei" });
  add(S.copyText.scene, () => file && void Ops.copySceneText(app, file, store.file.here.scene ?? ""), undefined, !!file);
  // カーソル行にマクロ呼び出しまたは @define があれば定義ジャンプ・参照検索項目を追加する
  const macro = file && surface === "desk" ? Ops.macroOfLine(app, editor.cursorLine()) : null;
  if (macro) {
    add(S.nav.gotoMacro, () => Ops.gotoMacro(app, macro), "F12");
    add(
      S.nav.macroUses,
      () => {
        const at = Ops.cursorPoint(app, editor.cursorLine());
        void Ops.showMacroUses(app, macro, at.x, at.y);
      },
      "⇧F12",
    );
    add(S.nav.macroRename, () => void renameMacro(Ops.editorActions(app), macro, Ops.macroPrefer(app, macro)), undefined, !ro);
  }
  add(S.bookmarks.toggleAction, () => void dispatch({ type: "marks/bookmark-toggle" }), "⌘⌥K", !!file && surface === "desk");
  add(S.bookmarks.next, () => void dispatch({ type: "marks/bookmark-jump", dir: 1 }), "F2", !!file && surface === "desk");
  add(S.bookmarks.prev, () => void dispatch({ type: "marks/bookmark-jump", dir: -1 }), "⇧F2", !!file && surface === "desk");
  add(S.split.openPick, () => void dispatch({ type: "split/pick" }), undefined, !!split && store.project.peek()!.files.length > 1);
  add(S.split.swap, () => void dispatch({ type: "split/swap" }), undefined, !!split?.file);
  add(S.split.close, () => void dispatch({ type: "split/close" }), undefined, !!split?.file);
  add(S.importText.open, () => (setSurface("desk"), showImportText(app)), undefined, !!file && !ro);
  add(S.history.open, () => void openHistory(app), undefined, !!file);
  add(S.panels.toc, () => tools.layout.togglePanel("toc"), undefined, !touch);
  add(S.panels.parts, () => tools.layout.togglePanel("parts"));
  add(S.panels.right, () => tools.layout.togglePanel("right"), undefined, !touch);
  add(S.panels.filmstrip, () => tools.layout.togglePanel("filmstrip"), undefined, !touch);
  add(P.zoomIn, () => stepZoom(app, 1), "⌘＋");
  add(P.zoomOut, () => stepZoom(app, -1), "⌘−");
  add(P.zoomReset, () => setZoom(app, 1), "⌘0");
  add(P.theme, () => cycleTheme(app), undefined, true, { words: "theme dark light haishoku" });
  add(S.language, () => void tools.layout.switchLanguage(), undefined, true, { words: "language lang gengo" });
  add(S.reload, () => void dispatch({ type: "studio/reload" }), "⌘⇧R", !store.project.peekReloading());
  add(S.playData.clear, () => void clearPlayData(app));
  add(S.tour.menu, () => startTour(app), undefined, !touch);
  add(S.studioSettings.menu, () => void showStudioSettings(app), undefined, !touch);
  // AI エージェント設定は Studio 設定モーダルのエージェントセクションを開く
  add(S.agents.pane.agentSettings, () => void showStudioSettings(app, "agents"), undefined, !touch && !!tools.screens.ai);
  for (const c of tools.plugins.commands) add(pluginTitle(c.command), () => void tools.plugins.run(c), c.command.key ? keyLabel(c.command.key) : undefined);
  return out;
}

/** テーマ配色をライト → ダーク → 自動の順で切り替える。 */
export function cycleTheme(app: StudioApp): void {
  const order = ["light", "dark", "auto"] as const;
  const cur = app.store.shell.peek().theme;
  const next = order[(order.indexOf(cur) + 1) % order.length]!;
  void app.dispatch({ type: "shell/theme", theme: next });
}

/** UI ズーム段階を +1 または -1 変更する。 */
export function stepZoom(app: StudioApp, delta: 1 | -1): void {
  const cur = app.store.shell.peek().zoom;
  const steps = [0.85, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
  let idx = steps.findIndex((s) => s >= cur - 0.01);
  if (idx < 0) idx = steps.length - 1;
  const next = steps[Math.max(0, Math.min(steps.length - 1, idx + delta))]!;
  setZoom(app, next);
}

/** UI ズーム倍率を指定値に設定する。 */
export function setZoom(app: StudioApp, zoom: number): void {
  void app.dispatch({ type: "shell/zoom", zoom });
}
