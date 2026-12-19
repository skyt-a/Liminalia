import type { StageState } from "@liminalia/sdk";
import { defineWebPlugin, type RenderContext } from "@liminalia/sdk/web";
import { pickImages, readStamps, type Stamp } from "./commands.ts";

/** スタンプ描画用レイヤーを取得する（未作成なら生成）。立ち絵より手前・メッセージウィンドウより奥（カメラ変換の対象外）に 1 つだけ配置する。 */
function layer(ctx: RenderContext): HTMLDivElement {
  let el = ctx.layers.fx.querySelector<HTMLDivElement>(":scope > .stamp-layer");
  if (!el) {
    el = document.createElement("div");
    el.className = "stamp-layer";
    Object.assign(el.style, { position: "absolute", inset: "0", pointerEvents: "none" });
    ctx.layers.fx.append(el);
  }
  return el;
}

async function place(ctx: RenderContext, s: Stamp): Promise<HTMLImageElement> {
  const img = await ctx.image(ctx.asset("images", s.image));
  Object.assign(img.style, { position: "absolute", left: `${s.x}px`, top: `${s.y}px`, translate: "-50% -50%" });
  layer(ctx).append(img);
  return img;
}

export default defineWebPlugin({
  name: "stamp",
  // 描画イベント購読（ctx.on）: DOM を MutationObserver で監視せずに話者の切り替わりを受け取る。
  // 話者が変わるたびにステージ要素へ data-stamp-speaker 属性を付与し、プロジェクト側 CSS で話者に応じたスタンプ配色を可能にする
  setup(host) {
    host.context.on("speaker", (e) => {
      if (e.speaker) host.stage.dataset.stampSpeaker = e.speaker;
      else delete host.stage.dataset.stampSpeaker;
    });
  },
  extensions: {
    renderers: {
      // パラメータ a には既定値が補完済み。wait にはコマンドの wait パラメータ（または定義の waits）が渡される
      stamp: async (ctx, a, wait) => {
        const img = await place(ctx, { image: String(a.image), x: Number(a.x), y: Number(a.y) });
        // スキップ中は ctx.time() が 0 を返すため、アニメーションは即座に完了する
        const done = img.animate([{ scale: 2, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: ctx.time(250), easing: "ease-out" }).finished;
        if (wait) await done;
      },
      "stamp-clear": (ctx) => layer(ctx).replaceChildren(),
      // プレイヤーにスタンプを選ばせる UI。クリックされた画像パスを返すとコマンド側の run が選択結果として受け取る（autoplay 時は呼ばれない）
      "stamp-pick": async (ctx, a) => {
        const panel = document.createElement("div");
        panel.className = "stamp-pick";
        Object.assign(panel.style, { position: "absolute", inset: "0", display: "flex", gap: "24px", alignItems: "center", justifyContent: "center", background: "rgb(0 0 0 / 0.5)" });
        // ステージへのクリック伝播（本文送り）を止める
        panel.addEventListener("click", (e) => e.stopPropagation());
        ctx.layers.overlay.append(panel);
        let withdraw: (() => void) | undefined;
        try {
          return await new Promise<string>((resolve) => {
            const buttons = pickImages(a.images).map((image) => {
              const b = document.createElement("button");
              b.type = "button";
              b.dataset.image = image;
              b.append(Object.assign(document.createElement("img"), { src: ctx.asset("images", image), alt: image }));
              b.addEventListener("click", () => resolve(image));
              panel.append(b);
              return b;
            });
            // 動画キャプチャ（lim shot --video）対応: クリック可能なボタン一覧をエンジンへ公開すると、UI を表示したまま通常の選択肢と同じ戦略で自動クリックされる
            // （ラベルはボタンのテキスト、aria-label、または内包画像の alt から取得）。古いエンジンとの互換性のためオプショナルチェーン（?.）で呼び出す
            withdraw = ctx.offer?.({ buttons });
          });
        } finally {
          withdraw?.();
          panel.remove();
        }
      },
      // 一時表示スタンプ: DOM 要素とタイマーを ctx.scope に登録しておくと、セーブデータのロード時やスキップ開始時にエンジン側で自動破棄される。
      // scope.sleep はスキップやクリック早送り時に待機時間が短縮される
      "stamp-burst": async (ctx, a, wait) => {
        if (typeof a.notice === "string" && a.notice !== "") ctx.notify(a.notice, { kind: "success", key: "stamp" });
        if (ctx.skipping) return;
        const scope = ctx.scope();
        const job = (async () => {
          const img = scope.add(await place(ctx, { image: String(a.image), x: Number(a.x), y: Number(a.y) }));
          await img.animate([{ scale: 2, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: ctx.time(200), easing: "ease-out" }).finished.catch(() => undefined);
          await scope.sleep(Number(a.time));
          scope.dispose();
        })();
        if (wait) await job;
      },
    },
    // セーブデータのロード時は保存状態（stage.extra）のみから画面を再構築し、出現アニメーションは再生しない
    restorers: [
      async (ctx: RenderContext, stage: StageState) => {
        layer(ctx).replaceChildren();
        for (const s of readStamps(stage.extra)) await place(ctx, s);
      },
    ],
  },
});
