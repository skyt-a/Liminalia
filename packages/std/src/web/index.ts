import { defineWebPlugin, type DialogueView, type DomHost, type Renderer, type Restorer, type SystemController } from "@liminalia/web";
import type { StageState } from "@liminalia/runtime";
import { actOf } from "../commands/act.ts";
import { readChat } from "../commands/chat.ts";
import { ARCHIVE_FILE } from "../commands/archive.ts";
import { readEffects } from "../commands/effect.ts";
import { emoteOf } from "../commands/emote.ts";
import { readHud } from "../commands/hud.ts";
import { readLighting } from "../commands/lighting.ts";
import { bgMovie } from "../commands/movie.ts";
import { readCutins, readFlipbookLoops } from "../commands/oneshot.ts";
import { readParticles } from "../commands/particles.ts";
import { STD_WEB_FEATURE_NAMES, STD_WEB_FEATURES, type StdWebFeature } from "../features.ts";
import * as anim from "./anim.ts";
// 遅延読み込みする各機能（LOADERS）の CSS は、テーマやプロジェクト CSS の上書き順序を一定に保つため起動時に一括で読み込む
import "./chapter.css";
import "./chat.css";
import "./emote.css";
import * as html from "./html.ts";
import "./hud.css";
import "./archive.css";
import * as image from "./image.ts";
import * as notify from "./notify.ts";
import "./oneshot.css";
import "./investigate.css";
import "./map-choice.css";
import "./manga.css";
import "./movie.css";
import * as screen from "./screen.ts";
import * as text from "./text.ts";
import "./staff-roll.css";

/** 機能単位で遅延読み込みされる描画モジュールのインターフェース（コマンド描画、ロード復元、言語切り替え再描画）。 */
interface Part {
  renderers: Record<string, Renderer>;
  restorers?: Restorer[];
  relocalizers?: Restorer[];
  dialogue?: DialogueView;
  setupArchive?(host: DomHost, system: SystemController): Promise<void>;
}

/**
 * 使用するプロジェクトでのみ読み込む機能別ローダー（機能名とコマンドの対応は ../features.ts の STD_WEB_FEATURES）。
 * ビルド時は機能ごとに別チャンクへ分割され、使用機能は起動前にプリロード（preloadStd）し、未使用機能は初回実行時に動的ロードする。
 * 基本機能（画像・アニメーション・画面効果・レイヤーテキスト・HTML・通知）は常時バンドルに含める。
 */
const LOADERS: Record<StdWebFeature, () => Promise<Part>> = {
  act: () => import("./act.ts"),
  chapter: () => import("./chapter.ts"),
  chat: () => import("./chat.ts"),
  archive: () => import("./archive.ts"),
  effect: () => import("./effect.ts"),
  emote: () => import("./emote.ts"),
  hud: () => import("./hud.ts"),
  investigate: () => import("./investigate.ts"),
  lighting: () => import("./lighting.ts"),
  manga: () => import("./manga.ts"),
  "map-choice": () => import("./map-choice.ts"),
  movie: () =>
    import("./movie.ts").then((m) => ({
      renderers: { ...m.bgMovieRenderers, movie: (ctx, a, wait) => m.movie(ctx, a, wait) },
      restorers: [...m.bgMovieRestorers, () => m.removeMovie()],
    })),
  oneshot: () => import("./oneshot.ts"),
  particles: () => import("./particles.ts"),
  "staff-roll": () => import("./staff-roll.ts"),
};

/** 読み込み完了済みの機能モジュールと、現在読み込み中（または完了済み）の Promise キャッシュ。 */
const parts = new Map<StdWebFeature, Part>();
const loading = new Map<StdWebFeature, Promise<Part>>();

/** 指定した機能モジュールを一度だけ動的ロードする（読み込み失敗時はキャッシュを消して次回描画時に再試行できるようにする）。 */
function load(feature: StdWebFeature): Promise<Part> {
  let p = loading.get(feature);
  if (!p) {
    p = LOADERS[feature]().then(
      (part) => {
        parts.set(feature, part);
        return part;
      },
      (e: unknown) => {
        loading.delete(feature);
        throw e;
      },
    );
    loading.set(feature, p);
  }
  return p;
}

/** ゲーム開始前に完了を待機するプリロード Promise 一覧（プラグインの setup で待機）。 */
const preloads: Promise<void>[] = [];

/**
 * 指定された機能モジュール群をゲーム開始前にプリロード開始する（本番ビルドではプロジェクトの使用機能のみ、開発サーバーでは "all" が virtual:liminalia/project から渡される）。
 * 未知の機能名は無視し、読み込み完了は WebPlugin の setup フックで待機する。
 */
export function preloadStd(features: readonly string[] | "all"): void {
  for (const f of features === "all" ? STD_WEB_FEATURE_NAMES : features) {
    if (!(f in LOADERS)) continue;
    preloads.push(
      load(f as StdWebFeature).then(
        () => undefined,
        (e: unknown) => console.warn(`標準の命令の描画（${f}）を読み込めません。描くときに読み直します`, e),
      ),
    );
  }
}

/** 遅延読み込み対応のコマンド描画ラッパー。ロード済みなら即時実行し、未ロードなら読み込み完了後に実行する（Runtime が完了を待つため実行順序は保たれる）。 */
function lazyRenderer(feature: StdWebFeature, name: string): Renderer {
  return (ctx, a, wait, stage) => {
    const part = parts.get(feature);
    if (part) return part.renderers[name]!(ctx, a, wait, stage);
    return load(feature).then((p) => p.renderers[name]!(ctx, a, wait, stage));
  };
}

/** 遅延読み込み対応のロード時復元ラッパー。未ロードの機能は、ステージ状態にその機能のデータが存在する場合（needs）のみ読み込む。 */
function lazyRestorer(feature: StdWebFeature, needs: (stage: StageState) => boolean): Restorer {
  return async (ctx, stage) => {
    const pending = loading.get(feature) ?? (needs(stage) ? load(feature) : null);
    if (!pending) return;
    for (const restore of (await pending).restorers ?? []) await restore(ctx, stage);
  };
}

/** 遅延読み込み対応の言語切り替え再描画ラッパー（未ロードの機能は表示中の要素が存在しないため何もしない）。 */
function lazyRelocalizer(feature: StdWebFeature): Restorer {
  return async (ctx, stage) => {
    const pending = loading.get(feature);
    if (!pending) return;
    for (const relocalize of (await pending).relocalizers ?? []) await relocalize(ctx, stage);
  };
}

/** 通常台詞をチャット UI に描画する DialogueView 委譲オブジェクト（ui.chat.dialogue 用）。ページ開始時に chat モジュールをロードして中継する。 */
const dialogue: DialogueView = {
  page: async (ctx, page, stage) => (await load("chat")).dialogue!.page(ctx, page, stage),
  follow: (ctx) => parts.get("chat")?.dialogue?.follow(ctx),
  choosing: (ctx, on, layer) => {
    const part = parts.get("chat");
    if (part) part.dialogue?.choosing(ctx, on, layer);
    else void load("chat").then((p) => p.dialogue?.choosing(ctx, on, layer));
  },
  clear: (ctx) => parts.get("chat")?.dialogue?.clear(ctx),
};

const lazyRenderers: Record<string, Renderer> = Object.fromEntries(STD_WEB_FEATURE_NAMES.flatMap((f) => STD_WEB_FEATURES[f].map((name) => [name, lazyRenderer(f, name)] as const)));

/** 標準コマンド群の Web 描画プラグイン（全プロジェクトに標準で組み込まれる）。 */
export default defineWebPlugin({
  name: "std",
  extensions: {
    renderers: {
      ...image.renderers,
      ...anim.renderers,
      ...screen.renderers,
      ...text.renderers,
      ...html.renderers,
      ...notify.renderers,
      ...lazyRenderers,
    },
    dialogue,
    // 前景アイテム（image）→ 立ち絵の変形状態（anim）の順に復元し、画面全体の効果（screen）は各レイヤーの構築完了後に適用する
    restorers: [
      ...image.restorers,
      ...anim.restorers,
      ...screen.restorers,
      lazyRestorer("movie", (stage) => bgMovie(stage.extra) !== undefined),
      lazyRestorer("particles", (stage) => Object.keys(readParticles(stage.extra)).length > 0),
      lazyRestorer("lighting", (stage) => readLighting(stage.extra) !== null),
      lazyRestorer("effect", (stage) => Object.keys(readEffects(stage.extra)).length > 0),
      lazyRestorer("chat", (stage) => readChat(stage.extra) !== null),
      lazyRestorer("oneshot", (stage) => readFlipbookLoops(stage.extra).length > 0 || readCutins(stage.extra).length > 0),
      lazyRestorer("hud", (stage) => readHud(stage.extra).length > 0),
      lazyRestorer("emote", (stage) => Object.values(stage.sprites).some((s) => emoteOf(s) !== null)),
      lazyRestorer("act", (stage) => Object.values(stage.sprites).some((s) => actOf(s) !== null)),
    ],
    // 表示言語の切り替え時に、画面上に残っているテキスト要素（@layer-text、チャット履歴、常駐 HUD）を再描画する
    relocalizers: [...text.relocalizers, lazyRelocalizer("chat"), lazyRelocalizer("hud")],
  },
  // ゲーム開始前に preloadStd で開始したモジュールの読み込み完了を待機する
  setup: async () => {
    await Promise.all(preloads);
  },
  // 図鑑機能の初期化（data/archive.json が存在するプロジェクトのみ画面 "archive" を登録し、解放監視を開始する）
  ready: async ({ host, system }) => {
    if (!loading.has("archive")) {
      // archive が未プリロードの場合は data/archive.json の存在を確認してから動的ロードする（ビルド済み環境ではマニフェストにないデータへの無駄なリクエストは発生しない）
      const has = await host.context.loadData(ARCHIVE_FILE).then(
        () => true,
        () => false,
      );
      if (!has) return;
    }
    await (await load("archive")).setupArchive!(host, system);
  },
});

export { fadeIn, fadeOutAndRemove, imageLayer, loadElement, registerLayerItem } from "./image.ts";

// 外部プラグイン向け SDK（@liminalia/sdk/web の registerLayerItem）から呼ばれるホスト実装を登録する
import { provide as provideToSdk } from "@liminalia/sdk/host";
import { registerLayerItem as registerLayerItemForSdk } from "./image.ts";
provideToSdk("std-web", { registerLayerItem: registerLayerItemForSdk });
