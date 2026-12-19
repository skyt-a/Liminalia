import { createMemo, createSignal, For, Show } from "solid-js";
import type { PlaytestReaction, PlaytestReactionKind, PlaytestRunView, PlaytestSummary } from "@liminalia/editor/playtest-types";
import { gradeClass } from "./agent-playtest-eval.tsx";
import { S } from "./strings.ts";

/** 反応種別を感情スコア（-1.0 〜 +1.0）と視覚カテゴリへ変換する。 */
const KIND_SCORE: Record<PlaytestReactionKind, number> = {
  moved: 1.0,
  surprised: 0.82,
  funny: 0.72,
  guessed: 0.35,
  guess: 0.18,
  bored: -0.55,
  confused: -0.78,
  odd: -0.95,
};

const KIND_TONE: Record<PlaytestReactionKind, "pos" | "neu" | "warn"> = {
  moved: "pos",
  surprised: "pos",
  funny: "pos",
  guessed: "neu",
  guess: "neu",
  bored: "warn",
  confused: "warn",
  odd: "warn",
};

const SHOW_KINDS: readonly PlaytestReactionKind[] = ["moved", "funny", "surprised", "confused", "odd", "bored"];

const isEn = () => (S.panelNames.right as string) === "Preview";

/**
 * AI テストプレイの「ライブ試写会 & 感情波形タイムライン」。
 * ページ進行に沿った感情の推移を SVG 波形で描画し、ドットをクリックすると該当の反応位置へジャンプする。
 */
export function PlaytestPulseStrip(props: {
  summary: PlaytestSummary;
  view: PlaytestRunView | null;
  ignored: ReadonlySet<string>;
  onJump(reactionId: string): void;
}) {
  const [hovered, setHovered] = createSignal<PlaytestReaction | null>(null);

  const activeReactions = createMemo(() => {
    const list = props.view?.reactions ?? [];
    const ig = props.ignored;
    return list.filter((r) => !ig.has(r.id));
  });

  const counts = createMemo(() => {
    const map = new Map<PlaytestReactionKind, number>();
    for (const r of activeReactions()) map.set(r.kind, (map.get(r.kind) ?? 0) + 1);
    return map;
  });

  const latest = createMemo(() => {
    const list = activeReactions();
    return list.length > 0 ? list[list.length - 1]! : null;
  });

  const totalPages = createMemo(() => {
    const maxRx = activeReactions().reduce((m, r) => Math.max(m, r.page), 1);
    return Math.max(props.summary.pages, maxRx, 1);
  });

  const W = 640;
  const H = 84;
  const MID = H / 2;
  const PAD_X = 14;
  const PAD_Y = 12;
  const AMP = MID - PAD_Y;

  /** ページ進行を最大 48 区間で平滑化した感情波形の SVG パス。 */
  const wave = createMemo(() => {
    const rx = activeReactions();
    if (rx.length === 0) return { line: "", areaPos: "", areaNeg: "" };
    const pages = totalPages();
    const bins = Math.min(48, Math.max(12, Math.min(pages, rx.length + 4)));
    const sums = new Array<number>(bins).fill(0);
    const cnts = new Array<number>(bins).fill(0);
    for (const r of rx) {
      const t = pages <= 1 ? 0.5 : (r.page - 1) / (pages - 1);
      const bi = Math.min(bins - 1, Math.max(0, Math.floor(t * bins)));
      sums[bi]! += KIND_SCORE[r.kind] ?? 0;
      cnts[bi]! += 1;
    }
    const pts: { x: number; y: number }[] = [];
    let prev = 0;
    for (let i = 0; i < bins; i++) {
      const val = cnts[i]! > 0 ? sums[i]! / cnts[i]! : prev * 0.45;
      prev = val;
      const x = PAD_X + (i / (bins - 1)) * (W - PAD_X * 2);
      const y = MID - Math.max(-1, Math.min(1, val)) * AMP;
      pts.push({ x, y });
    }
    let line = `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1]!;
      const p1 = pts[i]!;
      const mx = ((p0.x + p1.x) / 2).toFixed(1);
      line += ` Q ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} ${mx} ${((p0.y + p1.y) / 2).toFixed(1)}`;
    }
    const last = pts[pts.length - 1]!;
    line += ` T ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    const area = `${line} L ${last.x.toFixed(1)} ${MID} L ${pts[0]!.x.toFixed(1)} ${MID} Z`;
    return { line, areaPos: area, areaNeg: area };
  });

  /** クリック可能な反応ドット（大量にある場合は均等に間引いて最大 72 個まで描画）。 */
  const dots = createMemo(() => {
    const rx = activeReactions();
    const pages = totalPages();
    const step = rx.length > 72 ? Math.ceil(rx.length / 72) : 1;
    const out: { r: PlaytestReaction; x: number; y: number; tone: "pos" | "neu" | "warn" }[] = [];
    for (let i = 0; i < rx.length; i += step) {
      const r = rx[i]!;
      const t = pages <= 1 ? 0.5 : (r.page - 1) / (pages - 1);
      const x = PAD_X + t * (W - PAD_X * 2);
      const y = MID - (KIND_SCORE[r.kind] ?? 0) * AMP;
      out.push({ r, x, y, tone: KIND_TONE[r.kind] });
    }
    return out;
  });

  const live = () => props.summary.status === "running" || props.summary.status === "paused";
  const focusedRx = () => hovered() ?? (live() ? latest() : null);
  const kindLabel = (k: PlaytestReactionKind) => S.agents.playtest.reactions[k] ?? k;

  return (
    <Show when={live() || activeReactions().length > 0 || props.view?.evaluation}>
      <section class={["pt-pulse-card", { "is-live": props.summary.status === "running" }]}>
        <div class="pt-pulse-head">
          <div class="pt-pulse-status">
            <Show when={props.summary.status === "running"}>
              <span class="pt-live-badge">
                <i class="pt-live-dot" aria-hidden="true" />
                {isEn() ? `Playing page ${props.summary.pages}` : `プレイ中 ${props.summary.pages} ページ目`}
              </span>
            </Show>
            <Show when={props.summary.status === "paused"}>
              <span class="pt-live-badge is-paused">
                <i class="pt-live-dot is-paused" aria-hidden="true" />
                {isEn() ? `Paused at page ${props.summary.pages}` : `一時停止中 ${props.summary.pages} ページ目`}
              </span>
            </Show>
            <Show when={!live() && props.view?.evaluation}>
              {(ev) => (
                <span class="pt-pulse-grade-wrap">
                  <span class={["pt-eval-grade is-mini", gradeClass(ev().grade)]}>{ev().grade}</span>
                  <span class="pt-pulse-score mono">{ev().score} / 100</span>
                </span>
              )}
            </Show>
            <span class="pt-pulse-title">{isEn() ? "Emotion timeline" : "感情の波形"}</span>
          </div>
          <div class="pt-pulse-counts">
            <For each={SHOW_KINDS}>
              {(k) => {
                const n = () => counts().get(k) ?? 0;
                return (
                  <Show when={n() > 0}>
                    <span class={["pt-pulse-chip", `is-${KIND_TONE[k]}`]}>
                      {kindLabel(k)} <b class="mono">{n()}</b>
                    </span>
                  </Show>
                );
              }}
            </For>
          </div>
        </div>

        <Show when={activeReactions().length > 0}>
          <div class="pt-pulse-chart">
            <svg class="pt-pulse-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={isEn() ? "Emotion timeline" : "感情の波形"}>
              <defs>
                <linearGradient id="pt-wave-stroke" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#34d399" />
                  <stop offset="50%" stop-color="#818cf8" />
                  <stop offset="100%" stop-color="#fbbf24" />
                </linearGradient>
                <linearGradient id="pt-wave-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#34d399" stop-opacity="0.28" />
                  <stop offset="50%" stop-color="#818cf8" stop-opacity="0.06" />
                  <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.26" />
                </linearGradient>
              </defs>
              <line class="pt-pulse-midline" x1={PAD_X} y1={MID} x2={W - PAD_X} y2={MID} />
              <path class="pt-pulse-area" d={wave().areaPos} fill="url(#pt-wave-fill)" />
              <path class="pt-pulse-line" d={wave().line} stroke="url(#pt-wave-stroke)" />
              <For each={dots()}>
                {(d) => (
                  <circle
                    class={["pt-pulse-dot", `is-${d.tone}`, { "is-hover": hovered()?.id === d.r.id }]}
                    cx={d.x}
                    cy={d.y}
                    r={hovered()?.id === d.r.id ? 5 : 3.2}
                    onMouseEnter={() => setHovered(d.r)}
                    onMouseLeave={() => setHovered(null)}
                    onClick={() => props.onJump(d.r.id)}
                  />
                )}
              </For>
            </svg>
            <div class="pt-pulse-axis">
              <span class="mono">P.1</span>
              <Show when={focusedRx()} fallback={<span>{isEn() ? "Click any dot to jump" : "点をクリックすると該当の反応へ移動"}</span>}>
                {(r) => (
                  <span class="pt-pulse-ticker">
                    <b class={`is-${KIND_TONE[r().kind]}`}>{kindLabel(r().kind)}</b>
                    <span class="mono">P.{r().page}</span>
                    <span class="pt-pulse-ticker-note">{r().text}</span>
                  </span>
                )}
              </Show>
              <span class="mono">P.{totalPages()}</span>
            </div>
          </div>
        </Show>
      </section>
    </Show>
  );
}
