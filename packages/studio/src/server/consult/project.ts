import { COMMAND_META } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import type { StudioWorkspace } from "../workspace.ts";
import type { CastFileLike, CommandInfo } from "./prompt.ts";

/** AI 相談サービスが読み込み済みプロジェクトから参照するデータ・検証インターフェース（本文・話者・キャスト・素材・コマンド・構文チェック）。 */
export interface ConsultProject {
  root: string;
  scenarioDir: string;
  /** 指定シナリオの保存済みテキストを読み取る（改行は LF に正規化、未存在時は 404 StudioError）。 */
  read(file: string): string;
  /** 全シナリオのテキスト一覧を返す（プロジェクト内で使用実績のあるコマンドの抽出用）。 */
  texts(): string[];
  speakers: readonly string[];
  cast: CastFileLike;
  /** カテゴリ → 素材相対パス配列のマップ。 */
  assets: Readonly<Record<string, readonly string[]>>;
  commands: readonly CommandInfo[];
  /** 未保存のシナリオテキスト案を他ファイルとの整合性も含めてチェックし、当該ファイルの診断リストを返す。 */
  check(file: string, text: string): { severity: string; line: number; message: string; hint?: string }[];
}

/** 読み込み済みの Project と StudioWorkspace から ConsultProject アダプタを構築する。 */
export function consultProject(project: Project, ws: StudioWorkspace): ConsultProject {
  const cast = ws.castFile;
  // 話者一覧は cast.json の speakers と各キャラクター定義の speaker を合算する（プラグインの ctx.speakers() と同一基準）
  const own = Object.values(cast.cast).flatMap((e) => (e && typeof e === "object" && typeof (e as { speaker?: unknown }).speaker === "string" ? [(e as { speaker: string }).speaker] : []));
  return {
    root: project.root,
    scenarioDir: project.paths.scenario,
    read: (file) => ws.fileText(file).text.replace(/\r\n?/g, "\n"),
    texts: () => ws.files().map((f) => ws.fileText(f).text),
    speakers: [...new Set([...cast.speakers, ...own])],
    cast: cast as CastFileLike,
    assets: ws.assets(),
    // コマンド検索用の keywords がコマンド仕様自体にない場合は組み込みメタデータ表から補完する（プラグインの ctx.commands() と同一基準）
    commands: [...ws.commands.values()].map((c) => {
      const keywords = c.keywords ?? COMMAND_META[c.name]?.keywords;
      return keywords ? { ...c, keywords } : c;
    }),
    check: (file, text) => ws.checkText(file, text),
  };
}
