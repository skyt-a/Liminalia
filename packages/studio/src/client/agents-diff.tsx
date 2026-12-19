import { createMemo, For, Show } from "solid-js";
import { speakerOf } from "../model/lim-lines.ts";
import type { DiffHunk, DiffRow } from "./model/agent-diff.ts";
import { S } from "./strings.ts";

/**
 * AI 提案のコード差分ビュー。ハンク単位のヘッダー（所属シーン名、行範囲、追加・削除行数）と、旧・新 2 列の行番号付き差分テーブルを描画する。
 * 台詞行は話者名を `cast.json` のテーマカラードット付き太字で強調表示する。右側の差分確認ペインと並列比較ビューの各列で共用する。
 */

/** コマンド・ラベル・コメント行（本文よりも控えめな配色で表示する行）かを判定する。 */
const quiet = (text: string) => /^[ \t]*(@|#|\/\/)/.test(text);

/** 差分 1 行分のテキスト描画（台詞行の場合は話者名をカラードット付き太字で描画）。 */
function RowText(props: { text: string; speakers: readonly string[]; colors: Readonly<Record<string, string>> }) {
  const parts = createMemo(() => {
    const name = speakerOf(props.text, props.speakers);
    if (!name) return null;
    const at = props.text.indexOf(name);
    return { lead: props.text.slice(0, at), name, rest: props.text.slice(at + name.length) };
  });
  return (
    <Show when={parts()} fallback={props.text || " "}>
      {(p) => (
        <>
          {p().lead}
          <span class="agents-sp" style={props.colors[p().name] ? { "--c": props.colors[p().name]! } : {}}>
            {p().name}
          </span>
          {p().rest}
        </>
      )}
    </Show>
  );
}

/** テーブルの表示行要素（通常の差分行、または離れたハンク間の省略スペーサー行）。 */
type Shown = DiffRow | { kind: "gap"; skipped: number };

interface Part {
  from: number;
  to: number;
  added: number;
  removed: number;
  rows: Shown[];
  /** このハンクに含まれる変更ブロックのインデックス配列（merged で単一ブロックに統合した場合は未設定）。 */
  ids?: number[];
}

/** DiffHunk 配列を表示用セクション配列に変換する。merged が true の場合は全ハンクを単一ヘッダー下に統合し、離れた行範囲の間に省略行を挟む。 */
function partsOf(groups: readonly DiffHunk[], merged: boolean): Part[] {
  if (!merged || groups.length === 0) return groups.map((g) => ({ ...g }));
  const rows: Shown[] = [];
  let last: number | null = null;
  for (const g of groups) {
    const first = g.rows.find((r) => r.old !== null)?.old ?? null;
    if (last !== null && first !== null && first > last + 1) rows.push({ kind: "gap", skipped: first - last - 1 });
    rows.push(...g.rows);
    last = g.rows.reduce((n, r) => Math.max(n, r.old ?? 0), last ?? 0);
  }
  return [{ from: groups[0]!.from, to: groups.at(-1)!.to, added: groups.reduce((n, g) => n + g.added, 0), removed: groups.reduce((n, g) => n + g.removed, 0), rows }];
}

export function DiffGroups(props: {
  groups: readonly DiffHunk[];
  /** 全ハンクを単一セクションに統合して表示するか（並列比較ビューの列表示用）。 */
  merged?: boolean;
  /** 各ハンクヘッダーに追加・削除行数を表示するか（並列比較ビューでは列ヘッダー側に表示するため省略）。 */
  counts?: boolean;
  /** 指定行番号（現在のプロジェクト基準）が属するシーンのラベル名を返す（シナリオファイル以外は undefined）。 */
  sceneName(line: number): string | undefined;
  speakers: readonly string[];
  colors: Readonly<Record<string, string>>;
  /** 提案側の行番号クリック時に該当行を開くコールバック（未指定時はクリック不可）。 */
  open?: (line: number) => void;
  /** 差分ハンクが 0 件の場合に表示するメッセージ。 */
  empty?: string;
  /**
   * ハンク単位で選択反映する際のヘッダー左チェックボックス制御（未指定時および merged 表示時は非表示）。
   * id には各ハンク先頭の変更インデックス（DiffHunk.ids[0]）を渡す。
   */
  pick?: { checked(id: number): boolean; toggle(id: number): void };
}) {
  const parts = createMemo(() => partsOf(props.groups, !!props.merged));
  const sceneOf = (p: Part) => props.sceneName(p.rows.find((r): r is DiffRow => r.kind !== "gap" && r.old !== null)?.old ?? p.from);
  return (
    <div class="agents-diff agent-diff" aria-label={S.agents.diff}>
      <For each={parts()} fallback={props.empty ? <p class="agents-note agents-side-note">{props.empty}</p> : null}>
        {(p) => (
          <>
            <div class="agents-dh">
              <Show when={!props.merged && props.pick && p.ids && p.ids.length > 0 ? p.ids : undefined}>
                {(ids) => <input type="checkbox" class="agents-dh-pick" checked={props.pick!.checked(ids()[0]!)} aria-label={S.agents.pane.hunkPick(p.from, p.to)} onChange={() => props.pick!.toggle(ids()[0]!)} />}
              </Show>
              <Show when={sceneOf(p)}>{(label) => <b>{`#${label()}`}</b>}</Show>
              <span class="agents-time">{S.agents.pane.rangeLines(p.from, p.to)}</span>
              <Show when={props.counts !== false}>
                <span class="spacer" />
                <Show when={p.added > 0}>
                  <span class="agents-pill ok">{`+${p.added}`}</span>
                </Show>
                <Show when={p.removed > 0}>
                  <span class="agents-pill err">{`−${p.removed}`}</span>
                </Show>
              </Show>
            </div>
            <For each={p.rows}>
              {(r) =>
                r.kind === "gap" ? (
                  <div class="agents-dgap">{S.agents.pane.omitted(r.skipped)}</div>
                ) : (
                  <div class={`agents-dl ${r.kind}`}>
                    <span class="n">{r.old ?? ""}</span>
                    <Show when={props.open && r.kind === "add" && r.neu !== null} fallback={<span class="n">{r.neu ?? ""}</span>}>
                      <button type="button" class="n agents-dl-open" title={S.agents.openFile} onClick={() => props.open?.(r.neu!)}>
                        {r.neu}
                      </button>
                    </Show>
                    <span class="mk">{r.kind === "add" ? "+" : r.kind === "del" ? "−" : ""}</span>
                    <span class={["tx", { cm: r.kind === "same" && quiet(r.text) }]}>
                      <RowText text={r.text} speakers={props.speakers} colors={props.colors} />
                    </span>
                  </div>
                )
              }
            </For>
          </>
        )}
      </For>
    </div>
  );
}
