import { join } from "node:path";
import type { Project } from "@liminalia/project";
import { liveConfig, templateFiles } from "../../../web/player-info.ts";

/**
 * 指定パスのファイル変更により、起動中のプレイヤーへ配信する設定（liveConfig、画面テンプレート本文を含む）が変化し得るかを判定する。
 * 対象は liminalia.json、シナリオファイル、および ui.templates に登録された画面テンプレート（デスクトップ版開発サーバー packages/web/vite.config.ts と共通の templateFiles で判定）。
 */
export function touchesLiveConfig(project: Project, path: string): boolean {
  if (path === join(project.root, "liminalia.json")) return true;
  if (path.startsWith(project.paths.scenario) && path.endsWith(".lim")) return true;
  return Object.values(templateFiles(project.root, liveConfig(project).ui)).includes(path);
}
