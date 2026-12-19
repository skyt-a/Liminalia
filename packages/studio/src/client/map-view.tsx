import { createEffect, createMemo, createSignal, Errored, flush, For, getOwner, Loading, onCleanup, Show, untrack, type Accessor, type Owner } from "solid-js";
import { middleTruncated } from "./dom.ts";
import { rowsRoot } from "./ui/lazy-rows.ts";
import type { JSX } from "@solidjs/web";
import type { MapEdge, MapNode, RouteStep, StoryMap } from "../protocol.ts";
import { Endings } from "./endings-panel.tsx";
import { createPlainState } from "./ui/plain-state.ts";
import { listEndings, type EndingItem } from "./model/endings.ts";
import { isMenuKey, moreButton, openMenu, openMenuOf, type MenuItem } from "./menu.tsx";
import { filtering, folderNames, matchesFilter, NO_FILTER, type MapFilter, type SceneCast } from "./model/map-filter.ts";
import { dotColor, markFilterChoices, markSummary, type SceneMarks } from "./model/scene-marks.ts";
import { clipCoords, coordsBox, coordsToPath, FILE_HEADER, layoutMap, nodeAt, NODE_H, NODE_W, savedToScreen, screenToSaved, type MapLayout, type PlacedEdge, type PlacedNode } from "./model/map-layout.ts";
import { placeDrafts, type DraftPlacement, type MapDraft } from "./model/map-drafts.ts";
import { Icon } from "./ui/icon.tsx";
import { S } from "./strings.ts";
import { errorText } from "./errors.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/**
 * ユーザーが手動移動したシーンノードの保存座標マップ（倍率 100% 基準の px、縦積み基準レイアウトの座標系で保持）。
 */
type Positions = Record<string, { x: number; y: number }>;

/** フローチャート画面が Studio 本体から受け取る依存データ・操作インターフェース。 */
export interface MapSource {
  /** ストーリーマップを最新状態で再取得する（画面オープン時。初回取得失敗時は例外を投げ、取得済みなら前回データをフォールバック）。 */
  load(): Promise<StoryMap>;
  /** 現在保持しているストーリーマップを返す（再取得は行わず、外部でのシナリオ・マーカー更新後の再描画に使用）。 */
  current(): Promise<StoryMap>;
  /** エンディング一覧パネルに表示する終端シーン配列（マップと全ルートテスト結果から導出されるリアクティブ Accessor）。 */
  endings: Accessor<readonly EndingItem[]>;
  /** エディタの現在のカーソル位置（ファイル未オープン時は `null`）。 */
  cursor(): { file: string; line: number } | null;
  /** 現在のカーソル行へ至るまでに選択してきた選択肢ルート履歴。 */
  route(): RouteStep[];
  /** 全ルートテスト（カバレッジ検証）で検出されたファイル別未到達行マップ（未実行時は `null`）。 */
  unreached(): ReadonlyMap<string, ReadonlySet<number>> | null;
  /** シーンノード ID ごとの未解決レビューコメント件数マップ（リアクティブ Accessor）。 */
  comments(): ReadonlyMap<string, number>;
  /** AI 連携インターフェースを返す（AI 無効時は `null` となり、AI 導線・提案バッジ・右 AI パネルをすべて非表示にする）。 */
  ai(): MapAi | null;
  /** 手動配置されたノード座標マップ（`.liminalia/studio.json` の `mapPositions`）を読み込む。 */
  positions(): Promise<Positions>;
  /** 手動配置されたノード座標を更新して保存する（他の `studio.json` プロパティは保持）。 */
  savePositions(change: (positions: Positions) => void): Promise<void>;
  /** オープン時にエンディング一覧パネルも同時に開くか（チェック画面からの遷移時に1回だけ `true` を返して消費される）。 */
  wantsEndings(): boolean;
  /** 指定シーンの先頭行からテストプレイを開始する。 */
  play(file: string, line: number): void;
  /** 指定シーンへの流入元（このシーンへ来る行）一覧メニューを座標 `(x, y)` に開く（ファイル先頭の無名シーンは `label = null`）。 */
  incoming(file: string, label: string | null, x: number, y: number): void;
  /** シーン操作メニュー項目（名前変更・複製・別ファイルへ移動・削除。シーン一覧と共通）を返す。 */
  sceneItems(file: string, label: string, x: number, y: number): MenuItem[];
  /** `from` シーンから `to` シーンへの遷移エッジを追加する（`@jump` または選択肢をシナリオに書き込む）。 */
  link(from: MapNode, to: MapNode): Promise<void>;
  /** 遷移エッジを削除する（該当ジャンプ・選択肢行を削除し、自然フォールスルー線の場合は `@stop` を挿入）。 */
  unlink(edge: MapEdge, from: MapNode): Promise<void>;
  /** `file` 末尾に新規シーンを追加する（座標 `(x, y)` で名前を入力させ、ノード初期位置を `at` に記録する）。 */
  addScene(file: string, x: number, y: number, at: { x: number; y: number }): Promise<void>;
  /** 編集ロックされた読み取り専用ファイルか判定する。 */
  locked(file: string): boolean;
  /** シーンごとの登場話者マップを取得する（キャラクター絞り込み用、取得失敗時は空）。 */
  cast(): Promise<SceneCast>;
  /** シーンごとのタグ・色・進行ステータス設定（カードのカラードットやバッジ表示・絞り込み用）。 */
  marks(): SceneMarks;
  /** 指定シーンのタグ・ステータス編集ダイアログを開く。 */
  editMarks(file: string, label: string | null): void;
  /** AI テストプレイによるシーン別の感情反応サマリー（感情ヒートマップ表示用）。 */
  playtestReactions?(): ReadonlyMap<string, ScenePlaytestReaction>;
  /** シーンカード展開時にそのシーンの詳細プレビュー（背景・立ち絵・本文抜粋・AI 反応）を読み込む。 */
  readScene?(node: MapNode, nextLine: number | null): Promise<ScenePreview>;
}

/** フローチャートのシーンカードを展開した際に表示する詳細プレビュー内容。 */
export interface ScenePreview {
  bgs: string[];
  bgms: string[];
  speakers: string[];
  lines: { line: number; kind: "dialogue" | "narration" | "choice" | "command"; speaker?: string; text: string }[];
  reactions: { id: string; kind: string; tone: "pos" | "neu" | "warn"; page: number; line: number; text: string }[];
}

/** シーンカード上に重ねて表示する AI テストプレイ感情反応の集計値。 */
export interface ScenePlaytestReaction {
  positive: number;
  warning: number;
  detail: string;
}

/** フローチャート画面向け AI 連携インターフェース。 */
export interface MapAi {
  /** 選択中シーンを対象にセットして AI 相談入力欄へフォーカスする（送信はユーザーが行う）。 */
  consult(): void;
  /** フローチャート上のシーン選択変更を AI 側へ通知する（入力欄ターゲットおよび右 AI パネルの「このシーンの依頼」連動用）。 */
  select(scene: { file: string; label: string | null } | null): void;
  /** シーンノード ID ごとの AI 提案ステータス（実行中タスク・確認待ち変更件数）を返すリアクティブ Accessor。 */
  marks(): ReadonlyMap<string, SceneAiMark>;
  /** 現在開いている依頼が分割計画である場合のシーン別担当情報（非計画時は `null` を返すリアクティブ Accessor）。 */
  plan(): MapPlan | null;
  /**
   * 確認待ち AI 提案によるフローチャート構造差分の一覧（作業コピーのマップ比較結果、リアクティブ Accessor）。
   * 追加シーンは「案 A が追加」カード、追加エッジは破線矢印、削除シーン・削除エッジは既存カード・矢印上の削除バッジとして描画する。
   */
  drafts(): readonly MapDraft[];
  /** 提案追加カードのメニューから該当タスクの依頼会話を AI パネルで開く。 */
  openDraft(task: string): void;
  /** 提案追加カードのメニューから対象シナリオファイルを開き、インライン差分を表示する。 */
  showDraft(task: string, file: string): void;
  /** 画面右側の AI サイドパネルの開閉状態（上部バーのボタンと連動）と描画要素。 */
  sideOpen: Accessor<boolean>;
  side(): JSX.Element;
}

/** 分割計画実行中のフローチャート担当割り当て情報。 */
export interface MapPlan {
  /** 凡例リスト（サブタスク番号と識別色相、未開始タスクは `hue: null`）。 */
  legend: readonly { no: number; hue: number | null }[];
  /** シーンノード ID ごとの担当サブタスク情報。 */
  scenes: ReadonlyMap<string, MapPlanScene>;
}

/** 単一シーンに対する分割計画サブタスクの表示情報。 */
export interface MapPlanScene {
  /** ステータステキスト（例: 「タスク 2 作業中」）。 */
  text: string;
  /** 担当エージェントの識別色相（未開始時は `null`）と現在実行中かのフラグ（色枠と進行インジケータ表示用）。 */
  hue: number | null;
  running: boolean;
  /** バッジの強調スタイル（確認待ちは `"ac"`、それ以外は `"plain"`）。 */
  look: "ac" | "plain";
  /** 完了タスクの変更行数サマリー（「+6 −5」など）または先行タスク待機メッセージ。 */
  note?: string;
}

/** 単一シーンカードに表示する AI 提案マーカー情報。 */
export interface SceneAiMark {
  /** 現在作業中の提案ラベルと識別色相（「案 A 作業中」など）。 */
  working?: { text: string; hue: number };
  /** 確認待ち提案によるこのシーン内の変更行数。 */
  changes?: number;
}

const NO_MARKS: ReadonlyMap<string, SceneAiMark> = new Map();

const ZOOMS = [0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.6, 2];
/** 「全体を表示」時の最小ズーム倍率下限（これでも収まらない巨大マップはミニマップ側で位置を把握させる）。 */
const MIN_ZOOM = 0.01;
/** 空間インデックスグリッドのセル辺長（px）。`syncView` の計算量を表示領域サイズ比例に抑える。 */
const GRID_CELL = 512;
/** このセル数を超えてまたがる長距離エッジはグリッド登録せず長距離専用配列で交差判定する閾値。 */
const MAX_EDGE_CELLS = 16;
const cellKey = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768);
/** ファイル見出しラベルが隣接段のカードと重ならずに表示できる最小ズーム倍率。 */
const FILE_NAME_ZOOM = 0.085;
/** カード内のサムネイル画像を省略して骨格・バッジのみ描画する遠景ズーム閾値。 */
const FAR_ZOOM = 0.2;
/** 右下ミニマップの最大・最小ピクセル寸法（アスペクト比はキャンバス表示領域に合わせる）。 */
const MINI_MAX = 200;
const MINI_MIN = 48;
/** ポインタ移動をドラッグ操作とみなす開始閾値（px）。 */
const DRAG_THRESHOLD = 4;
/** ビューポート外周に先行描画しておくオーバースキャン比率（表示幅・高さに対する割合）。 */
const OVERSCAN = 0.5;
/** 選択肢ラベルやファイル見出しがノード矩形外へ張り出す最大見込み幅（px）。 */
const LABEL_REACH = 240;
/** ビューポート内区間のみにポリラインをクリップ描画する長距離エッジの閾値（px）。 */
const LONG_EDGE = 2000;

/** キャンバス座標系上の軸並行バウンディングボックス。 */
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const overlaps = (a: Box, b: Box): boolean => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;

/** 描画用に経路計算済みのエッジとバウンディングボックス。 */
interface DrawnEdge {
  p: PlacedEdge;
  d: string;
  coords: readonly number[];
  labelAt: { x: number; y: number };
  box: Box;
}

/** 文字の概算表示幅（全角 `1`、半角 `0.62`）に基づいて指定幅に収まるよう文字列を省略する。 */
function fit(text: string, width: number): string {
  let w = 0;
  let out = "";
  for (const ch of text) {
    w += /[\u0000-\u00ff]/.test(ch) ? 0.62 : 1;
    if (w > width) return `${out}…`;
    out += ch;
  }
  return out;
}

/** 手動移動されたノード間を結ぶ折れ線矢印の SVG パスと座標列・外接矩形を計算する（下方向は上下中央接続、上・横方向は右側迂回）。 */
function freePath(a: { x: number; y: number }, b: { x: number; y: number }): { d: string; coords: readonly number[]; labelAt: { x: number; y: number }; box: Box } {
  if (b.y >= a.y + NODE_H + 8) {
    const x0 = a.x + NODE_W / 2;
    const y0 = a.y + NODE_H;
    const x1 = b.x + NODE_W / 2;
    const y1 = b.y;
    const my = (y0 + y1) / 2;
    const coords = [x0, y0, x0, my, x1, my, x1, y1];
    return { d: coordsToPath(coords), coords, labelAt: { x: (x0 + x1) / 2, y: my }, box: coordsBox(coords) };
  }
  const x0 = a.x + NODE_W;
  const y0 = a.y + NODE_H / 2;
  const x1 = b.x + NODE_W;
  const y1 = b.y + NODE_H / 2;
  const out = Math.max(x0, x1) + 48;
  const coords = [x0, y0, out, y0, out, y1, x1, y1];
  return { d: coordsToPath(coords), coords, labelAt: { x: out - 12, y: (y0 + y1) / 2 }, box: coordsBox(coords) };
}

/** 2つの `StoryMap` の構造・内容が同一か高速比較する（未変更のままタブ復帰した際の DOM 再構築をスキップするため）。 */
function sameMap(a: StoryMap | null, b: StoryMap): boolean {
  if (a === b) return true;
  if (!a || a.entry !== b.entry || a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
  for (let i = 0; i < a.nodes.length; i++) {
    const x = a.nodes[i]!;
    const y = b.nodes[i]!;
    if (x.id !== y.id || x.line !== y.line || x.end !== y.end || x.anchor !== y.anchor || x.pages !== y.pages || x.text !== y.text || x.ends !== y.ends || x.endCommand !== y.endCommand || x.ending?.kind !== y.ending?.kind || x.ending?.title !== y.ending?.title) return false;
  }
  for (let i = 0; i < a.edges.length; i++) {
    const x = a.edges[i]!;
    const y = b.edges[i]!;
    if (x.from !== y.from || x.to !== y.to || x.kind !== y.kind || x.line !== y.line || x.label !== y.label || x.cond !== y.cond || x.missing !== y.missing) return false;
  }
  return true;
}

function samePositions(a: Positions, b: Positions): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    const av = a[k];
    const bv = b[k];
    if (!bv || !av || av.x !== bv.x || av.y !== bv.y) return false;
  }
  return true;
}

/**
 * AI 提案が追加した遷移エッジの破線 SVG パスを生成する（`a`・`b` はともにカード左上座標）。
 * 右側のカードへは右辺→左辺、下側のカードへは下辺→上辺、上側のカードへは上辺→下辺を結ぶ。
 */
function draftPath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  if (b.x >= a.x + NODE_W) {
    const x0 = a.x + NODE_W;
    const y0 = a.y + NODE_H / 2;
    const y1 = b.y + NODE_H / 2;
    const mx = (x0 + b.x) / 2;
    return Math.abs(y0 - y1) < 1 ? `M${x0},${y0} L${b.x},${y1}` : `M${x0},${y0} C${mx},${y0} ${mx},${y1} ${b.x},${y1}`;
  }
  if (b.y + NODE_H + 8 <= a.y) {
    const x0 = a.x + NODE_W / 2;
    const x1 = b.x + NODE_W / 2;
    const y1 = b.y + NODE_H;
    const my = (a.y + y1) / 2;
    return `M${x0},${a.y} C${x0},${my} ${x1},${my} ${x1},${y1}`;
  }
  return freePath(a, b).d;
}

const NO_DRAFTS: DraftPlacement = { cards: [], lines: [], removed: new Map(), cut: new Map() };

/** 指定 Y 座標の直上に位置する最も近いファイルグループ名を返す。 */
export function fileAt(layout: Pick<MapLayout, "files">, y: number): string | undefined {
  return (layout.files.findLast((f) => f.y <= y) ?? layout.files[0])?.file;
}

/** ツールバーの絞り込みセレクトボックスの1選択肢。 */
interface Choice {
  value: string;
  label: string;
}

/** フローチャート上部ツールバーの描画状態。 */
export interface MapBarState {
  /** 表示中のシーン件数ラベルおよびズーム倍率テキスト（初回描画前は空文字）。 */
  count: string;
  /** 検索クエリに一致したシーン件数（1件以上のとき前後のヒット移動ボタンを表示）。 */
  hitCount: number;
  zoom: string;
  /** ファイル別・キャラクター別の絞り込み選択肢リスト（読み込み完了前は `null` で非表示）。 */
  files: readonly Choice[] | null;
  file: string;
  people: readonly string[] | null;
  who: string;
  whoDisabled: boolean;
  markChoices: readonly Choice[];
  mark: string;
  markHidden: boolean;
  unreached: boolean;
  unreachedDisabled: boolean;
  unreachedTitle: string | undefined;
  endingsOnly: boolean;
  endingsOpen: boolean;
  endingsLabel: string;
  /** AI 提案による変更を含むシーン件数（0件時はフィルタチップ非表示）と、変更シーンのみへの絞り込み状態。 */
  drafts: number;
  draftsOnly: boolean;
  /** 分割計画モードの表示状態（開いている依頼が計画のときのみ凡例と表示切替トグルを持つ）。 */
  plan: { on: boolean; legend: readonly { no: number; hue: number | null }[] } | null;
}

/** フローチャート上部ツールバーからの操作コールバック群。 */
export interface MapBarActions {
  search(value: string): void;
  searchStep(dir: 1 | -1): void;
  searchRef?(el: HTMLInputElement): void;
  file(value: string): void;
  who(value: string): void;
  mark(value: string): void;
  toggle(key: "unreached" | "endings" | "drafts" | "plan"): void;
  endings(): void;
  current(): void;
  fit(): void;
  zoom(dir: 1 | -1): void;
  resetZoom(): void;
}

/** フローチャート上部ツールバー（検索・件数・各種フィルタ・エンディング一覧・現在地ジャンプ・全体表示・ズーム倍率）。 */
export function MapBar(props: { state: MapBarState; act: MapBarActions }) {
  /** 分割計画の担当オーバーレイを表示中か。 */
  const planning = () => props.state.plan?.on === true;
  return (
    <div class="map-bar">
      <div class="map-search-box">
        <input
          type="search"
          class="map-search"
          placeholder={S.map.search}
          aria-label={S.map.search}
          ref={(el) => props.act.searchRef?.(el)}
          onInput={(e) => props.act.search(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              props.act.searchStep(e.shiftKey ? -1 : 1);
            } else if (e.key === "Escape") {
              e.currentTarget.value = "";
              props.act.search("");
              e.currentTarget.blur();
            }
          }}
        />
        <Show when={props.state.hitCount > 1}>
          <span class="map-search-nav">
            <button type="button" class="ghost" title={S.map.searchPrev} aria-label={S.map.searchPrev} onClick={() => props.act.searchStep(-1)}>
              ‹
            </button>
            <button type="button" class="ghost" title={S.map.searchNext} aria-label={S.map.searchNext} onClick={() => props.act.searchStep(1)}>
              ›
            </button>
          </span>
        </Show>
      </div>
      <span class="map-count">{props.state.count}</span>
      <select class="map-filter" aria-label={S.map.filterFile} title={S.map.filterFile} onChange={(e) => props.act.file(e.currentTarget.value)}>
        <Show when={props.state.files}>
          {(files) => (
            <>
              <option value="" selected={props.state.file === ""}>
                {S.map.allFiles}
              </option>
              <For each={files()}>
                {(c) => (
                  <option value={c.value} selected={c.value === props.state.file}>
                    {c.label}
                  </option>
                )}
              </For>
            </>
          )}
        </Show>
      </select>
      {/* 分割計画の担当表示中は検索・件数・ファイル絞込・担当切替・凡例・全体表示のみに絞る（hidden 属性で隠すため選択値は保持される） */}
      <select class="map-filter" aria-label={S.map.filterWho} title={S.map.filterWho} hidden={planning()} disabled={props.state.whoDisabled} onChange={(e) => props.act.who(e.currentTarget.value)}>
        <Show when={props.state.people}>
          {(people) => (
            <>
              <option value="" selected={props.state.who === ""}>
                {S.map.allPeople}
              </option>
              <For each={people()}>
                {(w) => (
                  <option value={w} selected={w === props.state.who}>
                    {w}
                  </option>
                )}
              </For>
            </>
          )}
        </Show>
      </select>
      <select class="map-filter" aria-label={S.sceneMarks.filter} title={S.sceneMarks.filter} hidden={props.state.markHidden || planning()} onChange={(e) => props.act.mark(e.currentTarget.value)}>
        <For each={props.state.markChoices}>
          {(c) => (
            <option value={c.value} selected={c.value === props.state.mark}>
              {c.label}
            </option>
          )}
        </For>
      </select>
      {/* トグル式フィルタボタン群（未到達のみ・エンディングのみ） */}
      <div class="segmented map-toggles" role="group" aria-label={S.map.filters} hidden={planning()}>
        <button type="button" class="seg map-filter-toggle" aria-pressed={props.state.unreached ? "true" : "false"} disabled={props.state.unreachedDisabled} title={props.state.unreachedTitle} onClick={() => props.act.toggle("unreached")}>
          {S.map.filterUnreached}
        </button>
        <button type="button" class="seg map-filter-toggle" aria-pressed={props.state.endingsOnly ? "true" : "false"} onClick={() => props.act.toggle("endings")}>
          {S.map.filterEndings}
        </button>
      </div>
      {/* AI 提案の変更があるシーンのみに絞り込むトグルチップ（AI 有効かつ変更シーンが存在するときのみ表示） */}
      <Show when={(props.state.drafts > 0 || props.state.draftsOnly) && !planning()}>
        <button type="button" class={["agents-chip map-draft-chip", { on: props.state.draftsOnly }]} aria-pressed={props.state.draftsOnly ? "true" : "false"} onClick={() => props.act.toggle("drafts")}>
          {S.map.drafts}
          <span class="map-chip-count">{props.state.drafts}</span>
        </button>
      </Show>
      {/* 分割計画の担当表示トグルとサブタスク色凡例（開いている依頼が分割計画のときのみ表示） */}
      <Show when={props.state.plan}>
        {(plan) => (
          <button type="button" class={["agents-chip map-plan-chip", { on: plan().on }]} aria-pressed={plan().on ? "true" : "false"} onClick={() => props.act.toggle("plan")}>
            {S.agents.plan.showOnMap}
          </button>
        )}
      </Show>
      <button type="button" class="ghost map-endings" hidden={planning()} aria-expanded={props.state.endingsOpen ? "true" : "false"} onClick={() => props.act.endings()}>
        {props.state.endingsLabel}
      </button>
      <span class="spacer" />
      <Show when={props.state.plan?.on ? props.state.plan : null}>
        {(plan) => (
          <span class="map-plan-legend">
            <For each={plan().legend}>
              {(l) => (
                <span style={l.hue === null ? undefined : { "--agent-hue": String(l.hue) }}>
                  <i class={["agents-dot", { "is-idle": l.hue === null }]} aria-hidden="true" />
                  {S.agents.plan.jobNo(l.no)}
                </span>
              )}
            </For>
          </span>
        )}
      </Show>
      <button type="button" class="ghost map-current" hidden={planning()} onClick={() => props.act.current()}>
        {S.map.current}
      </button>
      <button type="button" class="ghost map-fit" title={S.map.fitTitle} onClick={() => props.act.fit()}>
        {S.map.fit}
      </button>
      <span class="map-zoom" hidden={planning()}>
        <button type="button" class="ghost" title={S.map.zoomOut} aria-label={S.map.zoomOut} onClick={() => props.act.zoom(-1)}>
          −
        </button>
        <span
          class="map-zoom-value mono"
          role="button"
          tabindex="0"
          title={S.map.zoomReset}
          onClick={() => props.act.resetZoom()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              props.act.resetZoom();
            }
          }}
        >
          {props.state.zoom}
        </span>
        <button type="button" class="ghost" title={S.map.zoomIn} aria-label={S.map.zoomIn} onClick={() => props.act.zoom(1)}>
          ＋
        </button>
      </span>
    </div>
  );
}

/**
 * フローチャート画面の外枠フレーム（上部ツールバー・キャンバス領域・ミニマップ・エンディング一覧パネル）。
 * キャンバス内部（カード・矢印・選択肢チップ・ファイル見出し）は数十万 px に達しうるため、ビューポート近傍のみを仮想化描画する。
 */
export function MapFrame(props: {
  state: MapBarState;
  act: MapBarActions;
  /** エンディング一覧パネルに表示するアイテム配列（開閉は `state.endingsOpen` で制御）。 */
  endings: readonly EndingItem[];
  pickEnding(id: string): void;
  closeEndings(): void;
  /** キャンバス領域に表示するルート要素（マップ本体、または読み込み中・空・エラー表示）。 */
  content: Element | null;
  scrollRef(el: HTMLElement): void;
  miniRef(el: HTMLCanvasElement): void;
}) {
  return (
    <>
      <MapBar state={props.state} act={props.act} />
      {/* キーボード操作と読み上げ対応: フォーカスは外側のスクロール領域に置き、矢印キー移動時は aria-activedescendant で選択カードを通知する（仮想化により画面外カードは DOM に存在しないため） */}
      <div class="map-scroll" tabindex="0" role="group" aria-label={S.map.cardsLabel} ref={(el) => props.scrollRef(el)}>
        {props.content}
      </div>
      <canvas class="map-mini" aria-label={S.map.minimap} title={S.map.minimap} ref={(el) => props.miniRef(el)} />
      <aside class="map-endings-panel" hidden={!props.state.endingsOpen} aria-label={S.map.endings}>
        <Errored fallback={(err) => <p class="map-endings-empty">{S.map.error(errorText(err()))}</p>}>
          <Loading fallback={<p class="map-endings-empty muted">{S.map.loading}</p>}>
            <Endings items={props.endings} pick={(id) => props.pickEnding(id)} close={() => props.closeEndings()} />
          </Loading>
        </Errored>
      </aside>
    </>
  );
}

/** 動的生成して DOM に配置した要素とそのリアクティブスコープ破棄関数の組。 */
interface Made<E extends Element = Element> {
  el: E;
  dispose(): void;
}

/**
 * Studio 標準の「フローチャート」タブ。シナリオから抽出した分岐構造（`GET /map`）を物語の流れに沿って視覚化する。
 * - 各シーンを背景サムネイル・登場キャラ顔アイコン・ラベル・冒頭本文付きのカードとして配置し、遷移矢印で結ぶ。
 * - 画面を開くとエディタのカーソル行が属するシーンをハイライトして中央へ寄せ、現在までの選択ルートの矢印を強調する。
 * - 全ルートテスト実行済みの場合は未到達シーンを半透明で区別する。
 * - カードクリックで選択（上部アクションバー表示）、ダブルクリックで該当シナリオ行へジャンプ、ドラッグで自由配置（`studio.json` に保存、右クリックで位置リセット）できる。
 * - キャンバスドラッグでパン、⌘/Ctrl+ホイールまたは `+/-` でズームでき、大規模シナリオでも空間グリッド仮想化により表示領域近傍のみを DOM にマウントする。
 */
export function mapView(source: MapSource, open: (file: string, line: number) => void): BuiltinView {
  const screen: Screen = { component: (p) => <MapScreen screen={p} source={source} open={open} />, class: ["map-view"] };
  const view: BuiltinView = {
    id: "map",
    title: S.mapView,
    screen,
  };
  return view;
}

/** フローチャート画面のルートコンポーネント（`section.view-surface.map-view`）。表示のたびに最新マップを同期して描画する。 */
export function MapScreen(props: { screen: ScreenProps; source: MapSource; open(file: string, line: number): void }) {
  const source = props.source;
  const open = (file: string, line: number) => props.open(file, line);
  const el = props.screen.host;
  let map: StoryMap | null = null;
  let layout: MapLayout | null = null;
  /** 保存用の基準座標系での手動配置（`stored`）と、現在のレイアウト座標系へ変換した画面配置（`positions`）。 */
  let stored: Positions = {};
  let positions: Positions = {};
  let zoom = 1;
  /** 現在の絞り込み条件（ノード配置自体は変えず、非該当シーンを減光表示する）。 */
  let filter: MapFilter = { ...NO_FILTER };
  /** AI 提案の変更があるシーンのみに絞り込んでいるか。 */
  let draftsOnly = false;
  /** 現在選択中のシーンノード ID（カードクリックで選択し、カード直上に操作ツールバーを表示する）。 */
  let selected: string | null = null;
  const ai = source.ai();
  /** シーンごとの AI 提案マーカーマップを返す（AI 無効時は空マップ）。 */
  const aiMarks = (): ReadonlyMap<string, SceneAiMark> => ai?.marks() ?? NO_MARKS;
  /** 分割計画の担当情報をカード上に表示するか（上部ツールバーのボタンで一時オフにできる）。 */
  const [planOn, setPlanOn] = createSignal(true);
  const planNow = createMemo(() => (planOn() ? (ai?.plan() ?? null) : null));
  /** フィルタ・件数集計用に同期した AI 提案マーカーのスナップショット。 */
  let draftMarks: ReadonlyMap<string, SceneAiMark> = NO_MARKS;
  /**
   * AI 提案が追加したシーンカード・破線エッジの配置情報と、削除予定のシーン・エッジ集合（`model/map-drafts.ts`）。
   * 追加カードの配置座標は描画のたびに自動算出（非保存）し、既存カード上の「案 A が削除」バッジは `draftGone` Signal 経由で反映する。
   */
  let draftPlaces: DraftPlacement = NO_DRAFTS;
  const [draftGone, setDraftGone] = createSignal<ReadonlyMap<string, string>>(new Map());
  /** 現在 DOM にマウントされている提案追加カードおよび破線エッジ要素群。 */
  const liveDrafts: Made[] = [];
  /** 現在選択中の提案追加カードキーとその上部アクションバー要素。 */
  let draftSelected: string | null = null;
  let draftBar: Made<HTMLElement> | null = null;
  let cast: SceneCast = {};
  let query = "";
  /** 検索クエリに一致したシーン ID リスト（上から左の順）と現在フォーカス中のヒット位置。 */
  let hitList: string[] = [];
  let hitIndex = -1;
  let activeHit: string | null = null;
  let searchEl: HTMLInputElement | null = null;
  /** シーンノード ID ごとの出力エッジ一覧マップ。 */
  let outs = new Map<string, MapEdge[]>();
  /** シナリオファイルごとの所属シーン数マップ。 */
  let fileSceneCount = new Map<string, number>();
  /** 経路と外接矩形を計算済みの全エッジ配列、およびノード ID ごとの接続エッジ索引。 */
  let drawnEdges: DrawnEdge[] = [];
  const incident = new Map<string, DrawnEdge[]>();
  const dirtyEdges = new Set<DrawnEdge>();
  /** ビューポート交差判定を高速化する 512px セル単位の空間グリッド索引。 */
  const nodeGrid = new Map<number, PlacedNode[]>();
  const edgeGrid = new Map<number, DrawnEdge[]>();
  let longEdges: DrawnEdge[] = [];
  const seenEdges = new Set<DrawnEdge>();
  /** 現在ビューポート内にマウント中のカード・エッジ・選択肢チップ・ファイル見出し要素マップ。 */
  const liveCards = new Map<string, Made<HTMLElement>>();
  const livePaths = new Map<DrawnEdge, Made<SVGGElement>>();
  /** クリック・右クリック判定用の SVG パス要素 → 対応 `MapEdge` の逆引きマップ。 */
  const edgeOf = new WeakMap<Element, MapEdge>();
  const liveChips = new Map<DrawnEdge, Made<HTMLElement>>();
  const liveFiles = new Map<string, Made<HTMLElement>>();
  let synced: Box | null = null;
  let visible = false;
  let loadId = 0;
  let viewFrame = 0;
  let world = { width: 0, height: 0 };
  let allBounds: Box | null = null;
  let matchedBounds: Box | null = null;
  let dimming = false;
  let matchesIds = new Set<string>();
  /** 描画更新時に計算した現在地・到達ルート・未到達行のハイライト状態。 */
  let marks: { cur: MapNode | null; route: { nodes: Set<string>; edges: Set<string> }; unreached: ReadonlyMap<string, ReadonlySet<number>> | null; hits: Set<string> } | null = null;
  let hot: string | null = null;
  /** ホバーまたは選択ノードの入出力接続ハイライトが付与されている要素 ID 集合（$O(1)$ で着脱するため保持）。 */
  const relInCards = new Set<string>();
  const relOutCards = new Set<string>();
  const relInEdges = new Set<DrawnEdge>();
  const relOutEdges = new Set<DrawnEdge>();
  /** エンディング一覧パネルから選択されてフォーカス強調中のシーン ID。 */
  let picked: string | null = null;
  /** キーボードナビゲーションで現在フォーカスしているカードのシーン ID。 */
  let focused: string | null = null;
  let appliedFocus: string | null = null;
  /** 直近に自動で画面中央へスクロールさせたエディタカーソル位置のシーン ID。 */
  let lastFocusedCursor: string | null = null;
  const [bar, setBar] = createPlainState<MapBarState>({
    count: "",
    hitCount: 0,
    zoom: "",
    files: null,
    file: "",
    people: null,
    who: "",
    whoDisabled: false,
    markChoices: [],
    mark: "",
    markHidden: false,
    unreached: false,
    unreachedDisabled: false,
    unreachedTitle: undefined,
    endingsOnly: false,
    endingsOpen: false,
    endingsLabel: S.map.endings,
    drafts: 0,
    draftsOnly: false,
    plan: null,
  });
  const act: MapBarActions = {
    search: (value) => {
      query = value.trim();
      hitIndex = -1;
      updateMarks();
      if (hitList.length > 0) jumpToHit(0);
      else setActiveHit(null);
    },
    searchStep: (dir) => {
      if (hitList.length === 0) return;
      const next = hitIndex < 0 ? 0 : (hitIndex + dir + hitList.length) % hitList.length;
      jumpToHit(next);
    },
    searchRef: (el) => {
      searchEl = el;
    },
    file: (value) => {
      filter = { ...filter, file: value };
      setBar((s) => {
        s.file = value;
      });
      filtered();
    },
    who: (value) => {
      filter = { ...filter, who: value };
      setBar((s) => {
        s.who = value;
      });
      filtered();
    },
    mark: (value) => {
      filter = { ...filter, mark: value };
      setBar((s) => {
        s.mark = value;
      });
      filtered();
    },
    toggle: (key) => {
      if (key === "plan") {
        setPlanOn(!planOn());
        return;
      }
      if (key === "drafts") {
        draftsOnly = !draftsOnly;
        setBar((s) => {
          s.draftsOnly = draftsOnly;
        });
        return filtered();
      }
      filter = { ...filter, [key]: !filter[key] };
      setBar((s) => {
        if (key === "unreached") s.unreached = filter.unreached;
        else s.endingsOnly = filter.endings;
      });
      filtered();
    },
    endings: () => toggleEndings(!bar().endingsOpen),
    current: () => focusCurrent(true),
    fit: () => fitAll(),
    zoom: (dir) => stepZoom(dir),
    resetZoom: () => setZoom(1),
  };
  /** 検索ヒット中のアクティブ強調クラスを $O(1)$ で切り替える。 */
  function setActiveHit(id: string | null): void {
    if (activeHit === id) return;
    if (activeHit) liveCards.get(activeHit)?.el.classList.remove("is-hit-active");
    activeHit = id;
    if (activeHit) liveCards.get(activeHit)?.el.classList.add("is-hit-active");
  }
  /** 検索結果の `idx` 番目のヒットシーンへ画面中央を移動し、ヒット位置表示を更新する。 */
  function jumpToHit(idx: number): void {
    const id = hitList[idx];
    if (!id) return;
    hitIndex = idx;
    setActiveHit(id);
    setBar((b) => {
      b.count = S.map.hitIndex(idx + 1, hitList.length);
    });
    center(id, true);
  }
  /** 絞り込み条件変更時にハイライト状態を更新し、該当シーン群が収まる位置へビューを調整する。 */
  function filtered(): void {
    updateMarks();
    if (filtering(filter) || draftsOnly) fitAll();
  }
  let scroll!: HTMLElement;
  let mini!: HTMLCanvasElement;
  const [content, setContentEl] = createSignal<Element | null>(null);
  /** 動的ノード生成用の親 Owner（スクロールや `ResizeObserver` 等の非リアクティブイベント内から子スコープを生成するために保持）。 */
  let owner: Owner | null = null;
  owner = getOwner();
  const frame = (
    <MapFrame
      state={bar()}
      act={act}
      endings={source.endings()}
      pickEnding={(id) => pickEnding(id)}
      closeEndings={() => toggleEndings(false)}
      content={content()}
      scrollRef={(e) => (scroll = e)}
      miniRef={(e) => (mini = e)}
    />
  );
  /** フローチャート画面の Owner 配下に個別の破棄スコープを持つ DOM 要素を生成する。 */
  function made<E extends Element>(make: () => JSX.Element): Made<E> {
    return rowsRoot(owner, (dispose) => ({ el: make() as unknown as E, dispose }));
  }
  /** キャンバスルートコンテンツの現在のリアクティブ破棄関数。 */
  let disposeContent: (() => void) | null = null;
  /** キャンバスのルート表示要素を差し替え、直後のサイズ計測・スクロール設定のため即座に同期描画する。 */
  function setContent(made: Made): void {
    disposeContent?.();
    disposeContent = made.dispose;
    setContentEl(made.el);
    // 直後にキャンバスの実寸計測とスクロール位置設定を行うため同期描画を完了させる
    flush();
  }
  function showMessage(cls: string, text: string): void {
    clearLive();
    sizer = canvas = edgeLayer = labelLayer = cardLayer = fileLayer = null;
    mini.hidden = true;
    setContent(made(() => <p class={cls}>{text}</p>));
  }
  /** 現在ビューポート内にマウントされているすべての仮想化 DOM 要素を破棄・クリアする。 */
  function clearLive(): void {
    for (const live of [liveCards, livePaths, liveChips, liveFiles] as Map<unknown, Made>[]) {
      for (const m of live.values()) {
        m.el.remove();
        m.dispose();
      }
      live.clear();
    }
  }

  function scheduleView(): void {
    if (!visible || viewFrame) return;
    viewFrame = requestAnimationFrame(() => {
      viewFrame = 0;
      updateDirtyEdges();
      syncView();
      hideCoveredChips();
      paintMini();
    });
  }

  scroll.addEventListener("scroll", scheduleView, { passive: true });
  const resize = new ResizeObserver(scheduleView);
  resize.observe(scroll);
  onCleanup(() => {
    visible = false;
    loadId++;
    resize.disconnect();
    cancelAnimationFrame(viewFrame);
    clearLive();
    disposeContent?.();
  });

  // ミニマップ上のクリック・ドラッグで該当座標が画面中央に来るようスクロールする
  let miniDrag = false;
  const miniGo = (e: PointerEvent) => {
    const m = miniScale();
    if (!m) return;
    const r = mini.getBoundingClientRect();
    const x = (e.clientX - r.left - m.ox) / m.k;
    const y = (e.clientY - r.top - m.oy) / m.k;
    scroll.scrollLeft = x * zoom + leftMargin(zoom) - scroll.clientWidth / 2;
    scroll.scrollTop = y * zoom - scroll.clientHeight / 2;
  };
  mini.addEventListener("pointerdown", (e) => {
    miniDrag = true;
    mini.setPointerCapture(e.pointerId);
    miniGo(e);
  });
  mini.addEventListener("pointermove", (e) => miniDrag && miniGo(e));
  mini.addEventListener("pointerup", () => (miniDrag = false));
  mini.addEventListener("pointercancel", () => (miniDrag = false));

  /** 手動移動されたカードや提案追加カードも含めたキャンバス全体の論理サイズを算出する。 */
  function worldSize(): { width: number; height: number } {
    let width = layout?.width ?? 0;
    let height = layout?.height ?? 0;
    // 手動移動カードおよび提案追加カードが右端・下端からはみ出さないようキャンバス領域を広げる
    for (const p of [...Object.values(positions), ...draftPlaces.cards]) {
      width = Math.max(width, p.x + NODE_W + 48);
      height = Math.max(height, p.y + NODE_H + 48);
    }
    return { width, height };
  }

  /** ミニマップの描画縮尺・オフセット・キャンバス寸法を算出する。 */
  function miniScale(): { k: number; ox: number; oy: number; w: number; h: number } | null {
    if (!layout) return null;
    const { width, height } = world;
    const k = Math.min(MINI_MAX / width, MINI_MAX / height);
    const w = Math.max(MINI_MIN, Math.round(width * k));
    const hh = Math.max(MINI_MIN, Math.round(height * k));
    return { k, ox: (w - width * k) / 2, oy: (hh - height * k) / 2, w, h: hh };
  }

  // スクロールごとの getComputedStyle 呼び出しを避け、テーマ変更時のみミニマップ背景キャッシュを再描画する
  const miniBase = document.createElement("canvas");
  let miniKey = "";
  let miniDirty = true;
  let miniThemeKey = "";
  let miniColors: { normal: string; frame: string; selected: string; hit: string; match: string; end: string } | null = null;
  const darkMedia = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  function readMiniColors(): { normal: string; frame: string; selected: string; hit: string; match: string; end: string } {
    const root = el.ownerDocument.documentElement;
    const tk = `${root.dataset.theme ?? ""}|${root.getAttribute("data-theme") ?? ""}|${darkMedia?.matches ? 1 : 0}`;
    if (miniColors && miniThemeKey === tk) return miniColors;
    miniThemeKey = tk;
    const css = getComputedStyle(el);
    const color = (name: string) => css.getPropertyValue(name).trim() || "#888";
    miniColors = {
      normal: color("--ln2"),
      frame: color("--ln"),
      selected: color("--ac-solid"),
      hit: color("--warn-solid"),
      match: color("--ac-line"),
      end: color("--mark-line"),
    };
    return miniColors;
  }
  function paintMini(): void {
    const m = miniScale();
    const all = allBounds;
    const x = scroll.scrollLeft - leftMargin(zoom);
    const view = { x0: x / zoom, y0: scroll.scrollTop / zoom, x1: (x + scroll.clientWidth) / zoom, y1: (scroll.scrollTop + scroll.clientHeight) / zoom };
    mini.hidden = !m || !all || (all.x0 >= view.x0 && all.y0 >= view.y0 && all.x1 <= view.x1 && all.y1 <= view.y1);
    if (!m || mini.hidden || !layout) return;
    const dpr = devicePixelRatio;
    const w = Math.round(m.w * dpr);
    const h = Math.round(m.h * dpr);
    if (mini.width !== w || mini.height !== h || mini.style.width === "") {
      mini.width = w;
      mini.height = h;
      mini.style.width = `${m.w}px`;
      mini.style.height = `${m.h}px`;
    }
    const ctx = mini.getContext("2d");
    const base = miniBase.getContext("2d");
    if (!ctx || !base) return;
    const { normal, frame, selected: selColor, hit, match, end } = readMiniColors();
    const key = [w, h, dpr, normal, frame, selColor, hit, match, end].join("|");
    if (miniDirty || miniKey !== key) {
      miniKey = key;
      miniDirty = false;
      miniBase.width = w;
      miniBase.height = h;
      base.setTransform(dpr, 0, 0, dpr, 0, 0);
      // ファイル単位のグループ外枠を淡色で描き、全体構造のまとまりを視認しやすくする
      base.strokeStyle = frame;
      base.lineWidth = 0.75;
      base.globalAlpha = 0.8;
      for (const f of layout.files) {
        base.strokeRect(m.ox + f.x * m.k + 0.5, m.oy + f.y * m.k + 0.5, Math.max(2, f.width * m.k), Math.max(2, f.height * m.k));
      }
      for (const p of layout.nodes.values()) {
        const at = positions[p.node.id] ?? p;
        const on = !dimming || matchesIds.has(p.node.id);
        const off = marks?.unreached?.get(p.node.file)?.has(p.node.anchor) === true;
        const isEnd = p.node.ends !== undefined && p.node.ends !== "return" && p.node.ends !== "end";
        base.globalAlpha = on ? (off ? 0.45 : 1) : 0.15;
        base.fillStyle =
          p.node.id === marks?.cur?.id || p.node.id === selected
            ? selColor
            : marks?.hits.has(p.node.id) || picked === p.node.id
              ? hit
              : dimming && on
                ? match
                : isEnd
                  ? end
                  : normal;
        base.fillRect(m.ox + at.x * m.k, m.oy + at.y * m.k, Math.max(2, NODE_W * m.k), Math.max(2, NODE_H * m.k));
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(miniBase, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = selColor;
    ctx.globalAlpha = 0.08;
    ctx.fillRect(m.ox + view.x0 * m.k, m.oy + view.y0 * m.k, (view.x1 - view.x0) * m.k, (view.y1 - view.y0) * m.k);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = selColor;
    ctx.lineWidth = 1.25;
    ctx.strokeRect(m.ox + view.x0 * m.k + 0.5, m.oy + view.y0 * m.k + 0.5, (view.x1 - view.x0) * m.k, (view.y1 - view.y0) * m.k);
  }

  /** 現在のマップと登場人物一覧からツールバーの絞り込み選択肢を再構築する（消滅した選択肢が選ばれていた場合は解除）。 */
  function fillFilters(): void {
    if (!map) return;
    const files = [...new Set(map.nodes.map((n) => n.file))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const folders = folderNames(files);
    const choices = [...folders.map((f) => ({ value: f, label: `${f}/` })), ...files.map((f) => ({ value: f, label: `${f}.lim` }))].sort((a, b) => a.value.localeCompare(b.value, "en", { numeric: true }));
    if (filter.file && !choices.some((c) => c.value === filter.file)) filter = { ...filter, file: "" };
    const people = [...new Set(Object.values(cast).flat())];
    if (filter.who && !people.includes(filter.who)) filter = { ...filter, who: "" };
    // シーンタグ・ステータスの絞り込み選択肢（1件以上タグ・ステータスが存在するときのみ表示）
    const marks = source.marks();
    const markChoices = markFilterChoices(marks, { all: S.sceneMarks.all, marked: S.sceneMarks.marked, status: S.sceneMarks.statuses, color: S.sceneMarks.colors, tag: S.sceneMarks.tag });
    if (filter.mark && !markChoices.some((c) => c.value === filter.mark)) filter = { ...filter, mark: "" };
    const none = source.unreached() === null;
    if (none && filter.unreached) filter = { ...filter, unreached: false };
    setBar((s) => {
      s.files = choices;
      s.file = filter.file;
      s.people = people;
      s.who = filter.who;
      s.whoDisabled = people.length === 0;
      s.markChoices = markChoices;
      s.mark = filter.mark;
      s.markHidden = Object.keys(marks).length === 0;
      s.unreachedDisabled = none;
      s.unreachedTitle = none ? S.map.filterUnreachedNone : "";
      s.unreached = filter.unreached;
    });
  }

  // キャンバス背景ドラッグでパン、カードドラッグでノード移動を行う（中ボタンドラッグまたは Space+ドラッグはカード上でもパン優先）
  let pan: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  let move: { id: string; x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;
  let spaceDown = false;
  let spacePanned = false;
  /** カード下部のコネクタハンドルからドラッグ中の新規遷移接続プレビュー線。 */
  let linking: { from: MapNode; x0: number; y0: number; path: Made<SVGPathElement> } | null = null;
  /** ポインタのクライアント座標を倍率 100% 基準のキャンバス論理座標（px）へ変換する。 */
  const canvasAt = (e: { clientX: number; clientY: number }) => {
    const r = canvas!.getBoundingClientRect();
    const s = zoom;
    return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s };
  };
  /** 表示中に AI の結果が到着するとカードの DOM が差し替わる。常に現在の要素を動かす。 */
  function moveCard(id: string, at: { x: number; y: number }): void {
    const card = liveCards.get(id)?.el;
    if (card) {
      card.style.left = `${at.x}px`;
      card.style.top = `${at.y}px`;
    }
    if (id === selected) placeSelbar();
    for (const edge of incident.get(id) ?? []) dirtyEdges.add(edge);
  }

  scroll.addEventListener("pointerdown", (e) => {
    // 中ボタンドラッグまたは Space キー押下中はカード上からでもキャンバス全体をパンする
    if (e.button === 1 || (e.button === 0 && spaceDown)) {
      e.preventDefault();
      if (spaceDown) spacePanned = true;
      pan = { x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, moved: false };
      scroll.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    const handle = (e.target as Element).closest<HTMLElement>(".map-card-link");
    if (handle && layout && edgeLayer) {
      const id = handle.closest<HTMLElement>(".map-card")!.dataset.id!;
      const node = layout.nodes.get(id)?.node;
      const p = place(id);
      if (node && p) {
        e.stopPropagation();
        const path = made<SVGPathElement>(() => <path class="map-link-draft" />);
        edgeLayer.append(path.el);
        linking = { from: node, x0: p.x + NODE_W / 2, y0: p.y + NODE_H, path };
        scroll.classList.add("linking");
        scroll.setPointerCapture(e.pointerId);
        return;
      }
    }
    const card = (e.target as Element).closest<HTMLElement>(".map-card");
    const p = card && layout ? place(card.dataset.id!) : null;
    // 遠景縮小表示中は誤ドラッグによる意図しないカード移動を防ぐためパン動作に切り替える（クリック選択は許可）
    if (card && p && zoom >= FAR_ZOOM) move = { id: card.dataset.id!, x: e.clientX, y: e.clientY, ox: p.x, oy: p.y, moved: false };
    else pan = { x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, moved: false };
    scroll.setPointerCapture(e.pointerId);
  });
  scroll.addEventListener("pointermove", (e) => {
    if (linking) {
      const at = canvasAt(e);
      const my = (linking.y0 + at.y) / 2;
      linking.path.el.setAttribute("d", `M${linking.x0},${linking.y0} C${linking.x0},${my} ${at.x},${my} ${at.x},${at.y}`);
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".map-card");
      for (const c of scroll.querySelectorAll(".map-card.is-drop")) if (c !== over) c.classList.remove("is-drop");
      if (over && over.dataset.id !== linking.from.id) over.classList.add("is-drop");
      return;
    }
    if (move) {
      const s = zoom;
      const dx = (e.clientX - move.x) / s;
      const dy = (e.clientY - move.y) / s;
      if (!move.moved && Math.hypot(e.clientX - move.x, e.clientY - move.y) < DRAG_THRESHOLD) return;
      move.moved = true;
      scroll.classList.add("moving");
      positions[move.id] = { x: Math.max(0, Math.round(move.ox + dx)), y: Math.max(0, Math.round(move.oy + dy)) };
      moveCard(move.id, positions[move.id]!);
      scheduleView();
      return;
    }
    if (!pan) return;
    const dx = e.clientX - pan.x;
    const dy = e.clientY - pan.y;
    if (!pan.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    pan.moved = true;
    scroll.classList.add("dragging");
    scroll.scrollLeft = pan.left - dx;
    scroll.scrollTop = pan.top - dy;
  });
  scroll.addEventListener("pointerup", (e) => {
    if (linking) {
      const l = linking;
      linking = null;
      l.path.el.remove();
      l.path.dispose();
      scroll.classList.remove("linking");
      for (const c of scroll.querySelectorAll(".map-card.is-drop")) c.classList.remove("is-drop");
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".map-card");
      const to = over ? layout?.nodes.get(over.dataset.id!)?.node : undefined;
      if (to && to.id !== l.from.id) void source.link(l.from, to);
      return;
    }
    const m = move;
    const panned = pan;
    move = null;
    pan = null;
    scroll.classList.remove("dragging", "moving");
    if (!m && panned && !panned.moved) {
      // 遠景縮小表示中でも移動なしのクリックであれば直下のカードを選択する
      const farCard = zoom < FAR_ZOOM ? document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".map-card") : null;
      if (farCard?.dataset.id) {
        focused = farCard.dataset.id;
        select(farCard.dataset.id);
      } else if (selected) {
        select(null);
      }
      return;
    }
    if (!m || !map || !layout?.nodes.has(m.id)) return;
    if (m.moved) {
      const at = toStored(m.id, positions[m.id]!);
      stored[m.id] = at;
      // 保存座標の整数丸め後と一致する画面座標へスナップさせる（再オープン時と 1px 未満の誤差も出ないようにする）
      const shown = toScreen(m.id, at);
      positions[m.id] = shown;
      moveCard(m.id, shown);
      updateDirtyEdges();
      liveCards.get(m.id)?.el.classList.add("is-moved");
      // 移動したカード位置に合わせて提案追加カードと破線エッジを再配置し、空間グリッド索引を更新する
      placeDraftCards();
      rebuildSpatialIndex();
      updateBounds();
      updateScale();
      syncDrafts();
      synced = null;
      scheduleView();
      source
        .savePositions((all) => {
          all[m.id] = at;
        })
        .catch(() => undefined);
      return;
    }
    // シングルクリックでカードを選択して上部アクションバーを出し、ダブルクリックで該当シナリオ行をエディタで開く
    focused = m.id;
    select(m.id);
  });
  scroll.addEventListener("dblclick", (e) => {
    // ポインタキャプチャ中はイベント target がキャンバスになるため、elementFromPoint でクリック位置のカードを特定する
    const card = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".map-card");
    const node = card ? layout?.nodes.get(card.dataset.id!)?.node : undefined;
    if (node) open(node.file, node.label ? node.line : node.anchor);
  });
  scroll.addEventListener("pointercancel", () => {
    if (linking) {
      linking.path.el.remove();
      linking.path.dispose();
      linking = null;
      scroll.classList.remove("linking");
    }
    if (move?.moved && layout?.nodes.has(move.id)) {
      const id = move.id;
      if (stored[id]) positions[id] = toScreen(id, stored[id]!);
      else delete positions[id];
      moveCard(id, place(id)!);
      liveCards.get(id)?.el.classList.toggle("is-moved", !!stored[id]);
      synced = null;
      scheduleView();
    }
    move = null;
    pan = null;
    scroll.classList.remove("dragging", "moving");
  });
  scroll.addEventListener("contextmenu", (e) => {
    const card = (e.target as Element).closest<HTMLElement>(".map-card");
    const hit = (e.target as Element).closest(".map-edge-hit, .map-scroll.is-far .map-edge");
    if (!card && hit) {
      e.preventDefault();
      const edge = edgeOf.get(hit);
      const from = edge ? layout?.nodes.get(edge.from)?.node : undefined;
      if (!edge || !from) return;
      const removable = (edge.kind === "jump" || edge.kind === "call" || edge.kind === "choice" || edge.kind === "next") && !source.locked(from.file);
      openMenu(e.clientX, e.clientY, [
        { label: S.map.edgeOpen, run: () => open(from.file, edge.line) },
        { label: S.map.edgeDelete, danger: true, disabled: !removable, run: () => void source.unlink(edge, from) },
      ]);
      return;
    }
    if (!card) {
      if (!layout || (e.target as Element).closest(".map-choice")) return;
      e.preventDefault();
      const at = canvasAt(e);
      const file = fileAt(layout, at.y);
      if (!file) return;
      openMenu(e.clientX, e.clientY, [
        {
          label: S.map.addScene(file),
          disabled: source.locked(file),
          run: () => {
            if (layout) void source.addScene(file, e.clientX, e.clientY, screenToSaved(layout, file, { x: at.x - NODE_W / 2, y: at.y - NODE_H / 2 }));
          },
        },
      ]);
      return;
    }
    e.preventDefault();
    const id = card.dataset.id!;
    const node = layout?.nodes.get(id)?.node;
    openMenu(e.clientX, e.clientY, [
      { label: S.map.openScene, disabled: !node, run: () => node && open(node.file, node.label ? node.line : node.anchor) },
      { label: S.nav.playFrom, disabled: !node, run: () => node && source.play(node.file, node.line) },
      { label: S.nav.incoming, disabled: !node, run: () => node && source.incoming(node.file, node.label, e.clientX, e.clientY) },
      null,
      // シーン操作メニュー項目（ファイル先頭の無名シーンでは「シーンの情報」のみ）
      ...(node ? [...source.sceneItems(node.file, node.label ?? "", e.clientX, e.clientY), null] : []),
      {
        label: S.map.resetPosition,
        disabled: !positions[id],
        run: () => {
          delete positions[id];
          delete stored[id];
          draw();
          source
            .savePositions((all) => {
              delete all[id];
            })
            .catch(() => undefined);
        },
      },
      {
        label: S.map.resetAll,
        disabled: Object.keys(positions).length === 0,
        run: () => {
          const ids = Object.keys(stored);
          positions = {};
          stored = {};
          draw();
          source
            .savePositions((all) => {
              for (const k of ids) delete all[k];
            })
            .catch(() => undefined);
        },
      },
    ]);
  });
  // ⌘/Ctrl+ホイールおよびトラックパッドのピンチ操作で、ポインタ位置を中心に滑らかにズームする
  scroll.addEventListener(
    "wheel",
    (e) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      const clamped = Math.max(-120, Math.min(120, e.deltaY));
      if (clamped === 0) return;
      const factor = Math.exp(-clamped * 0.0045);
      setZoom(zoom * factor, { x: e.clientX, y: e.clientY });
    },
    { passive: false },
  );

  // キーボード操作: 矢印で隣接カード移動、Enter で開く、Space で選択（長押しドラッグはパン）、f 全体表示、0 等倍、+/- 拡縮、g 現在地、/ 検索
  scroll.addEventListener("keydown", (e) => {
    if (e.target !== scroll || !layout || e.metaKey || e.ctrlKey || e.altKey) return;
    const step: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    const dir = step[e.key];
    if (dir) {
      e.preventDefault();
      moveFocus(dir);
      return;
    }
    const node = focused ? layout.nodes.get(focused)?.node : undefined;
    if (e.key === "Enter" && node) {
      e.preventDefault();
      open(node.file, node.label ? node.line : node.anchor);
    } else if (e.key === " ") {
      e.preventDefault();
      if (!spaceDown) {
        spaceDown = true;
        spacePanned = false;
        scroll.classList.add("is-space-pan");
      }
    } else if (e.key === "Escape") {
      if (selected || draftSelected || bar().endingsOpen) {
        e.preventDefault();
        if (selected) select(null);
        else if (draftSelected) selectDraft(null);
        else if (bar().endingsOpen) toggleEndings(false);
      }
    } else if (isMenuKey(e) && node) {
      e.preventDefault();
      const card = liveCards.get(node.id);
      if (card) openMenuOf(card.el);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const ids = [...layout.nodes.keys()];
      const id = e.key === "Home" ? ids[0] : ids.at(-1);
      if (id) focusCard(id);
    } else if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      fitAll();
    } else if (e.key === "0") {
      e.preventDefault();
      setZoom(1);
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      stepZoom(1);
    } else if (e.key === "-") {
      e.preventDefault();
      stepZoom(-1);
    } else if (e.key === "g" || e.key === "G") {
      e.preventDefault();
      focusCurrent(true);
    } else if (e.key === "/") {
      e.preventDefault();
      searchEl?.focus();
      searchEl?.select();
    }
  });
  scroll.addEventListener("keyup", (e) => {
    if (e.key !== " " || !spaceDown) return;
    spaceDown = false;
    scroll.classList.remove("is-space-pan");
    if (!spacePanned && e.target === scroll && layout) {
      const node = focused ? layout.nodes.get(focused)?.node : undefined;
      if (node) select(selected === node.id ? null : node.id);
    }
    spacePanned = false;
  });
  // キーボード操作（:focus-visible）でフォーカスが入った際、未選択なら現在のカーソルシーン（なければ先頭シーン）を初期選択する。
  // マウス押下によるフォーカス時は、ドラッグ開始直後に画面外カードへ自動スクロールしてしまうのを防ぐため自動選択しない
  scroll.addEventListener("focus", () => {
    if (!layout || !scroll.matches(":focus-visible")) return;
    if (!focused || !layout.nodes.has(focused)) focused = currentNode()?.id ?? layout.nodes.keys().next().value ?? null;
    if (focused) focusCard(focused);
  });
  scroll.addEventListener("blur", () => {
    if (spaceDown) {
      spaceDown = false;
      spacePanned = false;
      scroll.classList.remove("is-space-pan");
    }
    applyFocus();
  });

  /** ホバー中または選択中のシーンに接続する入出力エッジと前後カードを $O(1)$ で強調表示する。 */
  function updateRelations(): void {
    for (const id of relInCards) liveCards.get(id)?.el.classList.remove("is-rel-in");
    for (const id of relOutCards) liveCards.get(id)?.el.classList.remove("is-rel-out");
    for (const e of relInEdges) {
      livePaths.get(e)?.el.lastElementChild?.classList.remove("is-in");
      liveChips.get(e)?.el.classList.remove("is-rel-edge");
    }
    for (const e of relOutEdges) {
      livePaths.get(e)?.el.lastElementChild?.classList.remove("is-out");
      liveChips.get(e)?.el.classList.remove("is-rel-edge");
    }
    relInCards.clear();
    relOutCards.clear();
    relInEdges.clear();
    relOutEdges.clear();

    const anchor = hot ?? selected;
    if (anchor) {
      for (const e of incident.get(anchor) ?? []) {
        if (e.p.edge.to === anchor) {
          relInEdges.add(e);
          relInCards.add(e.p.edge.from);
          livePaths.get(e)?.el.lastElementChild?.classList.add("is-in");
          liveChips.get(e)?.el.classList.add("is-rel-edge");
          liveCards.get(e.p.edge.from)?.el.classList.add("is-rel-in");
        }
        if (e.p.edge.from === anchor) {
          relOutEdges.add(e);
          relOutCards.add(e.p.edge.to);
          livePaths.get(e)?.el.lastElementChild?.classList.add("is-out");
          liveChips.get(e)?.el.classList.add("is-rel-edge");
          liveCards.get(e.p.edge.to)?.el.classList.add("is-rel-out");
        }
      }
    }
    canvas?.classList.toggle("has-focus", selected !== null);
  }

  /** 指定シーンを選択状態にしてカード上部アクションバーを表示し、AI 入力欄の選択ターゲットにも同期する（`null` で選択解除）。 */
  function select(id: string | null): void {
    if (id === selected) return;
    // 通常シーンを選択したら提案追加カード側の選択は解除する
    if (id && draftSelected) selectDraft(null);
    const prev = selected;
    selected = id;
    if (prev) liveCards.get(prev)?.el.classList.remove("is-selected");
    if (selected) liveCards.get(selected)?.el.classList.add("is-selected");
    updateRelations();
    placeSelbar();
    hideCoveredChips();
    miniDirty = true;
    scheduleView();
    const node = id ? layout?.nodes.get(id)?.node : undefined;
    ai?.select(node ? { file: node.file, label: node.label } : null);
  }

  /** 選択中シーンカードの左上に重ねて表示するクイックアクションツールバー（ズーム倍率を逆補正して一定サイズで表示）。 */
  let selbar: Made<HTMLElement> | null = null;
  function placeSelbar(): void {
    const p = selected && zoom >= FAR_ZOOM ? place(selected) : null;
    const node = selected ? layout?.nodes.get(selected)?.node : undefined;
    if (!p || !node || !cardLayer) {
      selbar?.el.remove();
      selbar?.dispose();
      selbar = null;
      return;
    }
    if (!selbar) {
      const acts = {
        consult: () => {
          if (selected) ai?.consult();
        },
        open: () => {
          const n = selected ? layout?.nodes.get(selected)?.node : undefined;
          if (n) open(n.file, n.label ? n.line : n.anchor);
        },
        play: () => {
          const n = selected ? layout?.nodes.get(selected)?.node : undefined;
          if (n) source.play(n.file, n.line);
        },
      };
      // ツールバー上のボタン押下がキャンバスのパン・ドラッグ開始に拾われないよう pointerdown の伝播を止める
      selbar = made<HTMLElement>(() => (
        <div class="map-selbar" role="toolbar" aria-label={S.map.selbar} onPointerDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
          {ai ? (
            <button type="button" class="primary map-selbar-ai" onClick={acts.consult}>
              <Icon name="spark" />
              {S.agents.consult}
            </button>
          ) : null}
          <button type="button" class="map-selbar-open" onClick={acts.open}>
            {S.map.openScene}
          </button>
          <button type="button" class="map-selbar-play" onClick={acts.play}>
            {S.nav.playFrom}
          </button>
        </div>
      ));
    }
    selbar.el.style.left = `${p.x}px`;
    selbar.el.style.top = `${p.y}px`;
    if (selbar.el.parentElement !== cardLayer || cardLayer.lastElementChild !== selbar.el) cardLayer.append(selbar.el);
  }

  /**
   * カード上部のフローティング操作バーと重なる位置にあるエッジ上の選択肢チップを一時的に非表示にし、半端に重なって見えるのを防ぐ。
   * 強制リフローを避けるため `getBoundingClientRect` の一括読み取り後に `classList` をまとめて更新する。
   */
  let chipsCovered = false;
  function hideCoveredChips(): void {
    const barEls = [selbar?.el, draftBar?.el].filter((el): el is HTMLElement => el?.isConnected === true);
    if (barEls.length === 0) {
      if (!chipsCovered) return;
      chipsCovered = false;
      for (const { el } of liveChips.values()) el.classList.remove("is-covered");
      return;
    }
    const bars = barEls.map((el) => el.getBoundingClientRect());
    const entries: { el: HTMLElement; rect: DOMRect }[] = [];
    for (const { el } of liveChips.values()) entries.push({ el, rect: el.getBoundingClientRect() });
    chipsCovered = false;
    for (const { el, rect: r } of entries) {
      const under = bars.some((b) => b.left < r.right && r.left < b.right && b.top < r.bottom && r.top < b.bottom);
      el.classList.toggle("is-covered", under);
      if (under) chipsCovered = true;
    }
  }

  /** シーンノード ID（`/` や `#` を含む）を安全な HTML `id` 属性文字列にエンコードする。 */
  function cardDomId(id: string): string {
    return `map-card-${[...id].map((c) => (/[A-Za-z0-9_-]/.test(c) ? c : `.${c.codePointAt(0)!.toString(16)}`)).join("")}`;
  }

  /** キーボードフォーカス枠クラスと `aria-activedescendant` 属性を $O(1)$ で同期更新する。 */
  function applyFocus(): void {
    const nextFocus = document.activeElement === scroll ? focused : null;
    if (appliedFocus && appliedFocus !== nextFocus) liveCards.get(appliedFocus)?.el.classList.remove("is-focus");
    appliedFocus = nextFocus;
    if (nextFocus) liveCards.get(nextFocus)?.el.classList.add("is-focus");
    const card = focused ? liveCards.get(focused) : undefined;
    if (card) scroll.setAttribute("aria-activedescendant", card.el.id);
    else scroll.removeAttribute("aria-activedescendant");
  }

  /** 指定カードをキーボードフォーカス対象にし、画面外にあれば中央へスクロールする。 */
  function focusCard(id: string): void {
    focused = id;
    const p = place(id);
    if (p) {
      const s = zoom;
      const lm = leftMargin(s);
      const box = { x0: p.x * s + lm, y0: p.y * s, x1: (p.x + NODE_W) * s + lm, y1: (p.y + NODE_H) * s };
      const inside = box.x0 >= scroll.scrollLeft && box.y0 >= scroll.scrollTop && box.x1 <= scroll.scrollLeft + scroll.clientWidth && box.y1 <= scroll.scrollTop + scroll.clientHeight;
      if (!inside) center(id, false);
    }
    syncView();
    applyFocus();
  }

  /** 矢印キー方向 `dir` にある最も近いカードへフォーカスを移動する（進行方向距離に直交方向のずれペナルティを加えて評価）。 */
  function moveFocus(dir: [number, number]): void {
    if (!layout) return;
    const from = focused ? place(focused) : null;
    if (!focused || !from) {
      const first = currentNode()?.id ?? layout.nodes.keys().next().value;
      if (first) focusCard(first);
      return;
    }
    let best: string | null = null;
    let score = Infinity;
    for (const id of layout.nodes.keys()) {
      if (id === focused) continue;
      const p = place(id);
      if (!p) continue;
      const dx = p.x - from.x;
      const dy = p.y - from.y;
      const along = dir[0] !== 0 ? dx * dir[0] : dy * dir[1];
      const across = dir[0] !== 0 ? Math.abs(dy) : Math.abs(dx);
      if (along <= 0) continue;
      const v = along + across * 3;
      if (v < score) {
        score = v;
        best = id;
      }
    }
    if (best) focusCard(best);
  }

  /** 指定シーンの現在のキャンバス座標を返す（手動移動済みならその位置、未移動なら自動レイアウト座標）。 */
  function place(id: string): { x: number; y: number } | null {
    const p = layout?.nodes.get(id);
    if (!p) return null;
    return positions[id] ?? p;
  }

  /** ズーム倍率を1段階拡大・縮小する（標準段階は `ZOOMS` 配列、全体表示で最小段階未満に縮小中は `1.4` 倍刻み）。 */
  function stepZoom(dir: 1 | -1, at?: { x: number; y: number }): void {
    const low = ZOOMS[0]!;
    const next = dir > 0 ? (zoom < low - 1e-6 ? Math.min(low, zoom * 1.4) : (ZOOMS.find((z) => z > zoom + 1e-6) ?? zoom)) : zoom <= low + 1e-6 ? Math.max(MIN_ZOOM, zoom / 1.4) : ([...ZOOMS].reverse().find((z) => z < zoom - 1e-6) ?? zoom);
    setZoom(next, at);
  }

  function setZoom(next: number, at?: { x: number; y: number }): void {
    const z = Math.max(MIN_ZOOM, Math.min(ZOOMS.at(-1)!, next));
    if (Math.abs(z - zoom) < 1e-6) return;
    const before = zoom;
    const r = at ? scroll.getBoundingClientRect() : null;
    const ax = at && r ? at.x - r.left : scroll.clientWidth / 2;
    const ay = at && r ? at.y - r.top : scroll.clientHeight / 2;
    const cx = (scroll.scrollLeft + ax - leftMargin(before)) / before;
    const cy = (scroll.scrollTop + ay) / before;
    zoom = z;
    if ((before < FAR_ZOOM) !== (zoom < FAR_ZOOM)) clearLive();
    updateScale();
    if (at || layout) {
      scroll.scrollLeft = cx * zoom - ax + leftMargin(zoom);
      scroll.scrollTop = cy * zoom - ay;
    }
    synced = null;
    scheduleView();
  }

  /** 全シーン（`matching: true` の場合は現在の絞り込み一致シーンのみ）を囲む外接矩形を返す（該当0件なら `null`）。 */
  function nodeBounds(matching: boolean): Box | null {
    if (!layout) return null;
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const p of layout.nodes.values()) {
      if (matching && !matchesIds.has(p.node.id)) continue;
      const at = place(p.node.id)!;
      box.x0 = Math.min(box.x0, at.x);
      box.y0 = Math.min(box.y0, at.y);
      box.x1 = Math.max(box.x1, at.x + NODE_W);
      box.y1 = Math.max(box.y1, at.y + NODE_H);
    }
    return Number.isFinite(box.x0) ? box : null;
  }

  function fitAll(): void {
    if (!layout || !map) return;
    const box = dimming ? matchedBounds : allBounds;
    if (!box) return;
    const pad = 48;
    const top = Math.max(0, box.y0 - (dimming ? 0 : FILE_HEADER));
    const w = box.x1 - box.x0 + pad * 2;
    const h = box.y1 - top + pad * 2;
    setZoom(Math.min(1, scroll.clientWidth / w, scroll.clientHeight / h));
    // 最小ズーム倍率でも画面幅・高さに収まりきらない場合は、物語の開始位置（左上側）を優先して表示する
    scroll.scrollLeft = w * zoom <= scroll.clientWidth ? ((box.x0 + box.x1) / 2) * zoom + leftMargin(zoom) - scroll.clientWidth / 2 : (box.x0 - pad) * zoom;
    scroll.scrollTop = h * zoom <= scroll.clientHeight ? ((top + box.y1) / 2) * zoom - scroll.clientHeight / 2 : (top - pad) * zoom;
    scheduleView();
  }

  /** 保存済みの手動配置座標を現在のマップレイアウト上の画面座標へ再変換し、エッジ経路を再計算する。 */
  function relayout(): void {
    if (!map) return;
    layout = layoutMap(map);
    positions = {};
    for (const [id, at] of Object.entries(stored)) {
      if (!layout.nodes.has(id)) continue;
      positions[id] = toScreen(id, at);
    }
  }

  /** 保存座標をキャンバス画面座標へ変換する（キャンバス上端・左端より外へは出さない）。 */
  function toScreen(id: string, at: { x: number; y: number }): { x: number; y: number } {
    const p = savedToScreen(layout!, layout!.nodes.get(id)!.node.file, at);
    return { x: Math.max(0, p.x), y: Math.max(0, p.y) };
  }

  function leftMargin(scale: number): number {
    return Math.max(0, (scroll.clientWidth - Math.ceil(world.width * scale)) / 2);
  }

  /** キャンバス画面座標を保存用の基準座標へ逆変換する。 */
  function toStored(id: string, at: { x: number; y: number }): { x: number; y: number } {
    return screenToSaved(layout!, layout!.nodes.get(id)!.node.file, at);
  }

  /** 指定シーンカードがビューポート中央に来るようスクロールする（ズームに応じた左マージンを考慮）。 */
  function center(id: string, smooth: boolean): void {
    const p = place(id);
    if (!p) return;
    const s = zoom;
    scroll.scrollTo({ left: (p.x + NODE_W / 2) * s + leftMargin(s) - scroll.clientWidth / 2, top: (p.y + NODE_H / 2) * s - scroll.clientHeight / 2, behavior: smooth ? "smooth" : "auto" });
    syncView();
  }

  /** 指定ファイルのグループ枠全体がビューポートに収まるようズームとスクロールを調整する（ファイル見出しクリック時）。 */
  function fitFile(file: string): void {
    const f = layout?.files.find((x) => x.file === file);
    if (!f) return;
    const pad = 36;
    const top = f.y + FILE_HEADER - 36;
    const w = f.width + pad * 2;
    const h = f.y + f.height - top + pad * 2;
    setZoom(Math.min(1, scroll.clientWidth / w, scroll.clientHeight / h));
    scroll.scrollLeft = (f.x + f.width / 2) * zoom + leftMargin(zoom) - scroll.clientWidth / 2;
    scroll.scrollTop = ((top + f.y + f.height) / 2) * zoom - scroll.clientHeight / 2;
    scheduleView();
  }

  function toggleEndings(on: boolean): void {
    setBar((s) => {
      s.endingsOpen = on;
    });
    if (!on) markPicked(null);
  }

  function markPicked(id: string | null): void {
    const prev = picked;
    picked = id;
    if (prev && prev !== id) liveCards.get(prev)?.el.classList.toggle("is-hit", marks?.hits.has(prev) === true);
    if (id) liveCards.get(id)?.el.classList.add("is-hit");
    miniDirty = true;
    scheduleView();
  }

  /** エンディング一覧パネルで選択されたシーンをハイライトして画面中央へ移動する。 */
  function pickEnding(id: string): void {
    markPicked(id);
    center(id, true);
  }

  function currentNode(): MapNode | null {
    const c = source.cursor();
    return c && map ? nodeAt(map, c.file, c.line) : null;
  }

  function focusCurrent(smooth: boolean): void {
    const n = currentNode();
    if (n) center(n.id, smooth);
  }

  /** カーソル位置までのプレイ経路に含まれる通過シーン集合と通過エッジ集合を求める。 */
  function routeMarks(): { nodes: Set<string>; edges: Set<string> } {
    const nodes = new Set<string>();
    const edges = new Set<string>();
    if (!map) return { nodes, edges };
    const steps = source.route();
    const cur = currentNode();
    const seq: string[] = [map.entry];
    for (const step of steps) {
      const n = nodeAt(map, step.file, step.line);
      if (n) seq.push(n.id);
      // 各分岐点で実際に選択された選択肢に対応するエッジを特定する
      const choices = n ? (outs.get(n.id) ?? []).filter((e) => e.kind === "choice") : [];
      const picked = choices.filter((e) => e.line > step.line)[step.option];
      if (picked) {
        edges.add(`${picked.from}>${picked.to}`);
        seq.push(picked.to);
      }
    }
    if (cur) seq.push(cur.id);
    for (const id of seq) nodes.add(id);
    // 通過シーン間を自然進行やジャンプで結ぶエッジ（next / jump / command）も経路強調に含める
    for (const e of map.edges) if (nodes.has(e.from) && nodes.has(e.to) && (e.kind === "next" || e.kind === "jump" || e.kind === "call")) edges.add(`${e.from}>${e.to}`);
    return { nodes, edges };
  }

  let sizer: HTMLElement | null = null;
  let canvas: HTMLElement | null = null;
  let edgeLayer: SVGSVGElement | null = null;
  let labelLayer: HTMLElement | null = null;
  let cardLayer: HTMLElement | null = null;
  let fileLayer: HTMLElement | null = null;

  let marksSig = "";

  /** 手動移動位置を反映して全エッジの描画パスを計算し、ノードごとの接続エッジ索引を構築する。 */
  function placeEdges(): void {
    incident.clear();
    dirtyEdges.clear();
    drawnEdges = (layout?.edges ?? []).map((p) => {
      const e: DrawnEdge = { p, d: p.d, coords: p.coords ?? [], labelAt: p.labelAt, box: p.box ?? { x0: 0, y0: 0, x1: 0, y1: 0 } };
      updateEdge(e);
      for (const id of [p.edge.from, p.edge.to]) (incident.get(id) ?? incident.set(id, []).get(id)!).push(e);
      return e;
    });
  }

  function updateEdge(e: DrawnEdge): void {
    const { p } = e;
    if (positions[p.edge.from] || positions[p.edge.to]) {
      const shape = freePath(place(p.edge.from)!, place(p.edge.to)!);
      e.d = shape.d;
      e.coords = shape.coords;
      e.labelAt = shape.labelAt;
      e.box = shape.box;
    } else {
      e.d = p.d;
      e.coords = p.coords ?? [];
      e.labelAt = p.labelAt;
      e.box = p.box ?? coordsBox(e.coords);
    }
  }

  /** 全ノードとエッジを 512px セルの空間グリッドへ登録し、`syncView` のビューポート抽出を高速化する。 */
  function rebuildSpatialIndex(): void {
    nodeGrid.clear();
    edgeGrid.clear();
    longEdges = [];
    fileSceneCount = new Map();
    if (!layout) return;
    for (const p of layout.nodes.values()) {
      fileSceneCount.set(p.node.file, (fileSceneCount.get(p.node.file) ?? 0) + 1);
      const at = place(p.node.id)!;
      const cx0 = Math.floor(at.x / GRID_CELL);
      const cx1 = Math.floor((at.x + NODE_W) / GRID_CELL);
      const cy0 = Math.floor(at.y / GRID_CELL);
      const cy1 = Math.floor((at.y + NODE_H) / GRID_CELL);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = cellKey(cx, cy);
          let list = nodeGrid.get(k);
          if (!list) nodeGrid.set(k, (list = []));
          list.push(p);
        }
      }
    }
    for (const e of drawnEdges) {
      const x0 = Math.min(e.box.x0, e.labelAt.x - LABEL_REACH);
      const x1 = Math.max(e.box.x1, e.labelAt.x + LABEL_REACH);
      const y0 = Math.min(e.box.y0, e.labelAt.y - LABEL_REACH);
      const y1 = Math.max(e.box.y1, e.labelAt.y + LABEL_REACH);
      const cx0 = Math.floor(x0 / GRID_CELL);
      const cx1 = Math.floor(x1 / GRID_CELL);
      const cy0 = Math.floor(y0 / GRID_CELL);
      const cy1 = Math.floor(y1 / GRID_CELL);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_EDGE_CELLS) {
        longEdges.push(e);
        continue;
      }
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = cellKey(cx, cy);
          let list = edgeGrid.get(k);
          if (!list) edgeGrid.set(k, (list = []));
          list.push(e);
        }
      }
    }
  }

  function updateDirtyEdges(): void {
    for (const e of dirtyEdges) {
      updateEdge(e);
      const chip = liveChips.get(e)?.el;
      if (chip) {
        chip.style.left = `${e.labelAt.x}px`;
        chip.style.top = `${e.labelAt.y}px`;
      }
      if (synced) syncEdge(e, synced, zoom < FAR_ZOOM);
    }
    dirtyEdges.clear();
  }

  function edgeDimmed(e: MapEdge): boolean {
    return dimming && (!matchesIds.has(e.from) || !matchesIds.has(e.to));
  }

  /** エッジ1本分の SVG グループ要素を生成する（近景ズーム時は右クリックしやすいよう透明の太いヒットパスを下に重ねる）。 */
  function makePath(e: DrawnEdge, d: string, clipped: boolean): Made<SVGGElement> {
    const edge = e.p.edge;
    const { from, to, kind } = edge;
    const far = zoom < FAR_ZOOM;
    // AI 提案で削除される遷移エッジは赤系の破線で描画し、ツールチップにも「案 A が削除」を添える
    const cutBy = draftPlaces.cut.get(`${from}>${to}`);
    const cls = [
      "map-edge",
      `is-${kind}`,
      {
        "is-dim": edgeDimmed(edge),
        "is-back": e.p.back,
        "is-continuation": e.p.continuation === true,
        "is-route": marks?.route.edges.has(`${from}>${to}`) === true,
        "is-in": relInEdges.has(e),
        "is-out": relOutEdges.has(e),
        "is-clipped": clipped,
        "is-draft-cut": cutBy !== undefined,
      },
    ];
    const tip = cutBy ? `${edgeTip(edge)}\n${S.map.draftCut(cutBy)}` : edgeTip(edge);
    return made(() => (
      <g>
        {!far && (
          <path class="map-edge-hit" d={d} ref={(el) => edgeOf.set(el, edge)}>
            <title>{tip}</title>
          </path>
        )}
        <path class={cls} d={d} data-from={from} data-to={to} ref={(el) => { if (far) edgeOf.set(el, edge); }}>
          {far && <title>{tip}</title>}
        </path>
      </g>
    ));
  }

  function makeChip(e: DrawnEdge): Made<HTMLElement> {
    const edge = e.p.edge;
    const isChoice = edge.kind === "choice" && !!edge.label;
    const tip = `${edgeTip(edge)}\n${S.map.choiceJump}`;
    const text = isChoice ? fit(edge.label!, 12) : fit(edge.cond === "else" ? "else" : `if ${edge.cond!}`, 16);
    const style = { left: `${e.labelAt.x}px`, top: `${e.labelAt.y}px` };
    const rel = relInEdges.has(e) || relOutEdges.has(e);
    const onClick = (ev: MouseEvent) => {
      ev.stopPropagation();
      if (ev.shiftKey) {
        const from = layout?.nodes.get(edge.from)?.node;
        if (from) open(from.file, edge.line);
        return;
      }
      center(edge.to, true);
      select(edge.to);
    };
    return made(() => (
      <span
        class={[isChoice ? "map-choice" : "map-cond", { "is-rel-edge": rel }]}
        title={tip}
        style={style}
        onPointerDown={(ev) => ev.stopPropagation()}
        onClick={onClick}
      >
        {text}
      </span>
    ));
  }

  /**
   * シーンノード1枚分のカード要素を生成する（ラベル・冒頭本文・先頭/選択肢数/エンディング/状態・タグ/コメント数/AI 提案バッジを表示）。
   * AI 提案バッジと未解決コメント数はリアクティブに購読し、変化時にカード全体を再構築せずその場で更新する。
   */
  function makeCard(n: MapNode, at: { x: number; y: number }): Made<HTMLElement> {
    const off = marks?.unreached?.get(n.file)?.has(n.anchor) === true;
    const on = dimming && matchesIds.has(n.id);
    // 本文行を持たない制御のみのシーンでは、終端種別または遷移コマンド・選択肢をサブテキストに表示する
    const out = outs.get(n.id) ?? [];
    const command = out.find((e) => e.kind === "command");
    const choices = out.filter((e) => e.kind === "choice").length;
    const endName = n.ending ? S.map.endingName(n.ending.kind, n.ending.title) : null;
    const endNote = n.ends === "exit" ? `${endName ? `${endName}  ` : ""}${S.map.endsBy(n.endCommand ?? "")}` : n.ends ? (S.map.ends[n.ends] ?? "") : "";
    const sub = n.text || (n.ends ? endNote : command ? `@${command.label}` : choices > 0 ? S.map.edgeKinds.choice! : "");
    // プレイが終了する終端シーンか判定する（ファイル末尾・@stop・終了系コマンド。サブルーチン復帰の @return は除く）
    const ending = n.ends !== undefined && n.ends !== "return";
    const first = n.id === map?.entry;
    // 初期クラス配列を構築する（検索ヒット・フォーカス・選択・接続強調などの動的クラスは後から classList で着脱する）
    const cls = [
      "map-card",
      {
        "is-match": dimming && on,
        "is-dim": dimming && !on,
        "is-entry": first,
        "has-choices": choices > 0 && !first && !ending,
        "is-end": ending,
        "is-ending-named": ending && n.ending !== undefined,
        "is-current": n.id === marks?.cur?.id,
        "is-route": marks?.route.nodes.has(n.id) === true,
        "is-unreached": off,
        "is-hit": marks?.hits.has(n.id) === true || picked === n.id,
        "is-hit-active": activeHit === n.id,
        "is-moved": positions[n.id] !== undefined,
        "is-focus": n.id === appliedFocus,
        "is-selected": n.id === selected,
        "is-rel-in": relInCards.has(n.id),
        "is-rel-out": relOutCards.has(n.id),
      },
    ];
    // シーンタグ・色・ステータスを取得する（カラードットはラベル横、ステータスとタグは下部ピル列に表示）
    const mark = source.marks()[n.id];
    const color = dotColor(mark);
    const markNote = markSummary(mark, { status: S.sceneMarks.statuses, color: S.sceneMarks.colors }, S.listSep);
    const status = mark?.status;
    const tags = mark?.tags ?? [];
    // アクセシビリティラベル（シーン名＋冒頭本文または終端名）を組み立てる
    const label = [n.label ? `#${n.label}` : S.map.fileHead(n.file), sub, ending ? (endName ?? S.map.endTag) : ""].filter(Boolean).join(S.listSep);
    const title = [`${n.file}${n.label ? `#${n.label}` : ""}${S.paren(`${n.line}–${n.end}`)}`, n.text, S.map.pages(n.pages), markNote, endNote, off ? S.map.unreachedTip : "", S.map.moveTip].filter(Boolean).join("\n");
    const id = cardDomId(n.id);
    const style = { left: `${at.x}px`, top: `${at.y}px` };
    const name = n.label ? `#${n.label}` : S.map.fileHead(n.file);
    if (zoom < FAR_ZOOM) {
      const end = ending && n.ends !== "end" ? "is-overview-ending" : "";
      return made(() => <div class={[cls, end]} id={id} role="button" aria-label={label} data-id={n.id} data-file={n.file} title={title} style={style} />);
    }
    const locked = source.locked(n.file);
    const draft = () => aiMarks().get(n.id);
    const comments = () => source.comments().get(n.id) ?? 0;
    const heat = () => source.playtestReactions?.().get(n.id);
    /** 分割計画表示中におけるこのシーンの担当サブタスク情報（担当外または非計画時は `undefined`）。 */
    const job = () => planNow()?.scenes.get(n.id);
    /** カード外枠を色付けするエージェント色相（計画表示中は実行中サブタスクの色、通常時は作業中提案の色）。 */
    const workHue = () => (planNow() ? (job()?.running ? job()!.hue : null) : (draft()?.working?.hue ?? null));
    const heatClass = () => {
      const h = heat();
      if (!h) return "";
      if (h.warning > 0 && h.warning >= h.positive) return "is-heat-warn";
      if (h.positive > 0) return "is-heat-pos";
      if (h.warning > 0) return "is-heat-warn";
      return "";
    };
    const [expanded, setExpanded] = createSignal(false);
    const [preview, setPreview] = createSignal<ScenePreview | "loading" | null>(null);
    const toggleExpand = (ev: MouseEvent) => {
      ev.stopPropagation();
      ev.preventDefault();
      const next = !expanded();
      setExpanded(next);
      if (next && preview() === null && source.readScene) {
        setPreview("loading");
        void source
          .readScene(n, n.end + 1)
          .then((data) => setPreview(data))
          .catch(() => {
            // 詳細プレビュー取得に失敗した場合は展開状態を解除する
            setPreview(null);
          });
      }
    };
    return made(() => (
      <div class={[cls, heatClass(), { "is-working": workHue() !== null, "is-expanded": expanded() }]} id={id} role="button" aria-label={label} data-id={n.id} data-file={n.file} title={title} style={{ ...style, ...(workHue() !== null ? { "--agent-hue": String(workHue()) } : {}) }}>
        {moreButton(S.objectMenu.card, "map-card-more")}
        <Show when={!!source.readScene}>
          <button
            type="button"
            class={["ghost icon-btn map-card-expand", { on: expanded() }]}
            title={(S.panelNames.right as string) === "Preview" ? (expanded() ? "Collapse scene" : "Expand scene") : expanded() ? "シーンをたたむ" : "シーンを展開"}
            aria-label={(S.panelNames.right as string) === "Preview" ? (expanded() ? "Collapse scene" : "Expand scene") : expanded() ? "シーンをたたむ" : "シーンを展開"}
            aria-expanded={expanded() ? "true" : "false"}
            onPointerDown={(ev) => ev.stopPropagation()}
            onDblClick={(ev) => ev.stopPropagation()}
            onClick={toggleExpand}
          >
            <Icon name="chevron" />
          </button>
        </Show>
        {locked ? null : <span class="map-card-link" title={S.map.linkTip} aria-hidden="true" />}
        <span class="map-card-name mono">
          {color ? <span class={`scene-dot is-mark-${color}`} /> : null}
          {name}
        </span>
        {/* 分割計画の担当表示中は冒頭本文と通常ピルの代わりに、担当サブタスク名・状態・変更行数または進行インジケータを表示する */}
        <Show when={job()}>
          {(j) => (
            <>
              <span class="map-card-plan">
                {j().running ? (
                  <span class="agents-chip sm agent map-card-job" style={{ "--agent-hue": String(j().hue ?? 0) }}>
                    <i class="agents-dot" aria-hidden="true" />
                    {j().text}
                  </span>
                ) : (
                  <span class={["map-pill map-card-job", { "is-ac": j().look === "ac" }]}>{j().text}</span>
                )}
              </span>
              {j().running ? (
                <span class="map-card-prog" aria-hidden="true">
                  <i />
                </span>
              ) : (
                <span class="map-card-plan-note">{j().note ?? " "}</span>
              )}
            </>
          )}
        </Show>
        <span class={["map-card-text", { "is-note": !n.text }]} hidden={!!job()}>{sub || " "}</span>
        <span class="map-card-pills" hidden={!!job()}>
          {first ? <span class="map-pill map-card-first">{S.map.first}</span> : null}
          {choices > 0 ? <span class="map-pill map-card-choices">{S.map.choices(choices)}</span> : null}
          {ending ? (
            <span class="map-pill map-card-end" data-kind={n.ending?.kind}>
              {endName ?? S.map.endTag}
            </span>
          ) : null}
          {status ? <span class={`map-pill map-card-mark is-status-${status}`}>{S.sceneMarks.statuses[status] ?? status}</span> : null}
          {tags.map((t) => (
            <span class="map-pill map-card-mark">{S.sceneMarks.tag(t)}</span>
          ))}
          <Show when={draft()?.working}>
            {(w) => (
              <span class="agents-chip sm agent map-card-working" title={w().text}>
                <i class="agents-dot" aria-hidden="true" />
                {w().text}
              </span>
            )}
          </Show>
          <Show when={(draft()?.changes ?? 0) > 0}>
            <span class="map-pill is-ac map-card-draft">{S.map.draftChanges(draft()?.changes ?? 0)}</span>
          </Show>
          {/* AI 提案によって削除予定のシーンには削除バッジを表示する */}
          <Show when={draftGone().get(n.id)}>{(by) => <span class="map-pill is-err map-card-gone">{S.map.draftRemoved(by())}</span>}</Show>
          <Show when={comments() > 0}>
            <span class="map-card-comments">
              <span class="map-comment-count">{comments()}</span>
              {S.map.comments}
            </span>
          </Show>
          <Show when={heat()}>
            {(h) => (
              <>
                <Show when={h().positive > 0}>
                  <span class="map-pill map-card-heat is-pos" title={h().detail}>
                    {(S.panelNames.right as string) === "Preview" ? `Liked ${h().positive}` : `好評 ${h().positive}`}
                  </span>
                </Show>
                <Show when={h().warning > 0}>
                  <span class="map-pill map-card-heat is-warn" title={h().detail}>
                    {(S.panelNames.right as string) === "Preview" ? `Note ${h().warning}` : `注意 ${h().warning}`}
                  </span>
                </Show>
              </>
            )}
          </Show>
        </span>
        <Show when={expanded()}>
          <div
            class="map-card-drawer"
            onPointerDown={(ev) => ev.stopPropagation()}
            onDblClick={(ev) => ev.stopPropagation()}
            onWheel={(ev) => ev.stopPropagation()}
          >
            <Show
              when={preview() !== "loading" && preview() !== null}
              fallback={<p class="map-drawer-note">{(S.panelNames.right as string) === "Preview" ? "Loading..." : "読み込み中…"}</p>}
            >
              {(() => {
                const d = () => preview() as ScenePreview;
                return (
                  <>
                    <Show when={d().bgs.length > 0 || d().bgms.length > 0 || d().speakers.length > 0}>
                      <div class="map-drawer-meta">
                        <For each={d().bgs}>{(bg) => <span class="map-drawer-chip is-bg">{bg}</span>}</For>
                        <For each={d().bgms}>{(bgm) => <span class="map-drawer-chip is-bgm">{bgm}</span>}</For>
                        <For each={d().speakers}>{(sp) => <span class="map-drawer-chip is-sp">{sp}</span>}</For>
                      </div>
                    </Show>
                    <Show when={d().lines.length > 0} fallback={<p class="map-drawer-note">{(S.panelNames.right as string) === "Preview" ? "No dialogue lines" : "本文はありません"}</p>}>
                      <div class="map-drawer-lines">
                        <For each={d().lines}>
                          {(ln) => (
                            <button type="button" class={["map-drawer-line", `is-${ln.kind}`]} onClick={() => open(n.file, ln.line)}>
                              <span class="map-drawer-lno mono">{ln.line}</span>
                              <span class="map-drawer-ltxt">
                                <Show when={ln.speaker}>{(sp) => <b class="map-drawer-who">{sp()}</b>}</Show>
                                {ln.text}
                              </span>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={d().reactions.length > 0}>
                      <div class="map-drawer-rx">
                        <For each={d().reactions}>
                          {(rx) => (
                            <button type="button" class={["map-drawer-rx-item", `is-${rx.tone}`]} onClick={() => open(n.file, rx.line)}>
                              <span class="map-drawer-rx-kind">{rx.kind}</span>
                              <span class="map-drawer-rx-text">{rx.text}</span>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                    <div class="map-drawer-actions">
                      <button type="button" class="ghost" onClick={() => open(n.file, n.label ? n.line : n.anchor)}>
                        {S.map.openScene}
                      </button>
                      <button type="button" class="ghost" onClick={() => source.play(n.file, n.line)}>
                        {S.top.play}
                      </button>
                    </div>
                  </>
                );
              })()}
            </Show>
          </div>
        </Show>
      </div>
    ));
  }

  /** 現在ビューポートに必要な要素群（`wanted`）のみが DOM に存在するよう差分調整し、外れた要素のリアクティブスコープを破棄する。 */
  function reconcile<K>(live: Map<K, Made>, wanted: Map<K, () => Made>, layer: Element): void {
    for (const [key, m] of live) {
      if (wanted.has(key)) continue;
      m.el.remove();
      m.dispose();
      live.delete(key);
    }
    for (const [key, make] of wanted) {
      if (live.has(key)) continue;
      const m = make();
      live.set(key, m);
      layer.append(m.el);
    }
  }

  /** ノード移動で変形したエッジについて、表示範囲が同じでもパス座標と選択肢チップの表示状態を更新する。 */
  function syncEdge(e: DrawnEdge, view: Box, far: boolean): void {
    const long = e.box.x1 - e.box.x0 > LONG_EDGE || e.box.y1 - e.box.y0 > LONG_EDGE;
    const d = overlaps(view, e.box) ? (long && e.coords.length >= 8 ? clipCoords(e.coords, view) : e.d) : null;
    let clipped = false;
    if (d !== null && long && e.coords.length >= 2) {
      const endX = e.coords[e.coords.length - 2]!;
      const endY = e.coords[e.coords.length - 1]!;
      clipped = endX < view.x0 || endX > view.x1 || endY < view.y0 || endY > view.y1;
    }
    const path = livePaths.get(e);
    if (d === null) {
      if (path) {
        path.el.remove();
        path.dispose();
        livePaths.delete(e);
      }
    } else if (!path) {
      const m = makePath(e, d, clipped);
      livePaths.set(e, m);
      edgeLayer!.append(m.el);
    } else {
      const visiblePath = path.el.lastElementChild;
      if (visiblePath?.getAttribute("d") !== d) {
        for (const p of path.el.children) p.setAttribute("d", d);
      }
      visiblePath?.classList.toggle("is-clipped", clipped);
    }

    const chip = liveChips.get(e);
    const { x, y } = e.labelAt;
    const edge = e.p.edge;
    const hasChip = (edge.kind === "choice" && !!edge.label) || (edge.kind !== "choice" && !!edge.cond);
    const wantsChip = !far && !e.p.back && hasChip &&
      overlaps(view, { x0: x - LABEL_REACH, y0: y - LABEL_REACH, x1: x + LABEL_REACH, y1: y + LABEL_REACH });
    if (wantsChip && !chip) {
      const m = makeChip(e);
      liveChips.set(e, m);
      labelLayer!.append(m.el);
    } else if (!wantsChip && chip) {
      chip.el.remove();
      chip.dispose();
      liveChips.delete(e);
    }
  }

  /** 空間グリッドを使って現在のビューポート近傍にあるノード・エッジ・チップ・ファイル見出しのみを DOM に同期する。 */
  function syncView(): void {
    if (!visible || !layout || !edgeLayer || !labelLayer || !cardLayer || !fileLayer || scroll.clientWidth === 0 || scroll.clientHeight === 0) return;
    const s = zoom;
    const far = s < FAR_ZOOM;
    const vw = scroll.clientWidth / s;
    const vh = scroll.clientHeight / s;
    const x = (scroll.scrollLeft - leftMargin(s)) / s;
    const y = scroll.scrollTop / s;
    if (synced && x >= synced.x0 && y >= synced.y0 && x + vw <= synced.x1 && y + vh <= synced.y1) return;
    const view: Box = { x0: x - vw * OVERSCAN, y0: y - vh * OVERSCAN, x1: x + vw * (1 + OVERSCAN), y1: y + vh * (1 + OVERSCAN) };
    synced = view;

    const cx0 = Math.floor(view.x0 / GRID_CELL);
    const cx1 = Math.floor(view.x1 / GRID_CELL);
    const cy0 = Math.floor(view.y0 / GRID_CELL);
    const cy1 = Math.floor(view.y1 / GRID_CELL);

    const cards = new Map<string, () => Made>();
    if (move) {
      const mp = layout.nodes.get(move.id);
      const mat = mp ? place(move.id) : null;
      if (mp && mat) cards.set(move.id, () => makeCard(mp.node, mat));
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const list = nodeGrid.get(cellKey(cx, cy));
        if (!list) continue;
        for (const p of list) {
          if (cards.has(p.node.id)) continue;
          const at = place(p.node.id)!;
          if (!overlaps(view, { x0: at.x, y0: at.y, x1: at.x + NODE_W, y1: at.y + NODE_H })) continue;
          cards.set(p.node.id, () => makeCard(p.node, at));
        }
      }
    }
    reconcile(liveCards as Map<string, Made>, cards, cardLayer);
    applyFocus();

    seenEdges.clear();
    for (const e of longEdges) {
      seenEdges.add(e);
      syncEdge(e, view, far);
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const list = edgeGrid.get(cellKey(cx, cy));
        if (!list) continue;
        for (const e of list) {
          if (seenEdges.has(e)) continue;
          seenEdges.add(e);
          syncEdge(e, view, far);
        }
      }
    }
    for (const [e, m] of livePaths) {
      if (seenEdges.has(e)) continue;
      m.el.remove();
      m.dispose();
      livePaths.delete(e);
    }
    for (const [e, m] of liveChips) {
      if (seenEdges.has(e)) continue;
      m.el.remove();
      m.dispose();
      liveChips.delete(e);
    }

    const names = new Map<string, () => Made>();
    const fileSiblings = layout.files.map((f) => `${f.file}.lim`);
    for (const f of layout.files) {
      if (!overlaps(view, { x0: f.x, y0: f.y, x1: f.x + f.width, y1: f.y + f.height })) continue;
      const name = `${f.file}.lim`;
      const count = fileSceneCount.get(f.file) ?? 0;
      const style = { left: `${f.x}px`, top: `${f.y}px`, width: `${f.width}px`, height: `${f.height}px`, "--map-header": `${FILE_HEADER}px` };
      names.set(f.file, () =>
        made(() => (
          <div class="map-file" style={style}>
            <span
              class="map-file-name mono"
              title={S.map.fileFit(f.file)}
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                fitFile(f.file);
              }}
            >
              {middleTruncated(name, fileSiblings)}
              {count > 0 ? <span class="map-file-count">{count}</span> : null}
            </span>
          </div>
        )),
      );
    }
    reconcile(liveFiles as Map<string, Made>, names, fileLayer);
    placeSelbar();
  }

  function edgeTip(e: MapEdge): string {
    return [e.kind === "choice" ? e.label ?? "" : e.kind === "command" ? `@${e.label}` : S.map.edgeKinds[e.kind], e.cond ? S.map.when(e.cond) : "", S.map.line(e.line)].filter(Boolean).join("  ");
  }

  function updateBounds(): void {
    world = worldSize();
    allBounds = nodeBounds(false);
    matchedBounds = dimming ? nodeBounds(true) : null;
    miniDirty = true;
  }

  function updateMarks(): void {
    if (!map || !layout) return;
    const q = query.toLowerCase();
    const hits = new Set<string>();
    const hitOrder: string[] = [];
    const cur = currentNode();
    const unreached = source.unreached();
    const sceneMarks = source.marks();
    const drafts = draftMarks;
    dimming = filtering(filter) || draftsOnly;
    matchesIds = new Set();
    for (const n of map.nodes) {
      if (q) {
        const tagText = sceneMarks[n.id]?.tags?.join(" ") ?? "";
        const endText = n.ending ? `${n.ending.kind} ${n.ending.title ?? ""}` : "";
        const hay = `${n.file} ${n.label ?? ""} ${n.text} ${endText} ${tagText}`.toLowerCase();
        if (hay.includes(q)) {
          hits.add(n.id);
          hitOrder.push(n.id);
        }
      }
      if (dimming && matchesFilter(n, filter, cast, unreached, sceneMarks) && (!draftsOnly || drafts.has(n.id))) matchesIds.add(n.id);
    }
    // Enter で物語の流れに沿って順送りできるよう、検索ヒットをキャンバス上の Y 座標 → X 座標順にソートする
    hitOrder.sort((a, b) => {
      const pa = place(a);
      const pb = place(b);
      return (pa?.y ?? 0) - (pb?.y ?? 0) || (pa?.x ?? 0) - (pb?.x ?? 0);
    });
    hitList = hitOrder;
    if (hitIndex >= hitList.length) hitIndex = hitList.length > 0 ? 0 : -1;
    if (hitList.length === 0) setActiveHit(null);
    marks = { cur, route: routeMarks(), unreached, hits };
    matchedBounds = dimming ? nodeBounds(true) : null;
    miniDirty = true;
    setBar((b) => {
      b.hitCount = hitList.length;
      b.count = q
        ? hitList.length > 0 && hitIndex >= 0
          ? S.map.hitIndex(hitIndex + 1, hitList.length)
          : S.map.hits(hits.size)
        : dimming
          ? S.map.countOf(matchesIds.size, map!.nodes.length)
          : S.map.count(map!.nodes.length);
    });
    for (const [id, { el }] of liveCards) {
      el.classList.toggle("is-match", dimming && matchesIds.has(id));
      el.classList.toggle("is-dim", dimming && !matchesIds.has(id));
      el.classList.toggle("is-hit", hits.has(id) || picked === id);
      el.classList.toggle("is-hit-active", activeHit === id);
      el.classList.toggle("is-current", cur?.id === id);
      el.classList.toggle("is-route", marks.route.nodes.has(id));
    }
    for (const [e, { el }] of livePaths) {
      el.lastElementChild?.classList.toggle("is-dim", edgeDimmed(e.p.edge));
      el.lastElementChild?.classList.toggle("is-route", marks.route.edges.has(`${e.p.edge.from}>${e.p.edge.to}`));
    }
    scheduleView();
  }

  function updateScale(): void {
    if (!sizer || !canvas || !edgeLayer) return;
    const { width, height } = world;
    scroll.classList.toggle("is-far", zoom < FAR_ZOOM);
    scroll.classList.toggle("has-file-names", zoom >= FILE_NAME_ZOOM);
    sizer.style.width = `${Math.ceil(width * zoom)}px`;
    sizer.style.height = `${Math.ceil(height * zoom)}px`;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.style.transform = `scale(${zoom})`;
    canvas.style.setProperty("--map-scale", String(zoom));
    canvas.style.setProperty("--map-unscale", String(1 / zoom));
    edgeLayer.setAttribute("width", String(width));
    edgeLayer.setAttribute("height", String(height));
    setBar((b) => {
      b.zoom = `${zoom < 0.1 ? Number((zoom * 100).toFixed(1)) : Math.round(zoom * 100)}%`;
    });
  }

  function setHot(id: string | null): void {
    if (id === hot) return;
    hot = id;
    updateRelations();
  }

  function draw(): void {
    if (!map || !layout) return;
    clearLive();
    placeEdges();
    rebuildSpatialIndex();
    hot = null;
    if (!sizer) {
      setContent(
        made(() => (
          <div class="map-sizer" ref={(e) => (sizer = e)}>
            <div class="map-canvas" ref={(e) => (canvas = e)}
              onPointerOver={(e) => setHot((e.target as Element).closest<HTMLElement>(".map-card")?.dataset.id ?? null)}
              onPointerLeave={() => setHot(null)}>
              <div ref={(e) => (fileLayer = e)} />
              <svg class="map-edges" ref={(e) => (edgeLayer = e)}>
                <defs>
                  <marker id="map-arrow" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="color-mix(in srgb, var(--ink2) 52%, var(--ln2))" />
                  </marker>
                  <marker id="map-arrow-choice" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--ac-line)" />
                  </marker>
                  <marker id="map-arrow-route" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--ac-solid)" />
                  </marker>
                  <marker id="map-arrow-in" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--ok)" />
                  </marker>
                  <marker id="map-arrow-out" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--ac-solid)" />
                  </marker>
                  <marker id="map-arrow-hot" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--ink2)" />
                  </marker>
                  <marker id="map-arrow-back" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="color-mix(in srgb, var(--ink3) 72%, var(--ln2))" />
                  </marker>
                  <marker id="map-arrow-draft" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--ok)" />
                  </marker>
                  <marker id="map-arrow-cut" viewBox="0 0 8 7" refX="7" refY="3.5" markerWidth="8" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0,0.8 L7,3.5 L0,6.2 z" fill="var(--mark-line)" />
                  </marker>
                </defs>
              </svg>
              <div class="map-labels" ref={(e) => (labelLayer = e)} />
              <div ref={(e) => (cardLayer = e)} />
            </div>
          </div>
        )),
      );
    }
    updateBounds();
    updateMarks();
    updateRelations();
    updateScale();
    syncDrafts();
    synced = null;
    scheduleView();
  }

  // ---- AI 提案が追加したシーンカードと破線エッジのオーバーレイ描画 ----

  /** 現在のノード配置と提案のマップ差分から、追加シーンカードと破線エッジの表示座標を再計算する（保存はしない）。 */
  function placeDraftCards(): void {
    const list = ai && map && layout ? untrack(() => ai.drafts()) : [];
    const now = layout;
    draftPlaces =
      list.length === 0 || !now
        ? NO_DRAFTS
        : placeDrafts(list, {
            place,
            boxes: () => [...now.nodes.values()].map((p) => ({ ...place(p.node.id)!, file: p.node.file })),
            hasEdge: (from, to) => outs.get(from)?.some((e) => e.to === to) ?? false,
            hasFile: (file) => now.files.some((f) => f.file === file),
          });
    setDraftGone(draftPlaces.removed);
    if (draftSelected && !draftPlaces.cards.some((c) => c.key === draftSelected)) draftSelected = null;
  }

  /** 提案追加カードと破線エッジをキャンバス上に再配置する（件数が限られるためビューポート仮想化の対象外として全件配置）。 */
  function syncDrafts(): void {
    for (const m of liveDrafts.splice(0)) {
      m.el.remove();
      m.dispose();
    }
    if (!cardLayer || !edgeLayer) return;
    for (const l of draftPlaces.lines) {
      const path = made<SVGPathElement>(() => <path class="map-edge map-draft-edge" d={draftPath(l.a, l.b)} data-draft={l.task} data-from={l.from} data-to={l.to} style={{ "--agent-hue": String(l.hue) }} />);
      edgeLayer.append(path.el);
      liveDrafts.push(path);
    }
    const draftSiblings = draftPlaces.cards.map((c) => (c.label ? `#${c.label}` : S.map.fileHead(c.file)));
    for (const c of draftPlaces.cards) {
      const name = c.label ? `#${c.label}` : S.map.fileHead(c.file);
      const added = S.map.draftAdded(c.letter);
      const card = made<HTMLElement>(() => (
        <div
          class={["map-draft-card", { "is-selected": c.key === draftSelected }]}
          role="button"
          tabindex="0"
          aria-label={[name, c.text, added].filter(Boolean).join(S.listSep)}
          title={[`${c.file}${c.label ? `#${c.label}` : ""}`, c.text, added].filter(Boolean).join("\n")}
          data-draft={c.task}
          data-id={c.id}
          style={{ left: `${c.x}px`, top: `${c.y}px`, "--agent-hue": String(c.hue) }}
          // 追加カードはドラッグ移動不可とし、押下イベントがキャンバスのパン操作に伝播しないよう止める
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => selectDraft(c.key === draftSelected ? null : c.key)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            selectDraft(c.key === draftSelected ? null : c.key);
          }}
        >
          <span class="map-card-name mono">{middleTruncated(name, draftSiblings)}</span>
          <span class={["map-card-text", { "is-note": !c.text }]}>{c.text || " "}</span>
          <span class="map-card-pills">
            <span class="map-pill is-ok map-draft-added">{added}</span>
          </span>
        </div>
      ));
      cardLayer.append(card.el);
      liveDrafts.push(card);
    }
    placeDraftBar();
  }

  /** 提案追加カードを選択し、カード直上に「依頼を開く」「シナリオで表示」バーを表示する（通常シーンの選択は解除）。 */
  function selectDraft(key: string | null): void {
    if (key) select(null);
    draftSelected = key;
    for (const m of liveDrafts) if (m.el instanceof HTMLElement) m.el.classList.toggle("is-selected", !!key && draftPlaces.cards.some((c) => c.key === key && c.task === m.el.getAttribute("data-draft") && c.id === m.el.getAttribute("data-id")));
    placeDraftBar();
  }

  /** 選択中の提案追加カードの左上にアクションバーを重ねて配置する。 */
  function placeDraftBar(): void {
    draftBar?.el.remove();
    draftBar?.dispose();
    draftBar = null;
    // 次フレームの描画でアクションバー背面に隠れる選択肢チップの非表示判定を更新する
    scheduleView();
    const c = draftSelected && zoom >= FAR_ZOOM ? draftPlaces.cards.find((x) => x.key === draftSelected) : undefined;
    if (!c || !cardLayer || !ai) return;
    draftBar = made<HTMLElement>(() => (
      <div class="map-selbar map-draft-bar" role="toolbar" aria-label={S.map.draftBar} onPointerDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
        <button type="button" class="primary map-draft-open" onClick={() => ai.openDraft(c.task)}>
          {S.map.draftOpen}
        </button>
        {/* 現行プロジェクトにまだ存在しない新規シナリオファイル上の追加シーンはインライン差分表示できないため、「依頼を開く」のみ表示する */}
        {c.newFile ? null : (
          <button type="button" class="map-draft-show" onClick={() => ai.showDraft(c.task, c.file)}>
            {S.agents.inline.show}
          </button>
        )}
      </div>
    ));
    draftBar.el.style.left = `${c.x}px`;
    draftBar.el.style.top = `${c.y}px`;
    cardLayer.append(draftBar.el);
  }

  /** マップデータを取得して再描画する（`focus: true` のオープン時はエディタのカーソルシーンへ中央スクロールし、編集後の自動更新時は現在位置を維持）。 */
  async function load(focus: boolean): Promise<void> {
    const id = ++loadId;
    if (!map) showMessage("map-empty muted", S.map.loading);
    let next: StoryMap;
    let saved: Positions;
    try {
      // 初回表示時は Studio 本体が先行取得済み（または取得中）のマップデータを再利用する
      const data = focus && map ? source.load() : source.current().catch((error) => {
        if (!focus) throw error;
        return source.load();
      });
      [next, saved] = await Promise.all([data, source.positions().catch(() => ({}))]);
    } catch (e) {
      if (visible && id === loadId) showMessage("map-empty", S.map.error(errorText(e)));
      return;
    }
    if (!visible || id !== loadId) return;
    const nextMarksSig = JSON.stringify(source.marks());
    const unchanged = sizer !== null && layout !== null && next.nodes.length > 0 && sameMap(map, next) && samePositions(stored, saved) && marksSig === nextMarksSig;
    if (unchanged) {
      // マップ構造・手動配置・シーンマーカーが前回と同一なら DOM の全再構築を省略し、ハイライトと現在地のみ更新する
      fillFilters();
      placeDraftCards();
      updateMarks();
      const curId = currentNode()?.id ?? null;
      if (focus && curId && curId !== lastFocusedCursor) {
        lastFocusedCursor = curId;
        focusCurrent(false);
      }
      scheduleView();
      const label = S.map.endingsCount(listEndings(map!, source.unreached()).length);
      setBar((b) => {
        b.endingsLabel = label;
      });
      if (source.wantsEndings()) toggleEndings(true);
      return;
    }
    map = next;
    stored = saved;
    marksSig = nextMarksSig;
    if (map.nodes.length === 0) {
      layout = null;
      showMessage("map-empty muted", S.map.empty);
      return;
    }
    relayout();
    // 削除されて存在しなくなったシーンを選択中だった場合は選択を解除する
    if (selected && !layout?.nodes.has(selected)) select(null);
    outs = new Map();
    for (const e of map.edges) (outs.get(e.from) ?? outs.set(e.from, []).get(e.from)!).push(e);
    fillFilters();
    placeDraftCards();
    const keep = { left: scroll.scrollLeft, top: scroll.scrollTop };
    draw();
    if (focus) {
      lastFocusedCursor = currentNode()?.id ?? null;
      focusCurrent(false);
    } else {
      scroll.scrollLeft = keep.left;
      scroll.scrollTop = keep.top;
    }
    scheduleView();
    const label = S.map.endingsCount(listEndings(map, source.unreached()).length);
    setBar((b) => {
      b.endingsLabel = label;
    });
    if (source.wantsEndings()) toggleEndings(true);

    // ノードとエッジの初回描画を完了させてから、次フレームで登場キャラクター絞り込み一覧を非同期取得する
    requestAnimationFrame(() => {
      if (!visible || id !== loadId) return;
      void source.cast().then((next) => {
        if (!visible || id !== loadId) return;
        cast = next;
        fillFilters();
        updateMarks();
      }).catch(() => {
        // 話者一覧の取得に失敗した場合は前回の絞り込み選択肢をそのまま維持する
      });
    });
  }

  // AI 提案マーカーが変化したら上部バーの「提案の変更」件数とフィルタ状態を更新する（各カードのバッジはカード自身がリアクティブに更新）
  createEffect(
    () => aiMarks(),
    (m) => {
      draftMarks = m;
      const count = [...m.values()].filter((x) => (x.changes ?? 0) > 0 || x.working).length;
      // 変更のあるシーンが 0 件になったら「提案の変更のみ」フィルタも自動解除する
      if (count === 0) draftsOnly = false;
      setBar((b) => {
        b.drafts = count;
        b.draftsOnly = draftsOnly;
      });
      if (map && layout && visible) updateMarks();
    },
  );
  // 確認待ち提案のマップ構造差分が更新されたら、追加カード・破線エッジ・削除エッジ表示を再同期する
  createEffect(
    () => ai?.drafts() ?? [],
    (drafts) => {
      if (!map || !layout || !visible) return;
      // 進捗通知だけで、差分のない地図の全カードと空間索引を作り直さない。
      if (!drafts.length && draftPlaces === NO_DRAFTS) return;
      placeDraftCards();
      const keep = { left: scroll.scrollLeft, top: scroll.scrollTop };
      draw();
      scroll.scrollLeft = keep.left;
      scroll.scrollTop = keep.top;
    },
  );
  // 分割計画の有無および表示トグルの変化を上部ツールバー状態へ同期する
  createEffect(
    () => ({ plan: ai?.plan() ?? null, on: planOn() }),
    (now) => {
      setBar((b) => {
        b.plan = now.plan ? { on: now.on, legend: now.plan.legend } : null;
      });
    },
  );
  /** 画面右側の AI サイドパネルを表示中か（フローチャート画面がアクティブかつ上部バーで AI が開かれている間のみ）。 */
  const [shown, setShown] = createSignal(false);
  const aiSide = createMemo(() => shown() && !!ai?.sideOpen());
  props.screen.handle({
    show: () => {
      visible = true;
      setShown(true);
      void load(true);
    },
    hide: () => {
      visible = false;
      setShown(false);
      cancelAnimationFrame(viewFrame);
      viewFrame = 0;
      synced = null;
    },
    refresh: () => visible ? load(false) : undefined,
  });
  // キャンバス領域と右 AI サイドパネルを横並びに配置する。AI パネルの開閉でキャンバス幅が変化すると、
  // ResizeObserver 経由でビューポート内の仮想化カード群が自動的に再計算される
  return (
    <div class={["map-layout", { "has-ai": aiSide() }]}>
      <div class={["map-main", { "has-endings": bar().endingsOpen }]}>{frame}</div>
      <Show when={aiSide()}>{ai!.side()}</Show>
    </div>
  );
}
