import { createEffect, createSignal, Show, untrack } from "solid-js";
import type { Picked } from "./model/pick.ts";
import { elementName, situationOf, stateAt, type Situation } from "./model/pick-info.ts";
import type { AgentsPane } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * プレビュー上でクリック選択された画面要素（docs/design/ai-mode.md 第 10 章 4）をターゲットに追加した際、
 * 新規依頼の入力欄下部に表示する「AI に渡すコンテキスト」カード。
 * 要素名・該当シナリオ行・その時点のステージ状態は Studio 側でシナリオと実行スイープ結果から解決する
 * （プレイヤー iframe 側からは `ファイル:行` と種別、または行情報を持たない背景・立ち絵の種別と名前のみを受け取り、Studio 側の状態と照合して検証する）。
 */

const keyOf = (p: Picked): string => `${p.file}:${p.line}:${p.kind}:${p.name ?? ""}`;

/** 選択要素から解決したコンテキスト情報（要素名、該当シナリオ行テキスト、その時点のステージ状況）。未到達行など解決不能な場合もある。 */
interface Found {
  name: string | null;
  line: string;
  situation: Situation | null;
}

/** 新規依頼の入力欄下部に表示する選択要素のコンテキスト確認カード（該当行・ステージ状態の表示とスクリーンショット添付の切り替え）。 */
export function PickedSituation(props: { picked: Picked; pane: AgentsPane; scenario: string; attachShot?: boolean; setAttachShot?: (on: boolean) => void }) {
  const [found, setFound] = createSignal<Found | null>(null);
  const [failed, setFailed] = createSignal("");
  createEffect(
    () => keyOf(props.picked),
    () => {
      const p = untrack(() => props.picked);
      setFound(null);
      setFailed("");
      void (async () => {
        try {
          const lines = (await props.pane.src.scriptLines(p.file)) ?? [];
          const text = lines[p.line - 1] ?? "";
          // 該当行時点のステージ状態はスイープ実行による到達パスから算出する（未到達行の場合は状態を取得できない）
          const sweep = await props.pane.src.api.sweep(p.file, { from: p.line, to: p.line }).catch(() => null);
          const state = sweep ? stateAt(sweep, p.line) : null;
          setFound({ name: p.name ?? elementName(p.kind, text), line: text.trim(), situation: state ? situationOf(state, lines.slice(Math.max(0, p.line - 11), p.line + 10).join("\n")) : null });
        } catch (e) {
          setFailed(errorText(e));
        }
      })();
    },
  );
  const kind = () => S.agents.pointAt.kinds[props.picked.kind] ?? props.picked.kind;
  const sit = () => S.agents.pointAt.situation;
  /** その時点のステージ状態（背景・立ち絵・BGM のうち存在するもの）を一覧文字列に整形する。 */
  const now = (s: Situation) => [s.background ? sit().background(s.background) : "", s.sprites.length > 0 ? sit().sprites(s.sprites.join(S.listSep)) : "", s.bgm ? sit().bgm(s.bgm) : ""].filter(Boolean).join(S.listSep);
  return (
    <section class="pick-card" aria-label={sit().title}>
      <div class="pick-card-head">
        <span class="agents-chip on pick-tag">
          <Icon name="pick" />
          {S.agents.pointAt.tag}
        </span>
        <b>{sit().title}</b>
        <span class="agents-note">{sit().sub}</span>
        <Show when={props.setAttachShot}>
          <label class="pick-shot-opt">
            <input type="checkbox" checked={!!props.attachShot} onChange={(e) => props.setAttachShot?.(e.currentTarget.checked)} />
            <span>{sit().attachShot}</span>
          </label>
        </Show>
      </div>
      <Show when={failed() === ""} fallback={<p class="agents-note is-error">{failed()}</p>}>
        <Show when={found()} fallback={<p class="agents-note">{sit().loading}</p>}>
          {(f) => (
            <dl class="pick-facts">
              <dt>{sit().element}</dt>
              <dd class="pick-fact-element">{f().name ? S.agents.pointAt.named(kind(), f().name!) : kind()}</dd>
              <dt>{sit().place}</dt>
              <dd class="mono pick-fact-place">{sit().placeAt(`${props.scenario}/${props.picked.file}.lim`, props.picked.line)}</dd>
              <Show when={f().line && props.picked.kind !== "background" && props.picked.kind !== "sprite"}>
                <dt>{sit().line}</dt>
                <dd class="pick-fact-line">{f().line}</dd>
              </Show>
              <Show when={f().situation} fallback={<><dt>{sit().now}</dt><dd class="agents-note">{sit().unknown}</dd></>}>
                {(s) => (
                  <>
                    <dt>{sit().now}</dt>
                    <dd class="pick-fact-now">{now(s()) || sit().unknown}</dd>
                    <Show when={s().variables.length > 0}>
                      <dt>{sit().variables}</dt>
                      <dd class="mono pick-fact-vars">{s().variables.map((v) => `${v.path} = ${v.value}`).join(S.listSep)}</dd>
                    </Show>
                  </>
                )}
              </Show>
            </dl>
          )}
        </Show>
      </Show>
    </section>
  );
}
