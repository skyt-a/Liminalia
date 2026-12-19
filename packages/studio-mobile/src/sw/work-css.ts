import { rewriteCssReferences, uiCssFiles } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import { liveConfig } from "../../../web/player-info.ts";
import { MOBILE_API } from "../protocol.ts";
import { ROOT } from "./root.ts";

/**
 * プロジェクトのカスタム CSS（liminalia.json の ui.css）をプレイヤーの virtual:liminalia/work-css と同形式で返す（GET /__mobile/work-css）。
 * モバイル / ブラウザ版は Vite の CSS パイプラインを通さないため、CSS 内のプロジェクト内を指す url() と @import を Service Worker の配信 URL に書き換える
 * （アセットフォルダ配下は /assets/*、それ以外は /__mobile/repo/file エンドポイント）。
 */
export async function workCssFiles(project: Project, read: (local: string) => Promise<Uint8Array | null | undefined>): Promise<{ file: string; css: string }[]> {
  const out: { file: string; css: string }[] = [];
  const assets = project.paths.assets;
  const urlOf = (path: string) => {
    const local = `${ROOT}/${path}`;
    if (local.startsWith(`${assets}/`)) return `/assets/${local.slice(assets.length + 1).split("/").map(encodeURIComponent).join("/")}`;
    return `${MOBILE_API}/repo-file?path=${encodeURIComponent(path)}`;
  };
  for (const file of uiCssFiles(liveConfig(project).ui)) {
    const data = await read(`${ROOT}/${file}`).catch((e: unknown) => {
      // 読み込めない CSS ファイルはスキップする（ファイル不在自体は診断チェックの ui-css-missing で報告される）
      console.warn(`作品の CSS ${file} を読めません`, e);
      return null;
    });
    if (!data) continue;
    out.push({ file, css: rewriteCssReferences(new TextDecoder().decode(data), file, urlOf) });
  }
  return out;
}

/** プロジェクトのカスタム CSS に影響し得るファイル書き込みか判定する（liminalia.json または .css ファイル）。 */
export function touchesWorkCss(path: string): boolean {
  return path === `${ROOT}/liminalia.json` || path.endsWith(".css");
}

/** カスタム CSS の更新をプレイヤーへ通知するイベント名（受信したプレイヤーは GET /__mobile/work-css を再取得する）。 */
export const WORK_CSS_CHANGED = "liminalia:work-css-changed";
