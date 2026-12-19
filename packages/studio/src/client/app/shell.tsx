import { createEffect, createMemo, createSignal, getOwner, Match, onSettled, Show, Switch, useContext, type Owner } from "solid-js";
import { render } from "@solidjs/web";
import { S } from "../strings.ts";
import { studioLoading } from "../loading-screen.ts";
import { AppContext, ShellContext, type Shell, type StudioApp } from "./context.ts";
import { Topbar } from "./topbar.tsx";
import { ActivityRail } from "./rail.tsx";
import { AppBanners, Notices } from "./notice.tsx";
import { Surfaces } from "./desk.tsx";
import { MobileBottom, MobileTop } from "./mobile.tsx";
import { ImportTextOverlay } from "./file.tsx";
import { MergeOverlay, QuickOverlay } from "../panes/overlays.tsx";
import { HistoryOverlay } from "../panes/history.tsx";
import { DropImportOverlay } from "../import-dialog.tsx";
import { TourOverlay } from "../tour.tsx";
import { Layers } from "../ui/layers.tsx";
import { applyTheme, applyZoom, osIsDark, watchOsDark } from "./layout-actions.ts";
import { tellAppTheme } from "./desktop.ts";

/** マウントされた Studio ルートのハンドル。owner は外枠 Context 内側の Solid Owner で、各ペインのブリッジやタブ画面はこの配下で生成する。 */
export interface StudioRootHandle {
  owner: Owner;
  app: StudioApp;
  dispose(): void;
}

/**
 * Studio シェルを root 要素に一度だけマウントする（プロジェクト取得完了までは読み込み中画面を表示）。
 * ルート Owner 配下で make を一度だけ呼んで store とツール群を初期化し、サブツリー生成用の owner と破棄用 dispose を返す。
 */
export function mountStudioRoot(root: HTMLElement, shell: Shell, make: () => StudioApp): StudioRootHandle {
  let owner: Owner | null = null;
  let app: StudioApp | null = null;
  const dispose = render(() => {
    app = make();
    return <StudioRoot shell={shell} app={app} take={(o) => (owner = o)} />;
  }, root);
  return { owner: owner!, app: app!, dispose };
}

/** Studio ルートコンポーネント。AppContext と ShellContext を提供し、内側の Owner を take コールバックへ渡す。 */
export function StudioRoot(props: { shell: Shell; app: StudioApp; take(owner: Owner): void }) {
  // テーマとズーム倍率はローディング・エラー画面にも効くよう html 要素へ反映する（カーソル移動ごとの再実行を避けるため memo 化する）
  const theme = createMemo(() => props.shell.state().theme);
  const zoom = createMemo(() => props.shell.state().zoom);
  const [dark, setDark] = createSignal(osIsDark());
  onSettled(() => watchOsDark((d) => setDark(d)));
  createEffect(
    () => ({ theme: theme(), dark: dark() }),
    (v) => applyTheme(v.theme, v.dark),
  );
  // デスクトップ版ではエクスポート用サブウィンドウ等の配色も揃うようシェル側へテーマ変更を通知する
  createEffect(theme, (t) => tellAppTheme(t));
  createEffect(zoom, (z) => applyZoom(z));
  return (
    <AppContext value={props.app}>
      <ShellContext value={props.shell}>
        <OwnerOf take={props.take} />
        <Switch>
          <Match when={props.shell.state().phase === "loading"}>
            {props.app.tools.env.mobile?.startupScreen ?? studioLoading(S.loading)}
          </Match>
          <Match when={props.shell.state().phase === "reconnecting" || props.shell.state().phase === "unpaired"}>
            {props.shell.state().phase === "unpaired" ? studioLoading(S.lan.pairAgain, "waiting") : studioLoading(S.lan.reconnecting)}
          </Match>
          <Match when={props.shell.state().phase === "failed"}>
            {studioLoading(S.loadFailed, "failed")}
          </Match>
          <Match when={props.shell.state().phase === "ready"}>
            <StudioShell />
          </Match>
        </Switch>
      </ShellContext>
    </AppContext>
  );
}

/**
 * モーダル・オーバーレイ群（⌘K パレット、競合マージ、変更履歴、テキスト一括インポート、素材ドロップ確認）、初回ガイドツアー（body 直下にポータル描画）、
 * および手続き型ダイアログレイヤー（ui/layers.tsx の askConfirm 等）をまとめて配置する。
 */
function Overlays() {
  const shell = useContext(ShellContext);
  const app = useContext(AppContext);
  const o = app.store.overlays;
  const parts = shell.parts!.overlays;
  return (
    <>
      <QuickOverlay items={o.quick.items} fallback={(q, opts) => parts.quickFallback(q, opts)} history={() => parts.quickHistory()} close={() => o.quick.close()} />
      <MergeOverlay shown={o.merge.shown} finish={(value) => o.merge.finish(value)} />
      <HistoryOverlay source={o.history.source} close={() => o.history.close()} loaded={() => o.history.loaded()} />
      <ImportTextOverlay />
      <DropImportOverlay files={o.drop.files} host={parts.dropImport} close={() => o.drop.close()} />
      <TourOverlay steps={parts.tour} index={o.tour.index} go={(i) => parts.tourGo(i)} close={() => o.tour.go(null)} />
      <Layers />
    </>
  );
}

/** マウント位置の Solid Owner を取得してコールバックへ渡す非描画ヘルパーコンポーネント。 */
function OwnerOf(props: { take(owner: Owner): void }) {
  props.take(getOwner()!);
  return null;
}

/** Studio メインシェル（上部バー、警告バナー、アクティビティレール＋各画面サーフェス、通知トースト、各種オーバーレイ）。 */
function StudioShell() {
  const shell = useContext(ShellContext);
  return (
    <>
      <Show when={!shell.state().mobile}>
        <ActivityRail />
      </Show>
      <Show when={shell.state().mobile} fallback={<Topbar />}>
        <MobileTop />
      </Show>
      <AppBanners />
      <Surfaces />
      <Notices />
      <Overlays />
      <div class="drop-cover" hidden={!shell.state().dropCover}>
        <p>{S.dropImport.overlay}</p>
      </div>
      <Show when={shell.state().mobile}>
        <MobileBottom />
      </Show>
    </>
  );
}
