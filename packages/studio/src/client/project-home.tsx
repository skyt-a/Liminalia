import { createSignal, For, Show } from "solid-js";
import type { PlaytestEvalAxisKey, PlaytestEvaluation } from "@liminalia/editor/playtest-types";
import { gradeClass, RadarChart } from "./agent-playtest-eval.tsx";
import { LookFace, type Look } from "./look.tsx";
import { S } from "./strings.ts";

/** プロジェクトホーム画面（概要）へ渡す集計データと画面遷移コールバック。 */
export interface ProjectHomeData {
  title: string;
  coverUrl: string | null;
  fileCount: number;
  sceneCount: number;
  problems: number;
  coveragePercent: number | null;
  look: Look;
  cast: readonly { id: string; name: string; color?: string | undefined }[];
  latestEval: { runId: string; evaluation: PlaytestEvaluation } | null;
  aiEnabled: boolean;
  openDesk(): void;
  testPlay(): void;
  openPlaytest(): void;
  openCharacters(who?: string): void;
  openMap(): void;
}

const isEn = () => (S.panelNames.right as string) === "Preview";

/** プロジェクトホーム画面（カバー画像ヒーロー、進捗メトリクス、最新 AI 評価レーダーチャート、キャラクター一覧バー）。 */
export function ProjectHome(props: { data: ProjectHomeData }) {
  const [activeAxis, setActiveAxis] = createSignal<PlaytestEvalAxisKey | null>(null);
  const d = () => props.data;
  const en = () => isEn();

  return (
    <div class="proj-home">
      <section class="ph-hero">
        <Show when={d().coverUrl}>
          {(url) => <div class="ph-hero-bg" style={{ "background-image": `url(${JSON.stringify(url())})` }} aria-hidden="true" />}
        </Show>
        <div class="ph-hero-veil" aria-hidden="true" />
        <div class="ph-hero-in">
          <div class="ph-hero-copy">
            <h3 class="ph-title">{d().title}</h3>
            <div class="ph-actions">
              <button type="button" class="primary" onClick={() => d().openDesk()}>
                {en() ? "Continue writing" : "続きを書く"}
              </button>
              <button type="button" class="ph-btn-glass" onClick={() => d().testPlay()}>
                {en() ? "Test play" : "テストプレイ"}
              </button>
              <Show when={d().aiEnabled}>
                <button type="button" class="ph-btn-glass" onClick={() => d().openPlaytest()}>
                  {en() ? "AI test play" : "AI でテストプレイ"}
                </button>
              </Show>
            </div>
          </div>
          <Show when={d().latestEval}>
            {(ev) => (
              <button type="button" class="ph-rank-pill" onClick={() => d().openPlaytest()}>
                <span class={["pt-eval-grade", gradeClass(ev().evaluation.grade)]}>{ev().evaluation.grade}</span>
                <span class="ph-rank-meta">
                  <span class="ph-rank-label">{en() ? "Latest AI score" : "最新 AI 評価"}</span>
                  <span class="ph-rank-score mono">{ev().evaluation.score} / 100</span>
                </span>
              </button>
            )}
          </Show>
        </div>
      </section>

      <section class="ph-metrics" aria-label={en() ? "Project overview" : "作品の規模"}>
        <button type="button" class="ph-metric" onClick={() => d().openMap()}>
          <span class="ph-metric-label">{en() ? "Scenes" : "シーン"}</span>
          <span class="ph-metric-value mono">{d().sceneCount}</span>
          <span class="ph-metric-sub">{en() ? `${d().fileCount} files` : `${d().fileCount} ファイル`}</span>
        </button>
        <button type="button" class="ph-metric" onClick={() => d().openCharacters()}>
          <span class="ph-metric-label">{en() ? "Characters" : "キャラクター"}</span>
          <span class="ph-metric-value mono">{d().cast.length}</span>
          <span class="ph-metric-sub">{en() ? "Cast entries" : "登録済み"}</span>
        </button>
        <button type="button" class="ph-metric" onClick={() => d().openPlaytest()}>
          <span class="ph-metric-label">{en() ? "Problems" : "問題"}</span>
          <span class={["ph-metric-value mono", { "is-warn": d().problems > 0, "is-ok": d().problems === 0 }]}>{d().problems}</span>
          <span class="ph-metric-sub">{d().problems === 0 ? (en() ? "Clean" : "問題なし") : en() ? "Needs check" : "確認が必要"}</span>
        </button>
        <button type="button" class="ph-metric" onClick={() => d().openMap()}>
          <span class="ph-metric-label">{en() ? "Route coverage" : "ルート到達率"}</span>
          <span class="ph-metric-value mono">{d().coveragePercent === null ? "—" : `${d().coveragePercent}%`}</span>
          <span class="ph-metric-sub">{d().coveragePercent === null ? (en() ? "Not run yet" : "未実行") : en() ? "All-routes test" : "全ルートテスト"}</span>
        </button>
      </section>

      <Show when={d().latestEval}>
        {(ev) => (
          <section class="ph-card ph-eval">
            <div class="ph-card-head">
              <h4>{en() ? "Latest AI Scenario Evaluation" : "最新の AI シナリオ評価"}</h4>
              <button type="button" class="ghost" onClick={() => d().openPlaytest()}>
                {en() ? "Open details" : "くわしく見る"}
              </button>
            </div>
            <div class="ph-eval-grid">
              <div class="ph-eval-radar">
                <RadarChart axes={ev().evaluation.axes} active={activeAxis()} onSelect={setActiveAxis} />
              </div>
              <div class="ph-eval-summary">
                <p class="ph-eval-body">{ev().evaluation.summary}</p>
                <div class="ph-eval-axes">
                  <For each={ev().evaluation.axes}>
                    {(axis) => (
                      <div
                        class={["ph-axis-row", { "is-active": activeAxis() === axis.key }]}
                        onMouseEnter={() => setActiveAxis(axis.key)}
                        onMouseLeave={() => setActiveAxis(null)}
                      >
                        <span class="ph-axis-name">{S.agents.playtest.eval.axes[axis.key]}</span>
                        <span class={["pt-eval-grade is-mini", gradeClass(axis.grade)]}>{axis.grade}</span>
                        <span class="ph-axis-score mono">{axis.score}</span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </div>
          </section>
        )}
      </Show>

      <Show when={d().cast.length > 0}>
        <section class="ph-card ph-cast">
          <div class="ph-card-head">
            <h4>{en() ? "Cast" : "登場キャラクター"}</h4>
            <button type="button" class="ghost" onClick={() => d().openCharacters()}>
              {en() ? "Open cast" : "一覧を開く"}
            </button>
          </div>
          <div class="ph-cast-strip">
            <For each={d().cast}>
              {(ch) => (
                <button type="button" class="ph-cast-card" onClick={() => d().openCharacters(ch.id)}>
                  <span class="ph-cast-bar" style={ch.color ? { background: ch.color } : undefined} />
                  <div class="ph-cast-thumb">
                    <LookFace look={d().look} who={ch.id} class="ph-cast-face" />
                  </div>
                  <span class="ph-cast-name">{ch.name}</span>
                </button>
              )}
            </For>
          </div>
        </section>
      </Show>
    </div>
  );
}
