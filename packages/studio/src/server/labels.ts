import { renameInDeclaredData } from "./data-rename.ts";
import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { defineSpec, NAME_PATTERN, targetCandidates, type CommandSpec, type Script, type Statement, type TranslationFile, type VoiceLock } from "@liminalia/lang";
import { baselineRenames, moveTranslationFile, moveVoiceLock, translationMoves, voiceLockMoves } from "@liminalia/editor/label-follow";
import { leftInConfig, remainingRefs, retarget, rewriteConfig, rewriteMapPositions, rewriteScript, targetVariables, uniqueLabel, type LabelTarget, type LeftRef, type SpecOf } from "@liminalia/editor/label-rename";
import type { LabelRenameResult } from "../protocol.ts";
import { refuseNotUtf8, updateConfig, writeConfigText } from "./manage-shared.ts";
import { moveReviewLines } from "./reviews.ts";
import { readStudioState, writeStudioState } from "./studio-state.ts";
import { renameInTests } from "./test-rename.ts";
import { rollback, type Remember } from "./undo.ts";
import { textStep } from "./file-undo.ts";
import { StudioError, writeAtomic, type StudioWorkspace } from "./workspace.ts";
import { storeDir } from "./store-dir.ts";

export { rollback };

/**
 * シーン（ラベル）の一括リネーム（POST /labels/rename）。ラベル定義行と全シナリオ内の参照を StudioWorkspace 経由で書き換え（変更履歴に記録）、
 * ラベル名を参照するプロジェクト内の関連ファイルも一括で追従させる:
 * - `liminalia.json` の `entry`・`afterLoad`・`extra.replay`・`extra.chapters`・`extra.flowchart.titles`・ジャンプ先変数の初期値
 * - `.liminalia/studio.json` の `mapPositions` および `sceneMarks`（キーが `ファイル#ラベル`）
 * - `.liminalia/regress/baseline` の基準画像ファイル名（`ファイル_ラベル.png`）
 * - `reviews/`（書き換えられた行に紐づくレビュースレッドの行テキストとハッシュ）
 * - 翻訳キーおよび `voice-lock.json` のキーは「ファイル名＋原文」から算出されるため通常はラベル名に依存しないが、本文中の `{@…}` 内のジャンプ先ラベルが書き換わると原文が変わるため該当行のキーを付け替える
 * セーブデータや変更履歴は「ファイル＋ステップ番号」、既読は「ファイル＋話者・本文ハッシュ」で管理されるためラベル改名の影響を受けない。
 * 途中で書き込みエラーが発生した場合は、既に書き換えた全ファイルを元の内容へロールバックしてからエラーを返す。
 */

function walk(body: readonly Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) walk(b.body, fn);
    if (s.kind === "define") walk(s.body, fn);
  }
}

/** 組み込み・プラグインコマンドおよびプロジェクト内 `@define` マクロのコマンド仕様ルックアップ関数を構築する。 */
export function specLookup(ws: StudioWorkspace, scripts: Iterable<Script>): SpecOf {
  const defines = new Map<string, CommandSpec>();
  for (const script of scripts) {
    walk(script.body, (s) => {
      if (s.kind !== "define") return;
      const spec = defineSpec(s);
      if (spec) defines.set(s.name, spec);
    });
  }
  return (name) => ws.commands.get(name) ?? defines.get(name);
}

export const scriptsOf = (ws: StudioWorkspace) => new Map(ws.files().map((f) => [f, ws.script(f).script] as const));

export function renameLabel(ws: StudioWorkspace, file: string, from: string, to: string): LabelRenameResult {
  if (!ws.files().includes(file)) throw new StudioError(404, `${file}.lim がありません`);
  if (!NAME_PATTERN.test(to)) throw new StudioError(400, `シーン名「${to}」は使えません。文字、数字、_、- で入力してください`);
  const own = ws.script(file).script;
  const labels: string[] = [];
  walk(own.body, (s) => {
    if (s.kind === "label") labels.push(s.name);
  });
  const found = labels.filter((l) => l === from).length;
  if (found === 0) throw new StudioError(404, `${file}.lim にシーン #${from} がありません`);
  if (found > 1) throw new StudioError(409, `シーン #${from} が ${file}.lim に ${found} か所あります。先に一つにしてください`);
  const empty: LabelRenameResult = { files: [], lines: 0, config: [], entry: false, translations: [], left: [] };
  if (from === to) return empty;
  if (labels.includes(to)) throw new StudioError(409, `シーン #${to} はすでに ${file}.lim にあります`);
  refuseNotUtf8(ws);

  const t: LabelTarget = { file, from, to };
  const before = scriptsOf(ws);
  const specOf = specLookup(ws, before.values());
  const variables = targetVariables(before.values());
  const unique = uniqueLabel(before.values(), from);
  const result: LabelRenameResult = { ...empty, files: [], config: [], translations: [], left: [] };

  // 全ファイルの変更内容を先に計算してから書き込みを開始する。まずラベル定義元ファイルを更新し、競合等があれば何も変更せず中断する
  const planned = ws.files().flatMap((name) => {
    const { text, hash } = ws.script(name);
    const r = rewriteScript(text, before.get(name)!, t, specOf, variables, unique);
    return r.text === text ? [] : [{ name, hash, original: text, ...r }];
  });
  planned.sort((a, b) => Number(b.name === file) - Number(a.name === file));
  const moved: { file: string; line: number; before: string; after: string }[] = [];
  const left: LeftRef[] = [];
  /** 書き込み済み箇所のロールバック手順スタック（逆順に実行する）。 */
  const undo: { name: string; run: () => void }[] = [];
  const remember = (name: string, run: () => void) => void undo.push({ name, run });
  let after: Map<string, Script>;
  try {
    for (const p of planned) {
      const w = ws.write(p.name, p.text, p.hash, false);
      if (!w.ok) {
        if (p.name === file) throw new StudioError(409, `${file}.lim がほかで変更されたため、保存できませんでした`);
        left.push(...p.changed.map((c) => ({ file: p.name, line: c.line, reason: "conflict" as const })));
        continue;
      }
      remember(`${p.name}.lim`, () => {
        const back = ws.write(p.name, p.original, w.result.hash, false);
        if (!back.ok) throw new StudioError(409, `${p.name}.lim がほかで変更されました`);
      });
      result.files.push(p.name);
      result.lines += p.changed.length;
      moved.push(...p.changed.map((c) => ({ file: p.name, ...c })));
    }

    // 本文中のインラインコマンド `{@…}` が書き換わった行は原文ハッシュが変わるため、翻訳キーと voice-lock キーを付け替える
    after = scriptsOf(ws);
    result.translations = moveTranslationKeys(ws, before, after, t, specOf, remember);
    moveVoiceLockKeys(ws, before, after, remember);
    moveReviewLines(ws.project, moved, remember);
    renameBaselines(ws, t, remember);
    // プラグインがスキーマ宣言したプロジェクトデータ（data/*.json）内のジャンプ先ラベル参照を更新する
    const data = renameInDeclaredData(ws, { kind: "label", file, from, to }, remember);
    if (data.length > 0) result.data = data;
    // シナリオテスト定義内の `from`・`expect reach`（`ファイル#ラベル`）および式内ジャンプ先を更新する
    const tests = renameInTests(ws, { kind: "label", file, from, to }, remember);
    if (tests) result.tests = tests;

    // `liminalia.json` および Studio 状態ファイル（実際に変更が生じる場合のみ書き込む）
    const configPath = join(ws.project.root, "liminalia.json");
    const configBefore = readFileSync(configPath, "utf8");
    let config: string[] = [];
    updateConfig(ws, (raw) => {
      left.push(...leftInConfig(raw, t, variables, unique));
      config = rewriteConfig(raw, t, variables, unique);
      if (config.length === 0) return false;
    });
    if (config.length > 0) {
      const configAfter = readFileSync(configPath, "utf8");
      // ロールバック時も変更履歴を経由して書き戻す（外部変更が後から入っていた場合は上書きせず中断する）
      remember("liminalia.json", () => {
        if (readFileSync(configPath, "utf8") !== configAfter) throw new StudioError(409, "liminalia.json がほかで変更されました");
        writeConfigText(ws, configBefore);
        ws.variablesChanged();
        ws.targetsChanged();
      });
    }
    result.config = config;
    result.entry = config.includes("entry") || config.includes("afterLoad");
    if (result.entry) ws.targetsChanged();
    const state = readStudioState(ws.project);
    const positions = rewriteMapPositions(state.mapPositions, t);
    const marks = rewriteMapPositions(state.sceneMarks, t);
    if (positions !== state.mapPositions || marks !== state.sceneMarks) {
      writeStudioState(ws.project, { ...state, ...(positions ? { mapPositions: positions } : {}), ...(marks ? { sceneMarks: marks } : {}) });
      remember(".liminalia/studio.json", () => writeStudioState(ws.project, state));
    }
  } catch (e) {
    // 1 ファイルも書き込む前のエラー（定義元ファイルの競合など）はそのまま元の StudioError を投げる
    if (undo.length === 0 && e instanceof StudioError) throw e;
    console.error(e);
    throw new StudioError(409, rollback(undo));
  }

  // 自動書き換え対象外として残った動的参照箇所を収集する
  const candidates = targetCandidates(after, { registry: ws.commands, variables: ws.readVariables() });
  const seen = new Set<string>();
  for (const l of [...left, ...remainingRefs(after, t, specOf, candidates, variables, unique), ...pluginRefs(ws, t)]) {
    const key = `${l.file}:${l.line}:${l.reason}:${l.config ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.left.push(l);
  }
  return result;
}

/** プラグインコマンドの動的遷移先のうち、自動書き換えできない参照箇所を抽出する。 */
export function pluginRefs(ws: StudioWorkspace, t: LabelTarget): LeftRef[] {
  const out: LeftRef[] = [];
  for (const [at, targets] of ws.promised()) {
    const colon = at.lastIndexOf(":");
    const file = at.slice(0, colon);
    if (targets.some((x) => retarget(x, file, t) !== null)) out.push({ file, line: Number(at.slice(colon + 1)), reason: "plugin" });
  }
  return out;
}

/** 翻訳ファイル内のキーを新しい原文ハッシュへ付け替える（訳文中の `{@…}` ジャンプ先およびラベル別コンテキスト翻訳キーも更新し、更新した言語一覧を返す）。 */
function moveTranslationKeys(ws: StudioWorkspace, before: ReadonlyMap<string, Script>, after: ReadonlyMap<string, Script>, t: LabelTarget, specOf: SpecOf, remember: (name: string, undo: () => void) => void): string[] {
  const dir = ws.project.paths.lang;
  if (!existsSync(dir)) return [];
  const moves = translationMoves(before, after);
  const changed: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const path = join(dir, name);
    let file: TranslationFile;
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
      file = JSON.parse(raw) as TranslationFile;
    } catch {
      continue;
    }
    const next = moveTranslationFile(file, moves, t, specOf);
    if (!next) continue;
    writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
    remember(`lang/${name}`, () => writeAtomic(path, raw));
    changed.push(name.replace(/\.json$/, ""));
  }
  return changed;
}

/** `voice-lock.json` のキーを行数を変えない書き換え後の新しい行キーへ付け替える（話者名リネーム時にも共用）。 */
export function moveVoiceLockKeys(ws: StudioWorkspace, before: ReadonlyMap<string, Script>, after: ReadonlyMap<string, Script>, remember: Remember): void {
  const path = ws.project.paths.voiceLock;
  if (!existsSync(path)) return;
  const moves = voiceLockMoves(before, after);
  if (moves.size === 0) return;
  let lock: VoiceLock;
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
    lock = JSON.parse(raw) as VoiceLock;
  } catch (e) {
    // voice-lock.json が破損したまま続行すると既存ボイス番号の紐付けが失われるため、例外を投げて呼び出し側のロールバックを発動させる
    throw new StudioError(400, `voice-lock.json を読めないので、変更に合わせてボイスの番号を付け替えられません。voice-lock.json を直してから、もう一度変更してください（${e instanceof Error ? e.message : String(e)}）`);
  }
  const next = moveVoiceLock(lock, moves);
  if (next) {
    const text = `${JSON.stringify(next, null, 2)}\n`;
    writeAtomic(path, text);
    const step = textStep("voice-lock.json", path, raw, text);
    remember("voice-lock.json", () => writeAtomic(path, raw), step);
  }
}

/** `lim regress` のベースライン画像ファイル名を新しいラベル名に合わせてリネームする（命名規則は CLI の regress.ts の fileOf と同一）。 */
export function renameBaselines(ws: StudioWorkspace, t: LabelTarget, remember: (name: string, undo: () => void) => void): void {
  // 保存先がシンボリックリンクの場合はリンク先ファイルを変更しないようスキップする（./store-dir.ts）
  const dir = storeDir(ws.project.root, ".liminalia", "regress", "baseline");
  if (dir === null || !existsSync(dir)) return;
  for (const [f, to] of baselineRenames(readdirSync(dir), t)) {
    const dest = join(dir, to);
    if (existsSync(dest)) continue;
    renameSync(join(dir, f), dest);
    remember(`.liminalia/regress/baseline/${f}`, () => renameSync(dest, join(dir, f)));
  }
}
