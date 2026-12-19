import { join } from "node:path";
import type { ProjectInfo } from "./project.ts";

/**
 * シナリオ以外の診断が持つ file 名（プロジェクトルートからの相対パスまたは予約名）を実ファイルパスに解決する。
 * 設定ファイル、キャスト、翻訳、voice-lock.json、プロジェクトデータ（プラグイン検証）、カスタム CSS（ui.css）、
 * 画面テンプレート（ui.templates）およびその JS に対応し、解決できない場合は null を返す（VS Code には表示しない）。
 */
export function diagnosticFilePath(file: string, info: Pick<ProjectInfo, "root" | "configFile" | "paths">, work: { castFile?: string; dataFolder?: string } = {}): string | null {
  const castFile = work.castFile ?? "cast.json";
  const dataFolder = work.dataFolder ?? "data";
  if (file === castFile) return info.paths.cast;
  if (file === "liminalia.json") return info.configFile;
  if (file === "voice-lock.json") return info.paths.voiceLock;
  if (file.startsWith("lang/")) return join(info.paths.lang, file.slice(5));
  if (file.startsWith(`${dataFolder}/`)) return join(info.paths.data, file.slice(dataFolder.length + 1));
  // プロジェクトのカスタム CSS（ui.css）、画面テンプレート（ui.templates）とその JS（template-script-export など）はプロジェクトルートからの相対パス
  if (/\.(css|html|js)$/i.test(file)) return join(info.root, ...file.split("/"));
  return null;
}
