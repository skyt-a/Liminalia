import { voiceRowKey, type CommandSpec } from "@liminalia/lang";
import { createMemo, createSignal, createStore, For, onSettled, Show } from "solid-js";
import type { AssetIndex, VoiceList, VoiceLockResult, VoiceRow } from "../protocol.ts";
import type { Api } from "./api.ts";
import { middleTruncated } from "./dom.ts";
import { errorText } from "./errors.ts";
import { assetCandidates, filterCandidates } from "./model/assets.ts";
import { mediaOf } from "./model/asset-kind.ts";
import type { LineEdit } from "./model/line-edits.ts";
import { dropTarget, filterVoiceRows, voiceLineEdit, voiceStatus, type VoiceFilter, type VoiceStatus, type VoiceTarget } from "./model/voice-assign.ts";
import type { ScriptWriter } from "./script-writer.ts";
import { S } from "./strings.ts";
import { voiceDropData, VoiceDropOverlay, type VoiceDropData, type VoiceDropPlan } from "./voice-drop.tsx";
import { askConfirm } from "./confirm-dialog.tsx";
import { followChanges } from "./view-sources.ts";
import { Icon } from "./ui/icon.tsx";
import { createPlainState } from "./ui/plain-state.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/** ボイス管理画面が Studio 本体から受け取る依存オブジェクト。 */
export interface VoicesSource {
  api: Api;
  writer: ScriptWriter;
  assetUrl(kind: string, path: string): string;
  /** 素材インデックスを返す（`voice/` フォルダ内の既存音声ファイル選択用）。 */
  assets(): AssetIndex;
  commands(): readonly CommandSpec[];
  importManaged(): boolean;
  open(file: string, line: number): void;
  notify(text: string): void;
}

/** 1ページあたりに初期描画する台詞行数（「さらに表示」で追加読み込み）。 */
const PAGE = 200;
/** 行ごとのボイス選択ポップアップに表示する最大候補件数。 */
const PICK_LIMIT = 30;
const STATUSES: (VoiceStatus | null)[] = [null, "unset", "missing", "set"];

/** 台詞行の一意識別キーを生成する（同一台詞に複数ボイスを同時再生させる場合は `@voice` 行番号でも区別）。 */
const keyOf = (r: VoiceRow) => voiceRowKey(r);

/** ボイス管理画面の描画状態（サーバーから取得した一覧自体は Proxy 化せずプレーンに保持）。 */
export interface VoiceViewState {
  list: VoiceList | null;
  /** 初回一覧データの読み込み中か。 */
  loading: boolean;
  filter: VoiceFilter;
  limit: number;
  /** 現在ファイル選択ピッカーを開いている行のキー。 */
  picking: string | null;
  /** 現在音声を試聴再生中の行のキー。 */
  playing: string | null;
  /** `@voice-auto` 連番の固定処理（`voice-lock`）を実行中か。 */
  locking: boolean;
  /** 分岐ルートによって自動連番が分かれていた台詞一覧（連番固定完了後に確認用リストとして表示）。 */
  varied: VoiceLockResult["varied"];
  /** インポート管理構成（managed）のプロジェクトか（再読み込みごとに更新）。 */
  managed: boolean;
}

/**
 * ピッカー展開中の行と再生中の行のフラグマップ（行キー → `true`）。
 * 数百行並ぶ一覧で単一 Signal を全行に比較させず、状態が変化した行だけを再描画できるようキー単位の store で管理する。
 */
export interface VoiceRowMarks {
  picking: Record<string, boolean>;
  playing: Record<string, boolean>;
}

/** ボイス管理画面の UI 操作アクション群。 */
export interface VoiceViewActions {
  change(next: Partial<VoiceFilter>): void;
  lock(): void;
  open(file: string, line: number): void;
  more(): void;
  choose(key: string): void;
  closePicker(): void;
  togglePlay(r: VoiceRow): void;
  preview(t: VoiceTarget): void;
  assign(r: VoiceRow, target: VoiceTarget): void;
  /** ローカルファイルを選択して指定台詞行へアップロード・割り当てる。 */
  pickFile(r: VoiceRow): void;
  dropOnRow(r: VoiceRow, file: File): void;
  dropMany(files: File[]): void;
  /** 最新の素材インデックスを取得する（行ピッカー展開時に参照）。 */
  assets(): AssetIndex;
  /** 隠し `<input type="file">` 要素を登録する。 */
  fileInput(el: HTMLInputElement): void;
}

/**
 * Studio 標準の「ボイス」画面。全シナリオの台詞を話者・ファイル・割当状態（設定済み / ファイル欠落 / 未設定）で絞り込んで一覧表示する。
 * 各行での試聴・シナリオ該当行へのジャンプ・既存ボイス素材からの選択・音声ファイルのドラッグ＆ドロップ割当に対応し、
 * 割当時は台詞直前の `@voice` 行を更新する（`@voice-auto` の規約どおりのファイル名で決まる行には冗長な `@voice` を追加しない）。
 */
export function voiceView(src: VoicesSource): BuiltinView {
  const screen: Screen = { component: (p) => <VoicesScreen screen={p} src={src} />, class: ["voice-view"] };
  const view: BuiltinView = {
    id: "voices",
    title: S.voices.title,
    screen,
  };
  return view;
}

/** ボイス管理画面のルートコンポーネント（`section.view-surface.voice-view`、行外領域へのファイルドロップも受け付ける）。 */
export function VoicesScreen(props: { screen: ScreenProps; src: VoicesSource }) {
  const src = props.src;
  const el = props.screen.host;
  const T = S.voices;
  const [view, update] = createPlainState<VoiceViewState>({
    list: null,
    loading: false,
    filter: { speaker: null, file: null, status: null },
    limit: PAGE,
    picking: null,
    playing: null,
    locking: false,
    varied: [],
    managed: false,
  });
  const [marks, setMarks] = createStore<VoiceRowMarks>({ picking: {}, playing: {} });
  /** 画面状態を更新し、行別のピッカー・再生マーカー store も同じスナップショット値へ同期する。 */
  const set = (fn: (s: VoiceViewState) => void) => {
    let v!: VoiceViewState;
    update((s) => {
      fn(s);
      v = s;
    });
    setMarks((m) => {
      for (const [field, key] of [["picking", v.picking], ["playing", v.playing]] as const) {
        for (const k of Object.keys(m[field])) if (k !== key) delete m[field][k];
        if (key !== null && !m[field][key]) m[field][key] = true;
      }
    });
  };
  let visible = false;
  let seq = 0;
  const audio = new Audio();
  audio.addEventListener("ended", () => setPlaying(null));
  audio.addEventListener("error", () => {
    if (view().playing) setPlaying(null);
  });
  let fileInput: HTMLInputElement | null = null;
  let pickRow: VoiceRow | null = null;

  function change(next: Partial<VoiceFilter>): void {
    props.screen.remember();
    set((s) => {
      s.filter = { ...s.filter, ...next };
      s.limit = PAGE;
      s.picking = null;
    });
  }

  async function load(): Promise<void> {
    const mine = ++seq;
    if (!view().list)
      set((s) => {
        s.loading = true;
      });
    try {
      // 開いているシナリオの未保存変更を先にフラッシュしてからボイス一覧を取得する（保存失敗時も現在のディスク内容で表示）
      await src.writer.flush().catch(() => undefined);
      const next = await src.api.voices();
      if (mine !== seq) return;
      set((s) => {
        s.list = next;
        s.loading = false;
        s.managed = src.importManaged();
      });
    } catch (e) {
      src.notify(T.failed(errorText(e)));
    }
  }

  async function lock(): Promise<void> {
    set((s) => {
      s.locking = true;
    });
    try {
      // 未保存変更をフラッシュしてから連番固定を実行する（保存エラー時は通知済みのためそのままディスク内容で続行）
      await src.writer.flush().catch((e: unknown) => {
        if (e !== S.save.error) src.notify(errorText(e));
      });
      const r = await src.api.voiceLock();
      src.notify(r.speakers.length === 0 ? T.lockNone : T.locked(r.path, r.total, r.added + r.captured + r.carried));
      if (r.skippedSets > 0) src.notify(T.lockSkipped(r.skippedSets));
      // ルート分岐によって自動連番が複数に分かれた台詞があれば、収録ファイルとの整合を確認できるよう一覧表示する
      set((s) => {
        s.varied = r.varied;
      });
      await load();
    } catch (e) {
      src.notify(T.lockFailed(errorText(e)));
    } finally {
      set((s) => {
        s.locking = false;
      });
    }
  }

  function shown(): VoiceRow[] {
    return filterVoiceRows(view().list?.rows ?? [], view().filter);
  }

  function setPlaying(key: string | null): void {
    set((s) => {
      s.playing = key;
    });
  }

  /** 音声再生 Promise の失敗を監視して通知する（別行の連続再生で中断された `AbortError` は正常動作のため無視）。 */
  function played(p: Promise<void>, path: string, failed?: () => void): void {
    p.catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "AbortError") return;
      failed?.();
      src.notify(T.playFailed(path));
    });
  }

  function togglePlay(r: VoiceRow): void {
    const key = keyOf(r);
    if (view().playing === key) {
      audio.pause();
      setPlaying(null);
      return;
    }
    audio.src = src.assetUrl(r.folder, r.voice);
    played(audio.play(), r.voice, () => setPlaying(null));
    setPlaying(key);
  }

  function preview(t: VoiceTarget): void {
    setPlaying(null);
    audio.src = src.assetUrl(t.folder, t.path);
    played(audio.play(), t.path);
  }

  /**
   * 台詞行への `@voice` 割当編集をファイル単位にまとめて書き込む。
   * ダイアログ操作中にシナリオが変更されていないか `row` 保持の元テキストと照合し、不一致があれば何も書き込まず `stale: true` を返す。
   */
  async function writeAssignments(pairs: readonly { row: VoiceRow; target: VoiceTarget }[]): Promise<{ lines: number; stale: boolean }> {
    const spec = src.commands().find((c) => c.name === "voice")!;
    const byFile = new Map<string, LineEdit[]>();
    let stale = false;
    for (const file of new Set(pairs.map((p) => p.row.file))) {
      const { text, hash } = await src.writer.read(file);
      if (hash !== view().list?.hashes[file]) {
        stale = true;
        continue;
      }
      const lines = text.split("\n");
      const edits = pairs.filter((p) => p.row.file === file).flatMap((p) => voiceLineEdit(p.row, p.target, lines, spec) ?? []);
      if (edits.length > 0) byFile.set(file, edits);
    }
    const r = await src.writer.apply(byFile);
    for (const f of r.failed) if (f.reason === "readonly") src.notify(T.readOnly(f.file));
    return { lines: r.written.reduce((n, f) => n + (byFile.get(f)?.length ?? 0), 0), stale: stale || r.failed.some((f) => f.reason === "changed") };
  }

  /** 単一行へボイスを割り当てて一覧を再取得する（「未設定のみ」フィルタ中は続けて次の未設定行のピッカーを自動で開く）。 */
  async function assign(r: VoiceRow, target: VoiceTarget): Promise<void> {
    if (r.voice === target.path && r.folder === target.folder) {
      src.notify(T.alreadySet);
      return;
    }
    const before = shown().findIndex((x) => keyOf(x) === keyOf(r));
    try {
      const w = await writeAssignments([{ row: r, target }]);
      if (w.stale) src.notify(T.stale);
      else if (w.lines > 0) src.notify(T.assigned(target.path));
    } catch (e) {
      src.notify(T.failed(errorText(e)));
    }
    await load();
    const next = view().filter.status === "unset" ? shown()[Math.max(0, before)] : undefined;
    set((s) => {
      s.picking = next ? keyOf(next) : null;
    });
  }

  /** 単一行への音声ファイル1件ドロップ処理（自動連番行は規約名で配置のみ行い、それ以外は配置＋`@voice` 行を書き込む）。 */
  async function dropOnRow(r: VoiceRow, file: File): Promise<void> {
    if (mediaOf(file.name) !== "audio") {
      src.notify(T.notAudio(file.name));
      return;
    }
    const target = dropTarget(r, file.name);
    try {
      let up = await src.api.uploadAsset(target.folder, target.path, file);
      if (!up.ok) {
        if (!(await askConfirm(S.assets.overwrite(target.path)))) return;
        up = await src.api.uploadAsset(target.folder, target.path, file, true);
      }
      if (!up.ok) return;
      if (r.voice === target.path && r.folder === target.folder) {
        src.notify(T.placed(target.path));
        set((s) => {
          s.picking = null;
        });
        await load();
      } else await assign(r, target);
    } catch (e) {
      src.notify(T.failed(errorText(e)));
    }
  }

  /** 一括ドロップ確認モーダルに渡すデータ（`null` の間はモーダル非表示）。 */
  const [dropData, setDropData] = createSignal<VoiceDropData | null>(null, { ownedWrite: true });

  /** 複数ファイル（または行外へのドロップ）を受け取り、照合プレビューモーダルを開いて確定後に一括反映する。 */
  function dropMany(files: File[]): void {
    const list = view().list;
    if (!list) return;
    // 照合データを構築して画面末尾の確認モーダルを開く（初期フォーカスは VoiceDrop の onSettled が設定）
    setDropData(voiceDropData({ files, rows: list.rows, candidates: shown(), existing: new Set(src.assets().voice ?? []) }));
  }

  async function applyDrop(plan: VoiceDropPlan): Promise<void> {
    let placed = 0;
    try {
      for (const u of plan.uploads) {
        const r = await src.api.uploadAsset(u.target.folder, u.target.path, u.file, u.overwrite);
        if (r.ok) placed++;
      }
      const w = await writeAssignments(plan.assigns);
      src.notify(w.stale ? T.dropStale(placed, w.lines) : T.dropDone(placed, w.lines));
    } catch (e) {
      src.notify(T.failed(errorText(e)));
    }
    set((s) => {
      s.picking = null;
    });
    await load();
  }

  const actions: VoiceViewActions = {
    change,
    lock: () => void lock(),
    open: (file, line) => src.open(file, line),
    more: () =>
      set((s) => {
        s.limit += PAGE;
      }),
    choose: (key) =>
      set((s) => {
        s.picking = s.picking === key ? null : key;
      }),
    closePicker: () =>
      set((s) => {
        s.picking = null;
      }),
    togglePlay,
    preview,
    assign: (r, target) => void assign(r, target),
    pickFile: (r) => {
      pickRow = r;
      fileInput?.click();
    },
    dropOnRow: (r, file) => void dropOnRow(r, file),
    dropMany,
    assets: () => src.assets(),
    fileInput: (input) => {
      fileInput = input;
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        input.value = "";
        if (file && pickRow) void dropOnRow(pickRow, file);
      });
    },
  };


  // 個別行以外のヘッダーや余白へのファイルドロップも受け付け、確認モーダル経由で割り当てられるようにする
  el.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  el.addEventListener("drop", (e) => {
    // すでに個別行のドロップハンドラで処理済みのイベントはスキップする
    if (e.defaultPrevented) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    dropMany(files);
  });

  // 外部変更（別アプリ・AI・別ウィンドウ）を検知したら表示中のみ再読み込みする（入力操作中はフォーカスアウト後に実行）
  followChanges(props.screen, el, () => visible, () => void load());

  props.screen.handle({
    show: () => {
      visible = true;
      void load();
    },
    hide: () => {
      visible = false;
      audio.pause();
      setPlaying(null);
    },
    refresh: () => load(),
    navState: () => ({ ...view().filter }),
    restoreNav: (state) => {
      const s = state as Partial<VoiceFilter> | null;
      if (!s) return;
      set((v) => {
        v.filter = { speaker: s.speaker ?? null, file: s.file ?? null, status: s.status ?? null };
        v.picking = null;
        v.limit = PAGE;
      });
    },
  });
  return (
    <>
      <VoiceScreen state={view()} marks={marks} actions={actions} />
      <Show when={dropData()} keyed>
        {(d) => (
          <VoiceDropOverlay
            data={() => d}
            apply={(plan) => applyDrop(plan)}
            close={() => {
              setDropData(null);
            }}
          />
        )}
      </Show>
    </>
  );
}

/** ボイス画面の内部レイアウト（上部フィルタ・連番固定案内・分岐連番リスト・台詞行一覧）。初回取得完了まで一覧は非表示にする。 */
export function VoiceScreen(props: { state: VoiceViewState; marks: VoiceRowMarks; actions: VoiceViewActions }) {
  const T = S.voices;
  const rows = () => props.state.list?.rows ?? [];
  const visibleRows = createMemo(() => filterVoiceRows(rows(), props.state.filter));
  const shownRows = createMemo(() => visibleRows().slice(0, props.state.limit));
  const voiceSiblings = createMemo(() => shownRows().map(voicePathOf).filter(Boolean));
  // ステータス別件数バッジは、現在の話者・ファイル絞り込みを適用した母集団に対して集計する
  const base = createMemo(() => filterVoiceRows(rows(), { ...props.state.filter, status: null }));
  return (
    <>
      <div class="voice-bar">
        <h2 class="page-title">{T.title}</h2>
        <FilterSelect label={T.speaker} all={T.allSpeakers} values={props.state.list ? [...new Set(rows().map((r) => r.speaker))] : null} current={props.state.filter.speaker} change={(v) => props.actions.change({ speaker: v })} />
        <FilterSelect label={T.file} all={T.allFiles} values={props.state.list ? [...new Set(rows().map((r) => r.file))] : null} current={props.state.filter.file} change={(v) => props.actions.change({ file: v })} />
        <span class="spacer" />
        {/* 自動連番（@voice-auto）を各台詞行の明示 @voice に固定するボタン（lim voice-lock と同等、対象話者が存在するときのみ表示） */}
        <button type="button" class="ghost voice-lock" title={T.lockTitle} hidden={!rows().some((r) => r.how === "auto" || r.pendingAuto)} disabled={props.state.locking} onClick={() => props.actions.lock()}>
          {props.state.locking ? T.locking : T.lock}
        </button>
        <div class="segmented" role="group" aria-label={T.title}>
          <For each={props.state.list ? STATUSES : []}>
            {(s) => (
              <button type="button" class="seg" aria-pressed={props.state.filter.status === s ? "true" : "false"} onClick={() => props.actions.change({ status: s })}>
                {T.filters[s ?? "all"]!}
                <span class="voice-count">{String(s === null ? base().length : base().filter((r) => voiceStatus(r) === s).length)}</span>
              </button>
            )}
          </For>
        </div>
        <input type="file" accept="audio/*" hidden ref={(input) => props.actions.fileInput(input)} />
      </div>
      <p class="voice-banner" hidden={!props.state.managed}>
        {T.importManaged}
      </p>
      <div class="voice-varied" hidden={props.state.varied.length === 0}>
        <Show when={props.state.varied.length > 0}>
          <p>{T.lockVaried(props.state.varied.length)}</p>
          {/* パック内シナリオの台詞は Studio エディタで直接開けないためファイルパス位置のみを表示する */}
          <div class="voice-varied-list">
            <For each={props.state.varied.slice(0, 40)}>
              {(v) =>
                v.pack ? (
                  <button type="button" class="ghost mono" disabled>
                    {`${v.pack}/scenario/${v.file}.lim ${v.line} ${v.speaker} ${v.n}`}
                  </button>
                ) : (
                  <button type="button" class="ghost mono" onClick={() => props.actions.open(v.file, v.line)}>
                    {`${v.file}.lim ${v.line} ${v.speaker} ${v.n}`}
                  </button>
                )
              }
            </For>
          </div>
        </Show>
      </div>
      <p class="voice-hint">{T.hint}</p>
      <div class="voice-scroll">
        <div class="voice-list">
          <Show when={props.state.list} fallback={props.state.loading ? <p class="voice-empty">{T.loading}</p> : null}>
            <Show when={visibleRows().length > 0} fallback={<p class="voice-empty">{rows().length === 0 ? T.empty : T.noHits}</p>}>
              {/* 一覧再取得時も開いているピッカーや検索入力が維持されるよう行キー単位で要素を保持する */}
              <For each={shownRows()} keyed={keyOf}>
                {(r) => <VoiceRowView row={r()} siblings={voiceSiblings()} picking={props.marks.picking[keyOf(r())] === true} playing={props.marks.playing[keyOf(r())] === true} actions={props.actions} />}
              </For>
              <Show when={visibleRows().length > props.state.limit}>
                <button type="button" class="ghost voice-more" onClick={() => props.actions.more()}>
                  {T.more(visibleRows().length - props.state.limit)}
                </button>
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </>
  );
}

/** 絞り込み用セレクトボックス（「すべて」＋候補値リスト、一覧未取得時は非表示）。 */
function FilterSelect(props: { label: string; all: string; values: string[] | null; current: string | null; change(v: string | null): void }) {
  const current = () => (props.current !== null && props.values?.includes(props.current) ? props.current : "");
  return (
    <select aria-label={props.label} onChange={(e) => props.change(e.currentTarget.value || null)}>
      <Show when={props.values}>
        {(values) => (
          <>
            <option value="" selected={current() === ""}>
              {props.all}
            </option>
            <For each={values()}>
              {(v) => (
                <option value={v} selected={current() === v}>
                  {v}
                </option>
              )}
            </For>
          </>
        )}
      </Show>
    </select>
  );
}

function voicePathOf(row: VoiceRow): string {
  return row.voice ? (row.folder === "voice" ? row.voice : `${row.folder}/${row.voice}`) : "";
}

/** 台詞1行分の表示コンポーネント（試聴ボタン・話者・台詞と位置・割当ファイル・ステータス・選択ピッカー・行ドロップ受付）。 */
function VoiceRowView(props: { row: VoiceRow; siblings: readonly string[]; picking: boolean; playing: boolean; actions: VoiceViewActions }) {
  const T = S.voices;
  const key = () => keyOf(props.row);
  const status = () => voiceStatus(props.row);
  const picking = () => props.picking;
  const title = () => (props.row.how === "auto" ? T.howAuto : props.row.how === "voice" ? T.howVoice : props.row.pendingAuto ? T.pendingAuto : undefined);
  return (
    <div
      class={["voice-row", `is-${status()}`, { "is-picking": picking() }]}
      data-key={key()}
      onClick={(e) => {
        if (!(e.target as Element).closest("button, input, select, .voice-picker")) props.actions.open(props.row.file, props.row.line);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        e.currentTarget.classList.add("is-drop");
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove("is-drop");
      }}
      onDrop={(e) => {
        e.currentTarget.classList.remove("is-drop");
        const files = [...(e.dataTransfer?.files ?? [])];
        if (files.length === 0) return;
        e.preventDefault();
        if (files.length === 1) props.actions.dropOnRow(props.row, files[0]!);
        else props.actions.dropMany(files);
      }}
    >
      <button type="button" class="ghost icon-btn voice-play" disabled={!props.row.exists} title={T.play} aria-label={T.play} onClick={() => props.actions.togglePlay(props.row)}>
        {props.playing ? <span class="voice-stop-glyph">■</span> : <Icon name="play" />}
      </button>
      <span class="voice-speaker">{props.row.speaker}</span>
      <span class="voice-text">
        {props.row.text}
        <small class="voice-at mono">{props.row.speakerOfLine ? `${props.row.file}:${props.row.line}、${T.together(props.row.speakerOfLine)}` : `${props.row.file}:${props.row.line}`}</small>
      </span>
      <span class="voice-file mono" title={voicePathOf(props.row) || undefined}>
        {voicePathOf(props.row) ? middleTruncated(voicePathOf(props.row), props.siblings) : "—"}
      </span>
      <span class={["voice-status", `is-${status()}`]} title={title()}>
        {T.status[status()]!}
      </span>
      <button type="button" class="ghost voice-choose" onClick={() => props.actions.choose(key())}>
        {picking() ? T.close : T.choose}
      </button>
      <Show when={picking()}>
        <VoicePicker row={props.row} actions={props.actions} />
      </Show>
    </div>
  );
}

/** 行内に展開する既存ボイス素材ピッカー（展開時に検索欄へフォーカスし、行全体が画面内に収まるようスクロールする）。 */
function VoicePicker(props: { row: VoiceRow; actions: VoiceViewActions }) {
  const T = S.voices;
  const [query, setQuery] = createSignal("");
  const candidates = createMemo(() => assetCandidates(props.actions.assets(), "voice", []));
  const hits = createMemo(() => filterCandidates(candidates(), query(), PICK_LIMIT));
  const hitPaths = createMemo(() => hits().map((c) => c.path));
  let input: HTMLInputElement | undefined;
  onSettled(() => {
    input?.focus({ preventScroll: true });
    input?.closest(".voice-row")?.scrollIntoView({ block: "nearest" });
  });
  return (
    <div class="voice-picker">
      <div class="voice-pick-head">
        <input
          type="search"
          class="voice-pick-input"
          placeholder={T.pickSearch}
          aria-label={T.pickSearch}
          ref={(el) => (input = el)}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              props.actions.closePicker();
            } else if (e.key === "Enter") {
              const first = filterCandidates(candidates(), e.currentTarget.value, 1)[0];
              if (first) props.actions.assign(props.row, { folder: "voice", path: first.path });
            }
          }}
        />
        <button type="button" class="ghost" onClick={() => props.actions.pickFile(props.row)}>
          {T.pickFile}
        </button>
      </div>
      <Show when={props.row.how === "auto"}>
        <p class="voice-hint">{T.autoNote}</p>
      </Show>
      <ul class="voice-pick-list">
        <Show when={hits().length > 0} fallback={<li class="voice-empty">{T.pickEmpty}</li>}>
          <For each={hits()}>
            {(c) => (
              <li>
                <button type="button" class="ghost icon-btn" title={T.play} aria-label={T.play} onClick={() => props.actions.preview({ folder: "voice", path: c.path })}>
                  <Icon name="play" />
                </button>
                <button type="button" class="ghost voice-pick-name mono" title={c.path} onClick={() => props.actions.assign(props.row, { folder: "voice", path: c.path })}>
                  {middleTruncated(c.path, hitPaths())}
                </button>
              </li>
            )}
          </For>
        </Show>
      </ul>
    </div>
  );
}
