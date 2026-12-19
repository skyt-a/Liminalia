import type { CharacterAsk, ConsultResult } from "@liminalia/agents";
import type { Script, StoryMap } from "@liminalia/lang";
import type { RuntimeOptions } from "@liminalia/runtime";
import { extractLim, lintProposal, withoutFence } from "../../model/lim-lines.ts";
import { speakerLines } from "../speaker-lines.ts";
import type { StudioWorkspace } from "../workspace.ts";
import { ancestorFiles, answerLines, characterInstructions, routeTo, storyStop, storyUntil, type CharacterBrief } from "./prompt.ts";

/**
 * 「キャラクターに聞く」用のコンテキスト構築（ConsultService から呼ばれる）。
 * 指定された場面までの物語をプレイ順に収集し、キャラクター設定・メモ・既存の台詞と組み合わせてロールプレイ応答用のシステム前置きを組み立てる。
 * 応答はそのキャラクターの台詞行リストとしてパースする（シナリオへの挿入案はユーザーが回答行から選択する）。
 */

/** 「キャラクターに聞く」がプロジェクト側から参照するデータソース。 */
export interface CharacterSource {
  /** Studio 用のキャラクター別メモ（キャラクター ID → メモ文字列、`.liminalia/studio.json` の castNotes）。 */
  notes(): Readonly<Record<string, string>>;
  /** 指定話者名セットに該当する全シナリオ中の台詞一覧（ファイル名順・行番号順）。 */
  says(speakers: ReadonlySet<string>): readonly { file: string; line: number; text: string }[];
  /** 指定シナリオファイルのパース済み AST を返す（存在しなければ null）。 */
  script(file: string): Script | null;
  /** 保存済みシナリオのテキストを読み込む。 */
  loadSource(file: string): Promise<string>;
  runtime(): RuntimeOptions;
  /** 「はじめから」の開始エントリ（liminalia.json の entry）。 */
  start(): string;
  /** シナリオ変更のたびに増加するリビジョン番号（到達判定キャッシュの無効化キー）。 */
  revision(): number;
  /** シナリオ分岐マップ（ルート探索のヒューリスティックおよびタイムアウト時の先祖ファイル遡りに使用）。 */
  storyMap?(): StoryMap;
}

/** StudioWorkspace から CharacterSource を構築する（シナリオ本文は保存済みデータを参照し、メモは `.liminalia/studio.json` の castNotes を参照）。 */
export function workspaceCharacterSource(ws: StudioWorkspace, notes: () => Readonly<Record<string, string>>): CharacterSource {
  const has = (file: string) => ws.files().includes(file);
  return {
    notes,
    says: (speakers) => speakerLines(ws, speakers).map(({ file, line, text }) => ({ file, line, text })),
    script: (file) => (has(file) ? ws.script(file).script : null),
    loadSource: async (file) => {
      if (!has(file)) throw new Error(`${file}.lim がありません`);
      return ws.script(file).text;
    },
    runtime: () => ws.runtimeOptions(),
    start: () => ws.readConfig().entry || ws.project.config.entry,
    revision: () => ws.scenarioRevision,
    storyMap: () => ws.storyMap(),
  };
}

/** 指定位置に対応する実行停止ポイント（その行または後続の最初の実行可能行。存在しなければ null）を返す。 */
function stopOf(src: CharacterSource, until: { file: string; line: number }) {
  const script = src.script(until.file);
  return script ? storyStop(script, until.line) : null;
}

/** 指定された範囲行へエントリポイントから到達可能か判定する（実行ステップを持たない行は後続の最初の実行ステップ位置で判定）。 */
export async function reaches(src: CharacterSource, until: { file: string; line: number }, signal?: AbortSignal): Promise<boolean> {
  const stop = stopOf(src, until);
  if (!stop) return false;
  const map = src.storyMap?.();
  return (await routeTo({ loadSource: (f) => src.loadSource(f), runtime: src.runtime(), start: src.start(), stop, ...(map ? { map } : {}), ...(signal ? { signal } : {}) })) !== null;
}

/**
 * キャラクターになりきって応答するためのブリーフ情報を構築する。範囲指定（until）がある場合はそこまでのプレイ順テキストを収集し、
 * 台詞例もその時点までに発言したものに限定する。指定行へ到達不能な場合は null。display はキャラクター ID と異なる表示名がある場合のみ渡す。
 */
export async function characterBrief(src: CharacterSource, ask: CharacterAsk, display: string | undefined, signal?: AbortSignal): Promise<CharacterBrief | null> {
  const memo = src.notes()[ask.id] ?? "";
  const all = src.says(new Set(ask.speakers));
  const speakers = ask.speakers.length > 0 ? ask.speakers : undefined;
  if (!ask.until) return { id: ask.id, ...(display ? { display } : {}), ...(speakers ? { speakers } : {}), memo, says: all, story: null };
  const stop = stopOf(src, ask.until);
  if (!stop) return null;
  const map = src.storyMap?.();
  const story = await storyUntil({ loadSource: (f) => src.loadSource(f), runtime: src.runtime(), start: src.start(), stop, ...(map ? { map } : {}), ...(signal ? { signal } : {}) });
  if (!story) return null;
  const heard = new Set(story.map((p) => `${p.file}:${p.line}`));
  const heardSays = all.filter((s) => heard.has(`${s.file}:${s.line}`));
  // 時間上限フォールバックで直近ファイル群のみを抽出した場合でも、静的マップ上の先祖ファイルの台詞から口調の手がかりを補う
  const says = heardSays.length > 0 || !map
    ? heardSays
    : (() => {
        const prior = new Set(ancestorFiles(map, src.start(), stop.file));
        return all.filter((s) => (s.file === stop.file ? s.line < stop.line : prior.has(s.file)));
      })();
  return { id: ask.id, ...(display ? { display } : {}), ...(speakers ? { speakers } : {}), memo, says, story };
}

/** ロールプレイ用システム前置きの生成関数を再エクスポートする。 */
export { characterInstructions };

/**
 * エージェントの応答テキストを構造化結果に変換する（台詞リストと、対象行がある場合の ```lim 修正提案）。
 * text には旧クライアント互換・履歴表示用にかぎかっこ付きの台詞列を格納する。台詞も修正案も得られなければ null。
 */
export function characterResult(
  answer: string,
  names: readonly string[],
  options?: { ranged?: boolean; speakers?: readonly string[]; commands?: ReadonlySet<string>; assets?: ReadonlySet<string> },
): ConsultResult | null {
  const lim = options?.ranged ? extractLim(answer, { explicit: true }) : "";
  if (lim) {
    const say = answerLines(withoutFence(answer, { explicit: true }), names);
    const warnings = options?.speakers && options?.commands && options?.assets ? lintProposal(lim, options.speakers, options.commands, options.assets) : [];
    return { kind: "lim", text: say.map((l) => `「${l}」`).join("\n"), lim, issues: [], warnings, review: null, say };
  }
  const say = answerLines(answer, names);
  if (say.length === 0) return null;
  return { kind: "text", text: say.map((l) => `「${l}」`).join("\n"), lim: "", issues: [], warnings: [], review: null, say };
}
