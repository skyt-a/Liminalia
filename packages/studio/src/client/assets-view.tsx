import { AssetCompare } from "./asset-compare.tsx";
import { AssetCompressModal } from "./asset-compress.tsx";
import { AssetReviewBar, DraftDetail, assetStateLabel, draftKindCounts, draftUseCount, type AssetReview } from "./assets-review.tsx";
import { canAdopt } from "./model/agent-assets.ts";
import { canCompressAsset, compressionDelta } from "./model/asset-compress.ts";
import { assetNote, thingRange, type ThingAskItem } from "./model/thing-ask.ts";
import { createEffect, createMemo, createProjection, createSignal, flush, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { cancelThumb, setThumb } from "./thumbs.ts";
import type { AssetFolderListing, AssetIndex, AssetUsage, AssetUse } from "../protocol.ts";
import type { Api } from "./api.ts";
import type { Cast } from "@liminalia/lang";
import { HEAVY_LIMITS, heavyAssets, heavyReason, isImage } from "./model/assets.ts";
import { resolveFolderCovers } from "./model/folder-cover.ts";
// 音声・動画・フォントの拡張子判定は、インポート時の分類および開発サーバーの受付判定と共通の定義を使う
import { acceptFor, mediaOf } from "./model/asset-kind.ts";
import { buildAssetAiReplacePrompt, findCastMatches } from "./model/asset-ai-replace.ts";
import { middleTruncated } from "./dom.ts";
import { S, studioLanguage } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { errorText } from "./errors.ts";
import { BgmLoopPanel, type BgmEditorHost, type BgmTrack } from "./waveform.tsx";
import { askConfirm } from "./confirm-dialog.tsx";
import { canPickAssetFiles, pickAssetFiles } from "./file-pick.ts";
import { CAST_PART, castFolder, castPartText, fetchCastState, postCast, SPRITE_FILE, variantsFromImages, type CastState } from "./asset-import.ts";
import { pickCharacter } from "./variant-pick.tsx";
import { extOf } from "./model/asset-kind.ts";
import { openMenu } from "./menu.tsx";
import { freeName, PLACEHOLDERS, toPng } from "./placeholder-assets.ts";
import { followChanges } from "./view-sources.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";
import type { StudioAssetRef } from "../plugin.ts";
import type { PluginAssetButton } from "./plugin-asset-actions.ts";

/** 素材一覧の絞り込み条件。 */
export type AssetFilter = "unused" | "heavy";
const ASSET_FILTERS: AssetFilter[] = ["unused", "heavy"];

/** 素材画面が Studio 本体から受け取る依存オブジェクト。 */
export interface AssetsSource {
  api: Api;
  paths(): AssetIndex;
  assetUrl(kind: string, path: string): string;
  /** シナリオの指定ファイル・行をエディタで開く。 */
  open(file: string, line: number): void;
  /** キャラクター画面で指定キャストを選択して開く。 */
  openCast(who: string): void;
  notify(text: string, action?: { label: string; run(): void }): void;
  /** ゲーム画面の解像度（「重い素材」判定の基準値）。 */
  screen(): { width: number; height: number };
  /** BGM 波形・ループポイント編集パネルが利用するホスト機能。 */
  bgm: Omit<BgmEditorHost, "files" | "open" | "notify">;
  /** サンプル素材追加と素材依頼表書き出しを表示するか（モバイル版はテンプレート素材を持たないため非表示）。 */
  samples?: boolean;
  /** 書き出したファイルを表示するアクション（デスクトップ版はフォルダを開き、Web 版はダウンロード。未対応なら通知のみ）。 */
  showFile?(path: string, url: string, name: string): { label: string; run(): void } | null;
  /** AI 連携インターフェースを返す（AI 無効時は `null`。画面描画時点では初期化済み）。 */
  ai?(): AssetsAi | null;
  /** 指定素材に対して表示するプロジェクトプラグインのアクション一覧（詳細パネルの操作ボタン列に並べる）。 */
  pluginActions?(asset: StudioAssetRef): PluginAssetButton[];
}

/** 素材画面向け AI 連携インターフェース（`app/views-wiring.ts` が生成）。 */
export interface AssetsAi {
  /** 素材変更をレビュー中の AI 提案（レビュー中でなければ `null` を返すリアクティブ Accessor）。 */
  review(): AssetReview | null;
  /** 右側の AI サイドパネルが開いているか（上部バーの「右ペイン AI」ボタンと連動するリアクティブ Accessor）。 */
  open(): boolean;
  setOpen(on: boolean): void;
  /** 右側の AI サイドパネル要素（会話と入力欄。右ペインの AI と同じ会話を共有）。 */
  column(): JSX.Element;
  /** ヘッダー行に配置する AI ツール群（「AI」タブへ拡大、履歴検索・一覧など）。 */
  tools(): JSX.Element;
  /** 「AI」タブのバッジ文字列（なければ `""`）。 */
  badge(): string;
  /** 現在選択中の素材を AI 入力欄の選択ターゲットへ同期する（未選択時は `null`）。 */
  select(item: ThingAskItem | null): void;
  /** 指定素材を対象にセットして AI 相談入力欄へフォーカスする。 */
  consult(item: ThingAskItem): void;
  /** 差し替え用ファイルとプロンプトを添えて AI 依頼入力欄を開く。 */
  replaceAsset(input: { thing?: ThingAskItem | null; files?: readonly File[]; prompt?: string }): void;
}

/** 素材情報を AI 入力欄のターゲット形式に変換する（タグ表示・サムネイル・プロンプト補足文・参照先シナリオ行）。 */
function assetThing(kind: string, file: AssetFile, uses: readonly AssetUse[], url: string): ThingAskItem {
  const T = S.assets;
  const lines = uses.flatMap((u) => (u.in === "script" ? [{ file: u.file, line: u.line }] : u.in === "text" && u.scenario ? [{ file: u.where, line: u.line }] : []));
  const others = uses.flatMap((u) => (u.in === "cast" ? [T.useCast(u.who)] : u.in === "config" ? [T.useConfig(u.where)] : u.in === "text" && !u.scenario ? [`${u.where} ${S.map.line(u.line)}`] : []));
  const range = thingRange(lines);
  return {
    kind: "asset",
    key: `asset:${kind}/${file.path}`,
    label: base(file.path),
    ...(isImage(file.path) ? { thumb: url, image: `${kind}/${file.path}` } : {}),
    note: assetNote({ path: `${kind}/${file.path}`, kind: T.kinds[kind] ?? kind, info: [file.width && file.height ? T.size(file.width, file.height) : "", T.bytes(file.bytes)].filter(Boolean).join(S.listSep), uses: lines, others }),
    ...(range ? { range } : {}),
    ref: { kind: "asset", path: `${kind}/${file.path}` },
  };
}

/** 素材画面インスタンスと外部からのフィルタ操作インターフェース。 */
export interface AssetsView {
  view: BuiltinView;
  /** 「重い素材」フィルタを有効にする（画面表示後に呼び出す）。現在のカテゴリに該当がなければ、該当素材がある最初のカテゴリへ移動する。 */
  showHeavy(): void;
}

type AssetFile = AssetFolderListing["files"][number];

/** 一覧再読み込み完了時に同時適用する状態パッチ（`undefined` の項目は変更しない）。 */
interface LoadPatch {
  selected?: string | null;
  dir?: string;
  checked?: ReadonlySet<string>;
  undo?: { text: string; id: string } | null;
  adding?: boolean;
}

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parent = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
/** 入力されたファイル・フォルダ名を正規化する（前後の空白および先頭・末尾の `"/"` を除去）。 */
const cleanName = (text: string) => text.trim().replace(/^\/+|\/+$/g, "");

/** フォルダ内容が前回と完全に同一か判定する（別フォルダ更新時に表示中フォルダのオブジェクト参照を維持して再描画を防ぐ）。 */
function sameFolderListing(a: AssetFolderListing, b: AssetFolderListing): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.files.length !== b.files.length || a.dirs.length !== b.dirs.length) return false;
  for (let i = 0; i < a.dirs.length; i++) if (a.dirs[i] !== b.dirs[i]) return false;
  for (let i = 0; i < a.files.length; i++) {
    const x = a.files[i]!;
    const y = b.files[i]!;
    if (x.path !== y.path || x.bytes !== y.bytes || x.mtime !== y.mtime || x.width !== y.width || x.height !== y.height) return false;
  }
  return true;
}

/** 一覧全体で未変更フォルダの参照を引き継ぐ。全フォルダが同一内容なら `null` を返す。 */
function mergeListing(prev: AssetFolderListing[] | null, next: AssetFolderListing[]): AssetFolderListing[] | null {
  if (!prev || prev.length !== next.length) return next;
  let changed = false;
  const merged = next.map((folder, i) => {
    const old = prev[i];
    if (old && sameFolderListing(old, folder)) return old;
    changed = true;
    return folder;
  });
  return changed ? merged : null;
}
const EMPTY_USAGE: AssetUsage = {};
// 多言語差し替え素材（@<言語>/ 配下）は、差し替え元となるベース素材の使用箇所を参照する
const usageKeyOf = (kind: string, path: string): string => `${kind}/${path.startsWith("@") ? path.replace(/^@[^/]+\//, "") : path}`;
const usesOf = (usage: AssetUsage, kind: string, path: string): AssetUse[] => usage[usageKeyOf(kind, path)] ?? [];
/** 指定ファイルが現在の絞り込み条件を満たすか判定する。 */
const passes = (usage: AssetUsage, filters: readonly AssetFilter[], screen: { width: number; height: number }, kind: string, file: AssetFile) =>
  (!filters.includes("unused") || usesOf(usage, kind, file.path).length === 0) && (!filters.includes("heavy") || heavyReason(kind, file, screen) !== null);

/**
 * Studio 標準の「素材」タブ。各素材フォルダ（背景・立ち絵・画像・BGM・効果音・ボイス・動画、およびプロジェクト独自のカテゴリ）を一覧管理する。
 * - 左ペインでカテゴリを選び、中央ペインでサブフォルダを辿る（検索欄に入力中はカテゴリ全体を横断検索）。
 * - 素材を選択すると右ペインに画像・音声・動画プレビューと参照箇所（シナリオ行・キャスト・設定）を表示し、行クリックで該当箇所へジャンプできる。
 * - リネーム（`"/"` を含めれば別フォルダへ移動）時は、参照しているシナリオ行と `cast.json` も一括更新する。
 * - ごみ箱へ移動した素材は `.liminalia/trash` に退避され、その場で Undo できる。
 * - ドラッグ＆ドロップまたは「ファイルを追加」で現在開いているフォルダへ追加できる。
 * - 「未使用のみ」「重い素材のみ」でカテゴリ全体をフラットに絞り込み、複数選択して一括でごみ箱へ移動できる。
 * - BGM 選択時は右ペインに波形とループポイント編集 UI（`waveform.tsx`）を表示する。
 * - AI 依頼で追加・変更された素材がある場合は、提案素材を一覧先頭に並べて比較・反映できる（`assets-review.tsx`）。
 */
export function assetsView(src: AssetsSource): AssetsView {
  let showHeavyHook: (() => void) | null = null;
  const screen: Screen = { component: (p) => <AssetsScreen screen={p} src={src} showHeavy={(run) => (showHeavyHook = run)} />, class: ["assets-view"] };
  const view: BuiltinView = {
    id: "assets",
    title: S.assetsView,
    screen,
  };
  return { view, showHeavy: () => showHeavyHook?.() };
}

/** 素材画面のルートコンポーネント（`section.view-surface.assets-view`）。`showHeavy` で外部公開用の絞り込みトリガーを登録する。 */
export function AssetsScreen(props: { screen: ScreenProps; src: AssetsSource; showHeavy(run: () => void): void }) {
  const src = props.src;
  const [listing, setListing] = createSignal<AssetFolderListing[] | null>(null);
  const [usage, setUsage] = createSignal<AssetUsage>({});
  const [cast, setCast] = createSignal<Cast | null>(null);
  /** 使用箇所の初回取得が完了したか（初回ロード中に全素材が「未使用」と誤表示されるのを防ぐ）。 */
  const [usageReady, setUsageReady] = createSignal(false);
  const [kind, setKind] = createSignal("backgrounds");
  const [dir, setDir] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [undo, setUndo] = createSignal<{ text: string; id: string } | null>(null);
  /** 有効な絞り込み条件リスト（1つ以上ある場合はカテゴリ内サブフォルダを横断してフラットに表示する）。 */
  const [filters, setFilters] = createSignal<readonly AssetFilter[]>([]);
  /** 一括操作用にチェックされたファイルパス集合（現在のカテゴリ内の相対パス）。 */
  const [checked, setChecked] = createSignal<ReadonlySet<string>>(new Set());
  /** 新規フォルダ名入力カードを一覧先頭に表示中か。 */
  const [adding, setAdding] = createSignal(false);
  const [drop, setDrop] = createSignal(false);
  /** 素材変更をレビュー中の AI 提案（AI 無効時または非レビュー時は `null`）。 */
  const ai = src.ai?.() ?? null;
  const review = createMemo(() => ai?.review() ?? null);
  /** 選択中の提案素材パス（素材フォルダからの相対パス。通常一覧の選択状態とは独立して保持）。 */
  const [draftSel, setDraftSel] = createSignal<string | null>(null);
  /** 「提案の変更のみ」フィルタが有効か（提案で追加・変更された素材のみを表示）。 */
  const [draftOnly, setDraftOnly] = createSignal(false);
  let visible = false;
  /** この画面が現在アクティブか（右側の AI サイドパネルはアクティブ中のみマウントする）。 */
  const [shown, setShown] = createSignal(false);
  /** 上書き更新された素材のキャッシュバスター番号マップ（古い画像キャッシュが表示されるのを防ぐ）。 */
  const versions = new Map<string, number>();
  /** 次回一覧読み込み時に、重い素材が存在する最初のカテゴリへ自動移動するかのフラグ。 */
  let toHeavyKind = false;
  let search: HTMLInputElement | null = null;
  let fileInput: HTMLInputElement | null = null;
  let folderInput: HTMLInputElement | null = null;

  const url = (inKind: string, path: string) => {
    const v = versions.get(`${inKind}/${path}`);
    return src.assetUrl(inKind, path) + (v ? `?v=${v}` : "");
  };
  const folder = () => listing()?.find((f) => f.kind === kind()) ?? null;
  const fail = (e: unknown) => src.notify(S.assets.failed(errorText(e)));

  /**
   * BGM 波形パネルで開いているトラック情報（選択中の素材が BGM 音声でない場合は `null`）。
   * 一覧再読み込みのたびに新しいオブジェクトを生成し、同一曲でもシナリオ内の参照行を再取得させる。
   */
  const bgmTrack = createMemo<BgmTrack | null>(() => {
    const sel = selected();
    const file = sel ? folder()?.files.find((x) => x.path === sel) : undefined;
    return file && kind() === "bgm" && mediaOf(file.path) === "audio" ? { path: file.path, url: url(kind(), file.path) } : null;
  });
  /** BGM 試聴のみを停止するハンドル（波形パネルのマウント時に登録）。 */
  let bgmHandle: { stop(): void } | null = null;
  /** BGM 波形・ループポイント編集パネル。単一インスタンスを生成して詳細ペイン内に配置し、曲切り替え時も再生成しない。 */
  const bgm = (
    <BgmLoopPanel
      track={bgmTrack}
      host={{
        ...src.bgm,
        files: (path) => [...new Set(usesOf(usage(), kind(), path).flatMap((u) => (u.in === "script" ? [u.file] : [])))],
        open: (file, line) => src.open(file, line),
        notify: (text) => src.notify(text),
      }}
      handle={(h) => (bgmHandle = h)}
    />
  ) as HTMLElement;

  let loadSeq = 0;
  let lastUsageJson = "";

  /**
   * 素材一覧と使用箇所を再取得する。一覧（`assetList`）を先に反映して UI 応答性を保ち、使用箇所（`assetUsage`）は完了次第反映する。
   * `patch` には一覧取得完了と同時に更新したい選択状態（リネーム後のパス選択など）を渡す。
   */
  async function load(patch: LoadPatch = {}): Promise<void> {
    const seq = ++loadSeq;
    const list = await src.api.assetList().catch((e: unknown) => {
      if (seq === loadSeq) fail(e);
      return null;
    });
    if (!list || seq !== loadSeq) return;
    let k = kind();
    let sel = patch.selected !== undefined ? patch.selected : selected();
    let d = patch.dir ?? dir();
    if (toHeavyKind) {
      toHeavyKind = false;
      const heavy = heavyAssets(list, src.screen());
      if (heavy.length > 0 && !heavy.some((x) => x.kind === k)) {
        k = heavy[0]!.kind;
        sel = null;
      }
    }
    if (!list.some((f) => f.kind === k)) k = list[0]?.kind ?? k;
    const f = list.find((x) => x.kind === k);
    const filePaths = f ? new Set(f.files.map((x) => x.path)) : null;
    if (f && d && !f.dirs.includes(d)) d = "";
    if (sel && !filePaths?.has(sel)) sel = null;
    const prevChecked = patch.checked ?? checked();
    const keep = new Set<string>();
    if (filePaths) for (const path of prevChecked) if (filePaths.has(path)) keep.add(path);
    const merged = mergeListing(listing(), list);
    if (merged) setListing(merged);
    setKind(k);
    setDir(d);
    setSelected(sel);
    setChecked(keep);
    if (patch.undo !== undefined) setUndo(patch.undo);
    if (patch.adding !== undefined) setAdding(patch.adding);
    // キャラクター立ち絵フォルダの代表サムネイル決定用に cast.json を非同期取得する（失敗時は汎用ルールにフォールバック）
    void fetchCastState().then(
      (s) => {
        if (seq === loadSeq) setCast(s.file.cast);
      },
      () => undefined,
    );
    // 同一サーバー上で走る使用箇所集計は、一覧レスポンスを受け取ってから開始する
    await src.api.assetUsage().then(
      (use) => {
        if (seq !== loadSeq) return;
        const usageJson = JSON.stringify(use);
        if (usageJson !== lastUsageJson) {
          lastUsageJson = usageJson;
          setUsage(use);
        }
        if (!usageReady()) setUsageReady(true);
      },
      (e) => {
        if (seq === loadSeq) fail(e);
      },
    );
  }

  /** チェックした素材を一括でごみ箱へ移動する（件数と合計サイズを確認ダイアログで提示し、1回の Undo でまとめて復元可能にする）。 */
  async function trashChecked(picked: readonly AssetFile[]): Promise<void> {
    const T = S.assets;
    const k = kind();
    const total = picked.reduce((n, x) => n + x.bytes, 0);
    const used = picked.filter((x) => usesOf(usage(), k, x.path).length > 0).length;
    if (!(await askConfirm(T.trashManyConfirm(picked.length, T.bytes(total), used)))) return;
    try {
      const r = await src.api.trashAssets(picked.map((x) => ({ kind: k, path: x.path })));
      const sel = selected();
      await load({ undo: { text: T.trashedMany(picked.length), id: r.id }, checked: new Set<string>(), ...(sel && picked.some((x) => x.path === sel) ? { selected: null } : {}) });
    } catch (e) {
      fail(e);
    }
  }

  /** `characters/` 配下の画像を、選択したキャラクターの立ち絵セット差分として登録する（画像ファイル自体は移動せず、⌘Z で取り消し可能）。 */
  async function toVariant(path: string): Promise<void> {
    let state: CastState;
    try {
      state = await fetchCastState();
    } catch (e) {
      fail(e);
      return;
    }
    const keys = Object.keys(state.file.cast);
    if (keys.length === 0) {
      src.notify(S.assets.toVariantNoCast);
      return;
    }
    // 同じサブフォルダの立ち絵を使用しているキャラクターを初期選択候補にする
    const first = keys.find((k) => castFolder(k, state.file.cast[k]!) === parent(path));
    const pick = await pickCharacter(S.assets.toVariantTitle(base(path)), state.file.cast, first);
    if (!pick) return;
    let name: string | null = null;
    try {
      await src.api.undoGroup(
        "assets",
        undefined,
        async () => {
          const added = await variantsFromImages({ assetUrl: src.assetUrl, cast: state.file.cast, screen: state.project.screen, key: pick.key, app: pick.app, paths: [path] });
          const a = added[0];
          if (!a) return;
          const next = structuredClone(state.file);
          next.cast[pick.key]!.appearances[pick.app]!.variants[a.key] = a.variant;
          const r = await postCast(next, state.version);
          if (r.status === 409) throw new Error(S.cast.conflict);
          if (r.error) throw new Error(r.error);
          for (const n of r.notes ?? []) src.notify(n);
          // Undo 比較用の変更後テキストには、開発サーバーが正規化して書き込んだ最新状態を使用する
          const after = await fetchCastState();
          src.api.noteChange({ file: CAST_PART, before: castPartText(state.file), after: castPartText(after.file), depth: null });
          name = a.key;
        },
        [],
      );
    } catch (e) {
      fail(e);
      return;
    }
    if (name === null) return;
    src.notify(S.assets.toVariantDone(pick.key, name), { label: S.assets.useCast(pick.key), run: () => src.openCast(pick.key) });
    await load();
  }

  /** ファイルまたはフォルダをリネームする。成功時は `true`。 */
  async function rename(path: string, to: string): Promise<boolean> {
    try {
      const r = await src.api.renameAsset(kind(), path, to);
      src.notify(S.assets.renamed(r.files.length, r.cast));
      if (r.left.length > 0) src.notify(S.assets.renameLeft(r.left.length));
      await load({ undo: null, ...(selected() === path ? { selected: to } : {}), ...(dir() === path ? { dir: to } : {}) });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  /** ファイルまたはフォルダをごみ箱へ移動する（参照箇所がある場合は事前に確認ダイアログを表示）。 */
  async function trash(path: string, uses: number): Promise<void> {
    if (uses > 0 && !(await askConfirm(S.assets.trashConfirm(base(path), uses)))) return;
    try {
      const r = await src.api.trashAsset(kind(), path);
      const d = dir();
      await load({ undo: { text: S.assets.trashed(base(path)), id: r.id }, ...(selected() === path ? { selected: null } : {}), ...(d === path || d.startsWith(`${path}/`) ? { dir: parent(path) } : {}) });
    } catch (e) {
      fail(e);
    }
  }

  async function restore(id: string): Promise<void> {
    try {
      await src.api.restoreAsset(id);
      src.notify(S.assets.restored);
      await load({ undo: null });
    } catch (e) {
      fail(e);
    }
  }

  function newFolder(): void {
    setAdding(true);
    // 新規フォルダ入力カードの同期描画を完了してから入力欄へフォーカスする
    flush();
    folderInput?.focus();
  }

  /** 新規フォルダ名の入力確定ハンドラ（`null` はキャンセル）。 */
  async function finishFolder(text: string | null): Promise<void> {
    const name = text === null ? "" : cleanName(text);
    if (name === "") {
      setAdding(false);
      return;
    }
    try {
      await src.api.makeAssetFolder(kind(), join(dir(), name));
      props.screen.remember();
      await load({ adding: false, dir: join(dir(), name), selected: null });
    } catch (e) {
      fail(e);
      setAdding(false);
    }
  }

  /** テンプレートの CC0 サンプル素材をコピーして追加する（同名ファイルは上書きしない）。 */
  async function addSamples(): Promise<void> {
    try {
      const r = await src.api.addSampleAssets();
      src.notify(S.assets.samplesAdded(r.added.length, r.note));
      await load();
    } catch (e) {
      fail(e);
    }
  }

  /** 単色背景とシルエット立ち絵のダミー素材を生成して追加する（同名ファイルがある場合は連番を付与: `./placeholder-assets.ts`）。 */
  async function addPlaceholders(): Promise<void> {
    const added: string[] = [];
    try {
      await src.api.undoGroup(
        "assets",
        undefined,
        async () => {
          for (const p of PLACEHOLDERS) {
            const taken = new Set(listing()?.find((f) => f.kind === p.kind)?.files.map((f) => f.path) ?? []);
            const name = freeName(p.name, taken);
            const r = await src.api.uploadAsset(p.kind, name, await toPng(p.draw(src.screen())));
            if (r.ok) added.push(`${p.kind}/${r.path}`);
          }
        },
        [],
      );
    } catch (e) {
      fail(e);
    }
    if (added.length === 0) return;
    src.notify(S.assets.placeholdersAdded(added.join(S.listSep)));
    await load();
  }

  /** 不足している素材・差分・ボイスの一覧を `exports/asset-requests.csv` に書き出す。 */
  async function exportRequests(): Promise<void> {
    try {
      const r = await src.api.writeAssetRequests();
      const action = src.showFile?.(r.path, src.api.assetRequestsUrl(), "asset-requests.csv") ?? null;
      if (action) src.notify(S.assets.requestsSaved(r.path, r.count), action);
      else src.notify(S.assets.requestsSaved(r.path, r.count));
    } catch (e) {
      fail(e);
    }
  }

  async function upload(files: File[]): Promise<void> {
    let added = 0;
    let last: string | null = null;
    const k = kind();
    const d = dir();
    // 一括追加したファイル群は ⌘Z 1回でまとめて巻き戻せるようグループ化する（上書き分も元のファイルへ復元）
    await src.api.undoGroup(
      "assets",
      undefined,
      async () => {
        for (const file of files) {
          const path = join(d, file.name);
          try {
            let r = await src.api.uploadAsset(k, path, file);
            if (!r.ok) {
              if (!(await askConfirm(S.assets.overwrite(path)))) continue;
              r = await src.api.uploadAsset(k, path, file, true);
              versions.set(`${k}/${path}`, Date.now());
            }
            if (r.ok) {
              added++;
              last = r.path;
            }
          } catch (e) {
            fail(e);
          }
        }
      },
      [],
    );
    if (added === 0) return;
    src.notify(S.assets.uploaded(added));
    await load(added === 1 ? { selected: last } : {});
  }

  /** ファイル選択ダイアログを開く（デスクトップ版では現在のカテゴリフォルダまたは前回選択した場所を初期ディレクトリにする: `./file-pick.ts`）。 */
  async function chooseFiles(): Promise<void> {
    if (!canPickAssetFiles()) {
      fileInput?.click();
      return;
    }
    let files: File[] | undefined;
    try {
      files = await pickAssetFiles({ kind: kind(), folder: dir(), multiple: true });
    } catch (e) {
      fail(e);
      return;
    }
    if (files === undefined) fileInput?.click();
    else if (files.length > 0) await upload(files);
  }

  const act: AssetsActions = {
    pickKind: (k) => {
      if (k !== kind()) props.screen.remember();
      setKind(k);
      setDir("");
      setSelected(null);
      setDraftSel(null);
      setChecked(new Set<string>());
    },
    go: (d) => {
      setDraftOnly(false);
      setDraftSel(null);
      if (d !== dir()) props.screen.remember();
      setDir(d);
      setSelected(null);
      setQuery("");
      if (search) search.value = "";
    },
    openDir: (d) => {
      setDraftSel(null);
      props.screen.remember();
      setDir(d);
      setSelected(null);
    },
    toggleFilter: (name) => {
      props.screen.remember();
      const now = filters();
      setFilters(now.includes(name) ? now.filter((x) => x !== name) : [...now, name]);
      setChecked(new Set<string>());
      setDir("");
    },
    selectAll: (paths) => {
      setChecked(new Set([...checked(), ...paths]));
    },
    selectNone: () => {
      setChecked(new Set<string>());
    },
    check: (path, on) => {
      const next = new Set(checked());
      if (on) next.add(path);
      else next.delete(path);
      setChecked(next);
    },
    trashChecked: (picked) => void trashChecked(picked),
    select: (path) => {
      setSelected(path);
      setDraftSel(null);
    },
    selectDraft: (path) => {
      setDraftSel(path);
      setSelected(null);
    },
    consult: (path) => {
      const f = folder()?.files.find((x) => x.path === path);
      if (f) ai?.consult(assetThing(kind(), f, usesOf(usage(), kind(), f.path), url(kind(), f.path)));
    },
    aiReplace: async (path, files) => {
      if (!ai || files.length === 0) return;
      const k = kind();
      const f = folder()?.files.find((x) => x.path === path);
      if (!f) return;
      const uses = usesOf(usage(), k, f.path);
      const dirName = parent(f.path);
      const siblings = (folder()?.files ?? []).filter((x) => parent(x.path) === dirName).map((x) => x.path);
      let castMatches: ReturnType<typeof findCastMatches> = [];
      if (k === "characters" || uses.some((u) => u.in === "cast")) {
        const castState = await fetchCastState()
          // cast.json の取得に失敗しても、素材パスと使用箇所情報だけで AI 依頼の下書きを作成する
          .catch(() => null);
        castMatches = findCastMatches(castState?.file.cast, f.path);
      }
      const prompt = buildAssetAiReplacePrompt({
        kind: k,
        kindLabel: S.assets.kinds[k] ?? k,
        path: f.path,
        size: f.width && f.height ? { width: f.width, height: f.height } : null,
        screen: src.screen(),
        siblings,
        uses,
        castMatches,
        fileNames: files.map((x) => x.name),
        lang: studioLanguage(),
      });
      ai.replaceAsset({ thing: assetThing(k, f, uses, url(k, f.path)), files, prompt });
    },
    toggleDraftOnly: () => {
      if (draftOnly()) {
        const item = review()?.state.list()?.items.find((i) => i.path === draftSel());
        const path = item?.adopted?.to ?? item?.path;
        const next = path ? parent(path.slice(kind().length + 1)) : "";
        setDir(folder()?.dirs.includes(next) ? next : "");
      } else setDir("");
      setDraftOnly(!draftOnly());
      setChecked(new Set<string>());
    },
    search: (q) => {
      setQuery(q);
      // キー入力ごとに一覧を即時同期フィルタリングする（E2E テストが input イベント直後に一覧 DOM を検証するため）
      flush();
    },
    reveal: (d) => void src.api.revealAssetFolder(kind(), d).catch(fail),
    newFolder,
    finishFolder: (text) => void finishFolder(text),
    chooseFiles: () => void chooseFiles(),
    upload: (files) => void upload(files),
    adopt: async (kind, path, file) => {
      try {
        const result = await src.api.undoGroup("assets", S.assets.compareAdopted, () => src.api.uploadAsset(kind, path, file, true), []);
        if (!result.ok) return false;
        versions.set(`${kind}/${path}`, Date.now());
        await load();
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },
    replaceCompressed: async (inKind, from, to, blob, beforeBytes) => {
      try {
        const r = await src.api.replaceAsset(inKind, from, to, blob);
        versions.set(`${inKind}/${r.to}`, Date.now());
        const d = compressionDelta(beforeBytes, r.bytes);
        if (r.from !== r.to) {
          src.notify(S.assets.compress.appliedRenamed(r.to, r.files.length, r.cast));
          if (r.left.length > 0) src.notify(S.assets.renameLeft(r.left.length));
        } else {
          src.notify(S.assets.compress.applied(S.assets.bytes(beforeBytes), S.assets.bytes(r.bytes), d.percent));
        }
        await load({ selected: r.to, undo: null });
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },
    more: (button) => {
      const r = button.getBoundingClientRect();
      openMenu(r.right - 220, r.bottom + 4, [
        ...(src.samples !== false ? [{ label: S.assets.samples, run: () => void addSamples() }] : []),
        { label: S.assets.placeholders, run: () => void addPlaceholders() },
        ...(src.samples !== false ? [null, { label: S.assets.requests, run: () => void exportRequests() }] : []),
      ]);
    },
    addSamples: () => void addSamples(),
    addPlaceholders: () => void addPlaceholders(),
    restore: (id) => void restore(id),
    toVariant: (path) => void toVariant(path),
    pluginActions: (kind, path) => src.pluginActions?.({ kind, path }) ?? [],
    rename,
    trash: (path, uses) => void trash(path, uses),
    open: (file, line) => src.open(file, line),
    openCast: (who) => src.openCast(who),
    setDrop,
    searchRef: (input) => (search = input),
    fileInputRef: (input) => (fileInput = input),
    folderRef: (input) => (folderInput = input),
  };

  const page = (
    <AssetsPage
      api={src.api}
      listing={listing()}
      paths={src.paths}
      cast={cast()}
      usage={usage()}
      usageReady={usageReady()}
      kind={kind()}
      dir={dir()}
      query={query()}
      selected={selected()}
      filters={filters()}
      checked={checked()}
      undo={undo()}
      adding={adding()}
      drop={drop()}
      review={review()}
      ai={ai}
      shown={shown()}
      draftSel={draftSel()}
      draftOnly={draftOnly()}
      samples={src.samples !== false}
      screen={src.screen}
      url={url}
      bgm={bgm}
      act={act}
    />
  );

  // 選択中の素材を AI 入力欄の「現在の選択」ターゲットへ同期する（選択変更時に差し替わる）
  createEffect(
    () => {
      if (!ai) return null;
      const sel = selected();
      const f = sel ? folder()?.files.find((x) => x.path === sel) : undefined;
      return f ? assetThing(kind(), f, usesOf(usage(), kind(), f.path), url(kind(), f.path)) : null;
    },
    (thing) => ai?.select(thing),
  );
  // 提案の素材レビュー開始時は変更のある最初のカテゴリへ移って先頭素材を選択し、終了時はフィルタと選択を解除する
  let reviewed = "";
  createEffect(
    () => {
      const r = review();
      const items = r?.state.list()?.items;
      return r && items ? { id: r.id, items } : r ? null : false;
    },
    (now) => {
      // 一覧の読み込み中は待機する
      if (now === null) return;
      if (now === false) {
        reviewed = "";
        setDraftOnly(false);
        setDraftSel(null);
        return;
      }
      if (now.id === reviewed) return;
      reviewed = now.id;
      setDraftOnly(true);
      setFilters([]);
      const k = untrack(kind);
      const first = now.items.find((i) => i.kind === k && !i.adopted) ?? now.items.find((i) => !i.adopted) ?? now.items[0];
      if (!first) return;
      if (first.kind !== k) {
        setKind(first.kind);
        setChecked(new Set<string>());
      }
      setDir("");
      setQuery("");
      if (search) search.value = "";
      setSelected(null);
      setDraftSel(first.path);
    },
  );
  // 提案素材の反映または Undo 実行時: 上書きされた画像のキャッシュバスターを更新し、一覧を再取得する
  let seenWrites = 0;
  createEffect(
    () => review()?.state.written() ?? null,
    (w) => {
      if (!w || w.n === seenWrites) return;
      seenWrites = w.n;
      for (const path of w.paths) versions.set(path, Date.now());
      if (visible) void load();
    },
  );

  props.showHeavy(() => {
    props.screen.remember();
    setFilters(["heavy"]);
    setChecked(new Set<string>());
    setDir("");
    toHeavyKind = true;
    void load();
  });

  // 素材・キャスト・シナリオが外部変更された場合、画面表示中なら即再読み込みする（非表示中は次回表示時、入力中はフォーカスが外れてから更新）
  followChanges(props.screen, props.screen.host, () => visible, () => void load());

  props.screen.handle({
    // シナリオ編集によって参照箇所が変化している可能性があるため、画面を開くたびに再取得する
    show: () => {
      visible = true;
      setShown(true);
      void load();
    },
    hide: () => {
      visible = false;
      setShown(false);
      bgmHandle?.stop();
    },
    refresh: () => load(),
    // 戻る・進む履歴用の状態（カテゴリ・サブフォルダ・選択ファイル・絞り込み条件）
    navState: () => ({ kind: kind(), dir: dir(), selected: selected(), filters: [...filters()] }),
    restoreNav: (state) => {
      const s = state as { kind?: string; dir?: string; selected?: string | null; filters?: AssetFilter[] } | null;
      if (!s?.kind) return;
      setKind(s.kind);
      setDir(s.dir ?? "");
      setSelected(s.selected ?? null);
      setFilters([...new Set(s.filters ?? [])]);
      setChecked(new Set<string>());
      setQuery("");
      if (search) search.value = "";
    },
  });
  return page;
}

/** 素材画面の UI アクション群（`AssetsPage` から呼び出される）。 */
export interface AssetsActions {
  pickKind(kind: string): void;
  /** パンくずリストから指定フォルダへ移動する（検索クエリもクリアする）。 */
  go(dir: string): void;
  /** グリッド上のサブフォルダを開く。 */
  openDir(dir: string): void;
  toggleFilter(name: AssetFilter): void;
  selectAll(paths: readonly string[]): void;
  selectNone(): void;
  check(path: string, on: boolean): void;
  trashChecked(picked: readonly AssetFile[]): void;
  select(path: string | null): void;
  /** 提案素材を選択する（素材フォルダからの相対パス）。 */
  selectDraft(path: string): void;
  /** 指定素材を対象にセットして AI 相談入力欄へ移る（AI 有効時のみ表示）。 */
  consult(path: string): void;
  /** 差し替え用ファイルを添付して指定素材の AI 差し替え依頼を開く（AI 有効時のみ表示）。 */
  aiReplace(path: string, files: readonly File[]): void;
  toggleDraftOnly(): void;
  search(query: string): void;
  reveal(dir: string): void;
  newFolder(): void;
  finishFolder(name: string | null): void;
  chooseFiles(): void;
  upload(files: File[]): void;
  adopt(kind: string, path: string, file: File): Promise<boolean>;
  replaceCompressed(kind: string, from: string, to: string, blob: Blob, beforeBytes: number): Promise<boolean>;
  more(button: HTMLElement): void;
  addSamples(): void;
  addPlaceholders(): void;
  restore(id: string): void;
  toVariant(path: string): void;
  /** 指定素材に対して登録されているプロジェクトプラグインのアクション一覧を返す。 */
  pluginActions(kind: string, path: string): PluginAssetButton[];
  rename(path: string, to: string): Promise<boolean>;
  trash(path: string, uses: number): void;
  open(file: string, line: number): void;
  openCast(who: string): void;
  setDrop(on: boolean): void;
  searchRef(input: HTMLInputElement): void;
  fileInputRef(input: HTMLInputElement): void;
  folderRef(input: HTMLInputElement): void;
}

export interface AssetsPageProps {
  api: Api;
  /** カテゴリ別フォルダ一覧データ（初回読み込み完了前は `null`）。 */
  listing: AssetFolderListing[] | null;
  paths(): AssetIndex;
  cast?: Cast | null;
  usage: AssetUsage;
  /** 使用箇所データの初回取得が完了しているか。 */
  usageReady: boolean;
  kind: string;
  dir: string;
  query: string;
  selected: string | null;
  filters: readonly AssetFilter[];
  checked: ReadonlySet<string>;
  /** 直前にごみ箱へ移動した操作の Undo 情報。 */
  undo: { text: string; id: string } | null;
  /** 新規フォルダ名入力カードを表示中か。 */
  adding: boolean;
  /** ファイルをドラッグオーバー中か。 */
  drop: boolean;
  /** 素材変更レビュー中の AI 提案（非レビュー時は `null`）。 */
  review: AssetReview | null;
  /** AI 連携インターフェース（AI 無効時は `null`）と画面のアクティブ状態。 */
  ai: AssetsAi | null;
  shown: boolean;
  draftSel: string | null;
  draftOnly: boolean;
  samples: boolean;
  screen(): { width: number; height: number };
  url(kind: string, path: string): string;
  /** BGM 波形・ループポイント編集パネルの DOM 要素（`waveform.tsx` の `BgmLoopPanel`）。 */
  bgm: HTMLElement;
  act: AssetsActions;
}

/** 素材グリッドの1セル分の描画データ（作成後は不変のスナップショット値として保持）。 */
type GridItem =
  | { t: "new" }
  | { t: "empty"; text: string }
  | { t: "actions"; samples: boolean }
  | {
      t: "dir";
      path: string;
      count: number;
      cover?: { src: string; width?: number | undefined; height?: number | undefined; cacheKey?: string | undefined; portrait: boolean } | undefined;
    }
  | { t: "draft"; /** 通常素材ファイルのセル（`path` はカテゴリフォルダからの相対パス）。 */ full: string; displayPath: string; name: string; label: string; meta: string; state: "added" | "modified" | "adopted"; can: boolean; image: boolean; src: string; glyph: string }
  | {
      t: "file";
      kind: string;
      path: string;
      usageKey: string;
      name: string;
      bytes: number | undefined;
      width?: number | undefined;
      height?: number | undefined;
      cacheKey: string | undefined;
      why: string | null;
      filtering: boolean;
      image: boolean;
      src: string;
      glyph: string;
    };

/** 各ディレクトリ配下のファイル件数（サブフォルダ内を含む）を1パスで集計する（$O(N)$）。 */
function countFilesByDir(paths: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    let slash = path.indexOf("/");
    while (slash !== -1) {
      const d = path.slice(0, slash);
      counts.set(d, (counts.get(d) ?? 0) + 1);
      slash = path.indexOf("/", slash + 1);
    }
  }
  return counts;
}

/** 素材画面のメインレイアウト（左: カテゴリ一覧、中央: グリッド一覧、右: 詳細ペインおよび AI サイドパネル）。 */
export function AssetsPage(props: AssetsPageProps) {
  const T = S.assets;
  const A = S.agents.assetChanges;
  const folder = createMemo(() => props.listing?.find((f) => f.kind === props.kind) ?? null);
  // 起動時に取得済みのパス一覧から現在のカテゴリだけ先行表示し、空フォルダやファイルサイズ等の詳細は一覧 API 応答で補完する
  const initial = createMemo(() => {
    if (props.listing !== null) return null;
    const paths = props.paths()[props.kind];
    if (!paths?.length) return null;
    const counts = countFilesByDir(paths);
    return { paths, counts, dirs: [...counts.keys()].sort() };
  });
  /** 現在フォルダ内のファイルを $O(1)$ で引けるようインデックス化し、検索用小文字パスと使用箇所キーを事前計算する。 */
  const folderIndex = createMemo(() => {
    const f = folder();
    const k = props.kind;
    const byPath = new Map<string, AssetFile>();
    const indexed: { file: AssetFile; parent: string; lowerPath: string; usageKey: string }[] = [];
    if (f) {
      for (const x of f.files) {
        byPath.set(x.path, x);
        indexed.push({ file: x, parent: parent(x.path), lowerPath: x.path.toLowerCase(), usageKey: usageKeyOf(k, x.path) });
      }
    }
    return { byPath, indexed };
  });
  /** レビュー中の提案による全素材変更リスト（未取得時は `null`）と、現在のカテゴリに属する変更分。 */
  const draft = createMemo(() => props.review?.state.list() ?? null);
  const draftHere = createMemo(() => (draft()?.items ?? []).filter((i) => i.kind === props.kind));
  /** 現在のカテゴリ内で絞り込み・検索条件に一致するファイル群（条件なしの場合は現在開いているサブフォルダ直下のみ）。 */
  const files = createMemo((): AssetFile[] => {
    const { indexed } = folderIndex();
    if (indexed.length === 0) return [];
    const q = props.query.toLowerCase();
    const active = props.filters;
    const screen = props.screen();
    const k = props.kind;
    const unusedOn = active.includes("unused");
    if (unusedOn && !props.usageReady) return [];
    const heavyOn = active.includes("heavy");
    const use = unusedOn ? props.usage : EMPTY_USAGE;
    const dir = props.dir;
    const out: AssetFile[] = [];
    for (const entry of indexed) {
      if (active.length > 0) {
        if (unusedOn && (use[entry.usageKey]?.length ?? 0) > 0) continue;
        if (heavyOn && heavyReason(k, entry.file, screen) === null) continue;
      } else if (!q && entry.parent !== dir) {
        continue;
      }
      if (q && !entry.lowerPath.includes(q)) continue;
      out.push(entry.file);
    }
    return out;
  });
  const picked = createMemo(() => files().filter((x) => props.checked.has(x.path)));
  const parts = createMemo(() => (props.dir ? props.dir.split("/") : []));
  /** 左ナビゲーションの各カテゴリ横に表示する件数（フィルタ有効時のみ条件一致数を集計）。 */
  const kindCounts = createMemo(() => {
    const list = props.listing;
    if (!list) return new Map(Object.entries(props.paths()).map(([kind, paths]) => [kind, paths.length]));
    const counts = new Map<string, number>();
    const active = props.filters;
    if (active.length === 0) {
      for (const f of list) counts.set(f.kind, f.files.length);
      return counts;
    }
    const screen = props.screen();
    const use = active.includes("unused") ? props.usage : EMPTY_USAGE;
    for (const f of list) {
      let n = 0;
      for (const x of f.files) if (passes(use, active, screen, f.kind, x)) n++;
      counts.set(f.kind, n);
    }
    return counts;
  });

  /** グリッドに並べるアイテム配列。選択状態・チェック状態・通常表示時の使用箇所はここでは購読しない（選択変更のたびに全セル DOM が再生成されるのを防ぐため）。 */
  const grid = createMemo((): GridItem[] => {
    const f = folder();
    const list = props.listing;
    const head: GridItem[] = props.adding ? [{ t: "new" }] : [];
    const actions: GridItem = { t: "actions", samples: props.samples };
    // 新規フォルダ入力カードを表示している間は空状態の案内を出さない
    const empty = (text: string): GridItem[] => (props.adding ? [] : [{ t: "empty", text }]);
    const q = props.query.toLowerCase();
    const filtering = props.filters.length > 0;
    const k = props.kind;
    const review = props.review;
    const only = props.draftOnly && !!review;
    const index = initial();
    if (props.filters.includes("unused") && !props.usageReady) return [...head, ...empty(T.loadingUses)];
    if (!f && (!index || filtering || review)) return [...head, ...empty(list ? T.empty : T.loading), ...(list ? [actions] : [])];
    const dirs = q || filtering || only ? [] : (f?.dirs ?? index!.dirs).filter((d) => parent(d) === props.dir);
    // 提案で変更された素材は提案用カードとして先頭に表示し、通常一覧側の重複カードは除外する
    const mine = review ? draftHere().filter((i) => {
      const path = (i.adopted?.to ?? i.path).slice(k.length + 1);
      if (q) return path.toLowerCase().includes(q);
      return only || filtering || parent(path) === props.dir;
    }) : [];
    const changed = new Set(mine.map((i) => (i.adopted?.to ?? i.path).slice(k.length + 1)));
    const paths = f
      ? files().map((file) => file.path)
      : index!.paths.filter((path) => q ? path.toLowerCase().includes(q) : parent(path) === props.dir);
    const shown = only ? [] : changed.size ? paths.filter((path) => !changed.has(path)) : paths;
    if (dirs.length === 0 && shown.length === 0 && mine.length === 0) return [...head, ...empty(!list ? T.loading : filtering || only ? T.noFilterHits : q ? T.noHits : T.empty), ...(!list || filtering || only || q ? [] : [actions])];
    const dirCounts = dirs.length > 0 ? index?.counts ?? countFilesByDir(f!.files.map((x) => x.path)) : null;
    const dirCovers = dirs.length > 0 ? resolveFolderCovers(k, dirs, f ? f.files.map((x) => x.path) : index!.paths, props.cast) : null;
    const heavyOn = props.filters.includes("heavy");
    const screen = props.screen();
    const out: GridItem[] = [
      ...head,
      ...mine.map((i): GridItem => {
        const displayPath = i.adopted?.to ?? i.path;
        const rest = displayPath.slice(k.length + 1);
        const now = usesOf(props.usage, k, rest);
        const script = now.filter((u) => u.in === "script").length;
        const media = mediaOf(i.path);
        return {
          t: "draft",
          full: i.path,
          displayPath,
          name: rest,
          label: assetStateLabel(i),
          // 反映済みの素材は現行プロジェクトでの使用箇所のみ表示する
          meta: i.adopted ? T.uses(now.length) : i.existing === null ? A.draftUses(draftUseCount(i)) : `${T.uses(now.length)}${S.listSep}${A.draftUses(now.length - script + draftUseCount(i))}`,
          state: i.adopted ? "adopted" : i.existing === null ? "added" : "modified",
          can: canAdopt(i),
          image: i.media === "image",
          src: i.adopted ? props.url(k, rest) : review!.url(i.path, i.stamp),
          glyph: media === "audio" ? "♪" : media === "video" ? "▶" : media === "font" ? "Aa" : extOf(i.path),
        };
      }),
      ...dirs.map((d): GridItem => {
        const coverPath = dirCovers?.get(d);
        const coverFile = coverPath ? folderIndex().byPath.get(coverPath) : undefined;
        return {
          t: "dir",
          path: d,
          count: dirCounts?.get(d) ?? 0,
          ...(coverPath
            ? {
                cover: {
                  src: props.url(k, coverPath),
                  width: coverFile?.width,
                  height: coverFile?.height,
                  cacheKey: coverFile ? `${k}/${coverPath}|${coverFile.bytes}|${coverFile.mtime ?? 0}` : undefined,
                  portrait: k === "characters",
                },
              }
            : {}),
        };
      }),
      ...shown.map((path): GridItem => {
        const file = folderIndex().byPath.get(path);
        const heavy = heavyOn && file ? heavyReason(k, file, screen) : null;
        const media = mediaOf(path);
        const src = props.url(k, path);
        return {
          t: "file",
          kind: k,
          path,
          usageKey: usageKeyOf(k, path),
          name: q || filtering ? path : base(path),
          bytes: file?.bytes,
          width: file?.width,
          height: file?.height,
          cacheKey: file ? `${k}/${path}|${file.bytes}|${file.mtime ?? 0}` : undefined,
          why: heavy ? (heavy === "pixels" && file?.width ? `${T.heavyReason.pixels!}${S.paren(T.size(file.width, file.height ?? 0))}` : T.heavyReason[heavy]!) : null,
          filtering,
          image: isImage(path),
          src,
          glyph: media === "audio" ? "♪" : media === "video" ? "▶" : media === "font" ? "Aa" : extOf(path),
        };
      }),
    ];
    return out;
  });

  // ---- ウィンドウ仮想化グリッド（数千ファイルでも表示領域±数行のみを DOM にマウントする） ----
  let scrollEl: HTMLElement | null = null;
  let gridEl: HTMLElement | null = null;
  const GRID_GAP = 12;
  const OVERSCAN_ROWS = 3;
  const [viewport, setViewport] = createSignal(
    { top: 0, width: 960, height: 720 },
    { equals: (a, b) => Math.abs(a.top - b.top) < 24 && Math.abs(a.width - b.width) < 16 && Math.abs(a.height - b.height) < 24 },
  );
  const measureGrid = () => {
    const s = scrollEl;
    if (!s) return;
    const width = (gridEl?.clientWidth || s.clientWidth - 32) || 960;
    const height = s.clientHeight || 720;
    setViewport({ top: s.scrollTop, width, height });
  };
  onSettled(() => {
    const s = scrollEl;
    if (!s) return;
    let raf = 0;
    const schedule = () => {
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          measureGrid();
        });
      }
    };
    measureGrid();
    s.addEventListener("scroll", schedule, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    ro?.observe(s);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      s.removeEventListener("scroll", schedule);
      ro?.disconnect();
    };
  });
  const gridMetrics = createMemo(() => {
    const { width } = viewport();
    const minTile = width < 520 ? 140 : 220;
    const cols = Math.max(1, Math.floor((width + GRID_GAP) / (minTile + GRID_GAP)));
    const tileW = (width - GRID_GAP * (cols - 1)) / cols;
    const thumbH = ((tileW - 12) * 9) / 16;
    const rowH = Math.max(120, Math.round(thumbH + 66));
    return { cols, rowH, stride: rowH + GRID_GAP };
  });
  const virtualWindow = createMemo(() => {
    const all = grid();
    const total = all.length;
    if (total === 0) return { slice: [] as GridItem[], topPad: 0, bottomPad: 0, hasMore: false };
    // 空状態メッセージのみの場合は仮想化せずそのまま描画する
    if (total <= 48 && all[0]?.t === "empty") return { slice: all, topPad: 0, bottomPad: 0, hasMore: false };
    const { cols, stride } = gridMetrics();
    const { top, height } = viewport();
    const totalRows = Math.ceil(total / cols);
    const startRow = Math.max(0, Math.floor(top / stride) - OVERSCAN_ROWS);
    const endRow = Math.min(totalRows, Math.ceil((top + height) / stride) + OVERSCAN_ROWS);
    const startIdx = startRow * cols;
    const endIdx = Math.min(total, endRow * cols);
    const topPad = startRow > 0 ? Math.max(0, startRow * stride - GRID_GAP) : 0;
    const remainingRows = totalRows - endRow;
    const bottomPad = remainingRows > 0 ? Math.max(0, remainingRows * stride - GRID_GAP) : 0;
    return { slice: all.slice(startIdx, endIdx), topPad, bottomPad, hasMore: endIdx < total };
  });
  // カテゴリ・フォルダ・検索語・フィルタが切り替わったらスクロール位置を先頭へ戻す
  createEffect(
    () => [props.kind, props.dir, props.query, props.filters] as const,
    () => {
      if (scrollEl && scrollEl.scrollTop !== 0) scrollEl.scrollTop = 0;
      measureGrid();
    },
    { defer: true },
  );
  // 一覧切り替え時に未描画の後続行がある場合は次フレームで実寸を再計測する（途中で一覧がアンマウントされたらキャンセル）
  createEffect(
    () => ({ len: grid().length, more: virtualWindow().hasMore }),
    (now) => {
      if (!now.more) return;
      let cancelled = false;
      const id = requestAnimationFrame(() => {
        if (!cancelled) measureGrid();
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(id);
      };
    },
  );
  // 選択された素材が表示領域外にある場合は該当行までスクロールする（戻る・進むや ⌘K からのジャンプ時）
  createEffect(
    () => {
      const sel = props.selected;
      if (sel === null) return -1;
      return grid().findIndex((x) => x.t === "file" && x.path === sel);
    },
    (at) => {
      const s = scrollEl;
      if (at < 0 || !s) return;
      const { cols, stride } = gridMetrics();
      const rowTop = Math.floor(at / cols) * stride;
      if (rowTop < s.scrollTop || rowTop + stride > s.scrollTop + s.clientHeight) {
        s.scrollTop = Math.max(0, rowTop - Math.floor(s.clientHeight / 3));
        measureGrid();
      }
    },
  );

  // パスごとの選択・チェック状態を createProjection で管理し、数千件中でも状態が変化したセルだけを更新する
  let prevSelected: string | null = null;
  const on = createProjection<Record<string, boolean>>((draft) => {
    const now = props.selected;
    if (prevSelected !== null && prevSelected !== now) draft[prevSelected] = false;
    if (now !== null) draft[now] = true;
    prevSelected = now;
  }, {});
  let prevChecked: ReadonlySet<string> = new Set();
  const ticked = createProjection<Record<string, boolean>>((draft) => {
    const now = props.checked;
    for (const path of prevChecked) if (!now.has(path)) draft[path] = false;
    for (const path of now) if (!prevChecked.has(path)) draft[path] = true;
    prevChecked = now;
  }, {});

  const file = createMemo(() => {
    const sel = props.selected;
    return sel ? (folderIndex().byPath.get(sel) ?? null) : null;
  });
  const previewPath = createMemo(() => file()?.path ?? (props.selected && initial()?.paths.includes(props.selected) ? props.selected : null));
  /** 右側の AI サイドパネルを表示中か（この画面がアクティブな間のみ有効）。 */
  const aiOpen = createMemo(() => props.shown && !!props.ai?.open());
  /** 画像比較ビューを開いているか（選択素材が切り替わったら自動で閉じる）。 */
  const [comparing, setComparing] = createSignal(false);
  /** 素材圧縮モーダルを開いているか（選択素材が切り替わったら自動で閉じる）。 */
  const [compressing, setCompressing] = createSignal(false);
  createEffect(
    () => props.selected,
    () => {
      setComparing(false);
      setCompressing(false);
    },
  );
  /** 現在選択されている提案素材アイテム。 */
  const draftItem = createMemo(() => {
    const sel = props.draftSel;
    return sel ? (draftHere().find((i) => i.path === sel) ?? null) : null;
  });
  const folderSiblings = createMemo(() => grid().flatMap((g) => (g.t === "dir" ? [base(g.path)] : [])));
  const draftSiblings = createMemo(() => grid().flatMap((g) => (g.t === "draft" ? [base(g.name)] : [])));
  const fileSiblings = createMemo(() => grid().flatMap((g) => (g.t === "file" ? [g.name] : [])));
  // BGM ファイル選択時は通常の音声プレーヤーの代わりに波形・ループポイント編集パネルを表示する
  const wave = () => {
    const f = file();
    return !!f && props.kind === "bgm" && mediaOf(f.path) === "audio";
  };

  const item = (x: GridItem): JSX.Element => {
    switch (x.t) {
      case "new":
        return <NewFolderTile act={props.act} />;
      case "empty":
        return <p class="assets-empty">{x.text}</p>;
      case "actions":
        // 空フォルダ時のクイックアクション（サンプル素材の追加・ダミー素材の生成）
        return (
          <div class="assets-empty-actions">
            {x.samples ? (
              <button type="button" onClick={() => props.act.addSamples()}>
                {T.samples}
              </button>
            ) : null}
            <button type="button" class="ghost" onClick={() => props.act.addPlaceholders()}>
              {T.placeholders}
            </button>
          </div>
        );
      case "dir": {
        let thumbImg: HTMLImageElement | null = null;
        if (x.cover) {
          onCleanup(() => {
            if (thumbImg) cancelThumb(thumbImg);
          });
        }
        return (
          <button type="button" class={["asset-tile", "is-dir", { "has-cover": !!x.cover }]} data-path={x.path} title={x.path} onClick={() => props.act.openDir(x.path)}>
            <span class={["asset-thumb", { "is-portrait": x.cover?.portrait }]}>
              {x.cover ? (
                <>
                  <img
                    alt=""
                    decoding="async"
                    draggable="false"
                    ref={(img) => {
                      thumbImg = img;
                      setThumb(img, x.cover!.src, 256, { width: x.cover!.width, height: x.cover!.height, cacheKey: x.cover!.cacheKey, persist: x.cover!.cacheKey !== undefined });
                    }}
                  />
                  <span class="asset-dir-badge" aria-hidden="true">
                    <Icon name="folder" />
                  </span>
                </>
              ) : (
                <Icon name="folder" />
              )}
            </span>
            <span class="asset-name">{middleTruncated(base(x.path), folderSiblings())}</span>
            <span class="asset-meta">{T.files(x.count)}</span>
          </button>
        );
      }
      case "draft":
        // 提案素材セル（追加・変更・反映済み）。未反映の項目には反映対象選択用のチェックボックスを重ねる
        return (
          <div class="asset-cell">
            <button type="button" class={["asset-tile", "is-draft", `is-${x.state}`, { on: props.draftSel === x.full }]} data-path={x.name} data-draft={x.state} title={x.displayPath} onClick={() => props.act.selectDraft(x.full)}>
              <span class="asset-thumb">{x.image ? <img alt="" decoding="async" loading="lazy" draggable="false" src={x.src} /> : <span class="asset-glyph">{x.glyph}</span>}</span>
              <span class="asset-name-row">
                <span class="asset-name">{middleTruncated(base(x.name), draftSiblings())}</span>
                <span class={["agents-pill", x.state === "modified" ? "warn" : "ok"]}>{x.label}</span>
              </span>
              <span class="asset-meta">{x.meta}</span>
            </button>
            {x.can ? (
              <input
                type="checkbox"
                class="asset-check"
                checked={props.review?.state.picked(x.full) === true}
                disabled={props.review?.state.busy() === true}
                aria-label={A.pick(x.name)}
                onChange={(e) => props.review?.state.pick(x.full, e.currentTarget.checked)}
              />
            ) : null}
          </div>
        );
      case "file": {
        const uses = () => props.usage[x.usageKey] ?? [];
        const metaText = () => {
          if (x.bytes === undefined) return "";
          if (!props.usageReady) return T.bytes(x.bytes);
          const all = uses();
          if (x.filtering) return `${T.uses(all.length)}${S.listSep}${T.bytes(x.bytes)}`;
          const draftUses = draft()?.draftUses;
          let extra = "";
          if (draftUses) {
            const script = all.filter((u) => u.in === "script").length;
            const next = draftUses[`${x.kind}/${x.path}`] ?? 0;
            if (next !== script) extra = `${S.listSep}${A.draftUses(all.length - script + next)}`;
          }
          return `${T.uses(all.length)}${extra}`;
        };
        let thumbImg: HTMLImageElement | null = null;
        if (x.image) {
          onCleanup(() => {
            if (thumbImg) cancelThumb(thumbImg);
          });
        }
        const tile = (
          <button type="button" class={["asset-tile", { on: on[x.path] === true }]} data-path={x.path} title={x.path} onClick={() => props.act.select(x.path)}>
            <span class="asset-thumb">
              {/* グリッド一覧には縮小サムネイルを表示し（原寸画像は詳細ペインのみ）、セル破棄時に未完了の画像取得をキャンセルする */}
              {x.image ? (
                <img
                  alt=""
                  decoding="async"
                  draggable="false"
                  ref={(img) => {
                    thumbImg = img;
                    setThumb(img, x.src, 256, { width: x.width, height: x.height, cacheKey: x.cacheKey, persist: x.cacheKey !== undefined });
                  }}
                />
              ) : (
                <span class="asset-glyph">{x.glyph}</span>
              )}
            </span>
            <span class="asset-name">{middleTruncated(x.name, fileSiblings())}</span>
            <span class={["asset-meta", { "is-unused": props.usageReady && uses().length === 0 }]}>{metaText()}</span>
            {x.why ? <span class="asset-why">{x.why}</span> : null}
          </button>
        );
        if (!x.filtering) return tile;
        // フィルタ有効時は一括選択用のチェックボックスをカードに重ねる
        return (
          <div class="asset-cell">
            {tile}
            <input type="checkbox" class="asset-check" checked={ticked[x.path] === true} aria-label={x.path} onChange={(e) => props.act.check(x.path, e.currentTarget.checked)} />
          </div>
        );
      }
    }
  };

  return (
    <>
      <nav class="assets-kinds">
        <For each={[...kindCounts().keys()]}>
          {(kind) => (
            <button type="button" class={["assets-kind", { on: kind === props.kind }]} onClick={() => props.act.pickKind(kind)}>
              <span>{T.kinds[kind] ?? kind}</span>
              {/* 提案による未反映の追加・変更があるカテゴリはその件数バッジを表示し、それ以外は通常件数（フィルタ中は一致件数）を表示する */}
              <Show
                when={((c) => (c.added + c.changed > 0 ? c : null))(draftKindCounts(draft()?.items ?? [], kind))}
                fallback={<span class="assets-count">{props.filters.length && (!props.listing || (props.filters.includes("unused") && !props.usageReady)) ? "…" : String(kindCounts().get(kind))}</span>}
              >
                {(c) => (
                  <span class="assets-kind-draft">
                    <Show when={c().added > 0}>
                      <span class="agents-pill ok">{A.kindAdded(c().added)}</span>
                    </Show>
                    <Show when={c().changed > 0}>
                      <span class="agents-pill warn">{A.kindChanged(c().changed)}</span>
                    </Show>
                  </span>
                )}
              </Show>
            </button>
          )}
        </For>
      </nav>
      <div
        class={["assets-main", { "is-drop": props.drop }]}
        onDragOver={(e) => {
          if (!e.dataTransfer?.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          props.act.setDrop(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) props.act.setDrop(false);
        }}
        onDrop={(e) => {
          props.act.setDrop(false);
          const dropped = [...(e.dataTransfer?.files ?? [])];
          if (dropped.length === 0) return;
          e.preventDefault();
          props.act.upload(dropped);
        }}
      >
        <div class="assets-bar">
          <div class="assets-crumbs">
            <button type="button" class="ghost" onClick={() => props.act.go("")}>
              {T.kinds[props.kind] ?? props.kind}
            </button>
            <For each={parts()} keyed={false}>
              {(p, i) => (
                <>
                  <span class="assets-sep">/</span>
                  <button type="button" class="ghost" onClick={() => props.act.go(parts().slice(0, i + 1).join("/"))}>
                    {p()}
                  </button>
                </>
              )}
            </For>
          </div>
          <input type="search" class="assets-search" placeholder={T.search} aria-label={T.search} ref={(input) => props.act.searchRef(input)} onInput={(e) => props.act.search(e.currentTarget.value.trim())} />
          <button type="button" class="ghost desktop-only" onClick={() => props.act.reveal(props.dir)}>
            {T.reveal}
          </button>
          <button type="button" class="ghost" onClick={() => props.act.newFolder()}>
            {T.newFolder}
          </button>
          <button type="button" onClick={() => props.act.chooseFiles()}>
            {T.add}
          </button>
          <button type="button" class="ghost icon-btn assets-more" title={T.more} aria-label={T.more} aria-haspopup="menu" onClick={(e) => props.act.more(e.currentTarget)}>
            <Icon name="more" />
          </button>
          <input
            type="file"
            multiple
            hidden
            ref={(input) => props.act.fileInputRef(input)}
            onChange={(e) => {
              const input = e.currentTarget;
              const chosen = [...(input.files ?? [])];
              input.value = "";
              props.act.upload(chosen);
            }}
          />
        </div>
        {/* AI 提案の素材変更レビューバー */}
        <Show when={props.review}>{(r) => <AssetReviewBar review={r()} />}</Show>
        {/* 絞り込みトグルボタン群と、フィルタ適用中の説明・一括操作バー */}
        <div class="assets-filters">
          <Show when={props.review}>
            <button type="button" class="ghost assets-filter" aria-pressed={props.draftOnly ? "true" : "false"} data-filter="draft" onClick={() => props.act.toggleDraftOnly()}>
              {A.filter}
              <span class="assets-filter-count">{draftHere().length}</span>
            </button>
          </Show>
          <For each={ASSET_FILTERS}>
            {(name) => (
              <button type="button" class="ghost assets-filter" aria-pressed={props.filters.includes(name) ? "true" : "false"} data-filter={name} onClick={() => props.act.toggleFilter(name)}>
                {T.only[name]!}
              </button>
            )}
          </For>
          <Show when={props.filters.length > 0}>
            <p class="assets-filter-note">{props.filters.map((name) => (name === "unused" ? T.unusedNote : T.heavyNote(...HEAVY_LIMITS))).join(" ")}</p>
          </Show>
          <Show when={props.filters.length > 0 && files().length > 0 && !props.draftOnly}>
            <div class="assets-bulk">
              <button type="button" class="ghost" onClick={() => props.act.selectAll(files().map((x) => x.path))}>
                {T.selectAll}
              </button>
              <Show when={picked().length > 0}>
                <button type="button" class="ghost" onClick={() => props.act.selectNone()}>
                  {T.selectNone}
                </button>
                <span class="assets-selected">{T.selected(picked().length, T.bytes(picked().reduce((n, x) => n + x.bytes, 0)))}</span>
                <button type="button" class="ghost danger assets-bulk-trash" disabled={!props.usageReady} onClick={() => props.act.trashChecked(picked())}>
                  {T.trashSelected}
                </button>
              </Show>
            </div>
          </Show>
          <Show when={props.review?.state.list()?.items.some((i) => canAdopt(i) && i.existing !== null) && props.review}>
            {(r) => (
              <label class="assets-keep">
                <input type="checkbox" data-act="keep" checked={r().state.keep()} onChange={(e) => r().state.setKeep(e.currentTarget.checked)} />
                {A.keep}
              </label>
            )}
          </Show>
        </div>
        <Show when={props.review?.state.failed()}>{(reason) => <p class="assets-review-note is-error">{A.failed(reason())}</p>}</Show>
        <Show when={(draft()?.removed ?? 0) > 0}>
          <p class="assets-review-note">{A.removed(draft()!.removed)}</p>
        </Show>
        <div class="assets-status" hidden={!props.undo}>
          <Show when={props.undo} keyed>
            {(u) => (
              <>
                <span>{u.text}</span>
                <button type="button" class="ghost" onClick={() => props.act.restore(u.id)}>
                  {T.undo}
                </button>
              </>
            )}
          </Show>
        </div>
        <div class="assets-scroll" ref={(el) => (scrollEl = el)}>
          {/* 数千ファイルでも表示領域の前後数行のみを DOM に配置する仮想化グリッド */}
          <div class="assets-grid" ref={(el) => (gridEl = el)}>
            <Show when={virtualWindow().topPad > 0}>
              <div class="assets-spacer" aria-hidden="true" style={{ height: `${virtualWindow().topPad}px` }} />
            </Show>
            <For each={virtualWindow().slice}>{(x) => item(x)}</For>
            <Show when={virtualWindow().hasMore}>
              <div class="lazy-more" aria-hidden="true" style={{ height: `${virtualWindow().bottomPad}px` }} />
            </Show>
          </div>
        </div>
      </div>
      <aside class={["assets-detail", { "has-wave": wave() && !aiOpen(), "has-tabs": !!props.ai }]} hidden={!previewPath() && !props.dir && !draftItem() && !aiOpen()}>
        {/* 詳細ペイン上部: 選択中素材のプレビューとファイル名（AI パネル表示中も維持） */}
        <Show
          when={draftItem()}
          keyed
          fallback={
            <Show
              when={previewPath()}
              keyed
              fallback={
                // サブフォルダを表示中でファイル未選択の場合はフォルダ名を見出しに出す
                <Show when={props.dir} keyed>
                  {(d) => (
                    <div class="assets-detail-top">
                      <h3 class="assets-title">{base(d)}</h3>
                      <p class="assets-path">{`${props.kind}/${d}`}</p>
                    </div>
                  )}
                </Show>
              }
            >
              {(path) => <FileTop path={path} file={file()} kind={props.kind} url={props.url(props.kind, path)} comparing={comparing()} act={props.act} />}
            </Show>
          }
        >
          {(i) => (
            <div class="assets-detail-top">
              <div class="assets-draft-head">
                <h3 class="assets-title" title={i.adopted?.to ?? i.path}>{base(i.adopted?.to ?? i.path)}</h3>
                <span class="assets-draft-folder mono">{parent(i.adopted?.to ?? i.path)}</span>
                <span class={["agents-pill", i.adopted || i.existing === null ? "ok" : "warn"]} title={i.unsure && !i.adopted ? A.unsureTitle : undefined}>
                  {assetStateLabel(i)}
                </span>
                <span class="spacer" />
                <Show when={i.width && i.height}>
                  <span class="agents-note tn">{A.dimensions(i.width!, i.height!)}</span>
                </Show>
              </div>
            </div>
          )}
        </Show>
        {/* 右ペインの「詳細」と「AI」の切り替えバー（AI 有効時のみ表示） */}
        <Show when={props.ai}>
          {(ai) => (
            <div class="assets-detail-tabs">
              <div class="agents-segd" role="group" aria-label={S.aiCol.tabs}>
                <button type="button" class={["agents-seg", { on: !aiOpen() }]} data-tab="detail" aria-pressed={aiOpen() ? "false" : "true"} onClick={() => ai().setOpen(false)}>
                  {S.aiCol.tabDetail}
                </button>
                <button type="button" class={["agents-seg", { on: aiOpen() }]} data-tab="ai" aria-pressed={aiOpen() ? "true" : "false"} onClick={() => ai().setOpen(true)}>
                  <Icon name="spark" />
                  {S.aiCol.tabAi}
                  <Show when={ai().badge()}>
                    <span class="badge">{ai().badge()}</span>
                  </Show>
                </button>
              </div>
              <Show when={aiOpen()} fallback={<span class="spacer" />}>
                {ai().tools()}
              </Show>
            </div>
          )}
        </Show>
        <div class="assets-detail-body" hidden={aiOpen()}>
          <Show
            when={draftItem()}
            keyed
            fallback={
              <Show
                when={file()}
                keyed
                fallback={
                  // サブフォルダを表示中でファイル未選択の場合はフォルダ自体のリネーム・ごみ箱移動アクションを出す
                  <Show when={!previewPath() && props.dir} keyed>
                    {(d) => <AssetActions path={d} uses={props.usageReady ? (folder()?.files ?? []).filter((f) => f.path.startsWith(`${d}/`)).reduce((n, f) => n + usesOf(props.usage, props.kind, f.path).length, 0) : undefined} act={props.act} />}
                  </Show>
                }
              >
                {(f) => (
                  <FileBody
                    file={f}
                    kind={props.kind}
                    uses={props.usageReady ? usesOf(props.usage, props.kind, f.path) : undefined}
                    why={heavyReason(props.kind, f, props.screen())}
                    wave={wave()}
                    bgm={props.bgm}
                    comparing={comparing()}
                    setComparing={setComparing}
                    openCompress={() => setCompressing(true)}
                    consult={!!props.ai}
                    act={props.act}
                  />
                )}
              </Show>
            }
          >
            {/* 提案素材の詳細: 現行素材と提案の比較、同名競合時の扱い、保存先、参照箇所、反映操作 */}
            {(i) => <DraftDetail review={props.review!} item={i} currentUrl={props.url(i.kind, (i.adopted?.to ?? i.path).slice(i.kind.length + 1))} open={props.act.open} openCast={props.act.openCast} />}
          </Show>
        </div>
        {/* 右側の AI サイドパネル（この画面がアクティブな間のみマウント） */}
        <Show when={aiOpen()}>{props.ai!.column()}</Show>
      </aside>
      <Show when={compressing() ? file() : null} keyed>
        {(f) => (
          <AssetCompressModal
            api={props.api}
            kind={props.kind}
            file={f}
            url={props.url(props.kind, f.path)}
            screen={props.screen()}
            apply={(to, blob, beforeBytes) => props.act.replaceCompressed(props.kind, f.path, to, blob, beforeBytes)}
            close={() => setCompressing(false)}
          />
        )}
      </Show>
    </>
  );
}

/** 新規フォルダ名を入力する先頭タイル。Enter で作成し、Esc またはフォーカスアウトでキャンセルする。 */
function NewFolderTile(props: { act: AssetsActions }) {
  // 確定・キャンセル後に要素を閉じると blur イベントが発火するため、二重実行を防止する
  let done = false;
  const finish = (input: HTMLInputElement, commit: boolean) => {
    if (done) return;
    done = true;
    props.act.finishFolder(commit ? input.value : null);
  };
  return (
    <div class="asset-tile is-dir is-new">
      <span class="asset-thumb">
        <Icon name="folder" />
      </span>
      <input
        type="text"
        class="assets-rename"
        placeholder={S.assets.folderName}
        aria-label={S.assets.folderName}
        ref={(input) => props.act.folderRef(input)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.isComposing) finish(e.currentTarget, true);
          // Esc 時は即座に同期再描画して閉じ、blur 時は描画途中での競合を避けるため finishFolder に委ねる
          if (e.key === "Escape") {
            done = true;
            props.act.finishFolder("");
          }
        }}
        onBlur={(e) => finish(e.currentTarget, false)}
      />
    </div>
  );
}

/** ファイルまたはフォルダのリネーム・ごみ箱移動アクションバー。 */
function AssetActions(props: { path: string; uses: number | undefined; act: AssetsActions }) {
  const [renaming, setRenaming] = createSignal(false);
  let input: HTMLInputElement | null = null;
  // 確定後にテキスト欄を閉じると blur が発火するため、二重確定を防止する
  let done = false;
  const start = () => {
    done = false;
    setRenaming(true);
    // リネーム入力欄を同期描画してからフォーカスし、拡張子を除いたベース名部分を選択状態にする
    flush();
    const path = props.path;
    input?.focus();
    const dot = path.lastIndexOf(".");
    input?.setSelectionRange(path.lastIndexOf("/") + 1, dot > path.lastIndexOf("/") ? dot : path.length);
  };
  const finish = async (commit: boolean) => {
    if (done || !input) return;
    done = true;
    const path = props.path;
    const to = cleanName(input.value);
    if (!commit || to === "" || to === path) {
      setRenaming(false);
      return;
    }
    if (!(await props.act.rename(path, to))) setRenaming(false);
  };
  return (
    <div class="assets-actions">
      <Show
        when={renaming()}
        fallback={
          <>
            <button type="button" onClick={start}>
              {S.assets.rename}
            </button>
            <button type="button" class="ghost danger" disabled={props.uses === undefined} onClick={() => props.uses !== undefined && props.act.trash(props.path, props.uses)}>
              {S.assets.trash}
            </button>
          </>
        }
      >
        <input
          type="text"
          class="assets-rename"
          aria-label={S.assets.rename}
          ref={(el) => {
            input = el;
            el.value = props.path;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) void finish(true);
            if (e.key === "Escape") void finish(false);
          }}
          onBlur={() => void finish(false)}
        />
      </Show>
    </div>
  );
}

/** 選択したファイルのプレビューと名前を表示する右ペイン上部ヘッダー。 */
function FileTop(props: { path: string; file: AssetFile | null; kind: string; url: string; comparing: boolean; act: AssetsActions }) {
  const T = S.assets;
  /** 一覧メタデータから寸法を取得できなかった画像について、ブラウザ読み込み完了後に取得した実解像度。 */
  const [natural, setNatural] = createSignal("");
  const media = () => mediaOf(props.path);
  const bgmAudio = () => props.kind === "bgm" && media() === "audio";
  const preview = () => {
    const path = props.path;
    if (isImage(path))
      return (
        <img
          src={props.url}
          alt=""
          onLoad={(e) => {
            if (!props.file?.width) setNatural(T.size(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight));
          }}
        />
      );
    if (media() === "audio") {
      let el: HTMLAudioElement | null = null;
      onCleanup(() => el?.pause());
      return <audio src={props.url} controls preload="metadata" ref={(node) => (el = node)} />;
    }
    if (media() === "video") {
      let el: HTMLVideoElement | null = null;
      onCleanup(() => el?.pause());
      return <video src={props.url} controls preload="metadata" ref={(node) => (el = node)} />;
    }
    return <span class="asset-glyph">{media() === "font" ? "Aa" : extOf(path)}</span>;
  };
  return (
    <div class="assets-detail-top">
      {/* モバイル版では詳細ペインが一覧下部に重なって領域を占めるため、閉じるボタンを設ける */}
      <button type="button" class="mb-pane-close" title={S.mobile.done} aria-label={S.mobile.done} onClick={() => props.act.select(null)}>
        <Icon name="close" />
      </button>
      {/* BGM は標準オーディオプレーヤーの代わりに詳細本文側へ波形・ループ編集パネルを表示する */}
      <Show when={!bgmAudio()}>
        <Show when={props.comparing} fallback={<div class="assets-preview">{preview()}</div>}>
          <AssetCompare path={props.path} url={props.url} adopt={(file) => props.act.adopt(props.kind, props.path, file)} />
        </Show>
      </Show>
      <div class="assets-detail-name">
        <h3 class="assets-title">{base(props.path)}</h3>
        <span class="assets-detail-size">{[props.file?.width && props.file.height ? T.size(props.file.width, props.file.height) : natural(), props.file && T.bytes(props.file.bytes)].filter(Boolean).join(S.listSep)}</span>
      </div>
    </div>
  );
}

/** 選択したファイルの詳細情報（パス・各種操作ボタン・参照箇所リスト）。 */
function FileBody(props: {
  file: AssetFile;
  kind: string;
  uses: AssetUse[] | undefined;
  why: ReturnType<typeof heavyReason>;
  wave: boolean;
  bgm: HTMLElement;
  comparing: boolean;
  setComparing(on: boolean): void;
  openCompress(): void;
  /** 「AI に相談」ボタンを表示するか（AI 有効時のみ `true`）。 */
  consult: boolean;
  act: AssetsActions;
}) {
  const T = S.assets;
  const useSiblings = createMemo(() => (props.uses ?? []).flatMap((u) => (u.in === "script" ? [u.file] : u.in === "text" ? [u.where] : [])));
  const [replaceDrop, setReplaceDrop] = createSignal(false);
  let replaceInput: HTMLInputElement | undefined;
  return (
    <>
      <Show when={props.wave}>{props.bgm}</Show>
      <p class="assets-path">{`${props.kind}/${props.file.path}`}</p>
      <Show when={props.why}>{(why) => <p class="assets-heavy">{T.heavyHere(T.heavyReason[why()]!)}</p>}</Show>
      <div class="assets-detail-acts">
        <Show when={props.consult}>
          <button type="button" class="assets-consult" onClick={() => props.act.consult(props.file.path)}>
            <Icon name="spark" />
            {S.agents.consult}
          </button>
          <button
            type="button"
            class={["assets-ai-replace", { "is-drop": replaceDrop() }]}
            title={T.aiReplaceHint}
            onDragOver={(e) => {
              if (!e.dataTransfer?.types.includes("Files")) return;
              e.preventDefault();
              e.stopPropagation();
              setReplaceDrop(true);
            }}
            onDragLeave={() => setReplaceDrop(false)}
            onDrop={(e) => {
              setReplaceDrop(false);
              const files = [...(e.dataTransfer?.files ?? [])];
              if (files.length === 0) return;
              e.preventDefault();
              e.stopPropagation();
              props.act.aiReplace(props.file.path, files);
            }}
            onClick={() => replaceInput?.click()}
          >
            <Icon name="spark" />
            {T.aiReplace}
          </button>
          <input
            ref={(el) => (replaceInput = el)}
            type="file"
            accept={acceptFor(props.kind)}
            hidden
            onChange={() => {
              const files = [...(replaceInput?.files ?? [])];
              if (replaceInput) replaceInput.value = "";
              if (files.length > 0) props.act.aiReplace(props.file.path, files);
            }}
          />
        </Show>
        <Show when={canCompressAsset(props.file.path) !== null}>
          <button type="button" class={props.why ? "assets-compress-btn is-heavy" : "ghost assets-compress-btn"} onClick={() => props.openCompress()}>
            {T.compress.open}
          </button>
        </Show>
        <Show when={isImage(props.file.path)}>
          <button type="button" class="ghost" aria-pressed={props.comparing ? "true" : "false"} onClick={() => props.setComparing(!props.comparing)}>
            {props.comparing ? T.compareClose : T.compareOpen}
          </button>
        </Show>
        <button type="button" class="ghost desktop-only" onClick={() => props.act.reveal(parent(props.file.path))}>
          {T.reveal}
        </button>
        {/* characters フォルダ内の立ち絵画像は、ここから直接キャラクター差分として登録できる */}
        <Show when={props.kind === "characters" && SPRITE_FILE.test(props.file.path)}>
          <button type="button" onClick={() => props.act.toVariant(props.file.path)}>
            {T.toVariant}
          </button>
        </Show>
        {/* プロジェクトプラグインが提供する素材別アクションボタン */}
        <For each={props.act.pluginActions(props.kind, props.file.path)}>
          {(b) => (
            <button type="button" class="ghost" onClick={() => b.run()}>
              {b.title}
            </button>
          )}
        </For>
      </div>
      <AssetActions path={props.file.path} uses={props.uses?.length} act={props.act} />
      <h4 class="assets-heading">{T.used}</h4>
      <Show
        when={props.uses?.length}
        fallback={<p class="assets-none">{props.uses ? T.unused : T.loadingUses}</p>}
      >
        <ul class="assets-uses">
          <For each={props.uses}>{(u) => <li>{useItem(u, props.act, useSiblings())}</li>}</For>
        </ul>
      </Show>
    </>
  );
}

/** 素材の参照箇所1件分のリスト項目（シナリオ行・キャスト定義・文字列一致・プロジェクト設定）。 */
function useItem(u: AssetUse, act: AssetsActions, siblings: readonly string[]): JSX.Element {
  const T = S.assets;
  if (u.in === "script")
    return (
      <button type="button" class="ghost" title={u.file} onClick={() => act.open(u.file, u.line)}>
        {middleTruncated(u.file, siblings)}
        <span class="assets-line">{S.map.line(u.line)}</span>
      </button>
    );
  if (u.in === "cast")
    return (
      <button type="button" class="ghost" onClick={() => act.openCast(u.who)}>
        {T.useCast(u.who)}
      </button>
    );
  if (u.in === "text") {
    const inner = (
      <>
        {middleTruncated(u.where, siblings)}
        <span class="assets-line">{S.map.line(u.line)}</span>
        <span class="assets-line">{T.textMatch}</span>
      </>
    );
    return u.scenario ? (
      <button type="button" class="ghost" title={`${u.where} — ${T.textMatchTitle}`} onClick={() => act.open(u.where, u.line)}>
        {inner}
      </button>
    ) : (
      <span title={`${u.where} — ${T.textMatchTitle}`}>{inner}</span>
    );
  }
  return <span>{T.useConfig(u.where)}</span>;
}
