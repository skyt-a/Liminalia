import { draftQueue } from "./draft-queue.ts";
import type { Accessor } from "solid-js";
import type { Cast } from "@liminalia/lang";
import type { SaveData, StageState, Value } from "@liminalia/runtime";
import type { MeasurePage, StageDraft, StageMessage, StagePlayed, StageReply } from "../../protocol.ts";
import { popupStageSize } from "../work-screen.ts";
import { S } from "../strings.ts";
import { deviceSize, loadDevice, openStageMeasurer, rememberedDevice, saveDevice, type DeviceId, type StageLink } from "../panes/stage.tsx";
import { spriteImage } from "../model/peek.ts";
import { updateSceneAmbient } from "../scene-ambient.ts";
import { cell } from "./cell.ts";

/** プレイヤー iframe が stage-ready を返すまでのタイムアウト時間（ms。超過時は待機表示と再試行ボタンを出す）。 */
const READY_TIMEOUT = 4000;

/**
 * プレビュー（ステージ）の状態 slice（プレイヤー iframe との通信とプレビュー枠の表示状態。編集画面は store.stage、タイムライン画面は独自インスタンスを持つ）。
 * - UI 表示用プロパティ（StageSection / LargeButton が購読）は cell で保持し、初期未設定時は null とする。
 * - 通信制御用の内部状態（接続状態、一時停止、直近リクエスト等）は書き込み直後に参照できるようプレーン変数で保持する。
 * - 通信リンク（StageLink）はコンポーネント側で生成して attach で一度だけ登録する。
 * - 各メソッドは同期 flush を行わず次の microtask で描画させ、直後に DOM 計測が必要な手続き型コード側で paint を呼ぶ。
 */
export interface StageSlice {
  /** プレビュー上部バーの位置・状態ラベル（初期未表示時は null）。 */
  tag: Accessor<string | null>;
  /** 表示要求が一度も行われていない初期プレースホルダ表示フラグ。 */
  empty: Accessor<boolean>;
  /** プレイヤー未接続・応答待ち状態の表示フラグ。 */
  disconnected: Accessor<boolean>;
  paused: Accessor<boolean>;
  muted: Accessor<boolean>;
  /** カーソル追従ボタンの ON/OFF 表示状態（setFollow が呼ばれるまで null）。 */
  follow: Accessor<boolean | null>;
  /** プレビュー拡大ボタンの ON/OFF 表示状態（setLarge が呼ばれるまで null）。 */
  large: Accessor<boolean | null>;
  /** スクリーンショット撮影中フラグ（setShotBusy が呼ばれるまで null）。 */
  shotBusy: Accessor<boolean | null>;
  device: Accessor<DeviceId>;

  /** プレイヤー通信リンクを登録し、初期 URL のロードを開始する（コンポーネント生成時に一度だけ呼ぶ）。 */
  attach(link: StageLink): void;
  /** プレイヤーからの応答メッセージを内部状態と UI に反映し、手続き型レイヤーで処理すべき StageEvent があれば返す。 */
  receive(msg: StageReply): StageEvent | null;

  /**
   * 指定行のセーブ状態をプレイヤーに表示させる（送信した場合 true。一時停止中や同一画面表示中は送信しない）。
   * source はセーブ生成元のファイルハッシュで、後続行の編集時に古いシナリオのままプレイヤーが進行しないようハッシュ変化時は再送信する。
   */
  show(save: SaveData, line: number, source?: string, draft?: StageDraft, sequence?: Extract<StageMessage, { type: "liminalia:stage-show" }>["sequence"]): boolean;
  /** コマンド行実行直後（次の本文表示前）の静止ステージ状態をテキストウィンドウなしで描画させる（送信した場合 true）。 */
  showStill(stage: StageState, line: number, next?: SaveData, source?: string, draft?: StageDraft): boolean;
  showNone(): void;
  /** プレビュー上部バーに補足メッセージ（未到達行の案内など）を表示する。 */
  note(text: string): void;
  /** プレビュー自走進行で表示が始まった行番号を上部バーに反映する（played は実プレイ状態かどうか）。 */
  showProgress(line: number, played: boolean): void;
  setCast(cast: Cast): void;
  /** 現在プレビューに適用中のキャスト定義を返す（スクリーンショット撮影リクエストにも同じ定義を渡す）。 */
  currentCast(): Cast | null;
  /** 一時停止・再開を切り替える（停止中は show / showStill の送信を抑止し、再開時は同一画面でも再構築させる）。 */
  setPaused(paused: boolean): void;
  /** 音声ミュート状態を切り替える（プレイヤー再ロード時も再適用される）。 */
  setMuted(muted: boolean): void;
  /** 追従ボタンおよび拡大ボタンの UI 表示状態を更新する。 */
  setFollow(follow: boolean): void;
  setLarge(large: boolean): void;
  /** スクリーンショット撮影中のボタン無効化・ビジー表示を更新する。 */
  setShotBusy(busy: boolean): void;
  /** 現在プレイヤーのランタイム変数を変更可能か（本文または選択肢表示中のみ true で、静止コマンド行プレビューでは false）。 */
  canSetVar(): boolean;
  /** プレイヤーのランタイム変数値を一時変更する（ファイルへは保存しない。送信不可なら false）。 */
  setVar(path: string, value: Value): boolean;
  /** 全ファイルのブレークポイント一覧を設定する（プレイヤー再ロード時も再送信される）。 */
  setBreakpoints(points: { file: string; line: number; cond?: string }[]): void;
  /** ブレークポイント停止中に現在のコマンドを 1 ステップ実行し、次のコマンド手前で再度停止させる。 */
  step(): void;
  /** プレビュー言語を設定してプレイヤーを再ロードする（"" は原文。再接続後に直前の画面を再リクエストする）。 */
  setLanguage(language: string): void;
  /** プレビュー対象デバイスプリセットを変更・保存してプレイヤーを再ロードする。 */
  setDevice(device: DeviceId): void;
  /**
   * シナリオが外部で書き換わったことを記録する。プレイヤーは読み込み済みの原稿で動き続けるため、次の表示要求は同一画面でも必ず送り直し、
   * それまでの自走進行（古い行番号）はカーソル追従に使わせない。
   */
  sourceChanged(): void;
  /** プレイヤーが書き換え前の原稿で動いているか（sourceChanged から次の表示要求の送信まで true）。 */
  outdated(): boolean;
  /** 外部ファイル変更に伴うプロジェクト再読み込み時にプレイヤーをリロードする。 */
  reload(): void;
  imagesChanged(paths?: string[]): void;
  /** プレビューの別ウィンドウ切り出し（ポップアウト）とペイン内復帰を切り替える。 */
  togglePopout(): void;
  /** 別ウィンドウを閉じてプレビューを右ペイン内へ戻す（「戻す」ボタン押下時および別ウィンドウ閉鎖時）。 */
  popIn(): void;
  /** 現在別ウィンドウへポップアウト中かどうか。 */
  popped: Accessor<boolean>;
  /** ポップアウト中の別ウィンドウを前面にフォーカスする。 */
  focusPopup(): void;
  /** 別ウィンドウ内のコメント UI へスレッド状態等を同期する。 */
  sendCommentState(state: Omit<Extract<StageMessage, { type: "liminalia:stage-comment-state" }>, "type">): void;
  /** 別ウィンドウ内のコメントピン追加モードを切り替える。 */
  sendCommentMode(active: boolean): void;
  /** 別ウィンドウから送信されたコメントの保存成否を通知する。 */
  sendCommentAck(id: string, ok: boolean, error?: string): void;
  /** @camera 編集ギズモからペイン内プレビューのカメラ変形をリアルタイムプレビューさせる。 */
  previewCamera(msg: Omit<Extract<StageMessage, { type: "liminalia:stage-camera-preview" }>, "type">): void;
  /** プレビュー枠が現在フルスクリーン表示中か判定する。 */
  fullscreen(): boolean;
  /** プレビューのフルスクリーン表示を切り替える（ポップアウト中は別ウィンドウを前面化するのみ。失敗時は false）。 */
  toggleFullscreen(): Promise<boolean>;
  /**
   * 現在のプレビュー画面をサーバー側で再現撮影するためのリクエスト情報を返す。
   * プレイヤーが自走進行していた場合は到達ページのセーブデータと位置（at）を使い、未表示時は null を返す。
   */
  shotRequest(): { show: Extract<StageMessage, { type: "liminalia:stage-show" | "liminalia:stage-still" }>; at: { file: string; line: number } | null } | null;
  /** テキストあふれ計測用の非表示プレイヤーを開く（現在のデバイス設定を使用し、language 省略時は現在のプレビュー言語）。 */
  openMeasurer(language?: string): Promise<{ measure(pages: MeasurePage[]): Promise<{ overflow: boolean; lines: number; fits: number }[]>; close(): void }>;

  /** デバッグ・テスト検証用: 最後に描画完了が通知された位置、静止プレビューかどうか、およびプレイヤー側の停止・ミュート状態を返す。 */
  shownAt(): { file: string; line: number } | null;
  stillShown(): boolean;
  controlled(): { paused: boolean; muted: boolean } | null;
  /** プレイヤー側ランタイムが保持している最新の system 変数値マップを返す。 */
  systemVars(): Record<string, Value> | null;
}

/** プレイヤーからの応答によって発生し、手続き型レイヤーへ伝播するイベント型。 */
export type StageEvent =
  /** プレイヤーが再接続され、直前の画面を再リクエストした（一時変更していた変数値はリセットされる）。 */
  | { kind: "reconnect" }
  /** ランタイム変数の一時変更リクエストに対する応答。 */
  | { kind: "varSet"; msg: Extract<StageReply, { type: "liminalia:stage-var-set" }> }
  /** 要求した画面の描画が完了した（この時点でランタイム実行器の有無が確定する）。 */
  | { kind: "shown" }
  /** プレイヤーが自走進行して新しい行の表示を開始した（その時点の実プレイ状態を伴う）。 */
  | { kind: "progress"; at: { file: string; line: number }; played: StagePlayed | null }
  /** ブレークポイントに到達してプレイヤーが停止した（UI 側も停止表示へ更新済み）。 */
  | { kind: "break"; at: { file: string; line: number }; played: StagePlayed | null }
  /** 別ウィンドウのプレビュー内から新規コメントが送信された。 */
  | { kind: "commentSubmit"; msg: Extract<StageReply, { type: "liminalia:stage-comment-submit" }> }
  /** 別ウィンドウのプレビュー内でコメントモードが切り替えられた。 */
  | { kind: "commentMode"; active: boolean };

/** Studio 内に埋め込むプレイヤーの既定 URL を返す（LAN 接続端末では ?lan=1 を引き継ぐ）。 */
export function defaultPlayerUrl(): string {
  return typeof location !== "undefined" && new URLSearchParams(location.search).get("lan") === "1" ? "/?studio=1&lan=1" : "/?studio=1";
}

/** StageSlice インスタンスを生成する（playerUrl は `/?studio=1` 付きで開くプレイヤー URL）。 */
export function stageSlice(playerUrl = defaultPlayerUrl()): StageSlice {
  const [tag, setTag] = cell<string | null>(null);
  const [empty, setEmpty] = cell(true);
  const [disconnected, setDisconnected] = cell(false);
  const [paused, setPausedUi] = cell(false);
  const [muted, setMutedUi] = cell(false);
  const [follow, setFollow] = cell<boolean | null>(null);
  const [large, setLarge] = cell<boolean | null>(null);
  const [shotBusy, setShotBusy] = cell<boolean | null>(null);
  const [device, setDeviceUi] = cell<DeviceId>(loadDevice());
  const [popped, setPopped] = cell(false);
  /** デバイスプリセットが未保存か（store 生成はプロジェクト取得前のため、初回 attach 時にプロジェクトの画面向きから自動決定する）。 */
  const guessed = rememberedDevice() === null;

  /** プレイヤー通信リンク（コンポーネントが attach するまで null とし、それ以前の表示要求は pending に保持する）。 */
  let link: StageLink | null = null;
  let ready = false;
  let refreshOnReady = false;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let isPaused = false;
  let isMuted = false;
  let pending: StageMessage | null = null;
  /** 最後に送信した表示メッセージ（stage-show / stage-still。プレイヤー再ロード後の再接続時に再送する）。 */
  let last: StageMessage | null = null;
  /** 自走進行またはブレーク停止で到達した時点のセーブデータ（次回表示要求でクリア。スクリーンショット再現に使用）。 */
  let played: SaveData | null = null;
  let cast: Cast | null = null;
  let shownAt: { file: string; line: number } | null = null;
  let stillShown = false;
  let outdated = false;
  /** 直近の表示リクエスト識別キー（同一画面の重複再構築を防ぎ、自走進行後はクリアして元の行へ戻せるようにする）。 */
  let lastShown: string | null = null;
  let lastShowRef: { save: SaveData; source: string; draft: StageDraft | undefined } | null = null;
  let lastStillRef: { stage: StageState; next: SaveData | undefined; source: string; draft: StageDraft | undefined } | null = null;
  const resetLastShown = () => {
    lastShown = null;
    lastShowRef = null;
    lastStillRef = null;
  };
  let controlled: { paused: boolean; muted: boolean } | null = null;
  let breakpoints: { file: string; line: number; cond?: string }[] = [];
  let systemVars: Record<string, Value> | null = null;
  let lastCommentState: Extract<StageMessage, { type: "liminalia:stage-comment-state" }> | null = null;
  let lastCameraPreview: Extract<StageMessage, { type: "liminalia:stage-camera-preview" }> | null = null;
  /** 現在のデバイスプリセット ID とプレビュー言語（"" は原文）。 */
  let current: DeviceId = device();
  let language = "";

  const deviceUrl = (lang = language): string => {
    const extra = [...(current.startsWith("phone-") ? ["device=phone"] : []), ...(lang ? [`lang=${encodeURIComponent(lang)}`] : [])];
    return extra.length === 0 ? playerUrl : `${playerUrl}${playerUrl.includes("?") ? "&" : "?"}${extra.join("&")}`;
  };
  /** ポップアウト時のウィンドウ内寸を算出する（PC 比率では画面高さに収まるサイズ、端末プリセットではその画面サイズ）。 */
  const popupSize = () => (current.startsWith("pc-") ? popupStageSize(deviceSize(current), window.screen.availHeight) : deviceSize(current));
  /** プレイヤーへメッセージを送信する（`?studio=1` 指定のプレイヤーはクリックされるまでフォーカスを奪わない）。 */
  const post = (msg: StageMessage) => link?.post(msg);
  /** プレイヤーを未接続状態に戻す（リロードやポップアウト切り替え時。次の stage-ready で直前の画面を再送する）。 */
  const drafts = draftQueue(post);
  const disconnect = () => {
    drafts.reset();
    ready = false;
    setDisconnected(false);
    clearTimeout(readyTimer);
    readyTimer = setTimeout(() => setDisconnected(true), READY_TIMEOUT);
    resetLastShown();
    shownAt = null;
    stillShown = false;
    controlled = null;
  };
  // 初回表示内容が確定した時点で、プレイヤー起動完了を待つ間に背景と立ち絵画像を先読み（プリフェッチ）する
  const warming = new Set<string>();
  const warm = (folder: string, path: string, key?: string) => {
    const url = `/assets/${folder}/${path.split("/").map(encodeURIComponent).join("/")}${key ? `?v=${encodeURIComponent(key)}` : ""}`;
    if (warming.has(url)) return;
    warming.add(url);
    const image = new Image();
    image.fetchPriority = "high";
    image.src = url;
  };
  const send = (msg: Extract<StageMessage, { type: "liminalia:stage-show" | "liminalia:stage-still" }>) => {
    last = msg;
    outdated = false;
    played = null;
    setEmpty(false);
    shownAt = null;
    stillShown = false;
    // プレビュー中の背景画像や話者カラーを Studio 背景のアンビエント光エフェクトへ反映する
    const ambientScene = msg.type === "liminalia:stage-show" ? msg.save.stage : msg.stage;
    const ambientSpeaker = msg.type === "liminalia:stage-show" ? (msg.save as { speaker?: string | null }).speaker : null;
    updateSceneAmbient(ambientScene, cast, ambientSpeaker);
    if (ready) drafts.send(msg);
    else {
      pending = msg;
      if (playerUrl.includes("lan=1") && !language) {
        const scene = msg.type === "liminalia:stage-show" ? msg.save.stage : msg.stage;
        if (scene.background) warm("backgrounds", scene.background);
        if (cast) {
          for (const [who, sprite] of Object.entries(scene.sprites)) {
            const image = spriteImage(cast, who, sprite.appearance, sprite.variant);
            if (image?.path) warm("characters", image.path, image.cacheKey);
          }
        }
      }
    }
  };
  const popIn = () => {
    if (!link?.popup) return;
    setPopped(false);
    disconnect();
    link.popIn(deviceUrl());
  };

  return {
    tag,
    empty,
    disconnected,
    paused,
    muted,
    follow,
    large,
    shotBusy,
    device,
    attach: (l) => {
      link = l;
      // デバイス設定が未保存の場合は、読み込み完了後のプロジェクト解像度（縦画面／横画面）に合わせて初期プリセットを決定する
      if (guessed) {
        const d = loadDevice();
        if (d !== current) {
          current = d;
          setDeviceUi(d);
        }
      }
      // DOM 配置前に初期 URL をセットする（実際の iframe ロードは DOM マウント後に 1 回だけ走る）
      disconnect();
      l.load(deviceUrl());
    },
    receive: (msg) => {
      switch (msg?.type) {
        case "liminalia:stage-ready": {
          clearTimeout(readyTimer);
          ready = true;
          warming.clear();
          setDisconnected(false);
          if (refreshOnReady) {
            post({ type: "liminalia:stage-images" });
            refreshOnReady = false;
          }
          if (cast) post({ type: "liminalia:stage-cast", cast });
          if (isMuted) post({ type: "liminalia:stage-mute", muted: true });
          // データやプラグイン更新でリロードされたプレイヤーへ直前の表示リクエストを再送する
          const again = pending ?? last;
          drafts.reset();
          if (again && (again.type === "liminalia:stage-show" || again.type === "liminalia:stage-still")) drafts.send(again);
          pending = null;
          // 一時停止中にプレイヤーが再起動した場合は描画直後に停止させ、ブレークポイントも再送する
          if (isPaused) post({ type: "liminalia:stage-pause" });
          if (breakpoints.length > 0) post({ type: "liminalia:stage-breakpoints", points: breakpoints });
          if (link?.popup && lastCommentState) post(lastCommentState);
          if (!link?.popup && lastCameraPreview) post(lastCameraPreview);
          return { kind: "reconnect" };
        }
        case "liminalia:stage-var-set":
          systemVars = msg.played?.system ?? systemVars;
          return { kind: "varSet", msg };
        case "liminalia:stage-shown":
          if (!drafts.shown(msg.draftSource)) return null;
          shownAt = msg.at;
          stillShown = false;
          systemVars = msg.system ?? null;
          return { kind: "shown" };
        case "liminalia:stage-still-shown":
          shownAt = null;
          stillShown = true;
          return { kind: "shown" };
        case "liminalia:stage-controlled":
          controlled = { paused: msg.paused, muted: msg.muted };
          return null;
        case "liminalia:stage-progress":
          shownAt = msg.at;
          played = msg.played?.save ?? null;
          systemVars = msg.played?.system ?? systemVars;
          resetLastShown();
          return { kind: "progress", at: msg.at, played: msg.played ?? null };
        case "liminalia:stage-break":
          // プレイヤー側は既に停止済みのため UI 表示のみ停止状態に同期する（stage-pause の二重送信はしない）
          resetLastShown();
          shownAt = msg.at;
          played = msg.played?.save ?? null;
          systemVars = msg.played?.system ?? systemVars;
          isPaused = true;
          setPausedUi(true);
          return { kind: "break", at: msg.at, played: msg.played ?? null };
        case "liminalia:stage-comment-submit":
          return { kind: "commentSubmit", msg };
        case "liminalia:stage-comment-mode":
          return { kind: "commentMode", active: msg.active === true };
        default:
          return null;
      }
    },
    show: (save, line, source = "", draft, sequence) => {
      if (isPaused) return false;
      setTag(S.stageLine(line));
      if (!sequence && lastShowRef && lastShowRef.save === save && lastShowRef.source === source && lastShowRef.draft === draft) return false;
      const key = `show:${source}:${JSON.stringify(save)}`;
      if (!sequence && key === lastShown) {
        lastShowRef = { save, source, draft };
        return false;
      }
      if (sequence) resetLastShown();
      else {
        lastShown = key;
        lastShowRef = { save, source, draft };
        lastStillRef = null;
      }
      send({ type: "liminalia:stage-show", save, ...(draft ? { draft } : {}), ...(sequence ? { sequence } : {}), ...(source ? { source } : {}) });
      return true;
    },
    showStill: (stage, line, next, source = "", draft) => {
      if (isPaused) return false;
      setTag(S.stageAfter(line));
      if (lastStillRef && lastStillRef.stage === stage && lastStillRef.next === next && lastStillRef.source === source && lastStillRef.draft === draft) return false;
      const key = `still:${source}:${JSON.stringify([stage, next])}`;
      if (key === lastShown) {
        lastStillRef = { stage, next, source, draft };
        return false;
      }
      lastShown = key;
      lastShowRef = null;
      lastStillRef = { stage, next, source, draft };
      send({ type: "liminalia:stage-still", stage, ...(next ? { next } : {}), ...(draft ? { draft } : {}), ...(source ? { source } : {}) });
      return true;
    },
    showNone: () => {
      if (!isPaused) setTag(S.stageNoState);
    },
    note: (text) => setTag(text),
    showProgress: (line, isPlayed) => setTag(isPlayed ? S.stagePlayed(line) : S.stageFollowing(line)),
    setCast: (next) => {
      cast = next;
      if (ready) post({ type: "liminalia:stage-cast", cast: next });
    },
    currentCast: () => cast,
    setPaused: (on) => {
      if (on === isPaused) return;
      if (on) drafts.flush();
      isPaused = on;
      if (!on) resetLastShown();
      if (ready) post({ type: on ? "liminalia:stage-pause" : "liminalia:stage-resume" });
      setPausedUi(on);
    },
    setMuted: (on) => {
      isMuted = on;
      if (ready) post({ type: "liminalia:stage-mute", muted: on });
      setMutedUi(on);
    },
    setFollow,
    setLarge,
    setShotBusy,
    canSetVar: () => ready && !stillShown && shownAt !== null,
    setVar: (path, value) => {
      if (!(ready && !stillShown && shownAt !== null)) return false;
      resetLastShown();
      post({ type: "liminalia:stage-set-var", path, value });
      return true;
    },
    setBreakpoints: (points) => {
      breakpoints = points;
      if (ready) post({ type: "liminalia:stage-breakpoints", points });
    },
    step: () => {
      drafts.flush();
      if (ready) post({ type: "liminalia:stage-step" });
    },
    setLanguage: (next) => {
      if (next === language) return;
      language = next;
      disconnect();
      link?.load(deviceUrl());
    },
    setDevice: (next) => {
      current = next;
      saveDevice(next);
      // 外枠サイズはコンポーネント側が device の変更を購読して再計算する
      setDeviceUi(next);
      disconnect();
      if (link?.popup) link.resizePopup(popupSize());
      link?.load(deviceUrl());
    },
    imagesChanged: (paths) => {
      if (ready) post({ type: "liminalia:stage-images", ...(paths ? { paths } : {}) });
      else refreshOnReady = true;
    },
    sourceChanged: () => {
      outdated = true;
      resetLastShown();
    },
    outdated: () => outdated,
    reload: () => {
      disconnect();
      link?.reload();
    },
    togglePopout: () => {
      if (!link) return;
      if (link.popup) return popIn();
      if (!link.popOut(deviceUrl(), popupSize())) {
        setTag(S.stagePopupBlocked);
        return;
      }
      setPopped(true);
      disconnect();
      setDisconnected(false);
    },
    popIn,
    popped,
    focusPopup: () => link?.focusPopup(),
    sendCommentState: (state) => {
      const msg: Extract<StageMessage, { type: "liminalia:stage-comment-state" }> = { type: "liminalia:stage-comment-state", ...state };
      lastCommentState = msg;
      if (ready && link?.popup) post(msg);
    },
    sendCommentMode: (active) => {
      if (ready && link?.popup) post({ type: "liminalia:stage-comment-mode", active });
    },
    sendCommentAck: (id, ok, error) => {
      if (ready && link?.popup) post({ type: "liminalia:stage-comment-ack", id, ok, ...(error ? { error } : {}) });
    },
    previewCamera: (msg) => {
      const full: Extract<StageMessage, { type: "liminalia:stage-camera-preview" }> = { type: "liminalia:stage-camera-preview", ...msg };
      if (msg.mode === "clear") lastCameraPreview = null;
      else if (msg.mode === "play") {
        lastCameraPreview = msg.restore === "neutral"
          ? { type: "liminalia:stage-camera-preview", mode: "neutral" }
          : { type: "liminalia:stage-camera-preview", mode: "live", ...(msg.camera ? { camera: msg.camera } : {}) };
      } else lastCameraPreview = full;
      if (ready && !link?.popup) post(full);
    },
    fullscreen: () => link?.fullscreen ?? false,
    toggleFullscreen: () => link?.toggleFullscreen() ?? Promise.resolve(false),
    shotRequest: () => {
      if (played && (last?.type === "liminalia:stage-show" || last?.type === "liminalia:stage-still")) return { show: { type: "liminalia:stage-show", save: played, ...(last.draft ? { draft: last.draft } : {}) }, at: shownAt };
      return last?.type === "liminalia:stage-show" || last?.type === "liminalia:stage-still" ? { show: last, at: null } : null;
    },
    openMeasurer: (lang = language) => openStageMeasurer(deviceUrl(lang), deviceSize(current)),
    shownAt: () => shownAt,
    stillShown: () => stillShown,
    controlled: () => controlled,
    systemVars: () => systemVars,
  };
}
