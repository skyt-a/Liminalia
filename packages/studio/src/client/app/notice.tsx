import { createEffect, createMemo, For, Show, useContext } from "solid-js";
import type { ProjectInfo } from "../../protocol.ts";
import { S } from "../strings.ts";
import { AppContext, ShellContext } from "./context.ts";

/** 読み込み失敗または制限モードにより無効化されたプラグインの警告バナー状態（load はデスクトップ版の「プラグインを読み込む」ボタン表示可否）。 */
export interface PluginBanner {
  hidden: boolean;
  text: string | null;
  load: boolean;
}

/** ProjectInfo.pluginErrors からプラグイン警告バナーの表示状態を生成する（該当なしの場合は非表示にしつつ直前の文面を保持）。 */
export function pluginBanner(project: ProjectInfo, canLoad: boolean, prev: PluginBanner | undefined): PluginBanner {
  const list = project.pluginErrors ?? [];
  if (list.length === 0) return { ...(prev ?? { text: null, load: false }), hidden: true };
  // 制限モード（lim studio --restricted や VS Code の未信頼ワークスペース）では無効化理由を 1 文にまとめて表示する
  const text = project.restricted
    ? S.pluginTrouble.restricted(list.map((e) => e.spec).join(S.listSep))
    : S.pluginTrouble.banner(list.map((e) => `${e.spec}${S.paren(S.pluginTrouble.reason(e.message))}`).join(S.listSep));
  // デスクトップ版の制限モードでは「プラグインを読み込む」ボタンを表示する（押下時にシェル側で確認ダイアログを出してから読み込む）
  return { hidden: false, text, load: !!project.restricted && canLoad };
}

/** 画面上部の警告バナー群（保存失敗バナーおよびプラグイン読み込みエラーバナー）。 */
export function AppBanners() {
  const shell = useContext(ShellContext);
  const app = useContext(AppContext);
  const s = () => shell.state();
  // プロジェクト情報の slice を購読し、再読み込みのたびにバナー状態を再計算する
  const plugin = createMemo((prev?: PluginBanner) => pluginBanner(app.store.project.data(), shell.parts!.canLoadPlugins, prev));
  return (
    <div class="app-banners">
      <div class="app-banner is-error" role="alert" hidden={!s().saveBanner}>
        <span>
          {S.saveTrouble.offline}
          {S.sentenceSep}
          {shell.parts!.saveFix}
        </span>
        <button type="button" class="ghost" onClick={() => shell.act.retrySave()}>
          {S.saveTrouble.retry}
        </button>
      </div>
      <div class="app-banner" role="status" hidden={plugin().hidden}>
        <Show when={plugin().text !== null}>
          <span>{plugin().text}</span>
          <Show when={plugin().load}>
            <button type="button" class="ghost" onClick={() => shell.act.loadPlugins()}>
              {S.pluginTrouble.load}
            </button>
          </Show>
          <button type="button" class="ghost" onClick={() => shell.act.setSurface("check")}>
            {S.pluginTrouble.open}
          </button>
        </Show>
      </div>
    </div>
  );
}

/**
 * 画面下部のメイン通知トーストと、その上段に退避された「元に戻す」付き通知スタックを描画する。
 * 描画後にメイン通知バーの位置を計測して上段スタックの配置高さを同期する。
 */
export function Notices() {
  const app = useContext(AppContext);
  const n = app.store.notice;
  let notice: HTMLElement | undefined;
  createEffect(
    () => ({ shown: n.shown(), kept: n.kept() !== null }),
    ({ kept }) => {
      if (!notice || !kept) return;
      n.setKeptBottom(notice.hidden ? getComputedStyle(notice).bottom : `${Math.max(0, window.innerHeight - notice.getBoundingClientRect().top + 6)}px`);
    },
  );
  return (
    <>
      <div class="notice" role="status" hidden={n.shown().hidden} ref={(el) => (notice = el)}>
        {n.shown().text}
        <Show when={n.shown().label !== null}>
          <button type="button" class="ghost notice-action" onClick={() => void app.dispatch({ type: "notice/run" })}>
            {n.shown().label}
          </button>
        </Show>
        <Show when={n.shown().label !== null && (n.shown().more ?? null) !== null}>
          <button type="button" class="ghost notice-action notice-action-more" onClick={() => void app.dispatch({ type: "notice/run", more: true })}>
            {n.shown().more}
          </button>
        </Show>
      </div>
      <Show when={n.kept() !== null}>
        <div class="notice-kept" role="status" style={n.keptBottom() === null ? undefined : { "--notice-kept-bottom": n.keptBottom()! }}>
          <For each={n.kept() ?? []}>
            {(item) => (
              <div class="notice-kept-item">
                {item.text}
                <button type="button" class="ghost notice-action" onClick={() => void app.dispatch({ type: "notice/kept", id: item.id })}>
                  {item.label}
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
