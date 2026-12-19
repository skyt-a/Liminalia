import { createEffect, createSignal, flush, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { characterNote, thingRange, type ThingAskItem } from "./model/thing-ask.ts";
import { thumbUrl } from "./thumbs.ts";
import { applyHeadFrames, applyLayers, appearanceKey, folderOf, frameSize, normalizeKey, sanitizeFileBase, variantLayers, variantPreview, type Cast, type CastAppearance, type CastEntry, type CastFrame, type CastModel, type CastVariant } from "@liminalia/lang";
import { FACE_CROP, type CastUsage, type FaceCrop, type StudioState } from "../protocol.ts";
import { speakerLinesSource } from "./speaker-lines.tsx";
import type { HistorySource } from "./panes/history.tsx";
import type { Api } from "./api.ts";
import { modelFiles } from "./model/asset-kind.ts";
import { live2dNames, MODEL_PLUGINS, modelChoice, spineNames, variantModel } from "./model/cast-model.ts";
import { CAST_PART, castFolder, castPartText, fetchCastState, LAYERED_FILE, postCast, prepareVariants, SPRITE_FILE, spriteFileName, spriteUrl, uploadAsset, variantsFromImages, type CastState } from "./asset-import.ts";
import { pickImages } from "./variant-pick.tsx";
import { castIdFor } from "./model/cast-id.ts";
import { buildCharacterAiImportPrompt } from "./model/character-ai-import.ts";
import { buildCharacterAiReplacePrompt } from "./model/asset-ai-replace.ts";
import { castNameProblem } from "./model/name-rename.ts";
import { canPickAssetFiles, pickAssetFiles, type FilePick } from "./file-pick.ts";
import { CASTER_PAGE, type SpritePick } from "./cast-view.ts";
import { FACE_THUMB, type Look } from "./look.tsx";
import { HeadAlignOverlay, type HeadSource, type HeadTarget } from "./head-align.tsx";
import { PartsOverlay, type PartsSource, type PartsTarget } from "./parts-editor.tsx";
import { S, studioLanguage } from "./strings.ts";
import { errorText } from "./errors.ts";
import { askChoice, askConfirm } from "./confirm-dialog.tsx";
import { followChanges } from "./view-sources.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";
import type { StudioAssetRef } from "../plugin.ts";
import type { PluginAssetButton } from "./plugin-asset-actions.ts";
import { CharCtx, SORTS, speakerOf as speakerIn, type CharActions, type CharDeps, type CharMode, type CharSort, type ModelNames } from "./character-view/deps.ts";
import { CharacterScreen } from "./character-view/screen.tsx";
import { modelThumbnails } from "./character-view/model-thumbnails.ts";

export { CharacterScreen } from "./character-view/screen.tsx";

/** 同一オリジン `iframe` 内の立ち絵位置調整（Caster）画面が `window` に公開する操作インターフェース（`packages/web/src/caster/main.ts` の `expose`）。 */
interface CasterApi {
  dirty(): boolean;
  save(): Promise<void>;
  select(next: { who?: string; appearance?: string; variant?: string; position?: string }): void;
  reload(): void;
}

/** キャラクター画面が Studio 本体から受け取る依存オブジェクト。 */
export interface CharacterSource {
  api: Api;
  assetUrl(kind: string, path: string): string;
  /** シナリオのカーソル行で表示されている立ち絵情報を返す。 */
  current(): SpritePick | null;
  /** Studio 共通ショートカットキー処理（⌘1 など。Caster の `iframe` 内にフォーカスがある場合も転送し、処理されたら `true`）。 */
  key(e: KeyboardEvent): boolean;
  notify(text: string): void;
  /** キャスト設定変更後の通知コールバック（プロジェクト情報を再取得させる）。 */
  changed(): void;
  casterUrl?: string;
  /** キャラクターのテーマカラーと顔切り出し情報。 */
  look: Look;
  /** Studio 用メタデータ（`studio.json` の顔切り出し範囲など）を更新して保存する。 */
  updateStudioState(change: (state: StudioState) => void): Promise<StudioState>;
  /** シナリオの指定ファイル・行を開く（「台詞」タブの行クリック時）。 */
  open(file: string, line: number): void;
  /** `cast.json` の変更履歴モーダルを開く。 */
  history(source: HistorySource): void;
  /** AI 連携インターフェースを返す（AI 無効時は `null`。画面描画時点では初期化済み）。 */
  ai?(): CastAi | null;
  /** 指定立ち絵画像に対して表示するプロジェクトプラグインのアクション一覧（差分操作列に並べる）。 */
  pluginActions?(asset: StudioAssetRef): PluginAssetButton[];
}

/** キャラクター画面向け AI 連携インターフェース（`app/views-wiring.ts` が生成）。 */
export interface CastAi {
  /** 右側の AI サイドパネルが開いているか（上部バーの「右ペイン AI」ボタンと連動するリアクティブ Accessor）。 */
  sideOpen(): boolean;
  /** サブ画面右側に配置する AI サイドパネル（右ペインの AI と同じ会話を共有）。 */
  side(): JSX.Element;
  /** 現在選択中のキャラクターを AI 入力欄の選択ターゲットへ同期する（未選択時は `null`）。 */
  select(item: ThingAskItem | null): void;
  /** 指定キャラクターとの対話入力を右 AI パネルで開く（`cast.json` 未登録のキャラクターは開かず `false` を返す）。 */
  ask(id: string): boolean;
  /** 立ち絵画像を添付し、命名・配置・位置合わせ・`cast.json` 設定を行う依頼下書きを右 AI パネルで開く。 */
  importVariants(input: { thing?: ThingAskItem | null; files: readonly File[]; prompt: string }): void;
}

export interface CharacterView {
  view: BuiltinView;
  /** 指定キャスト（および立ち絵セット）を選択状態にする（素材画面の「キャラクター ○○」リンク等から遷移）。 */
  select(who: string, appearance?: string): void;
}

const SORT_KEY = "liminalia.studio.castSort";
const MODEL_LIST_LIMIT = 32;

function storedSort(): CharSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return (SORTS as readonly string[]).includes(v ?? "") ? (v as CharSort) : "most";
  } catch {
    return "most";
  }
}

function storeSort(sort: CharSort): void {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    // localStorage が利用できない環境でもメモリ上での並べ替えは動作させる
  }
}

/**
 * Studio 標準の「キャラクター」タブ。
 * - 「設定」: `cast.json` のキャラクター一覧と、表示名・キャラクター ID・テーマカラー・立ち絵セット・表情差分・口パク・まばたき設定を編集する。
 *   ID や話者名を変更するとシナリオ内の参照も一括更新する。画像をドロップすると基準差分の枠に合わせて新規差分を追加する。
 * - 「台詞」: 選択中キャラクターの全シナリオ内台詞一覧を検索・ジャンプする。
 * - 「位置」: 立ち絵位置調整（Caster）画面（`/__liminalia/cast`）を `iframe` で埋め込む。
 * 保存処理は Caster と同じ API（`POST /__liminalia/api/cast`）を経由するため、インポート元への書き戻しや履歴保存も共通で行われる。
 * UI は Solid コンポーネント群（`character-view/`）で描画し、内部状態の更新完了後にまとめて描画用 Signal へ反映することで読み込み途中の半端な表示を防ぐ。
 */
export function characterView(src: CharacterSource): CharacterView {
  /** 画面マウント後に内部コンポーネントからキャラクター選択ハンドラを受け取る変数。 */
  let selector: ((who: string, appearance?: string) => void) | null = null;
  const screen: Screen = { component: (p) => <CastScreen screen={p} src={src} selector={(f) => (selector = f)} />, class: ["chars-view"] };
  const view: BuiltinView = {
    id: "cast",
    title: S.castView,
    screen,
  };
  return {
    view,
    select(name, set) {
      selector?.(name, set);
    },
  };
}

/** キャラクター画面のルートコンポーネント（`section.view-surface.chars-view`）。`selector` 経由で外部からのキャラクター選択を受け付ける。 */
export function CastScreen(props: { screen: ScreenProps; src: CharacterSource; selector(select: (who: string, appearance?: string) => void): void }) {
  const src = props.src;
  const ctx = props.screen;
  let state: CastState | null = null;
  let usage: CastUsage = { cast: {}, speakers: {} };
  /** `image/` フォルダ内の画像一覧（名前欄やメッセージ枠画像の選択肢用）。 */
  let images: string[] = [];
  /** `characters/` 内のモデルファイル一覧（Live2D の `.model3.json`、Spine の `.skel` / `.json`）。 */
  let models: { live2d: string[]; spine: string[] } = { live2d: [], spine: [] };
  /** 立ち絵モデル描画プラグイン（`live2d`・`spine`）のうちプロジェクトに導入済みのもの。 */
  let modelPlugins = new Set<string>();
  /**
   * モデルファイル（`"種類 パス"`）ごとの選択可能な表情・モーション・スキン名マップ。解析非対応ファイル（Spine `.skel` や存在しないファイル）は `null`。
   * 素材に変更がない間はキャスト保存後も保持する。更新時は変更検知のため新しい `Map` インスタンスに差し替える。
   */
  let modelNames: ModelNames = new Map();
  const namesLoading = new Map<string, AbortController>();
  let modelRevision: number | undefined;
  let loadRevision = 0;
  onCleanup(() => {
    loadRevision++;
    for (const request of namesLoading.values()) request.abort();
  });
  /** キャラクター ID ごとの制作メモ（`.liminalia/studio.json` の `castNotes`）。 */
  let notes: Record<string, string> = {};
  /** 現在選択中のキャラクター ID（キャストキー）。 */
  let who: string | null = null;
  let appearance: string | null = null;
  let variant: string | null = null;
  let mode: CharMode = "manage";
  let sort: CharSort = storedSort();
  let frame: HTMLIFrameElement | null = null;
  /** `cast.json` 更新処理の直列化キュー（保存途中の編集を取りこぼさず順番に書き込む）。 */
  let queue: Promise<unknown> = Promise.resolve();
  /** 「頭のサイズを揃える」実行前のフレーム情報（直後の取り消し用）。 */
  let headUndo: { who: string; frames: Record<string, CastFrame | undefined> } | null = null;

  // UI コンポーネントが購読する描画用 Signal 群（状態確定時に上の内部変数から一括反映する）
  const [stateView, setStateView] = createSignal<CastState | null>(null);
  const [usageView, setUsageView] = createSignal<CastUsage>(usage);
  const [imagesView, setImagesView] = createSignal<readonly string[]>(images);
  const [modelsView, setModelsView] = createSignal<{ live2d: readonly string[]; spine: readonly string[] }>(models);
  const [namesView, setNamesView] = createSignal<ModelNames>(modelNames);
  const [whoView, setWhoView] = createSignal<string | null>(null);
  const [appearanceView, setAppearanceView] = createSignal<string | null>(null);
  const [variantView, setVariantView] = createSignal<string | null>(null);
  const [thumbnailVisible, setThumbnailVisible] = createSignal(false);
  const [thumbnails, setThumbnails] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [modeView, setModeView] = createSignal<CharMode>(mode);
  const [bodyModeView, setBodyModeView] = createSignal<CharMode>(mode);
  const [sortView, setSortView] = createSignal<CharSort>(sort);
  const [headUndoView, setHeadUndoView] = createSignal<string | null>(null);
  const [addingView, setAddingView] = createSignal(false);
  const [listRev, setListRev] = createSignal(0);
  const [framed, setFramed] = createSignal(false);
  const [shown, setShown] = createSignal(false);
  /** メモ更新時にインクリメントするリビジョン番号（AI 入力欄ターゲットの補足テキスト再構築用）。 */
  const [noteRev, setNoteRev] = createSignal(0);
  const ai = src.ai?.() ?? null;
  /** 選択中キャラクターの AI 入力欄ターゲット（未選択時は `null`）。台詞箇所は非同期取得後に追記する。 */
  let thing: ThingAskItem | null = null;

  let list: HTMLElement | null = null;
  let body: HTMLElement | null = null;
  /** 右ペインのスクロール位置（パネル再構築時の復元用）。 */
  let bodyTop = 0;

  const says = speakerLinesSource({ load: (speakers) => src.api.speakerLines(speakers), open: (file, line) => src.open(file, line) });

  /** `cast.json` の変更履歴を比較し、選択した世代の `cast` と `speakers` へ復元する（通常の保存と同じ API を経由）。 */
  function openHistory(): void {
    let current = "";
    src.history({
      file: "cast",
      title: "cast.json",
      list: async () => {
        current = (await src.api.castBackup("current").catch(() => ({ text: "" }))).text;
        return src.api.castBackups();
      },
      item: (id) => src.api.castBackup(id),
      current: () => current,
      locked: () => null,
      restore: async (text) => {
        let old: { speakers?: unknown; cast?: unknown };
        try {
          old = JSON.parse(text) as { speakers?: unknown; cast?: unknown };
        } catch {
          throw S.cast.historyBad;
        }
        if (!old.cast || typeof old.cast !== "object") throw S.cast.historyBad;
        const ok = await save((f) => {
          f.cast = old.cast as Cast;
          if (Array.isArray(old.speakers)) f.speakers = old.speakers.filter((x): x is string => typeof x === "string");
        });
        if (!ok) throw S.history.restoreFailed;
        current = (await src.api.castBackup("current")).text;
        await load();
      },
    });
  }

  /** パーツ合成モーダルの対象情報（`null` なら非表示、新しいオブジェクトをセットすると開き直す）。 */
  const [partsTarget, setPartsTarget] = createSignal<PartsTarget | null>(null, { ownedWrite: true });
  /** パーツ合成モーダルが開いているか（クローズ判定用。同一 tick 内の Signal 更新遅延を避けるためプリミティブ変数でも保持）。 */
  let partsOpen = false;
  const partsSource: PartsSource = {
    save: (mutate) => save((f) => mutate(f.cast)),
    upload: (path, file) => upload(path, file),
    url: (path) => url(path),
    folder: (key) => folderFor(key),
    notify: (text) => src.notify(text),
  };
  /** パーツ合成モーダルを閉じた際の処理（モーダル内で選択していた差分をメイン画面にも反映）。 */
  function closeParts(picked: string | null): void {
    if (!partsOpen) return;
    partsOpen = false;
    setPartsTarget(null);
    variant = picked;
    setVariantView(variant);
  }

  /** 「頭のサイズを揃える」モーダルの対象キャラクター（`null` なら非表示、再設定時に画像を再読み込み）。 */
  const [headTarget, setHeadTarget] = createSignal<HeadTarget | null>(null, { ownedWrite: true });
  const headSource: HeadSource = {
    url: (path) => url(path),
    marks: () => src.look.heads,
    saveMarks: async (marks) => {
      await src.updateStudioState((st) => {
        st.heads = { ...st.heads, ...marks };
      });
    },
    notify: (text) => src.notify(text),
    apply: async (frames) => {
      const target = who;
      if (!target) return false;
      let before: Record<string, CastFrame | undefined> = {};
      const ok = await save((f) => {
        const entry = f.cast[target];
        if (!entry?.appearances) return false;
        before = applyHeadFrames(entry, frames);
      });
      if (ok) {
        headUndo = { who: target, frames: before };
        setHeadUndoView(target);
      }
      return ok;
    },
  };

  async function undoHead(): Promise<void> {
    const undo = headUndo;
    if (!undo) return;
    const ok = await save((f) => {
      const set = f.cast[undo.who]?.appearances;
      if (!set) return false;
      for (const [key, frame] of Object.entries(undo.frames)) {
        const v = set[key.slice(0, key.indexOf("/"))]?.variants[key.slice(key.indexOf("/") + 1)];
        if (!v) continue;
        if (frame) v.frame = frame;
        else delete v.frame;
      }
    });
    if (ok) {
      headUndo = null;
      src.notify(S.cast.head.undone);
      setHeadUndoView(null);
    }
  }

  const casterApi = () => (frame?.contentWindow as (Window & { __liminaliaCaster?: CasterApi }) | null)?.__liminaliaCaster ?? null;
  const fail = (e: unknown) => src.notify(S.cast.failed(errorText(e)));
  const url = (path: string, v?: CastVariant) => spriteUrl(src.assetUrl, path, v);
  const fetchState = fetchCastState;

  async function load(): Promise<void> {
    const revision = ++loadRevision;
    try {
      // 位置調整（Caster）画面に未保存の変更があれば先に保存する（再読み込みで失われるのを防ぐため）
      const caster = casterApi();
      if (caster?.dirty()) await caster.save();
      // 素材一覧やプラグイン一覧の取得に失敗しても画面自体は表示する（ファイル候補やプラグイン案内を省略するのみ）
      const [read, currentUsage, studio, listed, plugins] = await Promise.all([fetchState(), src.api.castUsage(), src.api.studioState(), src.api.assetList().catch(() => []), src.api.plugins().catch(() => null)]);
      if (revision !== loadRevision) return;
      usage = currentUsage;
      state = read;
      images = listed.find((f) => f.kind === "images")?.files.map((x) => x.path) ?? [];
      const characters = listed.find((f) => f.kind === "characters");
      models = modelFiles(characters?.files.map((x) => x.path) ?? []);
      modelPlugins = new Set((plugins?.plugins ?? []).flatMap((p) => MODEL_PLUGINS.filter((kind) => p.name === `liminalia-${kind}` || p.spec.replace(/\/+$/, "").endsWith(`/${kind}`))));
      notes = studio.castNotes ?? {};
      // 保存やシナリオの変更通知で同一モデルの候補を一度空にすると、連続操作が途切れる。
      // 同じサイズ・日時で上書きされたファイルも監視イベントで無効化する。
      if (characters?.revision === undefined || characters.revision !== modelRevision) {
        for (const request of namesLoading.values()) request.abort();
        namesLoading.clear();
        modelNames = new Map();
      } else if ([...modelNames.values()].includes(null)) {
        // 取得に失敗したモデルは次の読み込みで再試行する。
        modelNames = new Map([...modelNames].filter(([, names]) => names));
      }
      modelRevision = characters?.revision;
    } catch (e) {
      if (revision !== loadRevision) return;
      fail(e);
      return;
    }
    normalizeSelection();
    // 取得完了したデータを描画用 Signal へ一括反映する
    setUsageView(usage);
    setImagesView(images);
    setModelsView(models);
    setNamesView(modelNames);
    drawn();
  }

  /** 指定キャストに対応する台詞の話者名を返す（未設定時は `null`）。 */
  const speakerOf = (key: string, entry: CastEntry): string | null => speakerIn(state!.file.speakers, key, entry);

  function normalizeSelection(): void {
    if (!state) return;
    const cast = state.file.cast;
    if (who !== null && !cast[who]) who = null;
    who ??= Object.keys(cast)[0] ?? null;
    const entry = who ? cast[who] : undefined;
    if (!entry) {
      appearance = variant = null;
      return;
    }
    if (!appearance || !entry.appearances[appearance]) appearance = Object.keys(entry.appearances).length ? appearanceKey(entry) : null;
    const variants = appearance ? entry.appearances[appearance]!.variants : {};
    if (variant && !variants[variant]) variant = null;
  }

  /**
   * `cast.json` を更新して保存する。`mutate` が `false` を返した場合は書き込みをスキップする。
   * 外部変更との競合時は最新を再読み込みして通知する。保存成功時はこの画面の ⌘Z 履歴に前後状態を記録する
   * （画像アップロードと1つの Undo 単位にまとめる場合は呼び出し側で `undo()` で囲む）。
   */
  function save(mutate: (file: { speakers: string[]; cast: Cast }) => boolean | void): Promise<boolean> {
    return undo(() => saveNow(mutate));
  }

  /**
   * 画像追加と `cast.json` 更新を1つの ⌘Z 操作にグループ化して直列実行する。
   * コールバック内ではデッドロックを避けるため `save` ではなく `saveNow` を呼ぶこと。
   */
  function undo<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(() => src.api.undoGroup("cast", undefined, run, []));
    // 先行する操作が失敗しても後続キューが詰まらないようにする（エラー自体は呼び出し元へ伝播させる）
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function saveNow(mutate: (file: { speakers: string[]; cast: Cast }) => boolean | void): Promise<boolean> {
    if (!state) return false;
    try {
      const caster = casterApi();
      if (caster?.dirty()) {
        await caster.save();
        state = await fetchState();
      }
      const before = state.file;
      const next = structuredClone(state.file);
      if (mutate(next) === false) return false;
      const data = await postCast(next, state.version);
      if (data.status === 409) {
        src.notify(S.cast.conflict);
        await load();
        return false;
      }
      if (data.error) throw new Error(data.error);
      // 保存前の読み込み応答で現在の版を上書きしない。
      loadRevision++;
      state = { ...state, file: { ...state.file, ...next }, version: data.version ?? state.version };
      // 保存後に別のエディタで更新された版は、自分の Undo や次の書き込みの基準にしない。
      const after = await fetchState().catch(() => null);
      const saved = after && after.version === data.version ? after.file : next;
      if (after && after.version === data.version) state = after;
      src.api.noteChange({ file: CAST_PART, before: castPartText(before), after: castPartText(saved), depth: null });
      for (const n of data.notes ?? []) src.notify(n);
      casterApi()?.reload();
      src.changed();
      normalizeSelection();
      drawn();
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  // ---- 描画状態の同期 ----

  /** 現在選択中のキャラクター・立ち絵セット・差分を描画用 Signal に反映する。 */
  function showPick(): void {
    setWhoView(who);
    setAppearanceView(appearance);
    setVariantView(variant);
  }

  /**
   * `cast.json` の読み込み・保存完了後に、最新のキャスト状態と選択状態を描画用 Signal へ反映し、新規追加フォームを閉じてパーツ合成画面も同期する。
   * 一覧スクロールや右ペインの台詞一覧・モデル情報取得はリアクティブ effect 側が処理する。
   */
  function drawn(): void {
    setAddingView(false);
    setStateView(state);
    setBodyModeView(mode);
    showPick();
  }

  // 右ペインの表示対象が変わったら、台詞一覧の再取得と立ち絵モデルのパーツ名読み込みを行う
  createEffect(
    () => ({ state: stateView(), who: whoView(), mode: modeView(), appearance: appearanceView(), variant: variantView(), usage: usageView(), names: namesView() }),
    (now) => {
      if (!now.state || now.who === null) return;
      const entry = now.state.file.cast[now.who];
      if (!entry) return;
      if (now.mode === "lines") {
        // 話者名の解決は一覧の台詞数集計（saysOf）と同じルールを使い、描画確定後に台詞一覧を再取得する
        const key = now.who;
        const speakers = Object.keys(now.usage.speakers).filter((speaker) => speakerIn(now.state!.file.speakers, key, entry) === speaker || src.look.castOf(speaker) === key);
        queueMicrotask(() => void says.show(speakers));
        return;
      }
      const v = now.appearance && now.variant ? entry.appearances[now.appearance]?.variants[now.variant] : undefined;
      const m = v ? variantModel(entry.model, v) : null;
      if (!m) return;
      const file = typeof m.src === "string" ? m.src : "";
      const id = `${m.type} ${file}`;
      if (!now.names.has(id) && file) void loadModelNames(m.type, file, id);
    },
  );

  // 選択中キャラクターを AI 入力欄の「現在の選択」ターゲットへ同期する。台詞全文の検索は時間がかかるため、
  // まず立ち絵参照行だけで即座にターゲットを構築し、台詞取得完了後に差し替える
  let thingAsked = 0;
  createEffect(
    () => (ai ? { state: stateView(), who: whoView(), usage: usageView(), rev: noteRev() } : null),
    (now) => {
      if (!ai || !now) return;
      const mine = ++thingAsked;
      const key = now.who;
      const entry = now.state && key !== null ? now.state.file.cast[key] : undefined;
      if (!now.state || key === null || !entry) {
        thing = null;
        return ai.select(null);
      }
      const display = speakerIn(now.state.file.speakers, key, entry);
      const lines = now.usage.cast[key] ?? [];
      const make = (says: readonly { file: string; line: number }[]): ThingAskItem => {
        const range = thingRange(says.length > 0 ? says : lines);
        return {
          kind: "character",
          key: `character:${key}`,
          label: display ?? key,
          face: key,
          note: characterNote({ id: key, display, memo: notes[key] ?? "", says, lines }),
          ...(range ? { range } : {}),
          ref: { kind: "character", id: key, ...(display && display !== key ? { name: display } : {}) },
        };
      };
      thing = make([]);
      ai.select(thing);
      const speakers = Object.keys(now.usage.speakers).filter((speaker) => display === speaker || src.look.castOf(speaker) === key);
      if (speakers.length === 0) return;
      void src.api.speakerLines(speakers).then(
        (says) => {
          if (mine !== thingAsked) return;
          thing = make(says.map((s) => ({ file: s.file, line: s.line })));
          ai.select(thing);
        },
        // 台詞取得に失敗した場合は立ち絵参照行のみでターゲットを維持する
        () => undefined,
      );
    },
  );

  // 右ペインの DOM が再構築されてもスクロール位置を維持する
  createEffect(
    () => [stateView(), whoView(), appearanceView(), variantView(), bodyModeView(), usageView(), imagesView(), modelsView(), namesView(), headUndoView()],
    () => {
      if (body && body.scrollTop !== bodyTop) body.scrollTop = bodyTop;
    },
  );

  let thumbnailWork: AbortController | undefined;
  onCleanup(() => thumbnailWork?.abort());
  createEffect(
    () => ({ state: stateView(), who: whoView(), appearance: appearanceView(), mode: bodyModeView(), visible: thumbnailVisible() }),
    ({ state, who, appearance, mode, visible }) => {
      thumbnailWork?.abort();
      setThumbnails(new Map());
      if (!state || !who || !appearance || !visible || mode !== "manage") return;
      const entry = state.file.cast[who];
      const set = entry?.appearances[appearance];
      if (!set) return;
      const targets = Object.entries(set.variants).flatMap(([name, variant]) => {
        const model = variantModel(entry.model, variant);
        if (!model || !modelPlugins.has(model.type) || typeof model.src !== "string" || !model.src) return [];
        const frame = variant.frame;
        const image = frame ? "" : variantPreview(set, variant);
        return [{ who, appearance, name, variant: { image, model, ...(frame ? { frame: frameSize(frame) } : {}) } }];
      });
      if (targets.length === 0) return;
      thumbnailWork = new AbortController();
      void modelThumbnails(src.api, targets, (name, png) => setThumbnails((prev) => new Map(prev).set(name, png)), thumbnailWork.signal);
    },
  );

  // 一覧再描画時に選択中のキャラクターが表示領域に入るようスクロールする
  createEffect(
    () => [stateView(), whoView(), sortView(), listRev()],
    () => {
      list?.querySelector(".chars-item.on")?.scrollIntoView({ block: "nearest" });
    },
  );

  /** モデルファイルから表情・モーション等の候補名を読み込み、完了後に再描画する（`.skel` や読み込み失敗時は `null`）。 */
  async function loadModelNames(type: string, file: string, id: string): Promise<void> {
    if (namesLoading.has(id)) return;
    const request = new AbortController();
    namesLoading.set(id, request);
    let names: Record<string, string[]> | null = null;
    try {
      if (type === "live2d" || file.toLowerCase().endsWith(".json")) {
        const res = await fetch(src.assetUrl("characters", file), { signal: request.signal, cache: "reload" });
        if (res.ok) {
          const json = (await res.json()) as unknown;
          if (type === "live2d") {
            const n = live2dNames(json);
            names = { expression: n.expressions, motion: n.motions };
          } else {
            const n = spineNames(json);
            names = { animation: n.animations, skin: n.skins };
          }
        }
      }
    } catch (e) {
      // 解析できないモデルファイルは自由入力欄にフォールバックする（実際のモデルエラーはゲーム実行時と構文チェックが報告する）
      if (!request.signal.aborted) console.warn(`${file} の名前を読めません: ${errorText(e)}`);
    }
    if (request.signal.aborted) return;
    namesLoading.delete(id);
    const next = new Map(modelNames).set(id, names);
    if (next.size > MODEL_LIST_LIMIT) next.delete(next.keys().next().value!);
    modelNames = next;
    setNamesView(modelNames);
  }

  // ---- 編集アクション ----

  /** 新規キャラクターを追加する（追加フォームの確定処理）。重複エラー時は修正対象フィールド（`"name"` または `"id"`）を返す。 */
  async function addCast(display: string, id: string): Promise<"name" | "id" | null> {
    if (!state) return null;
    const taken = () => new Set([...Object.keys(state!.file.cast), ...state!.file.speakers]);
    if (display === "") return "name";
    if (castNameProblem(display)) {
      src.notify(S.cast.badName(display));
      return "name";
    }
    const key = id || castIdFor(display, taken());
    if (!key || castNameProblem(key)) {
      src.notify(S.cast.badName(key ?? display));
      return "id";
    }
    if (key in state.file.cast) {
      src.notify(S.cast.nameTaken(key));
      return "id";
    }
    const ok = await save((f) => {
      f.cast[key] = { ...(display !== key ? { speaker: display } : {}), defaultAppearance: "default", appearances: { default: { variants: {} } } };
      if (!f.speakers.includes(display)) f.speakers.push(display);
    });
    if (ok) {
      ctx.remember();
      who = key;
      appearance = "default";
      variant = null;
      drawn();
    }
    return null;
  }

  /** キャラクター ID または表示名を変更し、全シナリオ内の参照も一括置換する。 */
  async function rename(kind: "cast" | "speaker", name: string, to: string): Promise<void> {
    if (to === name) return;
    try {
      const caster = casterApi();
      if (caster?.dirty()) await caster.save();
      // 表示名がキャラクター ID と同一（ID をそのまま話者名に使っている状態）なら、表示名も同時に変更するか確認する
      const entry = state?.file.cast[name];
      const sameName = kind === "cast" && !!entry && speakerOf(name, entry) === name && !state!.file.speakers.includes(to);
      const choice = sameName ? await askChoice(S.cast.renameSpeakerToo(name, to), [{ label: S.cast.renameIdOnly, value: "id" }, { label: S.cast.renameBoth, value: "both" }]) : "id";
      if (choice === null) return;
      const both = choice === "both";
      // 表示名も同時変更する場合は開発サーバー側で単一トランザクションとして一括更新し、⌘Z 1回で戻せるようにする
      const r = await src.api.renameCast({ kind, from: name, to, ...(both ? { speakerToo: true } : {}) });
      src.notify(S.cast.renamed(r.files.length));
      if (kind === "cast" && who === name) who = to;
      casterApi()?.reload();
      src.changed();
      await load();
    } catch (e) {
      fail(e);
    }
  }

  /** キャラクターの制作メモを保存する（変更がない場合はスキップ）。 */
  function setNote(key: string, text: string): void {
    if (text === (notes[key] ?? "")) return;
    if (text) notes[key] = text;
    else delete notes[key];
    src
      .updateStudioState((st) => {
        const next = { ...(st.castNotes ?? {}) };
        if (text) next[key] = text;
        else delete next[key];
        st.castNotes = next;
      })
      .then((st) => {
        notes = st.castNotes ?? {};
        setNoteRev((n) => n + 1);
      })
      .catch(fail);
  }

  async function addAppearance(key: string, entry: CastEntry, raw: string): Promise<void> {
    const name = normalizeKey(raw);
    if (!name || entry.appearances[name]) {
      src.notify(name ? S.cast.nameTaken(name) : S.cast.badName(raw));
      return;
    }
    const ok = await save((f) => {
      const e = f.cast[key]!;
      e.appearances[name] = { variants: {} };
      e.defaultAppearance ??= name;
    });
    if (ok) {
      appearance = name;
      variant = null;
      showPick();
    }
  }

  async function removeAppearance(key: string, name: string, count: number): Promise<void> {
    if (!(await askConfirm(S.cast.removeAppearanceConfirm(name, count)))) return;
    void save((f) => {
      const e = f.cast[key]!;
      delete e.appearances[name];
      if (e.defaultAppearance === name) {
        const first = Object.keys(e.appearances)[0];
        if (first) e.defaultAppearance = first;
        else delete e.defaultAppearance;
      }
    }).then((ok) => {
      if (ok) {
        appearance = null;
        normalizeSelection();
        showPick();
      }
    });
  }

  async function renameVariant(key: string, app: string, name: string, raw: string): Promise<void> {
    const to = normalizeKey(raw);
    if (!to || to === name) return;
    const ok = await save((f) => {
      const variants = f.cast[key]!.appearances[app]!.variants;
      if (variants[to]) {
        src.notify(S.cast.nameTaken(to));
        return false;
      }
      // オブジェクト内のキー順序を維持したまま差分名だけを差し替える
      const entries = Object.entries(variants);
      for (const k of Object.keys(variants)) delete variants[k];
      for (const [k, value] of entries) variants[k === name ? to : k] = value;
      const set = f.cast[key]!.appearances[app]!;
      if (set.defaultVariant === name) set.defaultVariant = to;
    });
    if (ok) {
      variant = to;
      showPick();
    }
  }

  async function removeVariant(key: string, app: string, name: string): Promise<void> {
    if (!(await askConfirm(S.cast.removeVariantConfirm(name)))) return;
    void save((f) => {
      const set = f.cast[key]!.appearances[app]!;
      delete set.variants[name];
      if (set.defaultVariant === name) delete set.defaultVariant;
    }).then((ok) => {
      if (ok) {
        variant = null;
        showPick();
      }
    });
  }

  async function removeCast(key: string, speaker: string | null, lines: number): Promise<void> {
    if (!(await askConfirm(S.cast.removeConfirm(key, lines)))) return;
    void save((f) => {
      delete f.cast[key];
      // どこからも発話されておらず他キャストも参照していない話者名は speakers 配列からも削除する
      if (speaker && !(usage.speakers[speaker] ?? 0) && !Object.values(f.cast).some((c) => c.speaker === speaker)) f.speakers = f.speakers.filter((s) => s !== speaker);
    });
  }

  /** 立ち絵モデル種別（通常画像 / Live2D / Spine）を切り替える。必要なプラグインやモデルファイルが未導入なら保存せず導入手順を通知する。 */
  function setModel(key: string, next: string): boolean {
    const name = S.cast.models[next] ?? next;
    const choice = modelChoice(next, { installed: modelPlugins, files: models });
    if (choice.write === null) {
      if (choice.notice) src.notify(choice.notice === "no-plugin" ? S.cast.modelNoPlugin(name) : S.cast.modelNoFile(name));
      return false;
    }
    const write = choice.write;
    void save((f) => {
      const e = f.cast[key]!;
      if (write === "remove") delete e.model;
      else e.model = write;
    });
    return true;
  }

  function setModelFile(key: string, model: CastModel, path: string): void {
    const kind = model.type as "live2d" | "spine";
    void save((f) => {
      const e = f.cast[key]!;
      if (e.model?.type !== kind) return false;
      e.model = { ...e.model, src: path };
      if (kind === "spine") delete e.model.atlas;
    });
  }

  /** 顔の切り出し範囲を `studio.json` に保存し、左一覧の顔アイコンと差分グリッドのみ再描画する（ドラッグ中のプレビューを維持するため右ペイン全体は再構築しない）。 */
  async function storeFace(key: string, next: FaceCrop | null): Promise<void> {
    await src.updateStudioState((st) => {
      const faces = { ...(st.faces ?? {}) };
      if (next) faces[key] = { x: Math.round(next.x * 10) / 10, y: Math.round(next.y * 10) / 10, size: Math.round(next.size) };
      else delete faces[key];
      st.faces = faces;
    });
    // 追加フォームを閉じ、左一覧の顔アイコンを再描画する
    setAddingView(false);
    setListRev((n) => n + 1);
    for (const el of body?.querySelectorAll<HTMLElement>(".chars-variant-image[data-image]") ?? []) void Promise.all((JSON.parse(el.dataset.image!) as string[]).map((u) => thumbUrl(u, FACE_THUMB))).then((small) => (el.style.background = faceCss(key, small)));
  }

  /** 顔アイコン切り出し用の CSS `background` 指定を生成する（`studio.json` の保存値があれば使用し、なければ既定範囲）。 */
  function faceCss(key: string, images: readonly string[], crop: FaceCrop = src.look.faces[key] ?? FACE_CROP): string {
    return `${images.map((image) => `url("${image}") ${crop.x}% ${crop.y}% / ${crop.size}% auto no-repeat`).join(", ")}, var(--who-soft, var(--bg3))`;
  }

  /** 差分の画像 URL 配列を返す（パーツ合成立ち絵の場合は手前のレイヤーから順に並べる: CSS 複数背景は先頭が最前面）。 */
  function pictureUrls(a: CastAppearance | undefined, v: CastVariant): string[] {
    const layers = variantLayers(a, v);
    return layers ? layers.map((path) => url(path)).reverse() : [url(variantPreview(a, v), v)];
  }

  // ---- 立ち絵画像の追加・インポート ----

  /** 指定キャストの立ち絵画像を格納するサブフォルダを返す（既存差分のフォルダ、なければキャスト ID）。 */
  const folderFor = (key: string) => castFolder(key, state!.file.cast[key]!);

  /** `characters/` フォルダへ画像をアップロードする（同名ファイルがある場合は上書き確認し、キャンセル時は `null`）。 */
  const upload = async (path: string, file: File) => (await uploadAsset(src.api, "characters", path, file))?.path ?? null;

  const fileName = spriteFileName;

  /**
   * 画像ファイル選択ダイアログを開く（デスクトップ版では `characters/` 配下の該当キャストフォルダまたは前回選択フォルダを初期表示: `./file-pick.ts`）。
   * ブラウザ版では隠し `<input type="file">` をクリックして選択させる。
   */
  async function chooseFiles(input: HTMLInputElement, pick: FilePick, take: (files: File[]) => Promise<void>): Promise<void> {
    if (!canPickAssetFiles()) {
      input.click();
      return;
    }
    let files: File[] | undefined;
    try {
      files = await pickAssetFiles(pick);
    } catch (e) {
      fail(e);
      return;
    }
    if (files === undefined) input.click();
    else if (files.length > 0) await take(files);
  }

  /** すでに `characters/` 素材フォルダにある画像を選択し、現在の立ち絵セットの差分として登録する（ファイルコピーは行わない）。 */
  async function addFromAssets(key: string, app: string): Promise<void> {
    if (!state) return;
    let files: string[];
    try {
      files = ((await src.api.assetList()).find((f) => f.kind === "characters")?.files ?? []).map((x) => x.path).filter((p) => SPRITE_FILE.test(p));
    } catch (e) {
      fail(e);
      return;
    }
    // 各画像をすでに使用しているキャストを記録し、現在の立ち絵セットに登録済みの画像は候補から除外する
    const users = new Map<string, string>();
    const here = new Set(Object.values(state.file.cast[key]?.appearances[app]?.variants ?? {}).map((v) => v.image));
    for (const [k, entry] of Object.entries(state.file.cast)) for (const a of Object.values(entry.appearances)) for (const v of Object.values(a.variants)) if (!users.has(v.image)) users.set(v.image, k);
    const folder = folderFor(key);
    const mine = (p: string) => folder !== "" && p.startsWith(`${folder}/`);
    // 該当キャストのフォルダ内の画像 → 未使用画像 → その他画像の順で優先表示する
    const choices = files
      .filter((p) => !here.has(p))
      .sort((a, b) => Number(mine(b)) - Number(mine(a)) || Number(users.has(a)) - Number(users.has(b)) || a.localeCompare(b, "ja"))
      .map((p) => ({ path: p, url: url(p), ...(users.has(p) ? { note: S.cast.pickUsedBy(users.get(p)!) } : {}) }));
    if (choices.length === 0) {
      src.notify(S.cast.pickNone);
      return;
    }
    const paths = await pickImages(S.cast.pickTitle(key), choices);
    if (!paths || paths.length === 0 || !state) return;
    await undo(async () => {
      const added = await variantsFromImages({ assetUrl: src.assetUrl, cast: state!.file.cast, screen: state!.project.screen, key, app, paths });
      if (added.length === 0) return;
      const ok = await saveNow((f) => {
        const variants = f.cast[key]!.appearances[app]!.variants;
        for (const a of added) variants[a.key] = a.variant;
      });
      if (ok) {
        src.notify(S.cast.added(added.length));
        variant = added.length === 1 ? added[0]!.key : variant;
        showPick();
      }
    });
  }

  function addVariants(key: string, app: string, files: File[]): Promise<void> {
    return undo(() => addVariantsNow(key, app, files));
  }

  function aiImportVariants(key: string, app: string, files: File[]): void {
    if (!ai || !state) return;
    const images = files.filter((f) => SPRITE_FILE.test(f.name) || f.type.startsWith("image/"));
    if (images.length === 0) {
      src.notify(S.cast.aiImportNeedImage);
      return;
    }
    const entry = state.file.cast[key];
    const targetApp = entry?.appearances[app];
    if (!entry || !targetApp) return;
    const prompt = buildCharacterAiImportPrompt({
      characterId: key,
      displayName: speakerOf(key, entry),
      appearanceKey: app,
      appearanceLabel: targetApp.label,
      folder: folderFor(key),
      screen: state.project.screen,
      appearance: targetApp,
      fileNames: images.map((f) => f.name),
      lang: studioLanguage(),
    });
    const pinned = thing && thing.key === `character:${key}` ? thing : null;
    ai.importVariants({ thing: pinned, files: images, prompt });
  }

  function aiReplaceVariant(key: string, app: string, name: string, files: File[]): void {
    if (!ai || !state) return;
    const images = files.filter((f) => SPRITE_FILE.test(f.name) || f.type.startsWith("image/"));
    if (images.length === 0) {
      src.notify(S.cast.aiImportNeedImage);
      return;
    }
    const entry = state.file.cast[key];
    const targetApp = entry?.appearances[app];
    const targetVariant = targetApp?.variants[name];
    if (!entry || !targetApp || !targetVariant) return;
    const prompt = buildCharacterAiReplacePrompt({
      characterId: key,
      displayName: speakerOf(key, entry),
      appearanceKey: app,
      appearanceLabel: targetApp.label,
      variantKey: name,
      variant: targetVariant,
      folder: folderFor(key),
      screen: state.project.screen,
      appearance: targetApp,
      fileNames: images.map((f) => f.name),
      lang: studioLanguage(),
    });
    const pinned = thing && thing.key === `character:${key}` ? thing : null;
    ai.importVariants({ thing: pinned, files: images, prompt });
  }

  async function addVariantsNow(key: string, app: string, files: File[]): Promise<void> {
    const layered = files.find((f) => LAYERED_FILE.test(f.name));
    if (layered) return importLayersNow(key, app, layered);
    if (!state) return;
    // アップロードと配置枠の推定はファイルドロップ時と同じ共通処理（asset-import.ts）を使う
    const added = await prepareVariants({ api: src.api, assetUrl: src.assetUrl, cast: state.file.cast, screen: state.project.screen, key, app, files, fail });
    if (added.length === 0) return;
    const ok = await saveNow((f) => {
      const variants = f.cast[key]!.appearances[app]!.variants;
      for (const a of added) variants[a.key] = a.variant;
    });
    if (ok) {
      src.notify(S.cast.added(added.length));
      variant = added.length === 1 ? added[0]!.key : variant;
      showPick();
    }
  }

  /** PSD / PSB ファイルを分解し、現在の立ち絵セットのパーツ合成レイヤーとして取り込む（分解画像はキャストフォルダ配下の同名サブフォルダへ保存）。 */
  async function importLayersNow(key: string, app: string, file: File): Promise<void> {
    if (!state) return;
    const folder = `${folderFor(key) || sanitizeFileBase(key)}/${sanitizeFileBase(file.name.replace(/\.[^.]+$/, ""))}`;
    try {
      const { importPsd } = await import("@liminalia/project/psd");
      const r = await importPsd(await file.arrayBuffer(), folder);
      let overwrite = false;
      for (const img of r.images) {
        const blob = new Blob([img.png as BlobPart], { type: "image/png" });
        let res = await src.api.uploadAsset("characters", img.path, blob, overwrite);
        if (!res.ok) {
          if (!(await askConfirm(S.assets.overwrite(`characters/${folder}`)))) return;
          overwrite = true;
          res = await src.api.uploadAsset("characters", img.path, blob, true);
        }
      }
      const ok = await saveNow((f) => applyLayers(f.cast, key, app, r.layers));
      if (ok) {
        src.notify(S.cast.layersImported(r.layers.length, r.warnings));
        variant = null;
        showPick();
      }
    } catch (e) {
      fail(e);
    }
  }

  function replaceImage(key: string, app: string, name: string, v: CastVariant, file: File): Promise<void> {
    return undo(() => replaceImageNow(key, app, name, v, file));
  }

  async function replaceImageNow(key: string, app: string, name: string, v: CastVariant, file: File): Promise<void> {
    if (!SPRITE_FILE.test(file.name)) return;
    try {
      // 既存画像と同名なら上書きし、別名なら同じフォルダ内に新規配置する
      const same = fileName(file) === v.image.slice(v.image.lastIndexOf("/") + 1);
      const target = same ? v.image : `${folderOf(v.image) ? `${folderOf(v.image)}/` : ""}${fileName(file)}`;
      const path = same ? ((await src.api.uploadAsset("characters", target, file, true)).ok ? target : null) : await upload(target, file);
      if (!path) return;
      await saveNow((f) => {
        const t = f.cast[key]!.appearances[app]!.variants[name]!;
        t.image = path;
        // 同名ファイルの上書き時のみ、開いているプレビューが古いキャッシュを表示しないよう cacheKey を更新する（ゲーム書き出し時はコンテンツハッシュが別途付与される）
        if (same) t.cacheKey = Date.now().toString(36);
        else delete t.cacheKey;
      });
    } catch (e) {
      fail(e);
    }
  }

  function addFrames(key: string, app: string, name: string, part: "lip" | "blink", files: File[]): Promise<void> {
    return undo(() => addFramesNow(key, app, name, part, files));
  }

  async function addFramesNow(key: string, app: string, name: string, part: "lip" | "blink", files: File[]): Promise<void> {
    const images = files.filter((f) => SPRITE_FILE.test(f.name));
    if (images.length === 0) return;
    const dir = folderFor(key);
    const paths: string[] = [];
    try {
      for (const file of images) {
        const path = await upload(dir ? `${dir}/${fileName(file)}` : fileName(file), file);
        if (path) paths.push(path);
      }
    } catch (e) {
      fail(e);
    }
    if (paths.length === 0) return;
    await saveNow((f) => {
      const t = f.cast[key]!.appearances[app]!.variants[name]!;
      t[part] = [...(t[part] ?? []), ...paths];
    });
  }

  // ---- モード切替・位置調整（Caster）連携 ----

  async function setMode(next: CharMode, pick?: Partial<SpritePick>): Promise<void> {
    if (next !== "position" && mode === "position") {
      const caster = casterApi();
      try {
        if (caster?.dirty()) await caster.save();
      } catch (e) {
        fail(e);
        return;
      }
    }
    const changed = mode !== next;
    mode = next;
    // ヘッダーのモード切替とペイン表示切替を即座に反映する（右ペイン本文は再読み込み完了時に更新）
    setModeView(mode);
    if (mode === "position") {
      ensureFrame();
      pickInCaster(pick ?? (who ? { who, ...(appearance ? { appearance } : {}), ...(variant ? { variant } : {}) } : undefined));
    } else if (changed) await load();
  }

  /** 位置調整（Caster）の `iframe` を初回のみマウントする（再生成すると Caster 内の未保存変更が失われるため維持する）。 */
  function ensureFrame(): void {
    if (frame) return;
    setFramed(true);
  }

  /** マウントされた Caster `iframe` を初期化し、Studio 共通ショートカットキーを転送するリスナーを登録する。 */
  function frameMade(made: HTMLIFrameElement): void {
    frame = made;
    made.addEventListener("load", () => {
      made.contentWindow?.addEventListener(
        "keydown",
        (e) => {
          if (!src.key(e)) return;
          e.preventDefault();
          e.stopImmediatePropagation();
        },
        true,
      );
    });
  }

  /** Caster `iframe` の初期化完了を待ってから対象キャラクター・立ち絵を選択させる。 */
  function pickInCaster(pick: Partial<SpritePick> | undefined, tries = 40): void {
    if (!pick?.who) return;
    const caster = casterApi();
    if (caster) caster.select(pick);
    else if (tries > 0) setTimeout(() => pickInCaster(pick, tries - 1), 100);
  }

  const actions: CharActions = {
    pluginActions: (asset) => src.pluginActions?.(asset) ?? [],
    setMode: (m) => {
      if (m !== mode) ctx.remember();
      void setMode(m);
    },
    openHistory,
    pickWho: (key) => {
      if (key !== who) ctx.remember();
      who = key;
      appearance = variant = null;
      normalizeSelection();
      drawn();
    },
    setSort: (next) => {
      sort = next;
      storeSort(sort);
      setAddingView(false);
      setSortView(sort);
    },
    startAdd: () => {
      if (!state) return;
      setAddingView(true);
    },
    cancelAdd: () => {
      setAddingView(false);
    },
    suggestId: (display) => (state ? (castIdFor(display, new Set([...Object.keys(state.file.cast), ...state.file.speakers])) ?? "") : ""),
    add: addCast,
    save,
    notify: (text) => src.notify(text),
    fail,
    rename,
    note: (key) => notes[key] ?? "",
    setNote,
    adjust: (pick) => {
      ctx.remember();
      void setMode("position", pick);
    },
    lipBlink: (name) => {
      variant = name;
      showPick();
      // 差分詳細パネルを同期描画してから画面内に収まるようスクロールする
      flush();
      body?.querySelector(".chars-detail")?.scrollIntoView({ block: "nearest" });
    },
    pickAppearance: (name) => {
      appearance = name;
      variant = null;
      showPick();
    },
    addAppearance,
    removeAppearance,
    pickVariant: (name) => {
      variant = variant === name ? null : name;
      showPick();
    },
    open: (file, line) => src.open(file, line),
    renameVariant,
    removeVariant,
    removeCast,
    reveal: (key) => void src.api.revealAssetFolder("characters", folderFor(key)).catch(fail),
    folderFor,
    chooseFiles,
    addVariants,
    aiImportVariants,
    aiReplaceVariant,
    addFromAssets,
    replaceImage,
    addFrames,
    openParts: (key, app, shown) => {
      partsOpen = true;
      setPartsTarget({ who: key, appearance: app, variant: shown });
    },
    openHead: (key, entry) => {
      setHeadTarget({ who: key, entry });
    },
    undoHead: () => void undoHead(),
    setModel,
    setModelFile,
    storeFace,
    modelThumbnail: (name) => thumbnails().get(name),
    pictureUrls,
    faceCss,
    url,
  };

  const deps: CharDeps = {
    view: {
      state: stateView,
      usage: usageView,
      images: imagesView,
      models: modelsView,
      modelNames: namesView,
      who: whoView,
      appearance: appearanceView,
      variant: variantView,
      mode: modeView,
      bodyMode: bodyModeView,
      sort: sortView,
      headUndo: headUndoView,
      adding: addingView,
      listRev,
      framed,
      shown,
    },
    act: actions,
    look: src.look,
    says,
    ai: ai
      ? {
          open: () => ai.sideOpen(),
          side: () => ai.side(),
          ask: () => {
            const key = untrack(whoView);
            if (key !== null) ai.ask(key);
          },
        }
      : null,
    casterSrc: () => `${src.casterUrl ?? CASTER_PAGE}${(src.casterUrl ?? CASTER_PAGE).includes("?") ? "&" : "?"}lang=${studioLanguage()}`,
    list: (node) => (list = node),
    body: (node) => {
      body = node;
      node.addEventListener("scroll", () => (bodyTop = node.scrollTop), { passive: true });
    },
    frame: frameMade,
  };
  /** この画面が現在表示中か（外部ファイル変更の監視は表示中のみ即時リロードし、非表示中は次回表示時に読み込む）。 */
  let visible = false;
  // 位置調整は Caster が管理する。設定モードの連続保存中は更新通知をまとめる。
  let refreshing = false;
  async function waitForWrites(): Promise<void> {
    let current: Promise<unknown>;
    do {
      current = queue;
      await current;
    } while (queue !== current);
  }
  followChanges(ctx, ctx.host, () => visible && mode !== "position", () => {
    if (refreshing) return;
    refreshing = true;
    void waitForWrites().then(() => {
      refreshing = false;
      if (visible && mode !== "position") void load();
    });
  });

  props.selector((name, set) => {
    ctx.remember();
    who = name;
    appearance = set ?? null;
    variant = null;
    void setMode("manage").then(() => {
      normalizeSelection();
      drawn();
    });
  });

  ctx.handle({
    show: () => {
      visible = true;
      setShown(true);
      setThumbnailVisible(true);
      // シナリオのカーソル行に表示されている立ち絵があれば初期選択する
      const sprite = src.current();
      if (sprite && mode === "position") pickInCaster(sprite);
      if (sprite && mode !== "position") {
        who = sprite.who;
        appearance = sprite.appearance || null;
        variant = sprite.variant || null;
      }
      if (mode !== "position") void load();
    },
    hide: () => {
      visible = false;
      setShown(false);
      setThumbnailVisible(false);
    },
    flush: async () => {
      await waitForWrites();
      await casterApi()?.save();
    },
    refresh: async () => {
      casterApi()?.reload();
      await load();
    },
    // 戻る・進む履歴用の状態（選択中キャラクター・立ち絵セット・差分・表示モード）
    navState: () => ({ who, appearance, variant, mode }),
    restoreNav: (nav) => {
      const s = nav as { who?: string | null; appearance?: string | null; variant?: string | null; mode?: CharMode } | null;
      if (!s) return;
      who = s.who ?? null;
      appearance = s.appearance ?? null;
      variant = s.variant ?? null;
      const pick = who ? { who, ...(appearance ? { appearance } : {}), ...(variant ? { variant } : {}) } : undefined;
      if (s.mode && s.mode !== mode) void setMode(s.mode, pick).then(() => drawn());
      else if (mode === "position") pickInCaster(pick);
      else {
        normalizeSelection();
        drawn();
      }
    },
  });

  // パーツ合成モーダルと頭サイズ調整モーダルを画面末尾にマウントする
  return (
    <CharCtx value={deps}>
      <CharacterScreen />
      {/* パーツ合成モーダルは最新の cast.json 状態（保存・再読み込みごとに更新）を参照して描画する */}
      <PartsOverlay target={partsTarget} cast={() => stateView()?.file.cast ?? null} source={partsSource} close={(picked) => closeParts(picked)} />
      <HeadAlignOverlay
        target={headTarget}
        source={headSource}
        close={() => {
          setHeadTarget(null);
        }}
      />
    </CharCtx>
  );
}
