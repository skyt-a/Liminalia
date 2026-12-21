import { COMMAND_META } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import type { StudioWorkspace } from "../workspace.ts";
import { formatStageSnapshot } from "./stage-context.ts";
import type { CastFileLike, CommandInfo } from "./prompt.ts";

/** AI 相談サービスが読み込み済みプロジェクトから参照するデータ・検証インターフェース（本文・話者・キャスト・素材・コマンド・構文チェック）。 */
export interface ConsultProject {
  root: string;
  scenarioDir: string;
  /** 指定シナリオの保存済みテキストを読み取る（改行は LF に正規化、未存在時は 404 StudioError）。 */
  read(file: string): string;
  stageBefore?(file: string, text: string, line: number): Promise<string>;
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
    async stageBefore(file, text, line) {
      // コメントと空行には実行状態がないので、直後の命令の実行前か本文の表示前を使う。
      const lines = text.split("\n");
      const passive = (n: number) => /^\s*(?:\/\/|$)/.test(lines[n - 1]!);
      let target = line;
      while (target <= lines.length && passive(target)) target++;
      const atEnd = target > lines.length;
      if (atEnd) {
        target = line - 1;
        while (target > 0 && passive(target)) target--;
      }
      if (!target) return "";
      const { sweep } = await ws.sweep(file, { from: target, to: target });
      if (sweep.how !== "entry" || sweep.hash !== ws.fileText(file).hash || text !== this.read(file)) return "";
      const command = sweep.after[target];
      const index = atEnd ? command?.stage : command?.before?.stage;
      const stage = index === undefined ? (atEnd ? undefined : sweep.lines[target]?.save.stage) : sweep.stages[index];
      if (!stage) return "";
      const { background, backgroundColor, backgroundGrade, backgroundTone, camera } = stage;
      return formatStageSnapshot({
        bg: background || backgroundColor ? {
          ...(background ? { image: background } : {}),
          ...(backgroundColor ? { color: backgroundColor } : {}),
          ...(backgroundGrade ? { grade: backgroundGrade } : {}),
          ...(backgroundTone?.image === background ? { tone: backgroundTone.tone } : {}),
        } : null,
        characters: Object.entries(stage.sprites).map(([who, sprite]) => {
          const act = sprite.extra?.["std.act"] as { pose?: { type?: string }; loop?: { type?: string } } | undefined;
          return {
            who, at: sprite.at, appearance: sprite.appearance, variant: sprite.variant,
            ...(act?.pose?.type ? { pose: act.pose.type } : {}),
            ...(act?.loop?.type ? { loop: act.loop.type } : {}),
          };
        }),
        camera: { zoom: String(camera.zoom), x: String(camera.x), y: String(camera.y), rotate: String(camera.rotate) },
        bgm: stage.bgm?.paused ? null : stage.bgm?.file ?? null,
        loopSe: Object.entries(stage.loopingSe).flatMap(([channel, se]) => se.paused ? [] : [{ channel, file: se.file }]),
        atmosphere: stage.atmosphere?.preset ?? null, tone: stage.tones?.[""] ?? null,
        dof: stage.dof?.who ?? stage.dof?.on ?? null, masked: !!stage.mask,
      });
    },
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
