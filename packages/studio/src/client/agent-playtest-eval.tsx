import { createMemo, createSignal, For, Show } from "solid-js";
import type { PlaytestEvalAxis, PlaytestEvalAxisKey, PlaytestEvaluation, PlaytestGrade, PlaytestRunView } from "@liminalia/editor/playtest-types";
import type { PlaytestStore } from "./agent-playtest-state.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI でテストプレイの多観点シナリオ評価（S+〜D ランクと 6 観点レーダーチャート）と、
 * テストプレイ後の AI 読者とのチャット UI。
 */

const E = () => S.agents.playtest.eval;
const C = () => S.agents.playtest.chat;

/** ランクに応じた CSS クラス（S+ / S / A / B / C / D）。 */
export function gradeClass(g: PlaytestGrade): string {
  switch (g) {
    case "S+":
      return "is-sp";
    case "S":
      return "is-s";
    case "A":
      return "is-a";
    case "B":
      return "is-b";
    case "C":
      return "is-c";
    default:
      return "is-d";
  }
}

/** 6 軸レーダーチャートの座標計算（中心 cx, cy、半径 r、真上から時計回り）。 */
function polarPoint(cx: number, cy: number, r: number, index: number, total: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
}

function polygonPoints(cx: number, cy: number, radii: readonly number[]): string {
  return radii
    .map((r, i) => {
      const p = polarPoint(cx, cy, r, i, radii.length);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    })
    .join(" ");
}

/** 純 SVG の 6 観点レーダーチャート。軸のホバー・クリックで詳細と連動する。 */
export function RadarChart(props: { axes: readonly PlaytestEvalAxis[]; active: PlaytestEvalAxisKey | null; onSelect(key: PlaytestEvalAxisKey | null): void; tone?: PlaytestGrade | undefined }) {
  const cx = 190;
  const cy = 132;
  const maxR = 78;
  const rings = [20, 40, 60, 80, 100];
  const n = () => props.axes.length || 6;

  const dataPoints = createMemo(() =>
    polygonPoints(
      cx,
      cy,
      props.axes.map((a) => (Math.max(0, Math.min(100, a.score)) / 100) * maxR),
    ),
  );

  const labelAnchor = (i: number): "middle" | "start" | "end" => {
    if (i === 0 || i === 3) return "middle";
    return i < 3 ? "start" : "end";
  };

  return (
    <svg class={["pt-radar", props.tone ? gradeClass(props.tone) : ""]} viewBox="0 0 380 264" role="img" aria-label={E().title}>
      <defs>
        <radialGradient id="pt-radar-fill" cx="50%" cy="50%" r="58%">
          <stop offset="0%" stop-color="var(--radar-accent, var(--ac-solid))" stop-opacity="0.46" />
          <stop offset="70%" stop-color="var(--radar-accent, var(--ac-solid))" stop-opacity="0.22" />
          <stop offset="100%" stop-color="var(--radar-accent, var(--ac-solid))" stop-opacity="0.08" />
        </radialGradient>
        <filter id="pt-radar-glow" x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="3.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {/* 同心グリッド */}
      <For each={rings}>
        {(lv) => (
          <polygon
            class={["pt-radar-grid", { "is-outer": lv === 100, "is-mid": lv === 60 }]}
            points={polygonPoints(cx, cy, Array.from({ length: n() }, () => (lv / 100) * maxR))}
          />
        )}
      </For>
      {/* 軸線 */}
      <For each={props.axes}>
        {(axis, i) => {
          const end = polarPoint(cx, cy, maxR, i(), n());
          return <line class={["pt-radar-axis", { "is-active": props.active === axis.key }]} x1={cx} y1={cy} x2={end.x} y2={end.y} />;
        }}
      </For>
      {/* データポリゴン */}
      <polygon class="pt-radar-area" points={dataPoints()} filter="url(#pt-radar-glow)" />
      {/* 頂点ドット */}
      <For each={props.axes}>
        {(axis, i) => {
          const r = (Math.max(0, Math.min(100, axis.score)) / 100) * maxR;
          const pt = polarPoint(cx, cy, r, i(), n());
          const on = () => props.active === axis.key;
          return (
            <g
              class={["pt-radar-node", gradeClass(axis.grade), { "is-active": on() }]}
              onMouseEnter={() => props.onSelect(axis.key)}
              onMouseLeave={() => props.onSelect(null)}
              onClick={() => props.onSelect(on() ? null : axis.key)}
            >
              <Show when={on()}>
                <circle class="pt-radar-halo" cx={pt.x} cy={pt.y} r="9" />
              </Show>
              <circle class="pt-radar-dot" cx={pt.x} cy={pt.y} r={on() ? 5 : 3.8} />
            </g>
          );
        }}
      </For>
      {/* 軸ラベルとランク（2段組で左右のはみ出しを防ぎ、ランク色で視認性を高める） */}
      <For each={props.axes}>
        {(axis, i) => {
          const idx = i();
          const offset = idx === 0 || idx === 3 ? 16 : 18;
          const lp = polarPoint(cx, cy, maxR + offset, idx, n());
          const baseY = idx === 0 ? lp.y - 14 : idx === 3 ? lp.y + 8 : lp.y - 4;
          const on = () => props.active === axis.key;
          return (
            <g
              class={["pt-radar-lbl", gradeClass(axis.grade), { "is-active": on() }]}
              onMouseEnter={() => props.onSelect(axis.key)}
              onMouseLeave={() => props.onSelect(null)}
              onClick={() => props.onSelect(on() ? null : axis.key)}
            >
              <text class="pt-radar-lbl-name" x={lp.x} y={baseY} text-anchor={labelAnchor(idx)}>
                {E().axes[axis.key] ?? axis.key}
              </text>
              <text class="pt-radar-lbl-meta" x={lp.x} y={baseY + 15} text-anchor={labelAnchor(idx)}>
                <tspan class="pt-radar-lbl-grade">{axis.grade}</tspan>
                <tspan class="pt-radar-lbl-score">{` ${axis.score}`}</tspan>
              </text>
            </g>
          );
        }}
      </For>
    </svg>
  );
}

/** 総合ランクの円形スコアゲージ付きエンブレム。 */
function RankEmblem(props: { grade: PlaytestGrade; score: number }) {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const ratio = () => Math.max(0, Math.min(100, props.score)) / 100;
  const dashOffset = () => circumference * (1 - ratio());
  const gradId = () => `pt-ring-${gradeClass(props.grade)}`;

  return (
    <div class={["pt-rank-emblem", gradeClass(props.grade)]} aria-label={`${E().overall} ${props.grade} ${E().score(props.score)}`}>
      <svg class="pt-rank-ring" viewBox="0 0 104 104" aria-hidden="true">
        <defs>
          <linearGradient id={gradId()} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="var(--grade-hi)" />
            <stop offset="100%" stop-color="var(--grade-lo)" />
          </linearGradient>
        </defs>
        <circle class="pt-rank-track" cx="52" cy="52" r={radius} />
        <circle
          class="pt-rank-arc"
          cx="52"
          cy="52"
          r={radius}
          stroke={`url(#${gradId()})`}
          stroke-dasharray={`${circumference.toFixed(2)}`}
          stroke-dashoffset={`${dashOffset().toFixed(2)}`}
        />
      </svg>
      <div class="pt-rank-core">
        <span class="pt-rank-letter">{props.grade}</span>
      </div>
    </div>
  );
}

/** シナリオ評価カード（まとめタブの上部）。評価が無いときは「AI に評価してもらう」ボタンを出す。 */
export function EvaluationSection(props: { store: PlaytestStore; view: PlaytestRunView; running: boolean }) {
  const [busy, setBusy] = createSignal(false);
  const [activeAxis, setActiveAxis] = createSignal<PlaytestEvalAxisKey | null>(null);
  const evaluation = (): PlaytestEvaluation | null => props.view.evaluation ?? null;

  const runEval = async () => {
    if (busy() || props.running) return;
    setBusy(true);
    try {
      await props.store.evaluate(props.view.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article class={["pt-card pt-eval", evaluation() ? gradeClass(evaluation()!.grade) : ""]}>
      <div class="pt-row pt-eval-bar-head">
        <b>{E().title}</b>
        <span class="pt-sp" />
        <Show when={!props.running}>
          <button type="button" class={["pt-btn sm", evaluation() ? "ghost" : "primary"]} disabled={busy()} onClick={() => void runEval()}>
            <Icon name="spark" />
            {busy() ? E().running : evaluation() ? E().rerun : E().run}
          </button>
        </Show>
      </div>
      <Show when={evaluation()}>
        {(ev) => (
          <>
            <div class={["pt-eval-stage", gradeClass(ev().grade)]}>
              <div class="pt-eval-stage-glow" aria-hidden="true" />
              <div class="pt-eval-stage-grid">
                <div class="pt-eval-hero">
                  <RankEmblem grade={ev().grade} score={ev().score} />
                  <div class="pt-eval-hero-meta">
                    <span class="pt-eval-hero-label">{E().overall}</span>
                    <div class="pt-eval-hero-score pt-tn">
                      <strong>{ev().score}</strong>
                      <span>/ 100</span>
                    </div>
                  </div>
                </div>
                <div class="pt-eval-chart">
                  <RadarChart axes={ev().axes} active={activeAxis()} onSelect={setActiveAxis} tone={ev().grade} />
                </div>
              </div>
            </div>
            <Show when={ev().summary}>
              <p class="pt-ans pt-eval-summary">{ev().summary}</p>
            </Show>
            <div class="pt-eval-axes">
              <For each={ev().axes}>
                {(axis) => (
                  <div
                    class={["pt-eval-axis", gradeClass(axis.grade), { "is-active": activeAxis() === axis.key }]}
                    onMouseEnter={() => setActiveAxis(axis.key)}
                    onMouseLeave={() => setActiveAxis(null)}
                  >
                    <div class="pt-row g6">
                      <span class="pt-eval-axis-name">{E().axes[axis.key] ?? axis.key}</span>
                      <span class="pt-sp" />
                      <span class="pt-eval-axis-score pt-tn">{E().score(axis.score)}</span>
                      <span class={["pt-grade-pill", gradeClass(axis.grade)]}>{axis.grade}</span>
                    </div>
                    <div class="pt-eval-bar" aria-hidden="true">
                      <i class={gradeClass(axis.grade)} style={{ width: `${axis.score}%` }} />
                    </div>
                    <Show when={axis.comment}>
                      <span class="pt-s pt-mut pt-eval-axis-note">{axis.comment}</span>
                    </Show>
                  </div>
                )}
              </For>
            </div>
            <Show when={ev().strengths.length > 0 || ev().improvements.length > 0}>
              <div class="pt-eval-lists">
                <Show when={ev().strengths.length > 0}>
                  <div class="pt-eval-box is-strengths">
                    <b class="pt-s">{E().strengths}</b>
                    <ul>
                      <For each={ev().strengths}>{(item) => <li>{item}</li>}</For>
                    </ul>
                  </div>
                </Show>
                <Show when={ev().improvements.length > 0}>
                  <div class="pt-eval-box is-improvements">
                    <b class="pt-s">{E().improvements}</b>
                    <ul>
                      <For each={ev().improvements}>{(item) => <li>{item}</li>}</For>
                    </ul>
                  </div>
                </Show>
              </div>
            </Show>
          </>
        )}
      </Show>
    </article>
  );
}

/** テストプレイ後の AI 読者とのチャット画面（「AI と話す」タブ）。 */
export function PlaytestChatPane(props: { store: PlaytestStore; view: PlaytestRunView; running: boolean; personaLabel: string }) {
  const [input, setInput] = createSignal("");
  const [sending, setSending] = createSignal(false);
  /** サーバーからの応答待機中にチャット末尾へ楽観的表示しておく送信直後のユーザー発言。 */
  const [pendingUser, setPendingUser] = createSignal<string | null>(null);
  let logEl: HTMLDivElement | undefined;
  const messages = () => props.view.chat ?? [];
  const scrollBottom = () =>
    requestAnimationFrame(() => {
      if (logEl) logEl.scrollTop = logEl.scrollHeight;
    });

  const send = async (text: string) => {
    const body = text.trim();
    if (!body || sending() || props.running) return;
    setSending(true);
    setPendingUser(body);
    setInput("");
    scrollBottom();
    try {
      const updated = await props.store.chat(props.view.id, body);
      if (!updated) setInput(body);
      scrollBottom();
    } finally {
      setPendingUser(null);
      setSending(false);
    }
  };

  const reset = async () => {
    if (sending()) return;
    await props.store.resetChat(props.view.id);
  };

  return (
    <div class="pt-chat">
      <div class="pt-row pt-chat-head">
        <b>{C().title}</b>
        <span class="pt-s pt-mut">{props.personaLabel}</span>
        <span class="pt-sp" />
        <Show when={messages().length > 0}>
          <button type="button" class="ghost pt-btn sm" disabled={sending()} onClick={() => void reset()}>
            {C().reset}
          </button>
        </Show>
      </div>
      <div class="pt-chat-log" ref={(el) => (logEl = el)}>
        <Show
          when={messages().length > 0 || pendingUser() !== null}
          fallback={
            <div class="pt-chat-empty">
              <div class="pt-row g6 wrap">
                <For each={C().prompts}>
                  {(q) => (
                    <button type="button" class="agents-chip sm" disabled={sending() || props.running} onClick={() => void send(q)}>
                      {q}
                    </button>
                  )}
                </For>
              </div>
            </div>
          }
        >
          <For each={messages()}>
            {(m) => (
              <div class={["pt-chat-msg", m.role === "user" ? "is-user" : "is-ai"]}>
                <span class="pt-s pt-mut pt-chat-who">{m.role === "user" ? C().you : props.personaLabel}</span>
                <div class="pt-chat-bubble">{m.text}</div>
              </div>
            )}
          </For>
          <Show when={pendingUser()}>
            {(text) => (
              <div class="pt-chat-msg is-user">
                <span class="pt-s pt-mut pt-chat-who">{C().you}</span>
                <div class="pt-chat-bubble">{text()}</div>
              </div>
            )}
          </Show>
        </Show>
        <Show when={sending()}>
          <div class="pt-chat-msg is-ai">
            <span class="pt-s pt-mut pt-chat-who">{props.personaLabel}</span>
            <div class="pt-chat-bubble is-pending">
              <span class="pt-pill is-ac">{C().sending}</span>
            </div>
          </div>
        </Show>
      </div>
      <div class="pt-chat-form">
        <textarea
          class="pt-area pt-chat-input"
          rows={1}
          placeholder={C().placeholder}
          disabled={sending() || props.running}
          value={input()}
          onInput={(e) => setInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void send(input());
            }
          }}
        />
        <button type="button" class="primary pt-btn sm" disabled={sending() || props.running || input().trim() === ""} onClick={() => void send(input())}>
          {C().send}
        </button>
      </div>
    </div>
  );
}
