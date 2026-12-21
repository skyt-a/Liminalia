import { undo, undoDepth } from "@codemirror/commands";
import { ignoreLineEdit, parse, setDraftSource } from "@liminalia/lang";
import type { ProjectInfo, SceneMoveResult, StoryMap } from "../protocol.ts";
import type { Api } from "./api.ts";
import type { Dispatch } from "./app/actions.ts";
import { analysisField } from "./editor/context.ts";
import type { UndoOp, UndoStep } from "./edit-undo.ts";
import type { ScriptEditor } from "./editor/editor.ts";
import type { ReplaceActions } from "./panes/replace-panel.tsx";
import { fixPlans, runReplace, type LineFix, type LineRemoval, type ReplaceLine, type ReplaceOutcome, type ReplaceSource } from "./model/replace-all.ts";
import { incomingLines, sceneId } from "./model/incoming.ts";
import { sceneSections, scenesFrom, type Falls } from "./model/scene-move.ts";
import { askSceneName, moreLeftRefs, showLeftRefs, askSceneFile } from "./scene-rename.tsx";
import { askTextPick } from "./confirm-dialog.tsx";
import { S } from "./strings.ts";
import type { FileSync } from "./sync.ts";

/** 全ファイル置換・一括修正・シーン操作が Studio 本体に要求するホストインターフェース。 */
export interface EditorActionsHost {
  api: Api;
  project(): ProjectInfo;
  /** 現在開いているファイル名とその保存同期オブジェクトを返す。 */
  file(): string | null;
  sync(): FileSync | null;
  editor(): ScriptEditor;
  splitEditor?(file: string): ScriptEditor | null;
  /** 編集ロックされた読み取り専用ファイルか判定する（インポート構成プロジェクトで直接編集が禁止されているファイル）。 */
  locked(file: string): boolean;
  flush(): Promise<void>;
  open(file: string, line?: number): void;
  /** 指定ファイルが開き終わるまで待機する（シーン複製・削除はエディタ変更として適用するため先に開く）。 */
  openFile(file: string, line?: number): Promise<void>;
  notify(text: string, action?: { label: string; run: () => void }): void;
  /** 非同期操作を実行し、例外発生時は通知トーストにエラーを表示する。 */
  guarded(run: () => Promise<void>): Promise<void>;
  /**
   * アプリケーション Action のディスパッチ関数。シナリオ書き換え後は `project/reload` でプロジェクト情報を再取得し、
   * フローチャートと構文チェックも `afterRewrite` で更新する。
   */
  dispatch: Dispatch;
  loadReviews(): void;
  /** 複数ファイルにまたがる書き換えを1つの Undo 操作として記録する（変更がない場合は `null`）。 */
  recordUndo(steps: UndoStep[]): UndoOp | null;
  /** 記録済み操作を元に戻す（通知トーストおよび置換パネルの「元に戻す」用）。成功時は `true`、失敗時は理由を通知して `false` を返す。 */
  undoOp(op: UndoOp): Promise<boolean>;
}

/** シナリオ書き換え完了後にフローチャートと構文チェックをバックグラウンドで再実行する。 */
function afterRewrite(host: EditorActionsHost): void {
  void host.dispatch({ type: "map/reload" });
  void host.dispatch({ type: "check/run" });
}

/** 一括置換結果を1つの Undo 操作として記録する（`depths` は開いているファイルへ適用した直後の CodeMirror Undo 深度）。 */
function recordReplace(host: EditorActionsHost, o: ReplaceOutcome, depths: ReadonlyMap<string, number>): UndoOp | null {
  return host.recordUndo(o.changes.map((c) => ({ file: c.file, before: c.before, after: c.after, depth: c.open ? (depths.get(c.file) ?? null) : null })));
}

/** 通知トーストに添える「元に戻す」アクションボタンを生成する。 */
function undoAction(host: EditorActionsHost, op: UndoOp | null): { label: string; run: () => void } | undefined {
  return op ? { label: S.assets.undo, run: () => void host.undoOp(op) } : undefined;
}

/**
 * プロジェクト全体検索および全ファイル一括置換のコントローラ。検索は開発サーバー（`POST /search`）で実行し、開いているファイルに未保存変更があれば
 * その編集中の本文を添えて検索させる。置換時は開いているファイルをエディタ変更（⌘Z 対応）、他ファイルを API 書き込み（履歴保存あり）で更新し、
 * 完了後に全変更ファイルを1つの Undo 操作にまとめて通知トーストや置換パネルから一括で巻き戻せるようにする。
 */
export function replaceActions(host: EditorActionsHost): ReplaceActions & { record(o: ReplaceOutcome): UndoOp | null } {
  const editorFor = (file: string) => file === host.file() ? host.editor() : host.splitEditor?.(file);
  const depths = new Map<string, number>();
  const undone = new Set<() => void>();
  return {
    record: (o) => recordReplace(host, o, depths),
    onUndone: (listener) => void undone.add(listener),
    search: (opts) => {
      const file = host.file();
      const sync = host.sync();
      const open = file && sync?.dirty ? { file, text: host.editor().text() } : undefined;
      return host.api.search({ ...opts, ...(open ? { open } : {}) });
    },
    read: (file) => host.api.file(file),
    openText: (file) => editorFor(file)?.text() ?? null,
    applyOpen: (file, text) => {
      const editor = editorFor(file)!;
      editor.replaceAll(text);
      depths.set(file, undoDepth(editor.state));
    },
    readOnly: (file) => editorFor(file)?.state.readOnly ?? host.locked(file),
    // 個別書き込みごとの構文チェックは省略し、全ファイル置換完了後に afterRewrite で1回だけ実行する
    write: async (file, text, baseHash) => (await host.api.write({ file, text, baseHash, check: false })).ok,
    open: (file, line) => host.open(file, line),
    done: async (o) => {
      const op = recordReplace(host, o, depths);
      // 通知トースト・置換パネルのどちらから Undo した場合も検索結果を再取得させる
      const undo = op
        ? async () => {
            const ok = await host.undoOp(op);
            if (ok) for (const l of undone) l();
            return ok;
          }
        : null;
      host.notify(S.replaceAll.done(o.replaced, o.files.length), undo ? { label: S.assets.undo, run: () => void undo() } : undefined);
      await host.dispatch({ type: "project/reload" });
      afterRewrite(host);
      return undo;
    },
  };
}

/**
 * 診断クイックフィックスによる行の一括削除（不要な `@cg-unlock` の「まとめて削除」など）。
 * 開いているファイルはエディタ変更（⌘Z 対応）、他ファイルは API 書き込みで適用し、診断時点から内容が変わった行や外部更新されたファイルはスキップする。
 */
export async function removeLines(host: EditorActionsHost, removals: readonly LineRemoval[]): Promise<void> {
  await runFixes(host, removals.map((r) => ({ file: r.file, line: r.line, fix: { kind: "delete-line", text: r.text } })), (done, skipped) => (skipped > 0 ? S.check.fixSkipped(done, skipped) : S.check.fixDone(done)));
}

/**
 * 診断クイックフィックスによる一括修正（タイポ候補・不足素材の近似候補・約物ルールの「修正」「まとめて修正」）。
 * 開いているファイルはエディタ変更（⌘Z 対応）、他ファイルは API 書き込みで適用し、全変更ファイルを1つの Undo 操作として通知から一括で戻せるようにする。
 */
export async function applyFixes(host: EditorActionsHost, fixes: readonly LineFix[]): Promise<void> {
  await runFixes(host, fixes, (done, skipped) => (skipped > 0 ? S.check.fixAppliedSkipped(done, skipped) : S.check.fixApplied(done)));
}

async function runFixes(host: EditorActionsHost, fixes: readonly LineFix[], message: (done: number, skipped: number) => string): Promise<void> {
  await host.guarded(async () => {
    await host.flush();
    const actions = replaceActions(host);
    const files = [...new Set(fixes.map((r) => r.file))];
    const sources: (ReplaceSource & { text: string })[] = await Promise.all(
      files.map(async (file) => {
        const sync = host.sync();
        if (file === host.file() && sync) return { file, text: host.editor().text(), hash: sync.base.hash, readOnly: host.editor().state.readOnly };
        const { text, hash } = await host.api.file(file);
        return { file, text, hash, readOnly: host.locked(file) };
      }),
    );
    const plans = fixPlans(sources, fixes);
    const o = await runReplace(actions, plans);
    host.notify(message(o.replaced, Math.max(0, fixes.length - o.replaced)), undoAction(host, actions.record(o)));
    await host.dispatch({ type: "project/reload" });
    afterRewrite(host);
  });
}

/** 指定ファイルの最新テキストとハッシュを取得する（現在開いているファイルはエディタ上の編集中テキストを返す）。 */
async function sourceOf(host: EditorActionsHost, file: string): Promise<ReplaceSource & { text: string }> {
  const sync = host.sync();
  if (file === host.file() && sync) return { file, text: host.editor().text(), hash: sync.base.hash, readOnly: host.editor().state.readOnly };
  const { text, hash } = await host.api.file(file);
  return { file, text, hash, readOnly: host.locked(file) };
}

/**
 * 指定診断を行単位で抑制する（対象行の直前に `// lim-ignore <code>` を挿入し、直前行が既存の `lim-ignore` ならそこへ追記する）。
 * 開いているファイルはエディタ変更（⌘Z 対応）、他ファイルは API 書き込みで更新し、完了後に構文チェックを再実行する。
 */
export async function ignoreLines(host: EditorActionsHost, items: readonly { file: string; line: number; code: string }[]): Promise<void> {
  await host.guarded(async () => {
    await host.flush();
    const files = [...new Set(items.map((i) => i.file))];
    const plans: { source: ReplaceSource; lines: ReplaceLine[] }[] = [];
    for (const file of files) {
      const source = await sourceOf(host, file);
      const rows = source.text.split("\n");
      const lines: ReplaceLine[] = [];
      // 行挿入で上方の行番号がずれないよう、末尾の行から降順に適用する
      for (const item of items.filter((i) => i.file === file).sort((a, b) => b.line - a.line)) {
        const e = ignoreLineEdit(rows, item.line, item.code);
        if (!e || lines.some((l) => l.line === e.row)) continue;
        lines.push({ line: e.row, before: e.before, after: e.text, count: 1, spans: [] });
      }
      if (lines.length > 0) plans.push({ source, lines });
    }
    const o = await runReplace(replaceActions(host), plans);
    host.notify(o.replaced > 0 ? S.check.ignoredLine(items[0]!.code) : S.check.ignoreFailed);
    await host.dispatch({ type: "project/reload" });
    afterRewrite(host);
  });
}

/** ファイルの下書き指定（先頭の `// lim: draft` ディレクティブ）を付与または解除する。開いているファイルはエディタ変更（⌘Z 対応）として適用する。 */
export async function setDraft(host: EditorActionsHost, file: string, on: boolean): Promise<void> {
  await host.guarded(async () => {
    await host.flush();
    const source = await sourceOf(host, file);
    const next = setDraftSource(source.text, on);
    if (next === source.text) return;
    if (source.readOnly) {
      host.notify(S.draft.readOnly(file, on));
      return;
    }
    if (file === host.file()) host.editor().replaceAll(next);
    else if (!(await host.api.write({ file, text: next, baseHash: source.hash, check: false })).ok) {
      host.notify(S.draft.failed(file, on));
      return;
    }
    host.notify(on ? S.draft.done(file) : S.draft.undone(file));
    await host.dispatch({ type: "project/reload" });
    afterRewrite(host);
  });
}

/** ダイアログで新しいシーン名を入力させ、シーンラベルと参照箇所をリネームする。 */
export async function renameScene(host: EditorActionsHost, file: string, from: string, x: number, y: number): Promise<void> {
  const open = host.file() === file;
  const taken = open ? host.editor().state.field(analysisField).table.flatMap((i) => (i.kind === "label" && i.name ? [i.name] : [])) : (host.project().files.find((f) => f.file === file)?.labels.map((l) => l.name) ?? []);
  const to = await askSceneName(x, y, from, taken);
  if (to === null) return;
  await host.guarded(async () => {
    await host.flush();
    const r = await host.api.renameLabel(file, from, to);
    await host.dispatch({ type: "project/reload" });
    // 現在開いているファイルが書き換わった場合は、Undo 履歴を保ったまま最新内容へ同期する
    const info = host.project().files.find((f) => f.file === host.file());
    const sync = host.sync();
    if (sync && info) await sync.rewritten(info.hash);
    afterRewrite(host);
    host.loadReviews();
    host.notify(r.entry ? S.scenes.renamedEntry : S.scenes.renamed(r.files.length, r.lines));
    const left = [...r.left, ...moreLeftRefs(r.tests)];
    if (left.length > 0) showLeftRefs(from, left, (f, line) => host.open(f, line));
  });
}

/**
 * マクロ（`@define`）の名前を入力ダイアログで変更する（⌘K やマクロ参照一覧メニューから起動し、`lim rename macro` と同等の処理を行う）。
 * `@define` 定義・呼び出し行・インライン `{@マクロ}`・`liminalia.json` の `commandDefaults` キーを一括更新する。
 * 同名の `@define` が複数ファイルに存在する場合は、対象定義ファイルをダイアログ内の選択肢で選ばせる（初期値は `prefer` または現在のファイルからの解決先）。
 */
export async function renameMacro(host: EditorActionsHost, from: string, prefer?: string): Promise<void> {
  const homes = host.project().files.filter((f) => f.defines?.some((d) => d.name === from)).map((f) => f.file);
  const pick =
    homes.length > 1
      ? { label: S.nav.macroRenameFile, options: homes.map((f) => ({ value: f, label: `${f}.lim` })), value: prefer && homes.includes(prefer) ? prefer : (macroHome(host, homes) ?? homes[0]!) }
      : undefined;
  const answer = await askTextPick(S.nav.macroRenameTitle(from), { ok: S.nav.macroRenameOk, value: from, ...(pick ? { pick } : {}) });
  const to = answer?.text.replace(/^@/, "").trim() ?? "";
  if (to === "" || to === from) return;
  const file = answer?.pick ?? undefined;
  await host.guarded(async () => {
    await host.flush();
    const r = await host.api.renameMacro(from, to, file);
    await host.dispatch({ type: "project/reload" });
    // 現在開いているファイルが書き換わった場合は、Undo 履歴を保ったまま最新内容へ同期する
    const info = host.project().files.find((f) => f.file === host.file());
    const sync = host.sync();
    if (sync && info) await sync.rewritten(info.hash);
    afterRewrite(host);
    host.notify(S.nav.macroRenamed(from, to, r.files.length, r.lines));
  });
}

/** 現在開いているファイルからマクロを呼び出した際に解決される `@define` 定義元ファイルを返す（自ファイル内定義を優先し、なければ `@use` 順の先頭: ランタイムと同じ規則）。 */
function macroHome(host: EditorActionsHost, homes: readonly string[]): string | null {
  const file = host.file();
  if (!file) return null;
  if (homes.includes(file)) return file;
  const script = parse(host.editor().text(), file, { speakers: host.project().speakers });
  for (const s of script.body) if (s.kind === "use" && homes.includes(s.file)) return s.file;
  return null;
}

/** フローチャートのエッジ情報から、各シーン末尾が次シーンへフォールスルーするか等の終端種別マップを構築する。 */
export function fallsIn(map: StoryMap): Falls {
  const nexts = new Set(map.edges.filter((e) => e.kind === "next").map((e) => e.from));
  const ends = new Set(map.nodes.filter((n) => n.ends === "end").map((n) => n.id));
  return (file, label) => {
    const id = sceneId(file, label);
    return nexts.has(id) ? "next" : ends.has(id) ? "end" : null;
  };
}

/** 指定ファイルをエディタで開き、編集可能な場合のみ現在の行配列とシーン区間一覧を返す。 */
async function openScenes(host: EditorActionsHost, file: string): Promise<{ lines: string[]; sections: ReturnType<typeof sceneSections> } | null> {
  await host.flush();
  await host.openFile(file);
  if (host.file() !== file || host.editor().state.readOnly) return null;
  const text = host.editor().text();
  const lines = text.split("\n");
  return { lines, sections: sceneSections(parse(text, file, { speakers: host.project().speakers }), lines.length) };
}

/**
 * シーンを複製してファイル末尾に `名前_2` として追加する（エディタ変更として適用するため ⌘Z で取り消し可能）。
 * 実行フローが変わらないよう、元のシーンが次シーンへ自然進行していた場合は複製側の末尾に `@jump #次のシーン` を補い、
 * 元ファイルの最終シーンが自然終端していた場合は複製へ突き抜けないよう `@stop` を補う。
 */
export async function duplicateScene(host: EditorActionsHost, file: string, label: string): Promise<void> {
  await host.guarded(async () => {
    const opened = await openScenes(host, file);
    if (!opened) return;
    const { lines, sections } = opened;
    const i = sections.findIndex((s) => s.label === label);
    if (i < 0) return;
    const falls = fallsIn(await host.api.map());
    const taken = new Set(sections.map((s) => s.label));
    let name = label;
    for (let n = 2; taken.has(name); n++) name = `${label}_${n}`;
    const block = lines.slice(sections[i]!.start - 1, sections[i]!.end);
    while (block.length > 1 && block.at(-1)!.trim() === "") block.pop();
    block[0] = block[0]!.replace(/^(\s*#\s*)\S+/, `$1${name}`);
    if (falls(file, label) === "next" && sections[i + 1]) block.push(`@jump #${sections[i + 1]!.label}`);
    while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
    if (falls(file, sections.at(-1)!.label) === "end") lines.push("@stop");
    lines.push("", ...block, "");
    host.editor().replaceLines(lines.join("\n"), lines.length - block.length);
    host.notify(S.scenes.duplicated(name));
  });
}

/** シーンを削除する（エディタ変更および通知トーストの「元に戻す」で復元可能）。削除したシーンへの参照行が残る場合は通知メッセージに件数を添える。 */
export async function deleteScene(host: EditorActionsHost, file: string, label: string): Promise<void> {
  await host.guarded(async () => {
    const opened = await openScenes(host, file);
    if (!opened) return;
    const { lines, sections } = opened;
    const sec = sections.find((s) => s.label === label);
    if (!sec) return;
    const map = await host.api.map();
    const incoming = incomingLines(map, sceneId(file, label)).filter((r) => r.kind !== "next").length;
    lines.splice(sec.start - 1, sec.end - sec.start + 1);
    host.editor().replaceLines(lines.join("\n"), Math.max(1, Math.min(sec.start, lines.length)));
    const view = host.editor().view;
    host.notify(S.scenes.deleted(label, incoming), { label: S.assets.undo, run: () => void undo(view) });
  });
}

/** シーン移動・ファイル分割後の再読み込み処理（現在開いているファイルは Undo 履歴を維持したまま外部変更を反映する）。 */
async function moved(host: EditorActionsHost, labels: readonly string[], to: string, run: () => Promise<SceneMoveResult>): Promise<void> {
  await host.guarded(async () => {
    const r = await run();
    await host.dispatch({ type: "project/reload" });
    const info = host.project().files.find((f) => f.file === host.file());
    const sync = host.sync();
    if (sync && info) await sync.rewritten(info.hash);
    afterRewrite(host);
    host.loadReviews();
    host.notify(r.entry ? `${S.scenes.moved(labels.length, to, r.joins.length)}${S.sentenceSep}${S.scenes.movedEntry}` : S.scenes.moved(labels.length, to, r.joins.length));
    const left = [...r.left, ...moreLeftRefs(r.tests)];
    if (left.length > 0) showLeftRefs(labels[0]!, left, (f, line) => host.open(f, line), S.scenes.leftMoved);
  });
}

/** 指定シーンを別ファイルの末尾へ移動する（移動先ファイル名を入力させ、未作成なら新規作成。参照元のジャンプ先も `POST /scenes/move` が一括更新する）。 */
export async function moveScene(host: EditorActionsHost, file: string, label: string, x: number, y: number): Promise<void> {
  const to = await askSceneFile(x, y, S.scenes.moveTitle, host.project().files.map((f) => f.file), "", file);
  if (to === null) return;
  await moved(host, [label], to, async () => {
    await host.flush();
    return host.api.moveScenes(file, [label], to);
  });
}

/** 指定シーン以降からファイル末尾までを新しいファイルへ分割する（既定の新規ファイル名は `ファイル_2`）。 */
export async function splitFile(host: EditorActionsHost, file: string, label: string, x: number, y: number): Promise<void> {
  const files = host.project().files.map((f) => f.file);
  let name = `${file}_2`;
  for (let n = 3; files.includes(name); n++) name = `${file}_${n}`;
  const to = await askSceneFile(x, y, S.scenes.splitTitle, files, name, file);
  if (to === null) return;
  const labels: string[] = [label];
  await moved(host, labels, to, async () => {
    await host.flush();
    const { text } = await host.api.file(file);
    labels.splice(0, labels.length, ...scenesFrom(parse(text, file, { speakers: host.project().speakers }), text.split("\n").length, label));
    return host.api.moveScenes(file, labels, to);
  });
}
