import { createEffect, createMemo, createSignal, For, Show, type Accessor } from "solid-js";
import type { LineView } from "../editor/context.ts";
import { assetName } from "../model/cues.ts";
import type { PlayedView } from "../model/played.ts";
import type { Value } from "@liminalia/runtime";
import { castSides, type AutoLayoutRules } from "@liminalia/lang";
import { stagePositions } from "../../stage-positions.ts";
import { middleTruncated } from "../dom.ts";
import { LookFace, type Look } from "../look.tsx";
import { S } from "../strings.ts";
import type { FactsVarEdit } from "../stage-vars-control.ts";
import { Icon } from "../ui/icon.tsx";
import { VarChangedMark, VarValueCell } from "./var-value.tsx";

/*
 * FactsView コンポーネント（右ペイン「この行の状態」の本体: h5.facts-played と div.facts-body）
 *   props:
 *     - line（Accessor<FactsLine | null>）: カーソル行の静的状態・プレビュー操作後の実状態・各要素の起点行（未描画時は null）
 *     - file（Accessor<string | null>）: 現在開いているシナリオファイル名
 *     - autoLayout（Accessor<AutoLayoutRules | undefined>）: liminalia.json の autoLayout 設定
 *     - edit（Accessor<FactsVarEdit | null>）: プレビュー上の変数値を書き換えて試すインターフェース（null なら読み取り専用）
 *     - usedSystem（任意、Accessor<ReadonlySet<string>>）: シナリオ内で参照されているシステム変数集合（表示対象の絞り込みに使用）
 *     - look / goto(file, line)
 *   表示データは line / file / autoLayout / edit / usedSystem から内部の createMemo で構築する。edit 内部の状態や look.cast は非リアクティブなため、
 *   それらが変化した際は呼び出し元が line を再設定する（store.file.redrawFacts）。
 *   変数値の入力欄を編集中は入力中の文字が消えないよう再描画を保留し、入力欄を閉じた時点で最新状態を反映する。
 *   親要素 <section class="pane facts"> の played クラスも表示更新と同期して切り替える。
 */

/** 現在のステージ状態を設定した同一ファイル内の起点行番号（持続トラックの開始行）。 */
export interface StageOrigins {
  bg: number | null;
  bgm: number | null;
  /** キャスト名 → 起点行番号。 */
  ch: Record<string, number>;
  /** 効果音チャンネル名 → 起点行番号。 */
  se: Record<string, number>;
}

/** ステージ状態行の左端に表示するアイコン種別。face はキャラクターと表情差分を LookFace で描画する。 */
type FactMark = { kind: "image"; url: string } | { kind: "color"; color: string } | { kind: "note"; class: "fact-bgm" | "fact-se" } | { kind: "face"; who: string; appearance?: string; variant?: string };

interface FactRowData {
  mark: FactMark;
  title: string;
  file?: boolean;
  sub: string;
  line: number | null | undefined;
}

interface FactVarData {
  path: string;
  value: Value;
  /** 変数を最後に更新したファイルと行番号。 */
  from: { file: string; line: number } | undefined;
  /** プレビュー画面での操作によって変化した値か（静的な起点行を特定できない状態）。 */
  fromStage: boolean;
  /** プレビュー用に一時変更中の場合、変更前の元の値。 */
  changed: { was: Value } | null;
  /** 現在プレビュー上の変数値を編集可能か。 */
  editable: boolean;
}

/** 描画対象の行状態（カーソル位置の静的状態またはプレビューでのプレイ状態）。state が null なら状態なし、played があれば state はその view。 */
export interface FactsLine {
  state: LineView | null;
  played: PlayedView | null;
  origins: StageOrigins | null;
}

/** 描画用に整形された状態データ（createMemo で生成）。body が null なら「この行の状態は無い」を表示する。 */
export interface FactsData {
  played: boolean;
  body: {
    file: string | null;
    stage: FactRowData[];
    vars: FactVarData[];
    note: string | null;
    edit: FactsVarEdit | null;
  } | null;
}

/**
 * 右ペインの「この行の状態」と変数一覧。背景、BGM、立ち絵、ループ効果音をそれぞれの起点行とともに一覧表示し（クリックで該当行へジャンプ）、
 * 区切り線の下に変数（game / temp / 使用中の system）と最終更新行を並べる。
 * 通常はカーソル位置の静的解析状態を表示し、プレビュー追従行では実際にプレイされたステージ状態を表示してバッジで明示する。
 */

/** 現在のステージ・変数情報から描画用データを構築する（edit の内部状態や look.cast は非リアクティブなため評価のたびに読み取る）。 */
function factsBody(line: FactsLine, state: LineView, file: string | null, look: Look, rules: AutoLayoutRules | undefined, edit: FactsVarEdit | null, used: ReadonlySet<string> | undefined, includeVars = true): NonNullable<FactsData["body"]> {
  const { played, origins } = line;
  const stage = state.stage;
  const rows: FactRowData[] = [];
  if (stage.background) rows.push({ mark: { kind: "image", url: look.background(stage.background) }, title: assetName(stage.background), file: true, sub: S.factsBackground, line: origins?.bg });
  // 単色背景（@bg color=）はカラースウォッチと色コードを表示する
  else if (stage.backgroundColor) rows.push({ mark: { kind: "color", color: stage.backgroundColor }, title: stage.backgroundColor, sub: S.factsBackground, line: origins?.bg });
  if (stage.bgm) rows.push({ mark: { kind: "note", class: "fact-bgm" }, title: assetName(stage.bgm.file), file: true, sub: S.factsBgmVolume(stage.bgm.volume), line: origins?.bgm });
  const positions = stagePositions(stage.sprites, { rules, side: castSides(look.cast) }, look.cast);
  for (const [who, s] of Object.entries(stage.sprites)) {
    const at = positions.get(who)!;
    const sub = `${s.variant}${s.appearance ? S.paren(s.appearance) : ""}  ${S.positions[at] ?? at}${s.flip ? `  ${S.cue.flip}` : ""}`;
    rows.push({ mark: { kind: "face", who, appearance: s.appearance, variant: s.variant }, title: who, sub, line: origins?.ch[who] });
  }
  for (const [ch, s] of Object.entries(stage.loopingSe)) rows.push({ mark: { kind: "note", class: "fact-se" }, title: assetName(s.file), file: true, sub: S.seLane(ch), line: origins?.se[ch] });
  // @voice-auto の連番状態は使用しているプロジェクトでのみ表示する
  for (const [who, v] of Object.entries(stage.voice?.auto ?? {})) rows.push({ mark: { kind: "face", who }, title: S.factsVoice, sub: S.factsVoiceAuto(who, v.next), line: null });

  let vars: FactVarData[] = [];
  if (includeVars) {
    const entries: [string, unknown][] = [
      ...Object.entries(state.game).map(([k, v]): [string, unknown] => [`game.${k}`, v]),
      ...Object.entries(state.temp).map(([k, v]): [string, unknown] => [`temp.${k}`, v]),
      ...Object.entries(edit?.system(used) ?? {}).map(([k, v]): [string, unknown] => [`system.${k}`, v]),
    ];
    const editable = edit?.editable() ?? false;
    vars = entries.map(([path, value]): FactVarData => ({ path, value: value as Value, from: state.assigned[path], fromStage: played?.unknown.has(path) ?? false, changed: edit?.overridden(path) ?? null, editable }));
  }
  return { file, stage: rows, vars, note: includeVars ? (edit?.note() ?? null) : null, edit };
}

export function FactsView(props: {
  line: Accessor<FactsLine | null>;
  file: Accessor<string | null>;
  autoLayout: Accessor<AutoLayoutRules | undefined>;
  edit: Accessor<FactsVarEdit | null>;
  usedSystem?: Accessor<ReadonlySet<string>> | undefined;
  look: Look;
  goto(file: string, line: number): void;
}) {
  /** 変数セクションの開閉状態（初期状態は折りたたみ、カーソル移動時も開閉状態を維持する）。 */
  const [varsOpen, setVarsOpen] = createSignal(false);
  /** 変数値の編集入力欄を開いているか（編集中は再描画を保留する）。 */
  const [holding, setHolding] = createSignal(false);
  const view = createMemo<FactsData | null>((prev) => {
    if (holding()) return prev ?? null;
    const line = props.line();
    if (!line) return null;
    const open = varsOpen();
    return { played: line.played !== null, body: line.state ? factsBody(line, line.state, props.file(), props.look, props.autoLayout(), props.edit(), props.usedSystem?.(), open) : null };
  });
  let head: HTMLElement | undefined;
  // 親要素 <section> の played クラスを表示内容の更新と同期して切り替える
  createEffect(
    () => view()?.played === true,
    (on) => {
      head?.parentElement?.classList.toggle("played", on);
    },
  );
  const closed = () => {
    setHolding(false);
  };
  return (
    <>
      <h5 class="facts-played" hidden={!view()?.played} ref={(el) => (head = el)}>
        {S.factsPlayed}
      </h5>
      <div class="facts-body">
        <Show when={view()?.body} fallback={view() && <p class="muted">{S.factsNone}</p>}>
          {(body) => (
            <>
              <div class="facts-stage">
                <For each={body().stage} fallback={<p class="muted fact-empty">{S.factsEmptyStage}</p>}>
                  {(row) => <FactRow row={row} file={body().file} look={props.look} goto={props.goto} />}
                </For>
              </div>
              <div class="facts-vars">
                <button type="button" class="facts-vars-toggle" aria-expanded={varsOpen() ? "true" : "false"} onClick={() => setVarsOpen((on) => !on)}>
                  <Icon name="chevron" />
                  {S.factsVars}
                </button>
                <Show when={varsOpen()}>
                  <div class="facts-vars-body">
                    <Show when={body().note}>{(note) => <p class="fact-var-note">{note()}</p>}</Show>
                    <For each={body().vars} fallback={<p class="muted">{S.factsNoVars}</p>}>
                      {(v) => <FactVar v={v} file={body().file} edit={body().edit} goto={props.goto} opened={() => setHolding(true)} closed={closed} />}
                    </For>
                  </div>
                </Show>
              </div>
            </>
          )}
        </Show>
      </div>
    </>
  );
}

function FactMarkView(props: { mark: FactMark; look: Look }) {
  const mark = () => props.mark;
  return (
    <>
      {(() => {
        const m = mark();
        if (m.kind === "image") return <span class="fact-mark fact-bg" style={{ "background-image": m.url }} />;
        if (m.kind === "color") return <span class="fact-mark fact-bg" style={{ background: m.color }} />;
        if (m.kind === "note")
          return (
            <span class={["fact-mark", m.class]}>
              <Icon name="note" />
            </span>
          );
        return <LookFace look={props.look} who={m.who} class="face-40" appearance={m.appearance ?? ""} variant={m.variant ?? ""} />;
      })()}
    </>
  );
}

function FactRow(props: { row: FactRowData; file: string | null; look: Look; goto(file: string, line: number): void }) {
  // 起点行が判明している場合は行全体をクリック可能にする（右端の行番号ボタンとも連動）
  const link = () => (props.row.line !== null && props.row.line !== undefined && props.file ? props.row.line : null);
  return (
    <div
      class={["fact", { "is-link": link() !== null }]}
      onClick={(e) => {
        const line = link();
        if (line !== null && props.file && !(e.target as HTMLElement).closest("button")) props.goto(props.file, line);
      }}
    >
      <FactMarkView mark={props.row.mark} look={props.look} />
      <span class="fact-text">
        <span class="fact-title" title={props.row.title}>
          {props.row.file ? middleTruncated(props.row.title) : props.row.title}
        </span>
        <span class="fact-sub">{props.row.sub}</span>
      </span>
      <Show when={link()} fallback={<span />}>
        {(line) => (
          <button type="button" class="fact-line mono" title={S.factsGoto(line())} onClick={() => props.file && props.goto(props.file, line())}>
            {String(line())}
          </button>
        )}
      </Show>
    </div>
  );
}

function FactVar(props: { v: FactVarData; file: string | null; edit: FactsVarEdit | null; goto(file: string, line: number): void; opened(): void; closed(): void }) {
  return (
    <div class={["fact-var", "mono", { "is-changed": props.v.changed !== null }]} data-var={props.v.path}>
      <span class="fact-var-name" title={props.v.path}>
        {props.v.path}
      </span>
      <VarValueCell path={props.v.path} value={props.v.value} edit={props.edit} editable={props.v.editable} opened={props.opened} closed={props.closed} />
      <Show
        when={props.v.changed && props.edit ? { was: props.v.changed.was, edit: props.edit } : null}
        fallback={
          <Show
            when={props.v.from}
            fallback={
              props.v.fromStage ? (
                <span class="fact-line is-stage" title={S.factsFromStageTitle}>
                  {S.factsFromStage}
                </span>
              ) : (
                <span />
              )
            }
          >
            {(from) => (
              <button type="button" class="fact-line mono" title={S.factsFrom(from().file, from().line)} onClick={() => props.goto(from().file, from().line)}>
                {from().file === props.file ? String(from().line) : `${from().file} ${from().line}`}
              </button>
            )}
          </Show>
        }
      >
        {(c) => <VarChangedMark path={props.v.path} value={props.v.value} was={c().was} edit={c().edit} />}
      </Show>
    </div>
  );
}
