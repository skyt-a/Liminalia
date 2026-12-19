import { createSignal, For, Show } from "solid-js";
import type { AssetChange, AssetMedia } from "@liminalia/editor/asset-change-types";
import type { AssetUse } from "../protocol.ts";
import type { AssetChangesState } from "./agents-assets-state.ts";
import { assetConflict, canAdopt, folderOf, isConflict, sizeText } from "./model/agent-assets.ts";
import { middleTruncated } from "./dom.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * 素材画面における AI 提案の素材変更レビュー UI（`docs/design/ai-mode.md` 第10章3）。依頼によって追加・変更された素材を通常の一覧内に表示し、
 * 内容を確認してプロジェクトへ反映する。バイナリ素材にはテキストのような差分履歴がないため、上書きされる既存素材はごみ箱へ退避する。
 * - `AssetReviewBar`: 一覧上部のレビューバー（提案名・依頼タイトル・件数・選択素材の反映・シナリオ差分確認・レビュー終了）
 * - `DraftDetail`: 右ペインの詳細表示（現行素材と提案素材の比較・同名競合時の扱い・保存先・参照箇所・個別反映・作業コピーでの試遊・依頼を開く）
 * 一覧カードのチェックボックスや追加・変更バッジ、カテゴリ別件数、フィルタリングは `assets-view.tsx` 側が描画する。
 */

/** 素材変更をレビュー中の AI 提案モデル（`agents-session.tsx` の状態から `app/views-wiring.ts` が構築）。 */
export interface AssetReview {
  /** 提案（タスク記録）の ID。 */
  id: string;
  /** 依頼タイトル。 */
  title: string;
  /** 提案ラベル（「案 A」や「計画」など）と識別色相（hue）。 */
  letter: string;
  hue: number;
  /** シナリオのインライン差分で確認可能な変更を伴っているか。 */
  scenario: boolean;
  /** 素材変更アイテム一覧と反映対象の選択状態。 */
  state: AssetChangesState;
  /** 提案側の素材プレビュー URL を生成する（`path` は素材フォルダからの相対パス）。 */
  url(path: string, stamp: number): string;
  close(): void;
  /** シナリオ画面へ移動し、提案によるシナリオ変更をインライン差分で確認する。 */
  showScenario(): void;
  /** 該当する依頼を AI 会話パネルで開く。 */
  openAsk(): void;
  /** 提案の作業コピーを使って指定行からテストプレイを起動する（利用不可の場合は `null`）。 */
  play: ((file: string, line?: number) => void) | null;
}

/** 指定カテゴリ内で未反映の素材変更件数（追加・変更の内訳）を集計する。 */
export function draftKindCounts(items: readonly AssetChange[], kind: string): { added: number; changed: number } {
  const mine = items.filter((i) => i.kind === kind && !i.adopted);
  const added = mine.filter((i) => i.existing === null).length;
  return { added, changed: mine.length - added };
}

/** 提案側のシナリオ内でその素材が参照されている行数を返す。 */
export const draftUseCount = (i: AssetChange): number => (i.draft ? 1 + i.draft.more : 0);

export function assetStateLabel(item: AssetChange): string {
  const a = S.agents.assetChanges;
  if (!item.adopted) return item.existing === null ? a.added : a.modified;
  if (item.adopted.overwrote) return a.savedOverwrite;
  return item.adopted.to.split("/").at(-1) === item.name ? a.adopted : a.savedSeparately;
}

function applyLabel(item: AssetChange, state: AssetChangesState, fallback: string): string {
  const choice = state.choice(item.path);
  if (!isConflict(item) || (choice.dest && choice.dest !== folderOf(item.path))) return fallback;
  return assetConflict(item, choice) === "rename" ? S.agents.assetChanges.rename : S.agents.assetChanges.overwriteApply;
}

/** 素材一覧上部に表示する提案レビュー操作バー。 */
export function AssetReviewBar(props: { review: AssetReview }) {
  const a = S.agents.assetChanges;
  const r = () => props.review;
  const s = () => r().state;
  const pending = () => s().list()?.items.filter(canAdopt) ?? [];
  const applyText = () => {
    const count = s().pickedCount();
    const single = count === 1 ? pending().find((i) => s().picked(i.path)) : null;
    return single ? applyLabel(single, s(), a.adopt(count)) : a.adopt(count);
  };
  return (
    <div class="review-bar assets-review-bar" role="toolbar" aria-label={a.bar} style={{ "--agent-hue": String(r().hue) }}>
      <span class="agents-chip on sm agent">
        <i class="agents-dot" aria-hidden="true" />
        {r().letter}
      </span>
      <b class="assets-review-title" title={r().title}>
        {r().title}
      </b>
      <span class="agents-note">{a.count(s().list()?.items.length ?? 0)}</span>
      <span class="spacer" />
      <Show when={pending().length > 0}>
        <button type="button" class="primary" data-act="adopt-assets" disabled={s().busy() || s().pickedCount() === 0} onClick={() => void s().adopt(r().id)}>
          {applyText()}
        </button>
      </Show>
      <Show when={r().scenario}>
        <button type="button" data-act="show-scenario" onClick={() => r().showScenario()}>
          {a.showScenario}
        </button>
      </Show>
      <button type="button" class="ghost" data-act="close-assets" onClick={() => r().close()}>
        {a.close}
      </button>
    </div>
  );
}

const extOf = (name: string): string => (name.includes(".") ? name.slice(name.lastIndexOf(".")) : "");

/** 素材プレビュー表示（画像はサムネイル、音声は試聴プレーヤー、それ以外は拡張子バッジ）。 */
function Preview(props: { url: string; media: AssetMedia; name: string }) {
  const [broken, setBroken] = createSignal(false);
  return (
    <span class="assets-draft-thumb" data-media={props.media}>
      <Show when={props.media === "image" && !broken()} fallback={<Show when={props.media === "audio"} fallback={<span class="asset-glyph">{extOf(props.name)}</span>}>{<audio src={props.url} controls preload="metadata" />}</Show>}>
        <img src={props.url} alt="" onError={() => setBroken(true)} />
      </Show>
    </span>
  );
}

/** 素材の参照箇所1行分の表示（シナリオ行はクリックで該当箇所へジャンプ可能）。 */
function UseRow(props: { use: AssetUse; more: number; open(file: string, line: number): void; openCast(who: string): void }) {
  const a = S.agents.assetChanges;
  const u = () => props.use;
  const text = () => {
    const x = u();
    return x.in === "script" ? a.useScript(x.file, x.line) : x.in === "cast" ? S.assets.useCast(x.who) : x.in === "text" ? `${x.where} ${S.map.line(x.line)}` : S.assets.useConfig(x.where);
  };
  const go = () => {
    const x = u();
    if (x.in === "script") props.open(x.file, x.line);
    else if (x.in === "cast") props.openCast(x.who);
    else if (x.in === "text" && x.scenario) props.open(x.where, x.line);
  };
  const canOpen = () => {
    const x = u();
    return x.in === "script" || x.in === "cast" || (x.in === "text" && !!x.scenario);
  };
  return (
    <div class="assets-draft-use">
      <span class="mono" title={text()}>{middleTruncated(text())}</span>
      <Show when={props.more > 0}>
        <span class="agents-note">{a.useMore(props.more)}</span>
      </Show>
      <span class="spacer" />
      <Show when={canOpen()}>
        <button type="button" class="ghost" onClick={go}>
          {a.open}
        </button>
      </Show>
    </div>
  );
}

/** 右ペインの提案素材1件分の詳細・比較パネル。 */
export function DraftDetail(props: {
  review: AssetReview;
  item: AssetChange;
  /** 現行プロジェクトにある同名素材の URL（同名ファイルとの競合比較時に表示）。 */
  currentUrl: string;
  open(file: string, line: number): void;
  openCast(who: string): void;
}) {
  const a = S.agents.assetChanges;
  const i = () => props.item;
  const r = () => props.review;
  const s = () => r().state;
  const conflict = () => isConflict(i());
  const can = () => canAdopt(i());
  const choice = () => s().choice(i().path);
  const dest = () => choice().dest ?? folderOf(i().path);
  const draftUrl = () => r().url(i().path, i().stamp);
  const [comparing, setComparing] = createSignal(false);
  /** 提案側シナリオでの参照箇所サマリー文。 */
  const draftNote = () => {
    const d = i().draft;
    if (i().adopted || d === undefined) return "";
    if (d === null) return a.usedDraftNone(r().letter);
    const x = d.first;
    return x.in === "script" ? a.usedDraft(r().letter, x.file, x.line, d.more) : "";
  };
  /** 作業コピーでテストプレイ可能な最初の参照箇所（シナリオ参照がある場合のみ）。 */
  const playAt = () => {
    const x = i().draft?.first;
    return x?.in === "script" && r().play ? { file: x.file, line: x.line } : null;
  };
  return (
    <div class="assets-draft" data-asset={i().path}>
      {/* 同名の既存素材がある場合は現行と提案を並べて比較表示し、新規追加なら提案素材のみ表示する */}
      <Show when={conflict()} fallback={<Preview url={i().adopted ? props.currentUrl : draftUrl()} media={i().media} name={i().name} />}>
        <div class={["assets-draft-ba", { "is-large": comparing() }]}>
          <div class="assets-draft-side">
            <span class="agents-note">{a.current}</span>
            <Preview url={props.currentUrl} media={i().media} name={i().name} />
            <Show when={i().existing}>{(e) => <span class="agents-note tn">{sizeText(e().size)}</span>}</Show>
          </div>
          <Icon name="forward" />
          <div class="assets-draft-side">
            <span class="agents-note">{r().letter}</span>
            <Preview url={draftUrl()} media={i().media} name={i().name} />
            <span class="agents-note tn">{sizeText(i().size)}</span>
          </div>
        </div>
        <Show when={i().media === "image"}>
          <button type="button" class="assets-draft-compare" aria-pressed={comparing() ? "true" : "false"} onClick={() => setComparing((v) => !v)}>
            {comparing() ? a.compareClose : a.compare}
          </button>
        </Show>
      </Show>
      <Show when={i().existing === null}>
        <span class="agents-note tn">{sizeText(i().size)}</span>
      </Show>
      <Show when={i().authorChanged && !i().adopted}>
        <span class="agents-pill warn" title={a.authorChangedTitle}>
          {a.authorChanged}
        </span>
      </Show>
      <Show when={i().refused}>{(why) => <span class="assets-draft-note is-error">{a.refused[why()] ?? why()}</span>}</Show>
      <Show when={can()}>
        <Show when={conflict()}>
          <div class="assets-draft-choice" role="radiogroup" aria-label={a.sameName}>
            <b>{a.sameName}</b>
            <label>
              <input type="radio" name={`assets-draft-${i().path}`} data-conflict="rename" checked={assetConflict(i(), choice()) === "rename"} disabled={s().busy()} onChange={() => s().choose(i().path, { conflict: "rename" })} />
              <span>{a.rename}</span>
              <span class="mono agents-note">{i().alt}</span>
            </label>
            <label>
              <input type="radio" name={`assets-draft-${i().path}`} data-conflict="overwrite" checked={assetConflict(i(), choice()) !== "rename"} disabled={s().busy()} onChange={() => s().choose(i().path, { conflict: "overwrite" })} />
              <span>{a.overwrite}</span>
            </label>
          </div>
        </Show>
        <label class="assets-draft-field">
          <span class="agents-note">{a.place}</span>
          <select aria-label={a.place} data-place disabled={s().busy()} onChange={(e) => s().choose(i().path, { dest: e.currentTarget.value })}>
            <For each={i().folders}>
              {(f) => (
                <option value={f} selected={f === dest()}>
                  {a.folder(f)}
                </option>
              )}
            </For>
          </select>
        </label>
      </Show>
      <Show when={i().adopted}>
        {(done) => (
          <div class="assets-draft-done">
            <span class="assets-draft-note">{done().overwrote ? (done().overwrote?.trash ? a.overwroteKept : a.overwroteGone) : a.adoptedAs(done().to)}</span>
            <Show when={done().overwrote?.trash}>
              <button type="button" class="ghost" data-act="restore" disabled={s().busy()} onClick={() => void s().restore(r().id, i().path)}>
                {a.restore}
              </button>
            </Show>
          </div>
        )}
      </Show>
      <div class="assets-draft-uses">
        <b>{a.used}</b>
        {/* 既存素材の差し替え時は現行プロジェクトでの参照箇所を、新規追加素材では提案シナリオ内での参照箇所を表示する */}
        <Show when={i().uses}>{(u) => <UseRow use={u().first} more={u().more} open={props.open} openCast={props.openCast} />}</Show>
        <Show when={!i().adopted && i().existing !== null && i().draft}>
          {(d) => (
            <Show when={!i().uses}>
              <UseRow use={d().first} more={d().more} open={props.open} openCast={props.openCast} />
            </Show>
          )}
        </Show>
        <span class="agents-note">{[(i().adopted || i().existing !== null) && !i().uses ? a.usedNone : "", draftNote()].filter((x) => x !== "").join(S.sentenceSep)}</span>
      </div>
      <div class="assets-draft-acts">
        <Show when={can()}>
          <button type="button" class="primary" data-act="adopt-one" disabled={s().busy()} onClick={() => void s().adopt(r().id, i().path)}>
            {applyLabel(i(), s(), a.adoptOne)}
          </button>
        </Show>
        <Show when={playAt()}>
          {(at) => (
            <button type="button" data-act="play-draft" onClick={() => r().play?.(at().file, at().line)}>
              {a.play}
            </button>
          )}
        </Show>
        <span class="spacer" />
        <button type="button" class="ghost" data-act="open-ask" onClick={() => r().openAsk()}>
          {a.openAsk}
        </button>
      </div>
    </div>
  );
}
