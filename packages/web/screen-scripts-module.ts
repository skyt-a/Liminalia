import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { screenScriptFile } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import type { Plugin } from "vite";
import { liveConfig } from "./player-info.ts";

/**
 * カスタム画面スクリプト用の Vite 仮想モジュール（virtual:liminalia/screen-scripts、docs/design/screen-templates.md の「画面の JS」）。
 * 各標準画面について、テンプレートと同ディレクトリ・同名の .js（未設定時は ui/screens/<画面>/<画面>.js）が存在すれば読み込む。
 * ローカルプラグイン（plugins: ["."]）と同等の信頼境界として扱い、制限モード（--restricted / LIMINALIA_RESTRICTED=1）では読み込まない。
 *
 * - 本番ビルド時はバンドルに直接取り込まれる（ui/ ディレクトリ自体はそのままコピーしない）。
 * - 開発サーバーでは JS 保存時に HMR イベント経由でプレイヤー側のハンドラを差し替える（ページリロードなしで次回画面オープン時から反映: src/screen-scripts.ts）。
 *   ファイルの追加・削除や liminalia.json の ui.templates 変更時も仮想モジュールを再生成して通知する。
 */
export const SCREEN_SCRIPTS_ID = "virtual:liminalia/screen-scripts";
/** 画面スクリプト更新時にプレイヤー側へ送信する HMR カスタムイベント名（src/screen-scripts.ts が購読）。 */
export const SCREEN_SCRIPTS_EVENT = "liminalia:screen-scripts";

/** 実在する画面スクリプト一覧（画面名と絶対パス）を返す。制限モード時は空配列を返す。 */
export function screenScriptFiles(p: Project, screens: readonly string[]): { screen: string; path: string }[] {
  if (p.restricted) return [];
  const templates = (liveConfig(p).ui as { templates?: unknown } | undefined)?.templates;
  const out: { screen: string; path: string }[] = [];
  for (const screen of screens) {
    const path = resolve(p.root, ...screenScriptFile(templates, screen).split("/"));
    const rel = relative(resolve(p.root), path);
    if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) continue;
    if (existsSync(path) && statSync(path).isFile()) out.push({ screen, path });
  }
  return out;
}

/** 仮想モジュールの ESM ソースコードを生成する。 */
export function screenScriptsSource(files: readonly { screen: string; path: string }[]): string {
  const lines = files.map((f, i) => `import s${i} from ${JSON.stringify(f.path)};`);
  lines.push(`export const screenScripts = { ${files.map((f, i) => `${JSON.stringify(f.screen)}: s${i}`).join(", ")} };`);
  lines.push(`if (import.meta.hot) import.meta.hot.accept((m) => { if (m) window.dispatchEvent(new CustomEvent(${JSON.stringify(SCREEN_SCRIPTS_EVENT)}, { detail: m.screenScripts })); });`);
  return lines.join("\n");
}

export function screenScriptsModule(p: Project, screens: () => readonly string[]): Plugin {
  const resolved = `\0${SCREEN_SCRIPTS_ID}`;
  /** 監視対象となる各画面スクリプトの候補ファイルパス一覧を返す（ui.templates の設定に応じて変化）。 */
  const candidates = () => {
    const templates = (liveConfig(p).ui as { templates?: unknown } | undefined)?.templates;
    return screens().map((screen) => resolve(p.root, ...screenScriptFile(templates, screen).split("/")));
  };
  return {
    name: "liminalia-screen-scripts",
    configureServer(server) {
      if (p.restricted) return;
      const keyOf = () => JSON.stringify(screenScriptFiles(p, screens()));
      let key = keyOf();
      const watched = new Set<string>();
      const watch = () => {
        for (const c of candidates()) {
          if (watched.has(c)) continue;
          watched.add(c);
          server.watcher.add(c);
        }
      };
      watch();
      // 既存ファイルの内容変更は標準 HMR に任せ、ファイルの追加・削除やパス設定変更時は仮想モジュール自体を無効化して再通知する
      const changed = (path: string) => {
        if (path !== join(p.root, "liminalia.json") && !watched.has(path)) return;
        watch();
        const next = keyOf();
        if (next === key) return;
        key = next;
        const mod = server.moduleGraph.getModuleById(resolved);
        if (mod) void server.reloadModule(mod);
      };
      server.watcher.on("add", changed);
      server.watcher.on("unlink", changed);
      server.watcher.on("change", changed);
    },
    resolveId: (source) => (source === SCREEN_SCRIPTS_ID ? resolved : null),
    load(id) {
      if (id !== resolved) return null;
      return screenScriptsSource(screenScriptFiles(p, screens()));
    },
  };
}
