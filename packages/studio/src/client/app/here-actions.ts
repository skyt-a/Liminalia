import { afterSave, type FileText, type StageTrack, type Sweep } from "../../protocol.ts";
import { draftPreview } from "./draft-preview.ts";
import { bandsField } from "../editor/bands.tsx";
import { segmentOrigin } from "../model/bands.ts";
import { analysisField, lineHasState, nearestState, sweepField, type LineView } from "../editor/context.ts";
import { parseInline, plainInline } from "../model/inline.ts";
import { isText, speechLine, textContent, type LineInfo } from "../model/lines.ts";
import type { SceneLabel } from "../panes/toc.tsx";
import { sceneMarkers } from "../../scene-markers.ts";
import { playStart } from "../model/play-from.ts";
import type { PlayedView } from "../model/played.ts";
import type { StageOrigins } from "../panes/facts.tsx";
import { S } from "../strings.ts";
import { reload, type Dispatch } from "./actions.ts";
import type { SweepAsk, TrackAsk } from "./file-store.ts";
import type { StudioStore } from "./store.ts";
import type { HereTools, StudioTools } from "./tools.ts";

/** カーソル移動が止まってからプレビュー・状態パネル・演出フローを更新するまでの待機時間（ms）。 */
export const CURSOR_DELAY = 0;
/** タイピング（IME 変換中を含む）が止まってからプレビュー周辺を更新するまでのデバウンス時間（ms）。 */
const TYPING_DELAY = 800;
/** 他ファイルの演出持続トラック（シーン一覧やマップのサムネイル用）を順次取得する際のリクエスト間隔（ms）。 */
const TRACK_GAP = 400;
/** シナリオ編集後にフィルムストリップを再構築するまでのデバウンス時間（ms）。 */
const FILM_DELAY = 500;
/** エディタスクロール後にスイープ取得範囲外へ出たか判定するまでのデバウンス時間（ms）。 */
const SCROLL_DELAY = 250;
/** 現在地スイープを取得する行数マージン（可視範囲の前後この行数に限定し、大規模ファイルで数十 MB に膨らむのを防ぐ）。 */
export const SWEEP_MARGIN = 400;
/** 可視範囲の前後にこの行数以上の取得済み余白が残っていれば再取得を省略する閾値。 */
const SWEEP_SLACK = 100;
/** 実行状態を持つフロー制御・変数コマンド集合（@else や @end 自体は実行状態を持たない）。 */
const REACHABLE_FLOW: ReadonlySet<string> = new Set(["if", "choice", "set", "let", "jump", "call", "return"]);

/** 現在地スイープ・プレビュー追従に関する状態更新アクション（シーン一覧サムネイル更新時のみ同期描画を行う）。 */
export type HereAction =
  /** 可視範囲とカーソル前後の現在地スイープを再取得する（取得済み範囲で足りればスキップ。soon はスクロール時の遅延実行）。 */
  | { type: "here/sweep"; soon?: boolean }
  /** ファイル全体の演出持続トラックを再取得する（保存済みハッシュと一致するキャッシュがあればスキップ）。 */
  | { type: "here/track" }
  /** カーソル行の実行状態に基づいてプレビュー・状態パネル・演出フロー・到達ルートを更新する。 */
  | { type: "here/place" }
  /** 指定遅延後にカーソル行の表示を更新する（待機中の再要求はタイマーをリセットする）。 */
  | { type: "here/place-soon"; delay: number }
  /** フィルムストリップの表示データを更新する（soon 指定時は打鍵停止を待って反映）。 */
  | { type: "here/film"; soon?: boolean }
  /** 外部変更に伴いキャッシュ済みのスイープ・持続トラック・到達ルート探索結果を破棄する（再取得は呼び出し元が行う）。 */
  | { type: "here/reset" };

/** 現在地管理ツール群が参照する外部ツール型。 */
type Tools = Pick<StudioTools, "api" | "script" | "stageVars" | "timeline" | "paint" | "split">;

/** 本文行から装飾を除去したプレーンテキストを抽出する（台詞は話者名付き、地の文は先頭インデントを除去）。 */
export function plainText(line: string, info: LineInfo): string {
  const body = plainInline(parseInline(textContent(line, info).text)).replace(/^[\s　]+/, "");
  return info.kind === "say" && info.name ? speechLine(info.name, body) : body;
}

/**
 * 現在地・スイープ管理ツールを構築する。状態は store.file.here に保持し、デバウンスタイマーと他ファイル用トラック取得キューをクロージャで管理する。
 * スイープと持続トラックのフェッチ自体は store.file.sweep / track の非同期 memo を通じて行い、古いレスポンスの破棄は Solid に委ねる。
 */
export function hereTools(store: StudioStore, tools: Tools, dispatch: Dispatch): HereTools {
  const h = store.file.here;
  const file = () => store.file.peekName();
  // 演出一覧は他ファイルのサムネイルでも使う。重い再開状態は現在のファイルと最近の参照分だけを持つ。
  function rememberSweep(f: string, sweep: Sweep, window: { from: number; to: number }) {
    h.sweeps.delete(f);
    h.sweeps.set(f, { sweep, window });
    if (h.sweeps.size > 8) {
      for (const key of h.sweeps.keys()) {
        if (key === file()) continue;
        h.sweeps.delete(key);
        break;
      }
    }
  }
  const editor = () => tools.script.editor!;
  const project = () => store.project.peek()!;
  const drafts = draftPreview(store.stage, tools.api, () => project().speakers, () => tools.stageVars.rebuilt());
  let visible = true;
  let block: { file: string; read: () => { text: string; line: number } } | null = null;
  function previewMain(): boolean {
    const base = tools.script.sync?.base;
    if (!base || editor().file() !== base.file) return false;
    if (!visible) return true;
    const run = block?.file === base.file ? block.read() : null;
    return drafts.update(base, run?.text ?? editor().text(), run?.line ?? editor().cursorLine(), h.sweeps.get(base.file)?.sweep);
  }
  let cursorTimer: ReturnType<typeof setTimeout> | null = null;
  let filmTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  /** タイピング中に遅延させたシーン一覧再構築の保留フラグ。 */
  let outlineDirty = false;
  /** 他ファイルの演出持続トラックを直列取得するプロミスキューと進行中リクエストのマップ。 */
  let trackQueue: Promise<unknown> = Promise.resolve();
  const trackPending = new Map<string, Promise<StageTrack | null>>();

  /** 現在のファイルハッシュと一致するキャッシュ済み StageTrack を返す。 */
  function cachedTrack(f: string): StageTrack | undefined {
    const t = h.tracks.get(f);
    const sync = tools.script.sync;
    const hash = f === file() && sync ? sync.base.hash : project().files.find((x) => x.file === f)?.hash;
    return t && t.hash === hash ? t : undefined;
  }

  /**
   * シーン一覧のサムネイル用に指定ファイルの演出持続トラックを取得する（失敗時は null）。
   * 現在開いているファイル以外は間隔を空けて 1 件ずつ取得し、開発サーバーの負荷でカーソル行のスイープ取得が遅延するのを防ぐ。同一ファイルの重複要求は 1 件に合流させる。
   */
  function trackFor(f: string): Promise<StageTrack | null> {
    const cached = cachedTrack(f);
    if (cached) return Promise.resolve(cached);
    const pending = trackPending.get(f);
    if (pending) return pending;
    const run = trackQueue.then(async () => {
      await new Promise((r) => setTimeout(r, TRACK_GAP));
      try {
        const again = cachedTrack(f);
        if (again) return again;
        const t = await tools.api.stageTrack(f);
        if (!h.tracks.has(f) || h.tracks.get(f)!.hash !== t.hash) h.tracks.set(f, t);
        if (f === project().entry.split("#")[0]) void dispatch({ type: "shell/cover" });
        return t;
      } catch {
        // 持続トラックの取得に失敗した場合はトラックなしで表示し、次回保存時に再試行する
        return null;
      } finally {
        trackPending.delete(f);
      }
    });
    trackPending.set(f, run);
    trackQueue = run;
    return run;
  }

  /** 開いているファイルの現在の行テーブルと持続トラックをフィルムストリップへ反映する（パネル閉鎖中は構築を省く）。 */
  function film(): void {
    if (filmTimer) clearTimeout(filmTimer);
    filmTimer = null;
    const f = file();
    if (!f || store.shell.peek().closed.includes("filmstrip")) return;
    store.file.showFilm(editor().state.field(analysisField).table, cachedTrack(f) ?? null);
  }

  /** 到達ルート表示用の入力状態を更新する（プレビューでの実プレイ履歴 played があれば優先表示する）。 */
  function route(view: LineView | null, loading = false, played: PlayedView | null = null): void {
    const f = file();
    const sweep = f ? h.sweeps.get(f)?.sweep : undefined;
    store.file.setRouteAt({ view, loading, played, sweep });
  }

  async function requestSweep(): Promise<void> {
    const sync = tools.script.sync;
    if (!sync) return;
    // プレビュー一時停止中は打鍵ごとの再スイープを行わず保留フラグのみ立て、再生再開時に再取得する
    if (store.stage.controls.paused) {
      h.held = true;
      return;
    }
    const { file: f, hash, text } = sync.base;
    const ed = editor();
    const vis = ed.visibleLines();
    const cursor = ed.cursorLine();
    const top = Math.min(vis.from, cursor);
    const bottom = Math.max(vis.to, cursor);
    const w = h.window;
    if (w && w.file === f && w.hash === hash && w.from <= Math.max(1, top - SWEEP_SLACK) && w.to >= bottom + SWEEP_SLACK) return;
    const range = { from: Math.max(1, top - SWEEP_MARGIN), to: bottom + SWEEP_MARGIN };
    h.window = { file: f, hash, ...range };
    // プレビュー追従で行移動した場合は実プレイ経路の表示を維持する
    if (!h.sweeps.has(f) && !store.stage.driven) route(null, true);
    // 直前の範囲取得要求を上書きし、連続リクエスト時は最後の呼び出しのみ結果を反映する
    const ask: SweepAsk = { file: f, hash, text, range };
    const slice = store.file.sweep;
    slice.ask(ask);
    const r = await reload(slice.data);
    if (!r || r.ask !== ask) return;
    swept(ask, r.value);
  }

  /** 現在地スイープの取得完了ハンドラ（後続リクエストで破棄された古い応答は渡されない）。 */
  function swept(ask: SweepAsk, sweep: Sweep | null): void {
    if (!sweep) {
      // スイープ取得に失敗した場合はウィンドウ記録をクリアし、次回入力時に再試行する
      h.window = null;
      return;
    }
    if (file() !== ask.file || tools.script.sync?.base.hash !== ask.hash) return;
    if (sweep.hash !== ask.hash) {
      h.window = null;
      return;
    }
    rememberSweep(ask.file, sweep, ask.range);
    const ed = editor();
    ed.setSweep(sweep, ask.text, ask.range);
    // 分割側を表示中は分割側の処理に任せる。ただしプレイヤーが古い原稿のままなら読み直させる
    if (h.pane === "split" && !store.stage.outdated()) return;
    const idle = Date.now() - h.typedAt;
    if (ed.busy) placeSoon(Math.max(CURSOR_DELAY, TYPING_DELAY - idle));
    else placeNow();
  }

  async function requestTrack(): Promise<void> {
    const sync = tools.script.sync;
    if (!sync) return;
    const { file: f, hash, text } = sync.base;
    if (h.tracks.get(f)?.hash === hash) return;
    const ask: TrackAsk = { file: f, hash, text };
    const slice = store.file.track;
    slice.ask(ask);
    const r = await reload(slice.data);
    if (!r || r.ask !== ask) return;
    // トラック取得失敗または対象ファイル切り替え済みの場合は既存のスイープ表示を維持する
    const track = r.value;
    if (!track || file() !== f || track.hash !== hash) return;
    h.tracks.set(f, track);
    editor().setTrack(track, text);
    store.file.trackChanged();
    // シーン一覧のサムネイルを更新し、リスト再構築を即座に同期描画する
    store.toc.tracksChanged();
    tools.paint();
    film();
    if (f === project().entry.split("#")[0]) void dispatch({ type: "shell/cover" });
  }

  /** 同一ドキュメント内のカーソル移動で labels と sceneMarkers の再解析を避けるためのキャッシュ。 */
  let outlineCache: { doc: unknown; file: string; labels: SceneLabel[]; markers: ReturnType<typeof sceneMarkers> } | null = null;

  /** 編集中ドキュメントからシーン一覧の現在位置とマーカーを更新する（ドキュメント変化時のみ再解析して同期描画する）。 */
  function updateOutline(line: number): void {
    outlineDirty = false;
    const f = file();
    if (!f) return;
    const ed = editor();
    const doc = ed.state.doc;
    const sameDoc = outlineCache !== null && outlineCache.doc === doc && outlineCache.file === f;
    let labels: SceneLabel[];
    let markers: ReturnType<typeof sceneMarkers>;
    if (sameDoc) {
      labels = outlineCache!.labels;
      markers = outlineCache!.markers;
    } else {
      const { table, lines } = ed.state.field(analysisField);
      labels = [];
      table.forEach((info, i) => {
        if (info.kind === "label" && info.name) labels.push({ name: info.name, line: i + 1, text: "" });
        else if (isText(info) && labels.length > 0 && labels.at(-1)!.text === "") labels.at(-1)!.text = plainText(lines[i]!, info);
      });
      markers = sceneMarkers(ed.text());
      outlineCache = { doc, file: f, labels, markers };
    }
    store.toc.setCurrent({ file: f, labels, cursor: line, markers });
    // ファイル切り替えや本文変更で行リスト自体を再構築する場合のみ同期描画し、同一文書内のカーソル移動は通常の microtask に委ねる
    if (!sameDoc) tools.paint();
  }

  /** 指定遅延後にカーソル行の表示を更新する（待機中の再呼び出しはタイマーを延長し、IME 変換中は確定まで待機する）。 */
  function placeSoon(delay: number): void {
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      cursorTimer = null;
      if (editor().busy) {
        placeSoon(TYPING_DELAY);
        return;
      }
      // タイピング中に保留していたシーン一覧の更新をここで実行する
      if (outlineDirty) updateOutline(editor().cursorLine());
      placeNow();
      void requestSweep();
    }, delay);
  }

  /** カーソル行のステージ状態（背景・BGM・立ち絵・ループ SE）を設定した起点行番号を演出持続トラックから逆引きする。 */
  function stageOrigins(line: number): StageOrigins {
    const out: StageOrigins = { bg: null, bgm: null, ch: {}, se: {} };
    for (const lane of editor().state.field(bandsField, false)?.model.lanes ?? []) {
      const segs = lane.segments;
      let lo = 0;
      let hi = segs.length - 1;
      let seg = null;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const s = segs[mid]!;
        if (line < s.from) hi = mid - 1;
        else if (line > s.to) lo = mid + 1;
        else {
          seg = s;
          break;
        }
      }
      if (!seg) continue;
      // トラック区間内に表情変更などの切り替えがあれば、カーソル行以前で最後の切り替え行を起点とする
      const from = segmentOrigin(seg, line);
      if (lane.kind === "bg") out.bg = from;
      else if (lane.kind === "bgm") out.bgm = from;
      else if (lane.kind === "ch") out.ch[lane.key] = from;
      else out.se[lane.key] = from;
    }
    return out;
  }

  /**
   * カーソル行が現在のルートでは未到達（実行状態なし）の場合、到達可能な別ルートの探索を開始してプレビュー上部に出す案内文を返す。
   * 既に状態を持つ行、元々状態を持たない行（空行・コメント・@else・@end・@define 内など）、またはスイープ未取得範囲では null を返す。
   */
  function reachNote(line: number, near: number | null): string | null {
    const sync = tools.script.sync;
    const state = editor().state;
    if (!sync || lineHasState(state, line) !== false) return null;
    const info = state.field(analysisField).table[line - 1];
    if (!info || info.inDefine) return null;
    const searchable = info.kind === "say" || info.kind === "prose" || info.kind === "command" || info.kind === "label" || (info.kind === "flow" && REACHABLE_FLOW.has(info.name ?? ""));
    if (!searchable) return null;
    const { file: f, hash, text } = sync.base;
    const key = `${f}:${hash}:${line}`;
    const status = h.reaching.get(key);
    // 探索した迂回ルートに切り替えた後も状態を持たない行（ルート上で実行されないコマンド等）は再探索しない
    // （再探索すると「再取得 → 再描画 → 再探索」の無限ループになるため打ち切る）
    if (status === "reached") return null;
    if (status === undefined) {
      h.reaching.set(key, "pending");
      void requestReach(f, hash, text, line, key);
    }
    const now = status ?? "pending";
    return now === "pending" ? S.stageReaching(line, near) : now === "unreachable" ? S.stageUnreachable(line, near) : S.stageReachTimeout(line, near);
  }

  /** 指定行へ到達可能なルートをサーバーに探索させ、見つかった場合はそのルート上の Sweep で現在地データを更新する。 */
  async function requestReach(f: string, hash: string, text: string, line: number, key: string): Promise<void> {
    const w = h.window;
    const range = w?.file === f ? { from: w.from, to: w.to } : { from: Math.max(1, line - SWEEP_MARGIN), to: line + SWEEP_MARGIN };
    try {
      const r = await tools.api.reach(f, line, range);
      if (!r.sweep) {
        // 別行の探索開始やファイル保存でサーバー側がキャンセルした場合は記録を残さず、同じ行に留まっていれば再要求できるようにする
        if (r.reason === "cancelled") {
          h.reaching.delete(key);
          // 別タブや Worker の切り替えで中断した要求を、同じ完了処理から再送しない。
          return;
        }
        h.reaching.set(key, r.reason);
      } else {
        h.reaching.set(key, "reached");
        if (file() !== f || tools.script.sync?.base.hash !== hash || r.sweep.hash !== hash) return;
        // 進行中の通常スイープ取得を上書きして古いルートでの巻き戻りを防ぎ、探索結果の Sweep をそのまま反映する
        store.file.sweep.ask({ file: f, hash, text, range, given: r.sweep });
        h.window = { file: f, hash, ...range };
        rememberSweep(f, r.sweep, range);
        editor().setSweep(r.sweep, text, range);
        // 演出持続トラックと未到達行マーカーも探索済みルートに合わせて再取得する
        h.tracks.delete(f);
        void requestTrack();
      }
    } catch {
      // 探索に失敗・タイムアウトした場合は timeout として記録する
      h.reaching.set(key, "timeout");
    }
    if (file() === f && editor().cursorLine() === line) placeNow();
  }

  /**
   * カーソル行の状態に基づいてプレビュー・状態パネル・演出フロー・到達ルートを更新する（プレビュー一時停止中はプレビュー更新を省く）。
   * プレイヤー側の進行に追従して移動した行では、進行中の再生が先頭からリセットされないようプレビューの再構築を行わない。
   */
  function placeNow(): void {
    if (h.pane === "split" && tools.split?.file) {
      void dispatch({ type: "split/preview", file: tools.split.file, line: tools.split.cursorLine() });
      return;
    }
    const state = editor().state;
    const line = editor().cursorLine();
    h.placed = line;
    const near = nearestState(state, line);
    const f = file();
    const sweep = h.sweeps.get(f ?? "")?.sweep;
    const routed = sweep?.how === "entry";
    const stage = store.stage;
    const driven = stage.driven !== null && stage.driven.file === f && stage.driven.line === line ? stage.driven : null;
    // エディタは再取得が終わるまで書き換え前の行状態を保持している。行番号だけずれた古い画面を表示しないよう、状態自体のハッシュで判定する
    const known = state.field(sweepField, false)?.sweep.hash;
    if (!driven && !previewMain() && (known === undefined || known === tools.script.sync?.base.hash)) {
      stage.driven = null;
      if (near?.state.kind === "page") {
        if (stage.show(near.state.save, near.line, sweep?.hash)) {
          stage.base = { view: near.state, route: [...(routed ? (sweep?.route ?? []) : []), ...near.state.choices], routed };
          tools.stageVars.rebuilt();
        }
      } else if (near) {
        const after = sweep?.after[near.line];
        const next = (sweep && after ? afterSave(sweep, after) : undefined) ?? (sweep && near.line < state.doc.lines ? playStart(sweep, state.doc.toString(), project().speakers, near.line + 1)?.save : undefined);
        if (stage.showStill(near.state.stage, near.line, next, sweep?.hash)) {
          stage.base = null;
          tools.stageVars.rebuilt();
        }
      } else stage.showNone();
    }
    // 現在のルートで未到達の行であれば到達ルートを探索し、探索中や到達不能時はプレビュー上部に通知を表示する
    const note = driven ? null : reachNote(line, near?.line ?? null);
    if (note) stage.note(note);
    // プレイヤー追従で移動した行では実プレイ時点の状態を表示する
    const played = driven?.played ?? null;
    const view = played?.view ?? near?.state ?? null;
    if (driven) stage.showProgress(line, played !== null);
    // 実プレイ状態は静的ルート上の持続トラックと異なる場合があるため、起点行の逆引き表示は行わない
    const fs = store.file;
    fs.setFacts({ state: view, played, origins: played ? null : stageOrigins(line) });
    route(view, false, played);
    fs.setFlowAt({ state, specs: tools.script.ctx.specs, line, view });
    tools.timeline?.refresh();
  }

  async function run(action: HereAction): Promise<void> {
    switch (action.type) {
      case "here/sweep":
        if (!action.soon) return requestSweep();
        if (scrollTimer) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => void requestSweep(), SCROLL_DELAY);
        return;
      case "here/track":
        return requestTrack();
      case "here/place":
        placeNow();
        return;
      case "here/place-soon":
        placeSoon(action.delay);
        return;
      case "here/film":
        if (!action.soon) return film();
        if (filmTimer) clearTimeout(filmTimer);
        filmTimer = setTimeout(() => film(), FILM_DELAY);
        return;
      case "here/reset":
        drafts.cancel();
        h.sweeps.clear();
        h.reaching.clear();
        h.tracks.clear();
        h.window = null;
        return;
    }
  }

  return {
    run,
    placeNow,
    film,
    trackOf: (f) => h.tracks.get(f),
    cachedTrack,
    trackFor,
    draft: (base, text, line) => drafts.update(base, text, line, h.sweeps.get(base.file)?.sweep),
    setPreviewVisible: (next) => {
      if (visible === next) return;
      visible = next;
      if (!visible) drafts.cancel();
      else if (tools.script.sync) placeNow();
    },
    blockDraft: (read) => {
      const f = file();
      block = read && f ? { read, file: f } : null;
      if (h.pane === "main" && !previewMain()) placeNow();
    },
    moved: (line, typing) => {
      const wasDraft = drafts.active();
      const editing = h.pane === "main" && previewMain();
      // タイピング中はシーン一覧とマーカーの再構築を入力停止後まで遅延させる
      if (typing) outlineDirty = true;
      else updateOutline(line);
      if (typing) h.typedAt = Date.now();
      // 同一行内のカーソル移動のみであれば現在のプレビュー表示を維持する
      if (!typing && !wasDraft && !cursorTimer && line === h.placed) return;
      // プレビューへは下書き内容を即時送信済みのため、状態パネルや演出フローの再計算は入力が落ち着いてから実行する
      placeSoon(editing ? TYPING_DELAY : CURSOR_DELAY);
    },
    sweepAt: async (f, line, hash) => {
      const cached = h.sweeps.get(f);
      if (cached && cached.sweep.hash === hash && line >= cached.window.from && line <= cached.window.to) return cached;
      const window = { from: Math.max(1, line - SWEEP_MARGIN), to: line + SWEEP_MARGIN };
      try {
        const sweep = await tools.api.sweep(f, window);
        if (sweep.hash !== hash) return null;
        const got = { sweep, window };
        rememberSweep(f, sweep, window);
        return got;
      } catch {
        // 行状態を取得できない場合は null を返し、呼び出し元の表示を変更しない
        return null;
      }
    },
    opened: (f: string, disk: FileText) => {
      block = null;
      drafts.cancel();
      const ed = editor();
      const cachedSweep = h.sweeps.get(f);
      if (cachedSweep && cachedSweep.sweep.hash === disk.hash) ed.setSweep(cachedSweep.sweep, disk.text, cachedSweep.window);
      else ed.setSweep(null, disk.text);
      const cached = h.tracks.get(f);
      ed.setTrack(cached && cached.hash === disk.hash ? cached : null, disk.text);
      h.window = null;
      route(null);
      void requestSweep();
      void requestTrack();
      film();
    },
  };
}
