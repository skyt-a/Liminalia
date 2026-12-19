import { parse, readLoopTags, type CommandSpec } from "@liminalia/lang";
import { createEffect, createMemo, createSignal, For, onSettled, Show, type Accessor } from "solid-js";
import { errorText } from "./errors.ts";
import { bgmLines, clampMarks, computePeaks, defaultMarks, formatClock, formatLoopSeconds, initialMarks, loopEdits, loopPosition, loopValuesDiffer, playOffset, type BgmLine, type LoopMarks } from "./model/bgm-loop.ts";
import type { LineEdit } from "./model/line-edits.ts";
import type { ScriptWriter } from "./script-writer.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/*
 * コンポーネント `BgmLoopPanel`: BGM 波形表示とループポイント編集パネル（外枠 `div.bgm-editor` を含む）。
 * - `track`: 編集対象 BGM のパスと URL（`null` なら非表示。同一 URL で新しいオブジェクトが渡された場合は音源再デコードを省きシナリオ参照行のみ再取得）。
 * - `host`: シナリオ書き換えライター・コマンド仕様・参照ファイル検索・行ジャンプ・通知コールバック。
 * - 音源の fetch / Web Audio デコード・ループ試聴・継ぎ目試聴・波形クリックシーク・ループ開始/終了ハンドルのドラッグと数値入力・保存前差分確認を内包する。
 * - 波形 `<canvas>` は音源デコード完了時とリサイズ時のみ再描画し、ドラッグ中はハンドル位置・マスク・数値欄・保存ボタンのみ軽量更新する。
 * - 素材画面（`assets-view.tsx`）が単一インスタンスを保持して詳細ペイン内に配置し、`handle.stop` で試聴停止を制御する。
 */

/** BGM 波形・ループ編集パネルが Studio 本体から受け取るホストインターフェース。 */
export interface BgmEditorHost {
  writer: ScriptWriter;
  commands(): readonly CommandSpec[];
  speakers(): readonly string[];
  importManaged(): boolean;
  /** 指定 BGM パスを参照しているシナリオファイル名一覧を返す（`/assets/usage` 由来）。 */
  files(path: string): string[];
  open(file: string, line: number): void;
  notify(text: string): void;
}

/** 現在開いている BGM トラック情報（素材相対パスと配信 URL）。 */
export interface BgmTrack {
  path: string;
  url: string;
}

/** 波形ピーク計算の水平分割バケット数（描画時に実キャンバス幅へ集約）。 */
const PEAK_BUCKETS = 4000;
/** 「継ぎ目を試聴」時にループ終端の何秒前から再生開始し、ループ先頭へ折り返したあと何秒で自動停止するか。 */
const SEAM_LEAD = 3;
const SEAM_TAIL = 3;
/** 矢印キー操作でのループポイント移動刻み秒数（Shift 併用時は 10 倍）。 */
const KEY_STEP = 0.01;
/** 保存前確認ダイアログに一覧表示する書き換え対象行の最大件数。 */
const CONFIRM_ROWS = 40;

/** デコード完了済みの AudioBuffer とピークデータ・埋め込みループタグ情報。 */
interface Loaded {
  buffer: AudioBuffer;
  tags: { start?: number; end?: number } | null;
  peaks: { min: Float32Array; max: Float32Array };
}

/** パネルに表示中の曲状態（別トラックのデコード待機中は直前トラックの表示を維持してちらつきを防ぐ）。 */
interface Shown {
  duration: number;
  marks: LoopMarks;
  tags: { start?: number; end?: number } | null;
  lines: BgmLine[];
  /** シナリオ内の複数の `@bgm` 行で既存のループ位置指定が異なっているか（全参照行を展開表示して注意を促す）。 */
  differ: boolean;
  /** 今回の保存で実際に書き換わる `@bgm` 行の件数。 */
  edits: number;
}

/** 保存前確認モーダルに表示する変更内容データ。 */
interface BgmConfirm {
  edits: (LineEdit & { file: string })[];
  files: number;
  differ: boolean;
  importManaged: boolean;
}

/** 音源の読み込み状態フェーズ（`"none"` は未選択）。 */
type Phase = "none" | "loading" | "ready" | "failed";

/**
 * 素材画面の BGM 詳細ペインに表示する波形・ループポイントエディタ。
 * Web Audio でデコードした波形上でループ開始・終了マーカーをドラッグ調整し、保存時に該当曲を参照する全 `@bgm` 行の
 * `loop-start` / `loop-end` 引数を一括更新する（音源ファイル自体は変更せず、埋め込み `LOOPSTART` / `LOOPLENGTH` タグがあれば初期値に反映）。
 */
export function BgmLoopPanel(props: { track: Accessor<BgmTrack | null>; host: BgmEditorHost; handle?(h: { stop(): void }): void }) {
  const T = S.bgmLoop;
  /** URL 変化時のみ発火するオープン中トラック Memo（同一 URL の再通知では音源デコードを再実行しない）。 */
  const opened = createMemo<BgmTrack | null>(() => props.track(), { equals: (a, b) => (a?.url ?? null) === (b?.url ?? null) });
  const url = () => opened()?.url ?? null;
  /** デコード完了済みの音源データ（別 URL へ切り替えた時点で `null` にリセット）。 */
  const [loaded, setLoaded] = createSignal<Loaded | null>(() => (url(), null));
  const [phase, setPhase] = createSignal<Phase>((prev) => (url() === null ? (prev ?? "none") : "loading"));
  const [marks, setMarks] = createSignal<LoopMarks>({ start: 0, end: 0 });
  /** この BGM を参照しているシナリオ内の `@bgm` 行一覧（曲デコード完了後に表示）。 */
  const [lines, setLines] = createSignal<BgmLine[]>(() => (url(), []));
  /** 現在の再生ヘッド位置（秒、再生中は `requestAnimationFrame` で更新）。 */
  const [clock, setClock] = createSignal(0);
  /** 現在再生中か（初回操作前は `null`）。 */
  const [playing, setPlaying] = createSignal<boolean | null>(null);
  /** 波形コンテナのリサイズ検知カウンタ（`<canvas>` 再描画トリガー）。 */
  const [resized, setResized] = createSignal(0);
  const [review, setReview] = createSignal<BgmConfirm | null>(null);
  const [running, setRunning] = createSignal(false);

  // イベントハンドラ・非同期読込・Web Audio 再生制御から同一 tick で参照するプリミティブ状態
  let path = "";
  let current: string | null = null;
  let buffer: AudioBuffer | null = null;
  let tags: { start?: number; end?: number } | null = null;
  let now: LoopMarks = { start: 0, end: 0 };
  let used: BgmLine[] = [];
  /** ユーザーがループマーカーを手動変更したか（シナリオ再読み込み時も編集中のマーカー位置を保持するため）。 */
  let touched = false;
  let position = 0;
  /** 現在進行中の音源ロード世代トークン（曲切り替えやクローズ時に `live = false` にして古い結果を破棄）。 */
  let token = { live: false };
  let context: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  let startedAt = 0;
  let offset = 0;
  let stopAt: number | null = null;
  let raf = 0;
  /** 保存確認ダイアログに表示中の保留編集リスト。 */
  let pending: (LineEdit & { file: string })[] = [];
  let wave: HTMLElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let head: HTMLElement | undefined;
  let time: HTMLElement | undefined;
  let startInput: HTMLInputElement | undefined;
  let endInput: HTMLInputElement | undefined;

  const setMarksNow = (m: LoopMarks) => {
    now = m;
    setMarks(m);
  };
  const setLinesNow = (l: BgmLine[]) => {
    used = l;
    setLines(l);
  };

  /** 現在の描画データ（次トラックの読み込み中は直前の `prev` を維持して DOM 構造を保つ）。 */
  const shown = createMemo<Shown | null>((prev) => {
    const l = loaded();
    if (!l) return prev ?? null;
    const m = marks();
    const ls = lines();
    const spec = props.host.commands().find((c) => c.name === "bgm")!;
    return { duration: l.buffer.duration, marks: m, tags: l.tags, lines: ls, differ: ls.length > 1 && loopValuesDiffer(ls), edits: loopEdits(ls, m, defaultMarks(l.tags, l.buffer.duration), spec).length };
  });
  const ready = () => shown() !== null;

  // ---- Web Audio ループ試聴制御 ----

  const now_ = (): number => {
    if (!source || !context) return position;
    return loopPosition(offset, Math.max(0, context.currentTime - startedAt), now);
  };

  /** 音声再生ノードを停止して切断し、再生中フラグを下ろす。 */
  const silence = () => {
    if (source) {
      try {
        source.stop();
      } catch {
        // 未開始状態のノードに対する stop 例外は無視する
      }
      source.disconnect();
      source = null;
    }
    stopAt = null;
    cancelAnimationFrame(raf);
  };
  const stop = () => {
    silence();
    setPlaying(false);
  };

  /** 指定秒数 `at` から再生を開始する（ランタイムと同様にループ区間を折り返し再生し、`length` 指定時はその秒数後に自動停止）。 */
  const play = (at: number, length?: number) => {
    if (!buffer) return;
    stop();
    const ctx = (context ??= new AudioContext());
    void ctx.resume();
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.loop = true;
    node.loopStart = now.start;
    node.loopEnd = now.end;
    node.connect(ctx.destination);
    offset = playOffset(at, now);
    node.start(0, offset);
    startedAt = ctx.currentTime;
    source = node;
    stopAt = length === undefined ? null : startedAt + length;
    // タブが背面に隠れて rAF が止まっても指定時刻で確実に音が止まるよう AudioScheduledSourceNode.stop を予約する
    if (stopAt !== null) node.stop(stopAt);
    setPlaying(true);
    const tick = () => {
      if (!source) return;
      if (stopAt !== null && ctx.currentTime >= stopAt) {
        position = now_();
        stop();
        setClock(position);
        return;
      }
      setClock(now_());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  };

  /** 再生途中にループマーカーを動かす直前に、現在の再生位置を新しい基準オフセットとして確定させる（経過時間計算のジャンプ防止）。 */
  const rebase = () => {
    if (!source || !context) return;
    offset = now_();
    startedAt = context.currentTime;
  };

  const togglePlay = () => {
    if (source) {
      position = now_();
      stop();
      setClock(position);
    } else play(position);
  };

  /** ループの継ぎ目を試聴する（ループ終端の `SEAM_LEAD` 秒前から再生し、先頭へ折り返して `SEAM_TAIL` 秒後に停止）。 */
  const playSeam = () => {
    const from = Math.max(now.start, now.end - SEAM_LEAD);
    play(from, now.end - from + SEAM_TAIL);
  };

  const secondsAt = (clientX: number): number => {
    const box = wave!.getBoundingClientRect();
    const ratio = box.width > 0 ? (clientX - box.left) / box.width : 0;
    return Math.max(0, Math.min(1, ratio)) * (buffer?.duration ?? 0);
  };

  /** 波形上のクリック位置へ再生ヘッドをシークする。 */
  const seek = (e: PointerEvent) => {
    if (!buffer) return;
    const wasPlaying = source !== null;
    stop();
    position = secondsAt(e.clientX);
    if (wasPlaying) play(position);
    setClock(now_());
  };

  // ---- ループ開始・終了マーカー操作 ----

  const setMark = (which: "start" | "end", value: number) => {
    if (!buffer || !Number.isFinite(value)) return;
    touched = true;
    rebase();
    setMarksNow(clampMarks({ ...now, [which]: Math.round(value * 1000) / 1000 }, buffer.duration, which));
    if (source) {
      source.loopStart = now.start;
      source.loopEnd = now.end;
    }
  };

  /** ループマーカーハンドルのポインタドラッグ移動を開始する。 */
  const markDown = (e: PointerEvent, which: "start" | "end") => {
    const el = e.currentTarget as HTMLElement;
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    el.focus();
    const move = (ev: PointerEvent) => setMark(which, secondsAt(ev.clientX));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const markKey = (e: KeyboardEvent, which: "start" | "end") => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = (e.shiftKey ? KEY_STEP * 10 : KEY_STEP) * (e.key === "ArrowLeft" ? -1 : 1);
    setMark(which, now[which] + step);
  };

  // ---- 音源ファイルとシナリオ参照行の読み込み ----

  /** シナリオ内からこの BGM を参照している `@bgm` 行を再取得する（失敗時は通知を出して `false`）。 */
  const loadLines = async (): Promise<boolean> => {
    const t = token;
    const name = path.replace(/^@[^/]+\//, "");
    const found: BgmLine[] = [];
    try {
      for (const file of props.host.files(path)) {
        const { text } = await props.host.writer.read(file);
        found.push(...bgmLines(parse(text, file, { speakers: [...props.host.speakers()] }), text, name));
      }
    } catch (e) {
      props.host.notify(errorText(e));
      return false;
    }
    if (!t.live) return false;
    setLinesNow(found);
    if (!touched && buffer) setMarksNow(initialMarks(found, tags, buffer.duration));
    return true;
  };

  const load = async (t: { live: boolean; abort: AbortController }, from: string): Promise<void> => {
    try {
      const res = await fetch(from, { signal: t.abort.signal });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.arrayBuffer();
      if (!t.live) return;
      const found = readLoopTags(data);
      // 再生開始前の解析のみなので出力デバイスを開かない OfflineAudioContext でデコードする
      const decoded = await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(data);
      if (!t.live) return;
      buffer = decoded;
      tags = found;
      const peaks = computePeaks(Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)), PEAK_BUCKETS);
      setMarksNow(clampMarks(defaultMarks(found, decoded.duration), decoded.duration));
      setLoaded({ buffer: decoded, tags: found, peaks });
      setPhase("ready");
      setClock(now_());
      await loadLines();
    } catch (e) {
      if (!t.live) return;
      console.error(e);
      setPhase("failed");
    }
  };

  // トラック URL が切り替わった（または閉じた）ら再生を止め、進行中の取得を中断して新トラックを読み込む
  createEffect(opened, (next, prev) => {
    const t = { live: next !== null, abort: new AbortController() };
    token = t;
    current = next?.url ?? null;
    path = next?.path ?? "";
    buffer = null;
    tags = null;
    touched = false;
    position = 0;
    used = [];
    silence();
    // 初回マウント時（prev === undefined）は Owner スコープ内のため不要な Signal 書き込みを行わない
    if (prev !== undefined) setPlaying(false);
    if (!next) {
      pending = [];
      if (prev !== undefined) setReview(null);
      return;
    }
    void load(t, next.url);
    return () => {
      t.live = false;
      t.abort.abort();
    };
  });

  // 同一 URL の新しいトラックオブジェクトが渡された場合は音源デコードを省きシナリオ参照行のみ再取得する
  createEffect(
    () => props.track(),
    (t, prev) => {
      if (!t || !prev || t === prev || t.url !== current || !buffer) return;
      path = t.path;
      // host.files 内の Signal 読み取りをこの effect の依存に含めないよう次 microtask で実行する
      void Promise.resolve().then(loadLines);
    },
  );

  props.handle?.({ stop });

  // ---- プレイヘッド・数値欄・波形キャンバスの個別描画更新 ----

  // 再生ヘッド位置とタイムコード文字列の同期（音源ロード完了後のみ）
  createEffect(
    () => {
      const s = shown();
      return s ? { at: clock(), duration: s.duration } : null;
    },
    (v) => {
      if (!v || !head || !time) return;
      head.style.left = `${(v.at / v.duration) * 100}%`;
      time.textContent = `${formatClock(v.at)} / ${formatClock(v.duration)}`;
    },
  );

  // ループ開始・終了秒数の数値入力欄を更新する（フォーカスして手入力中の欄は上書きしない）
  createEffect(
    () => {
      const s = shown();
      return s ? { start: s.marks.start, end: s.marks.end, duration: s.duration } : null;
    },
    (v) => {
      if (!v || !startInput || !endInput) return;
      if (document.activeElement !== startInput) startInput.value = v.start.toFixed(3);
      if (document.activeElement !== endInput) endInput.value = v.end.toFixed(3);
      startInput.max = String(v.duration);
      endInput.max = String(v.duration);
    },
  );

  // 波形 canvas の描画（音源デコード完了時およびリサイズ時のみ再描画し、ロード中はクリア）
  createEffect(
    () => {
      resized();
      url();
      return loaded()?.peaks ?? null;
    },
    (peaks) => draw(peaks),
  );

  const draw = (peaks: Loaded["peaks"] | null) => {
    if (!canvas || !wave) return;
    const box = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(box.width * ratio));
    const height = Math.max(1, Math.round(box.height * ratio));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, width, height);
    if (!peaks) return;
    g.fillStyle = getComputedStyle(wave).getPropertyValue("--ac-solid").trim() || "#7c66dc";
    const mid = height / 2;
    const buckets = peaks.min.length;
    for (let x = 0; x < width; x++) {
      const from = Math.floor((x / width) * buckets);
      const to = Math.max(from + 1, Math.floor(((x + 1) / width) * buckets));
      let lo = 0;
      let hi = 0;
      for (let b = from; b < to && b < buckets; b++) {
        lo = Math.min(lo, peaks.min[b]!);
        hi = Math.max(hi, peaks.max[b]!);
      }
      g.fillRect(x, mid - hi * mid, 1, Math.max(1, (hi - lo) * mid));
    }
  };

  onSettled(() => {
    const observer = new ResizeObserver(() => setResized((n) => n + 1));
    if (wave) observer.observe(wave);
    return () => {
      observer.disconnect();
      silence();
    };
  });

  // ---- シナリオ `@bgm` 行への保存 ----

  const editsNow = (): (LineEdit & { file: string })[] => {
    if (!buffer) return [];
    return loopEdits(used, now, defaultMarks(tags, buffer.duration), props.host.commands().find((c) => c.name === "bgm")!);
  };

  /** 最新シナリオを再取得して書き換え対象行を算出し、単一行なら即時保存・複数行または式上書き時は確認モーダルを開く。 */
  const save = async (): Promise<void> => {
    if (!(await loadLines())) return;
    const edits = editsNow();
    if (edits.length === 0) return;
    pending = edits;
    setRunning(false);
    setReview({ edits, files: new Set(edits.map((e) => e.file)).size, differ: used.length > 1 && loopValuesDiffer(used), importManaged: props.host.importManaged() });
  };

  const closeConfirm = () => {
    pending = [];
    setReview(null);
  };

  const write = async (): Promise<void> => {
    const edits = pending;
    setRunning(true);
    const byFile = new Map<string, LineEdit[]>();
    for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
    try {
      const r = await props.host.writer.apply(byFile);
      for (const f of r.failed) props.host.notify(f.reason === "readonly" ? T.readOnly(f.file) : T.conflict(f.file));
      if (r.written.length > 0) props.host.notify(T.saved(edits.filter((e) => r.written.includes(e.file)).length));
    } catch (e) {
      props.host.notify(errorText(e));
    }
    closeConfirm();
    touched = false;
    await loadLines();
  };

  // ---- パネル JSX 描画 ----

  const pct = (s: number) => `${(s / (shown()?.duration ?? 1)) * 100}%`;
  const flip = (s: number) => s > (shown()?.duration ?? 0) / 2;
  const value = (v: number | null, expr: boolean) => (v === null ? (expr ? T.expr : T.unset) : formatLoopSeconds(v));
  const mark = (which: "start" | "end") => {
    const at = () => shown()?.marks[which] ?? 0;
    return (
      <div
        class={["bgm-mark", which === "start" ? "is-start" : "is-end", { "is-flip": ready() && flip(at()) }]}
        role="slider"
        tabindex="0"
        aria-label={which === "start" ? T.start : T.end}
        aria-valuenow={ready() ? at().toFixed(3) : undefined}
        aria-valuetext={ready() ? formatClock(at()) : undefined}
        style={ready() ? { left: pct(at()) } : undefined}
        onPointerDown={(e) => markDown(e, which)}
        onKeyDown={(e) => markKey(e, which)}
      >
        <span class="bgm-flag">{which === "start" ? T.start : T.end}</span>
      </div>
    );
  };
  const message = () => {
    const p = phase();
    return { hidden: p === "ready", text: p === "none" ? "" : p === "failed" ? T.failed : T.loading };
  };
  return (
    <div class="bgm-editor">
      <div class="bgm-wave" ref={(el) => (wave = el)} onPointerDown={(e) => seek(e)}>
        <canvas class="bgm-canvas" ref={(el) => (canvas = el)} />
        <div class="bgm-shade" style={ready() ? { left: "0", width: pct(shown()!.marks.start) } : undefined} />
        <div class="bgm-shade" style={ready() ? { left: pct(shown()!.marks.end), right: "0" } : undefined} />
        <div class="bgm-head" ref={(el) => (head = el)} />
        {mark("start")}
        {mark("end")}
      </div>
      <p class="bgm-message" hidden={message().hidden}>
        {message().text}
      </p>
      <div class="bgm-controls" hidden={phase() !== "ready"}>
        <div class="bgm-transport">
          <button type="button" class="bgm-play" onClick={() => togglePlay()}>
            <Show when={playing() !== null}>
              <Show when={playing()} fallback={<Icon name="play" />}>
                <span class="bgm-pause-glyph">❚❚</span>
              </Show>
              {playing() ? T.pause : T.play}
            </Show>
          </button>
          <span class="bgm-time" ref={(el) => (time = el)} />
          <button type="button" class="ghost bgm-seam" title={T.seamTitle} onClick={() => playSeam()}>
            {T.seam}
          </button>
        </div>
        <div class="bgm-fields">
          <label>
            <span>{T.start}</span>
            <input type="number" min="0" step="0.01" aria-label={T.start} ref={(el) => (startInput = el)} onChange={(e) => setMark("start", Number(e.currentTarget.value))} />
            {T.seconds}
          </label>
          <label>
            <span>{T.end}</span>
            <input type="number" min="0" step="0.01" aria-label={T.end} ref={(el) => (endInput = el)} onChange={(e) => setMark("end", Number(e.currentTarget.value))} />
            {T.seconds}
          </label>
        </div>
        <p class="bgm-note" hidden={ready() && !shown()!.tags}>
          {shown()?.tags ? T.embedded(formatClock(shown()!.tags!.start ?? 0), formatClock(shown()!.tags!.end ?? shown()!.duration)) : ""}
        </p>
        <div class="bgm-lines">
          <Show when={ready()}>
            <p class="bgm-note">{T.lines(shown()!.lines.length)}</p>
            <Show when={shown()!.differ}>
              <p class="bgm-note is-warn" role="status">
                {T.differ}
              </p>
            </Show>
            <For each={shown()!.differ || shown()!.lines.length <= 5 ? shown()!.lines : []}>
              {(l) => (
                <button type="button" class="ghost bgm-line" onClick={() => props.host.open(l.file, l.line)}>
                  <span class="mono">{`${l.file}:${l.line}`}</span>
                  <span>{T.lineValues(value(l.start, l.isExpr), value(l.end, l.isExpr))}</span>
                </button>
              )}
            </For>
          </Show>
        </div>
        <button type="button" class="bgm-save" disabled={ready() && shown()!.edits === 0} onClick={() => void save()}>
          {!ready() ? T.save : shown()!.edits > 0 ? T.saveCount(shown()!.edits) : shown()!.lines.length > 0 ? T.noChange : T.save}
        </button>
      </div>
      <Show when={review()}>{(c) => <BgmConfirmDialog confirm={c()} running={running()} close={closeConfirm} write={() => void write()} />}</Show>
    </div>
  );
}

/** 複数 `@bgm` 行書き換え時の保存前差分確認モーダル（オープン時に「書き換える」ボタンへ初期フォーカス）。 */
function BgmConfirmDialog(props: { confirm: BgmConfirm; running: boolean; close(): void; write(): void }) {
  const T = S.bgmLoop;
  let run: HTMLButtonElement | undefined;
  onSettled(() => run?.focus());
  return (
    <div
      class="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && props.close()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          props.close();
        }
      }}
    >
      <div class="dialog bgm-confirm" role="dialog" aria-modal="true" aria-label={T.confirmTitle}>
        <h3>{T.confirmTitle}</h3>
        <p>{T.confirmIntro(props.confirm.edits.length, props.confirm.files)}</p>
        <Show when={props.confirm.differ}>
          <p class="bgm-note is-warn">{T.differ}</p>
        </Show>
        <Show when={props.confirm.importManaged}>
          <p class="bgm-note is-warn">{T.importManaged}</p>
        </Show>
        <ul class="bgm-confirm-list">
          <For each={props.confirm.edits.slice(0, CONFIRM_ROWS)}>
            {(e) => (
              <li>
                <span class="bgm-confirm-at mono">{`${e.file}:${e.from}`}</span>
                <code class="is-old">{e.expect.trim()}</code>
                <code class="is-new">{(e.text ?? "").trim()}</code>
              </li>
            )}
          </For>
          <Show when={props.confirm.edits.length > CONFIRM_ROWS}>
            <li class="bgm-note">{T.confirmMore(props.confirm.edits.length - CONFIRM_ROWS)}</li>
          </Show>
        </ul>
        <footer>
          <button type="button" class="ghost" onClick={() => props.close()}>
            {T.confirmCancel}
          </button>
          <button type="button" class="primary" disabled={props.running} ref={(el) => (run = el)} onClick={() => props.write()}>
            {T.confirmRun}
          </button>
        </footer>
      </div>
    </div>
  );
}
