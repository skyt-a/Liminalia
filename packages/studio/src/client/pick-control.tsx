import { createEffect, createSignal, onSettled, Show, useContext } from "solid-js";
import { isThirdPartyHarness } from "@liminalia/editor/agent-types";
import { AppContext } from "./app/context.ts";
import { errorText } from "./errors.ts";
import { gameOrigin } from "./game-origin.ts";
import { createPickController, type Picked } from "./model/pick.ts";
import { elementName, pickedContextNote, shotShowAt, situationOf, stateAt, withPickedContext } from "./model/pick-info.ts";
import { PickLayer, pickLabels } from "./pick-layer.tsx";
import { namedStageElement } from "./stage-element.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * シナリオ画面のプレビュー領域における「要素を指す」ボタンと、選択後に開くミニプロンプト入力欄（`docs/design/ai-mode.md` 第 10 章 4）。
 * プレビュー操作バー（`app/desk.tsx` の `stageControls`）に配置され、起動するとプレビュー上に透明な選択レイヤーを重ねる。
 * プレビュー上の要素をクリックすると該当シナリオ行をターゲットとして特定し、プレビュー直下にその場で AI 相談・依頼を送れるミニ入力欄を表示する（「AI タブで開く」でコンテキストを引き継いで遷移も可能）。
 * ポインタ入力は Studio 側で捕捉し正規化座標のみをプレイヤーへ送るため、クリックでシナリオが進行することはない（`client/model/pick.ts`）。
 * AI 機能が無効な環境（AI オフ、制限モード、モバイル表示）では非表示とする。
 */
export function PickControl() {
  const app = useContext(AppContext);
  const [rev, setRev] = createSignal(0);
  /** ミニ入力欄を開いている選択済みターゲット情報。 */
  const [asked, setAsked] = createSignal<Picked | null>(null);
  const picker = createPickController({
    frame: () => document.querySelector<HTMLIFrameElement>("iframe.stage-frame")?.contentWindow ?? null,
    origin: gameOrigin(),
    labels: pickLabels(),
    lines: (file) => app.store.project.peek()?.files.find((f) => f.file === file)?.lines ?? null,
    // ジャンプ直後の背景や立ち絵など DOM 上に行番号属性がない要素は、Studio 側の状態解析データから生成元の行を逆引きする
    named: (e) => namedStageElement(app, e),
    picked: (p) => setAsked(p),
    changed: () => setRev((n) => n + 1),
  });
  const picking = () => {
    rev();
    return picker.active();
  };
  // プレビュー上のコメント追加モード（`stage-mark.tsx`）も同じヒットテスト機構を使うため、あちらが開始されたらこちらは解除して競合を防ぐ
  const mark = app.store.reviews.mark;
  createEffect(
    () => mark.on(),
    (on) => {
      if (on) picker.stop();
    },
  );
  onSettled(() => {
    const received = (e: MessageEvent) => void picker.receive(e);
    window.addEventListener("message", received);
    return () => {
      window.removeEventListener("message", received);
      picker.stop();
    };
  });
  return (
    <Show when={!!app.tools.screens.ai}>
      <button
        type="button"
        class={["stage-btn stage-pick", { on: picking() }]}
        aria-pressed={picking() ? "true" : "false"}
        aria-label={S.agents.pointAt.button}
        data-tooltip={`${S.agents.pointAt.button}\n${S.agents.pointAt.title}`}
        onClick={() => {
          setAsked(null);
          if (picking()) return picker.stop();
          if (!mark.on()) return picker.start();
          // コメント追加モードが有効な場合は先に解除し、解除通知と開始通知の順序が逆転しないよう次フレームで選択モードを開始する
          mark.setOn(false);
          requestAnimationFrame(() => picker.start());
        }}
      >
        <Icon name="pick" />
      </button>
      <PickLayer picker={picker} active={picking()} over={() => document.querySelector<HTMLElement>(".stage-box")} />
      <Show when={asked()}>{(p) => <PickAsk picked={p()} close={() => setAsked(null)} />}</Show>
    </Show>
  );
}

/** 選択したプレビュー要素に対するミニプロンプト入力ポップオーバー（プレビュー下部に表示）。 */
function PickAsk(props: { picked: Picked; close(): void }) {
  const app = useContext(AppContext);
  const tools = app.tools;
  const [text, setText] = createSignal("");
  const [kind, setKind] = createSignal<"consult" | "task">("consult");
  const [attachShot, setAttachShot] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const place = () => `${props.picked.file}.lim ${props.picked.line} 行`;
  const ask = S.agents.pointAt.ask;
  /** プレビュー要素の直下に配置する（見つからない場合は画面右下へフォールバック）。 */
  const pos = () => {
    const r = document.querySelector<HTMLElement>(".stage")?.getBoundingClientRect();
    return r ? { left: `${r.left}px`, top: `${r.bottom + 6}px`, width: `${r.width}px` } : { right: "16px", bottom: "16px", width: "360px" };
  };
  const send = async () => {
    const message = text().trim();
    if (!message || busy()) return;
    setBusy(true);
    try {
      // 相談処理はディスク上の保存済みシナリオを参照するため、未保存の編集をフラッシュしてから送信する
      await tools.script.flushScript();
      const agentsState = await tools.api.agents();
      const catalog = agentsState.agents.filter((a) => a.found && a.protocol !== "cli");
      const last = (await tools.api.studioState()).aiConsult?.agent;
      const agent = catalog.find((a) => a.id === last) ?? catalog.find((a) => !isThirdPartyHarness(a));
      if (!agent) {
        tools.notify(ask.noAgent);
        return;
      }
      const p = props.picked;
      const scenario = agentsState.scenario ?? "scenario";
      const fileText = await tools.api.file(p.file).catch(() => {
        // ファイル取得に失敗した場合は空行扱いにして送信を継続する
        return null;
      });
      const lines = fileText ? fileText.text.split("\n") : [];
      const lineText = lines[p.line - 1] ?? "";
      const sweep = await tools.api.sweep(p.file, { from: p.line, to: p.line }).catch(() => {
        // 未到達行などで状態が取れない場合はテキスト情報のみで続行する
        return null;
      });
      const state = sweep ? stateAt(sweep, p.line) : null;
      const situation = state ? situationOf(state, lines.slice(Math.max(0, p.line - 11), p.line + 10).join("\n")) : null;
      let shotPath: string | null = null;
      if (attachShot()) {
        const show = sweep ? shotShowAt(sweep, p.line) : null;
        if (show) {
          try {
            shotPath = (await tools.api.shot({ file: p.file, line: p.line, show })).path;
          } catch {
            // 撮影に失敗した場合は通知のみ行いテキスト情報で続行する
            tools.notify(S.agents.pointAt.situation.shotFailed);
          }
        } else {
          tools.notify(S.agents.pointAt.situation.shotFailed);
        }
      }
      const fullMessage = withPickedContext(
        message,
        pickedContextNote({
          kindLabel: S.agents.pointAt.kinds[p.kind] ?? p.kind,
          name: p.name ?? elementName(p.kind, lineText),
          path: `${scenario}/${p.file}.lim`,
          line: p.line,
          lineText,
          situation,
          shotPath,
        }),
      );
      if (kind() === "consult") await tools.api.consult({ mode: "chat", message: fullMessage, file: p.file, from: p.line, to: p.line, agents: [agent.id] });
      else await tools.api.startAgents(fullMessage, [agent.id], { file: p.file, line: p.line });
      tools.notify(ask.sent, { label: ask.sentOpen, run: () => tools.layout.setAiWide(true) });
      props.close();
    } catch (e) {
      tools.notify(ask.failed(errorText(e)));
    } finally {
      setBusy(false);
    }
  };
  const openAgent = () => {
    const p = props.picked;
    // 特定した行をターゲットに追加し、選択要素と状況コンテキストを添えて「AI」タブへ引き継ぐ
    tools.screens.pickedAgents(p, { ...(text().trim() ? { prompt: text().trim() } : {}), kind: kind() });
    props.close();
  };
  return (
    <div class="pick-ask" role="dialog" aria-label={ask.title(place())} style={pos()}>
      <div class="pick-ask-head">
        <span class="agents-chip on">
          <Icon name="pick" />
          {`${place()}　${S.agents.pointAt.kinds[props.picked.kind] ?? props.picked.kind}`}
        </span>
        <span class="spacer" />
        <button type="button" class="ghost pick-ask-close" aria-label={ask.close} title={ask.close} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </div>
      <textarea
        class="pick-ask-text"
        placeholder={ask.placeholder}
        value={text()}
        ref={(el) => requestAnimationFrame(() => el.focus())}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") props.close();
          else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
        }}
      />
      <div class="pick-ask-bar">
        <div class="agents-segd" role="group" aria-label={ask.consult}>
          <button type="button" class={["agents-seg", { on: kind() === "consult" }]} aria-pressed={kind() === "consult" ? "true" : "false"} onClick={() => setKind("consult")}>
            {ask.consult}
          </button>
          <button type="button" class={["agents-seg", { on: kind() === "task" }]} aria-pressed={kind() === "task" ? "true" : "false"} onClick={() => setKind("task")}>
            {ask.task}
          </button>
        </div>
        <label class="pick-shot-opt">
          <input type="checkbox" checked={attachShot()} onChange={(e) => setAttachShot(e.currentTarget.checked)} />
          <span>{S.agents.pointAt.situation.attachShot}</span>
        </label>
        <span class="spacer" />
        <button type="button" class="ghost pick-ask-open" onClick={openAgent}>
          {ask.openAgent}
        </button>
        <button type="button" class="primary pick-ask-send" disabled={!text().trim() || busy()} onClick={() => void send()}>
          {ask.send}
        </button>
      </div>
    </div>
  );
}
