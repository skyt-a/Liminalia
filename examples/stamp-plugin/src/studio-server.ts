import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineStudioServerPlugin, type StudioServerContext } from "@liminalia/sdk/studio-server";

/**
 * 「スタンプ帳」プラグインの Studio 開発サーバー側ハンドラ。
 * ブラウザからは直接取得できないアセットのファイルサイズを Node.js 側で集計して返す。
 * 単発レスポンスのルート（ctx.server で呼び出し）とストリーミングルート（ctx.stream で呼び出し）の両方を示す。プラグイン名は "./studio" と同じ "stamp"。
 */
function stamps(ctx: StudioServerContext): string[] {
  try {
    return readdirSync(join(ctx.paths.assets, "image", "stamps")).filter((f) => /\.(png|webp)$/.test(f)).sort();
  } catch {
    return [];
  }
}

export default defineStudioServerPlugin({
  name: "stamp",
  routes: {
    // スタンプ画像の枚数と合計バイト数を返すエンドポイント
    "GET /total": (_req, ctx) => {
      const files = stamps(ctx);
      const bytes = files.reduce((n, f) => n + statSync(join(ctx.paths.assets, "image", "stamps", f)).size, 0);
      return { count: files.length, bytes };
    },
    // スタンプ系コマンドを使用しているシナリオ行の一覧を返す。パース済み AST（ctx.parse）を利用するため独自に行解析する必要がない。
    // ctx.apiVersion が 2 未満の古い Studio には ctx.parse が存在しないため空配列にフォールバックする
    "GET /uses": (_req, ctx) => {
      if (!ctx.parse || !ctx.scripts) return [];
      return ctx.scripts().flatMap((file) =>
        (ctx.parse!(file)?.body ?? []).flatMap((s) => (s.kind === "command" && s.name.startsWith("stamp") ? [{ file, line: s.line, command: s.name }] : [])),
      );
    },
    // 画像 1 枚ずつサイズをストリーミング返却する。クライアント側で中断（req.signal.aborted）されたら処理を打ち切る
    "POST /scan": async function* (req, ctx) {
      for (const f of stamps(ctx)) {
        if (req.signal.aborted) return;
        yield { path: `stamps/${f}`, bytes: statSync(join(ctx.paths.assets, "image", "stamps", f)).size };
      }
    },
  },
});
