import type { AssetSuggestion, ScriptEdit, StudioPlugin, StudioScript } from "../../plugin.ts";
import { ApiError } from "../api.ts";
import { dataPlugin } from "../data-form.tsx";
import { planLineEdits } from "../model/line-edits.ts";
import { pluginAssetActions } from "../plugin-asset-actions.ts";
import { createPaneHost } from "../plugin-panes.tsx";
import { studioLanguage } from "../strings.ts";
import { createViewHost, pluginTitle, type HostedPlugin } from "../views.tsx";
import type { StudioApp } from "./context.ts";
import { herePlace } from "./nav-actions.ts";
import type { PluginCommand, PluginTools } from "./tools.ts";

/** 各機能タブ画面およびプロジェクトプラグインの画面・ペイン・コマンドへ渡すコンテキスト型（mount(el, ctx) の第 2 引数）。 */
export type ViewContext = Parameters<typeof createViewHost>[1];

/** 開発サーバー上の素材配信 URL（/assets/<種類>/<パス>）を組み立てる。 */
export function assetUrl(kind: string, path: string): string {
  return `/assets/${encodeURIComponent(kind)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** 画面・プラグイン用の ViewContext を構築する（テスト等による動的なプロジェクト書き換えにも追従できるよう参照時に最新値を取得する）。 */
export function viewContext(app: StudioApp): ViewContext {
  const { store, tools } = app;
  return {
    get project() {
      const p = store.project.peek()!;
      return { id: p.id, title: p.title, screen: p.screen, files: p.files, cast: p.cast, assets: p.assets };
    },
    readData: (name) => tools.api.readData(name),
    writeData: (name, text, baseHash) => tools.api.writeData(name, text, baseHash),
    assetUrl,
    uploadAsset: (kind, path, file, overwrite) => tools.api.uploadAsset(kind, path, file, overwrite),
    openScript: (file, line) => void tools.script.open(file, line),
    notify: (text) => tools.notify(text),
    script: scriptApi(app),
    language: studioLanguage(),
    openView: (id, state) => openPluginView(app, id, state),
  };
}

/**
 * 指定 ID のプロジェクトプラグイン画面を開く（ctx.openView）。上部バー配置の画面はそのタブへ、それ以外は「プラグイン」タブ内のサブ画面へ遷移し、
 * state があれば restoreNav へ渡す。組み込み画面や未登録 ID の場合は false を返す。同一サーフェス内の切り替え時も現在位置を履歴に記録する。
 */
export function openPluginView(app: StudioApp, id: string, state?: unknown): boolean {
  const { store, tools, dispatch } = app;
  const top = tools.views.slot(id);
  const surface = top?.plugin ? id : !top && tools.plugins.views.has(id) ? "plugins" : null;
  if (!surface) return false;
  if (store.shell.peek().surface === surface) void dispatch({ type: "nav/remember", place: herePlace(store, tools) });
  tools.layout.setSurface(surface);
  if (surface === "plugins") tools.views.restoreNav("plugins", { page: id, ...(state === undefined ? {} : { inner: state }) });
  else if (state !== undefined) tools.views.restoreNav(id, state);
  return true;
}

/**
 * プロジェクトプラグインへ公開するシナリオ操作 API（ctx.script）。
 * 現在開いているファイルの読み取り・行書き換え・カーソル移動通知を提供し、それ以外のファイルは読み取り専用でアクセスさせる。
 */
export function scriptApi(app: StudioApp): StudioScript {
  const { tools } = app;
  const script = tools.script;
  const open = () => (script.file && script.sync ? script.file : null);
  const editor = () => script.editor!;
  return {
    current: () => {
      const file = open();
      if (!file) return null;
      const state = editor().state;
      const { from, to, head } = state.selection.main;
      const at = (pos: number) => {
        const l = state.doc.lineAt(pos);
        return { line: l.number, ch: pos - l.from };
      };
      return {
        file,
        line: state.doc.lineAt(head).number,
        selection: from === to ? null : { from: at(from), to: at(to), text: state.sliceDoc(from, to) },
        readOnly: state.readOnly,
      };
    },
    text: () => (open() ? editor().text() : null),
    read: async (file) => {
      if (file === open()) return { file, text: editor().text() };
      try {
        const f = await tools.api.file(file);
        return { file: f.file, text: f.text };
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    apply: (edits: ScriptEdit[]) => {
      const file = open();
      const other = edits.findIndex((e) => e.file !== file);
      if (other >= 0) return { ok: false, reason: "not-open", index: other };
      if (editor().state.readOnly || script.sync?.blocked) return { ok: false, reason: "readonly" };
      const plan = planLineEdits(editor().text(), edits);
      if (!plan.ok) return plan;
      editor().applyChanges(plan.changes);
      return { ok: true };
    },
    onChange: (listener) => script.listen(listener),
  };
}

/**
 * 有効なプラグインリストを構築する（データスキーマ宣言に基づく自動生成の「データ」フォームを先頭に配置し、英語 UI 時は titleEn を優先する）。
 */
export function pluginList(app: StudioApp, plugins: readonly StudioPlugin[]): HostedPlugin[] {
  const forms = dataPlugin(app.store.project.peek()!.data);
  const titled = <T extends { title: string; titleEn?: string }>(x: T): T => (studioLanguage() === "en" && x.titleEn ? { ...x, title: x.titleEn } : x);
  return [...(forms ? [forms] : []), ...plugins].map((p) =>
    studioLanguage() === "en"
      ? {
          ...p,
          ...(p.views ? { views: p.views.map(titled) } : {}),
          ...(p.panes ? { panes: p.panes.map(titled) } : {}),
          ...(p.commands ? { commands: p.commands.map(titled) } : {}),
          ...(p.assetActions ? { assetActions: p.assetActions.map(titled) } : {}),
        }
      : p,
  );
}

/**
 * プロジェクトプラグインが提供する画面（「プラグイン」タブ内）・右ペイン拡張・コマンド・素材補完プロバイダを初期化する。
 * ViewHost と PluginPanes はルート Owner 配下で生成し、各コンテナ要素に対してプラグインの mount(el, ctx) で中身を描画させる。
 */
export function createPlugins(app: StudioApp, ctx: ViewContext, plugins: readonly HostedPlugin[], select: (id: string) => void): PluginTools {
  const { store, tools, dispatch } = app;
  const views = tools.owned(
    () =>
      createViewHost(
        plugins.flatMap((p) => (p.views ?? []).filter((v) => v.placement !== "screens").map((view) => ({ ...view, plugin: p.name }))),
        ctx,
        select,
        (text) => tools.notify(text),
        () => {
          if (store.shell.peek().surface === "plugins") void dispatch({ type: "nav/remember", place: herePlace(store, tools) });
        },
      ),
  );
  const panes = tools.owned(
    () =>
      createPaneHost(
        plugins.flatMap((p) => (p.panes ?? []).map((pane) => ({ pane, plugin: p.name }))),
        (name) => views.contextFor(name),
        (text) => tools.notify(text),
      ),
  );
  const commands: PluginCommand[] = plugins.flatMap((p) => (p.commands ?? []).map((command) => ({ command, plugin: p.name })));
  /** 素材サジェスト機能（suggestAssets）を実装しているプラグインのみを抽出する。 */
  const suggesters = plugins.filter((p) => typeof p.suggestAssets === "function");
  return {
    views,
    panes,
    commands,
    assetActions: pluginAssetActions(plugins, (name) => views.contextFor(name), (text) => tools.notify(text)),
    async run(c) {
      // プラグインコマンドが例外を投げても Studio 全体は停止させず、通知バーでエラーを表示する
      try {
        await c.command.run(views.contextFor(c.plugin));
      } catch (e) {
        tools.notify(`${pluginTitle(c.command)}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    suggestAssets(request) {
      if (suggesters.length === 0) return null;
      // 特定プラグインのサジェスト失敗で他プラグインの補完候補まで失われないよう個別にフォールバックする
      return Promise.all(suggesters.map((p) => p.suggestAssets!(request, views.contextFor(p.name)).catch((): AssetSuggestion[] => []))).then((lists) => lists.flat());
    },
  };
}
