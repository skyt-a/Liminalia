import { initialStage } from "@liminalia/runtime";
import { afterSave, type FileText, type Sweep } from "../../protocol.ts";
import type { Api } from "../api.ts";
import { afterView, lineView } from "../editor/context.ts";
import { classifyLines, isText } from "../model/lines.ts";
import { playStart } from "../model/play-from.ts";
import type { DeskStageSlice } from "./store.ts";

/** 1 始まりの指定行 line の文字オフセット範囲 [start, end] を返す（範囲外なら null）。 */
function lineSpan(text: string, line: number): [number, number] | null {
  if (line < 1) return null;
  let start = 0;
  for (let cur = 1; cur < line; cur++) {
    const nl = text.indexOf("\n", start);
    if (nl < 0) return null;
    start = nl + 1;
  }
  const end = text.indexOf("\n", start);
  return [start, end < 0 ? text.length : end];
}

/** 同一の本文行内だけのテキスト編集かどうかを判定する（構造が変わらない場合は直前ページの状態とステップ番号を流用し、全行再分割を省く）。 */
function samePage(base: string, text: string, span: [number, number], speakers: readonly string[]): boolean {
  const [start, end] = span;
  const newEnd = end + (text.length - base.length);
  if (newEnd < start || base.slice(0, start) !== text.slice(0, start) || base.slice(end) !== text.slice(newEnd)) return false;
  const edited = text.slice(start, newEnd);
  return !edited.includes("\n") && classifyLines([base.slice(start, end), edited], speakers).every(isText);
}

/** 行追加やコマンド変更などシナリオ構造が変わる下書き編集時に、サーバーへ再解析を送るまでのデバウンス時間（ms）。 */
const DRAFT_SWEEP_DELAY = 90;

/** 編集中の未保存シナリオをプレビューへ即時反映するハンドラを生成する（連続入力時は次フレームで最新の 1 件のみ送信する）。 */
export function draftPreview(stage: DeskStageSlice, api: Api, speakers: () => readonly string[], rebuilt: () => void) {
  let active: { file: string; text: string; line: number; abort: AbortController } | null = null;
  let computed: { text: string; sweep: Sweep; baseHash: string } | null = null;
  let location: { text: string; line: number; span: [number, number]; saved?: Sweep | undefined } | null = null;
  // 長編の連続入力でプレビュー側の再構築がメインスレッドを占有しないようにする。
  let lastDraw: { file: string; line: number; at: number } | null = null;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let revision = 0;
  function cancel() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (timer) clearTimeout(timer);
    timer = null;
    active?.abort.abort();
    active = null;
  }
  function update(base: FileText, text: string, line: number, saved?: Sweep): boolean {
    const same = active?.file === base.file && text === active.text && line === active.line;
    if (stage.controls.paused || (text === base.text && (!same || saved?.hash === base.hash))) {
      cancel();
      computed = null;
      location = null;
      return false;
    }
    if (same) return true;
    cancel();
    const request = { file: base.file, text, line, abort: new AbortController() };
    active = request;
    const version = `draft-${++revision}`;
    const draft = { file: base.file, text };
    const previous = computed?.sweep.file === base.file && computed.baseHash === base.hash ? computed : null;
    // 保存後の再計算中に入力が続く場合も、同じスイープと同じ行なら、元の全文との差分を検査できる。
    // 別行の変更や外部更新でキャッシュが破棄された場合は、必ず改めてサーバーから取得する。
    const usable = saved && saved.file === base.file && saved.hash === base.hash ? saved : undefined;
    const retained = !previous && !usable && saved && saved === location?.saved && location.line === line ? location : null;
    const known = previous?.sweep ?? usable ?? retained?.saved;
    const original = previous?.text ?? retained?.text ?? base.text;
    if (location?.text !== original || location.line !== line || (usable && location.saved !== usable)) {
      const span = lineSpan(original, line);
      location = span ? { text: original, line, span, saved: previous ? undefined : usable } : null;
    }
    const fast = known?.lines[line]?.save.position.unit === base.file && location !== null && samePage(original, text, location.span, speakers());
    const draw = async () => {
      const sweep = fast ? known! : await api.draftSweep(base.file, text, line, request.abort.signal);
      if (active !== request || stage.controls.paused) return;
      if (!fast) computed = { text, sweep, baseHash: base.hash };
      // 空行やコメント行では直前行のプレビュー表示を維持する
      let at = line;
      if (!sweep.lines[at] && !sweep.after[at]) {
        at = 0;
        for (const table of [sweep.lines, sweep.after]) {
          for (const key of Object.keys(table)) {
            const n = Number(key);
            if (n < line && n > at) at = n;
          }
        }
      }
      const entry = sweep.lines[at];
      stage.driven = null;
      if (entry) {
        const view = lineView(sweep, entry);
        // 本文テキストの書き換え時は旧テキスト照合用の目印を外し、同一文面が別行にあっても現在のステップ位置から確実に再開させる
        const save = fast ? { ...view.save, position: { unit: view.save.position.unit, index: view.save.position.index } } : view.save;
        if (stage.show(save, at, version, draft)) {
          stage.base = { view, route: [...sweep.route, ...view.choices], routed: sweep.how === "entry" };
          rebuilt();
        }
      } else if (sweep.after[at]) {
        const view = afterView(sweep, sweep.after[at]!);
        const after = sweep.after[at];
        const next = (after && afterSave(sweep, after)) ?? (at < text.split("\n").length ? playStart(sweep, text, speakers(), at + 1)?.save : undefined);
        if (stage.showStill(view.stage, at, next, version, draft)) {
          stage.base = null;
          rebuilt();
        }
      } else {
        stage.showStill(sweep.base.stage ?? initialStage(), line, undefined, version, draft);
        stage.base = null;
        rebuilt();
      }
    };
    const run = () => {
      void draw().catch((err: unknown) => {
        if (active !== request) return;
        active = null;
        console.warn("Studio draft preview", err);
      });
    };
    if (fast) {
      const send = () => {
        frame = 0;
        timer = null;
        lastDraw = { file: base.file, line, at: performance.now() };
        run();
      };
      // 入力中にも反映する。先頭の打鍵・別の行への移動・通常サイズの台本は次のフレームに表示する。
      const delay = text.length >= 100_000 && lastDraw?.file === base.file && lastDraw.line === line ? 50 - (performance.now() - lastDraw.at) : 0;
      if (delay > 0) timer = setTimeout(send, delay);
      else frame = requestAnimationFrame(send);
    } else {
      timer = setTimeout(() => {
        timer = null;
        run();
      }, DRAFT_SWEEP_DELAY);
    }
    return true;
  }
  return {
    update,
    cancel() {
      cancel();
      computed = null;
      location = null;
      lastDraw = null;
    },
    active: () => active !== null,
  };
}
