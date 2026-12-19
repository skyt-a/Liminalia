import { appearanceKey, type Cast } from "@liminalia/lang";
import { createEffect, createMemo, createSignal, For, getOwner, onSettled, runWithOwner, Show, type Accessor, type Setter } from "solid-js";
import type { Api } from "./api.ts";
import { fetchCastState, LAYERED_FILE, loadImage, prepareVariants, SPRITE_FILE, updateCast, uploadAsset } from "./asset-import.ts";
import { guessKind, kindsFor, mediaOf, type AssetKind, type Media, type MediaProbe } from "./model/asset-kind.ts";
import { buildDropAiImportPrompt } from "./model/drop-ai-import.ts";
import { Icon } from "./ui/icon.tsx";
import { S, studioLanguage } from "./strings.ts";
import { middleTruncated } from "./dom.ts";
import { errorText } from "./errors.ts";
import { extOf } from "./model/asset-kind.ts";

/** ファイルドロップ取り込み確認ダイアログが Studio 本体に要求するホストインターフェース。 */
export interface DropImportHost {
  api: Api;
  assetUrl(kind: string, path: string): string;
  /** ゲーム画面の解像度を返す（背景画像か立ち絵かの自動判定基準に使用）。 */
  screen(): { width: number; height: number };
  notify(text: string): void;
  /** 素材追加完了後のコールバック（プロジェクト情報を再取得させる）。 */
  changed(): Promise<void>;
  /** 現在開いているシナリオファイルとカーソル行・シーン名（AI による背景・スチル配置先推論のコンテキスト用）。 */
  currentScript?(): { file: string; line: number; scene?: string | null } | null;
  /** AI 機能が利用可能か。 */
  aiAvailable?(): boolean;
  /** ドロップされた素材ファイルを AI に渡し、自動命名・配置を行う依頼下書きを開く。 */
  aiImport?(input: { files: File[]; prompt: string }): void;
}

/** ドロップされたファイル1件分の行データ（取り込み先カテゴリと補足テキストはファイル中身の非同期解析後に更新されるため Signal で保持）。 */
export interface DropRow {
  file: File;
  media: Media | null;
  /** 選択可能な取り込み先カテゴリ一覧（`"skip"` の前に並べる）。 */
  kinds: readonly AssetKind[];
  /** サムネイル表示情報（画像なら Object URL、それ以外は種別記号）。 */
  thumb: { url: string } | { glyph: string };
  /** 取り込み非対応ファイルか（補足テキストを警告色で表示）。 */
  warn: boolean;
  /** 選択中の取り込み先カテゴリ（`"skip"` は取り込まない）。 */
  kind: Accessor<AssetKind | "skip">;
  setKind: Setter<AssetKind | "skip">;
  meta: Accessor<string>;
  setMeta: Setter<string>;
}

/** 立ち絵登録先キャラクター選択欄の表示状態（行のカテゴリ選択とキャラクター選択から導出）。 */
interface SpriteState {
  hidden: boolean;
  newNameHidden: boolean;
  note: string;
}

/** 新規キャラクター作成を表す特別な選択肢値（キャスト名に使えない `@` を含めて既存名との衝突を防ぐ）。 */
const NEW = "@new";
/** アルファチャンネル（透過ピクセル）有無を高速判定するための縮小プローブ解像度（px）。 */
const PROBE_SIZE = 256;

/*
 * コンポーネント `DropImportOverlay`: Studio 画面へのファイルドロップ時に開く取り込み確認モーダル（外枠 `div.overlay` を含む）。
 * - 各ファイルの拡張子および画像解像度・透過有無・音声長から取り込み先カテゴリを自動判定し（`model/asset-kind.ts`）、手動で変更可能にする。
 * - 立ち絵（`characters`）と判定された画像は、選択したキャラクター（または新規作成キャラクター）の表情差分として一括登録する。
 * - Studio 本体では `app/shell.tsx` にマウントされ、`store.overlays.drop` を購読する（取り込み完了後は `host.changed()` を待ってから閉じる）。
 */

/** ファイルドロップ取り込み確認モーダル（カテゴリ自動判定・メタデータ解析・アップロード処理を含む）。 */
export function DropImportOverlay(props: { files: Accessor<readonly File[] | null>; host: DropImportHost; close(): void }) {
  const owner = getOwner();
  let newName!: HTMLInputElement;
  let run!: HTMLButtonElement;
  const [rows, setRows] = createSignal<readonly DropRow[]>([]);
  /** 登録先キャラクターの候補名一覧（読み込み完了前は `null` でセレクト選択肢を空にする）。 */
  const [names, setNames] = createSignal<readonly string[] | null>(null);
  /** 選択中の登録先キャラクター ID（新規作成時は `NEW`、候補未取得時は `""`）。 */
  const [who, setWho] = createSignal("");
  const [running, setRunning] = createSignal(false);
  let cast: Cast = {};
  /** サムネイル表示用に生成した Object URL 一覧（クローズ時に `URL.revokeObjectURL` で解放）。 */
  let urls: string[] = [];
  /** 再オープン時に古い非同期解析結果を破棄するための世代カウンタ。 */
  let generation = 0;
  let busy = false;
  /** モーダルが現在開いているか（Esc キーでのクローズ判定用）。 */
  let isOpen = false;
  const sprites = () => rows().filter((r) => r.kind() === "characters" && SPRITE_FILE.test(r.file.name));
  const sprite = createMemo<SpriteState>(() => {
    const n = sprites().length;
    return { hidden: n === 0, newNameHidden: names() !== null && who() !== NEW, note: S.dropImport.spriteNote(n) };
  });
  const dropUrls = () => {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
  };

  const row = (file: File): DropRow => {
    const T = S.dropImport;
    const media = mediaOf(file.name);
    const [kind, setKind] = createSignal<AssetKind | "skip">(media ? (guessKind(file.name, {}, props.host.screen()) ?? "skip") : "skip");
    const [meta, setMeta] = createSignal<string>(media ? T.probing : LAYERED_FILE.test(file.name) ? T.layered : T.unsupported);
    let thumb: DropRow["thumb"];
    if (media === "image") {
      const url = URL.createObjectURL(file);
      urls.push(url);
      thumb = { url };
    } else thumb = { glyph: media === "audio" ? "♪" : media === "video" ? "▶" : media === "font" ? "Aa" : extOf(file.name) };
    return { file, media, kinds: media ? kindsFor(media) : [], thumb, warn: !media, kind, setKind, meta, setMeta };
  };

  /** 画像の寸法・透過有無や音声の再生時間を読み取り、初期のファイル名ベース判定を補正する（失敗時はファイル名判定を維持）。 */
  const probe = async (row: DropRow, at: number): Promise<void> => {
    if (!row.media) return;
    const found: MediaProbe = {};
    const notes: string[] = [];
    if (row.media === "image") {
      const image = await probeImage(row.file);
      if (image) {
        found.image = image;
        notes.push(S.assets.size(image.width, image.height));
      }
    } else if (row.media === "audio") {
      const duration = await probeDuration(row.file);
      if (duration !== undefined) {
        found.duration = duration;
        notes.push(S.dropImport.seconds(Math.round(duration * 10) / 10));
      }
    }
    if (at !== generation) return;
    row.setMeta(notes.join(" "));
    // 非同期解析中にユーザーが手動でカテゴリを変更していた場合は、ユーザーの選択を優先して維持する
    const guessed = guessKind(row.file.name, {}, props.host.screen()) ?? "skip";
    if (row.kind() === guessed) row.setKind(guessKind(row.file.name, found, props.host.screen()) ?? "skip");
  };

  /** ファイル名のプレフィックス（例: `yui_smile.png` の `yui`）に一致する既存キャラクターがいれば初期選択し、なければ新規作成を選択する。 */
  const fillWho = () => {
    const list = Object.keys(cast);
    // 画像中身の解析完了前（立ち絵と確定する前）にも呼ばれるため、画像ファイル全体の先頭からプレフィックスを探す
    const prefix = (sprites()[0] ?? rows().find((r) => r.media === "image"))?.file.name.replace(/\.[^.]+$/, "").split(/[_\-\s]/)[0] ?? "";
    const pick = list.find((n) => n.toLowerCase() === prefix.toLowerCase()) ?? NEW;
    setNames(list);
    setWho(pick);
    if (pick === NEW && !newName.value && /^[\p{L}\p{N}_-]+$/u.test(prefix)) newName.value = prefix;
  };

  /** 立ち絵の登録先キャラクター ID と新規作成フラグを確定する（入力不正時は通知を出して `null` を返す）。 */
  const spriteTarget = (): { who: string; isNew: boolean } | null => {
    const chosen = who();
    if (chosen && chosen !== NEW) return { who: chosen, isNew: false };
    const name = newName.value.trim();
    if (!name) {
      props.host.notify(S.dropImport.noCharacter);
      newName.focus();
      return null;
    }
    if (name in cast) return { who: name, isNew: false };
    if (/[\s"=()#@]/.test(name)) {
      props.host.notify(S.cast.badName(name));
      return null;
    }
    return { who: name, isNew: true };
  };

  const apply = async (): Promise<void> => {
    if (busy) return;
    const T = S.dropImport;
    const list = sprites();
    const target = list.length > 0 ? spriteTarget() : null;
    if (list.length > 0 && !target) return;
    busy = true;
    setRunning(true);
    const fail = (e: unknown) => props.host.notify(T.failed(errorText(e)));
    let added = 0;
    const done: string[] = [];
    try {
      for (const r of rows()) {
        const kind = r.kind();
        if (kind === "skip" || list.includes(r)) continue;
        try {
          if (await uploadAsset(props.host.api, kind, r.file.name, r.file)) added++;
        } catch (e) {
          fail(e);
        }
      }
      if (added > 0) done.push(T.done(added));
      if (target) {
        const n = await addSprites(props.host, target.who, target.isNew, list.map((r) => r.file), fail);
        if (n > 0) done.push(T.spriteDone(n, target.who));
      }
    } finally {
      busy = false;
    }
    if (done.length > 0) props.host.notify(done.join(S.sentenceSep));
    if (added > 0 || done.length > 0) await props.host.changed();
    props.close();
  };

  // ドロップファイル配列が更新されたら再判定を開始し、閉じたら進行中の解析結果とサムネイル URL を破棄する
  createEffect(
    () => props.files(),
    (files) => {
      const at = ++generation;
      dropUrls();
      busy = false;
      isOpen = files !== null;
      // 初回マウント時（閉じた状態）は何も書き込まない
      if (!files) return;
      setRunning(false);
      newName.value = "";
      setNames(null);
      setWho("");
      // 各行が内部に Signal を持つため、コンポーネント自身の Owner スコープ配下で生成する
      const made = runWithOwner(owner, () => files.map(row));
      setRows(made);
      run.focus();
      // キャスト一覧および各ファイルの中身（画像サイズ・透過・音声長）を非同期で読み取り、順次カテゴリ判定を更新する
      void fetchCastState()
        .then((state) => {
          if (at !== generation) return;
          cast = state.file.cast;
          fillWho();
        })
        .catch(() => {
          if (at !== generation) return;
          cast = {};
          fillWho();
        });
      for (const r of made) void probe(r, at);
    },
  );
  const aiImport = async () => {
    if (busy || !props.host.aiImport) return;
    const picked = rows().filter((r) => r.kind() !== "skip");
    if (picked.length === 0) return;
    busy = true;
    setRunning(true);
    try {
      const wantKinds = new Set<string>(picked.map((r) => r.kind() as AssetKind));
      if (picked.some((r) => r.media === "image")) {
        wantKinds.add("backgrounds");
        wantKinds.add("characters");
      }
      const [assetList, extraRes] = await Promise.all([
        props.host.api
          .assetList()
          // 素材一覧の取得に失敗しても、ドロップされたファイル情報だけで AI 依頼を組み立てる
          .catch(() => null),
        props.host.api
          .extra()
          // ギャラリー設定の取得に失敗しても、既存ファイルと画面情報だけで AI 依頼を組み立てる
          .catch(() => null),
      ]);
      const existingAssets: Record<string, string[]> = {};
      if (assetList) {
        for (const folder of assetList) {
          if (wantKinds.has(folder.kind)) existingAssets[folder.kind] = folder.files.map((f) => f.path);
        }
      }
      const selectedWho = sprite().hidden ? null : who() === NEW ? newName?.value.trim() || null : who() || null;
      const prompt = buildDropAiImportPrompt({
        items: picked.map((r) => {
          const k = r.kind() as AssetKind;
          return {
            fileName: r.file.name,
            kind: k,
            kindLabel: S.assets.kinds[k] ?? k,
            meta: r.meta() && r.meta() !== S.dropImport.probing ? r.meta() : undefined,
          };
        }),
        screen: props.host.screen(),
        currentScript: props.host.currentScript?.() ?? null,
        existingAssets,
        extra: extraRes?.extra ?? null,
        characterName: selectedWho,
        lang: studioLanguage(),
      });
      props.close();
      props.host.aiImport({ files: picked.map((r) => r.file), prompt });
    } finally {
      busy = false;
      setRunning(false);
    }
  };
  onSettled(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !busy) {
        e.preventDefault();
        props.close();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <div class="overlay" hidden={props.files() === null} onMouseDown={(e) => e.target === e.currentTarget && props.close()}>
      <DropImportView
        rows={rows()}
        names={names()}
        who={who()}
        sprite={sprite()}
        running={running()}
        canAi={!!props.host.aiImport && rows().some((r) => r.kind() !== "skip") && (props.host.aiAvailable?.() ?? true)}
        newNameRef={(el) => (newName = el)}
        runRef={(el) => (run = el)}
        pickWho={(value) => setWho(value)}
        close={() => props.close()}
        apply={() => void apply()}
        aiImport={() => void aiImport()}
      />
    </div>
  );
}

/** 立ち絵画像群を指定キャラクターの表情差分としてアップロード・登録する（未登録キャラクターなら新規作成し、追加した差分数を返す）。 */
async function addSprites(host: DropImportHost, who: string, isNew: boolean, files: File[], fail: (e: unknown) => void): Promise<number> {
  try {
    const state = await fetchCastState();
    const cast = structuredClone(state.file.cast);
    // キャラクター画面の「キャラクターを追加」と同じ初期構造（default 立ち絵セット）を作成する
    cast[who] ??= { defaultAppearance: "default", appearances: { default: { variants: {} } } };
    const app = appearanceKey(cast[who]!);
    if (!cast[who]!.appearances[app]) cast[who]!.appearances[app] = { variants: {} };
    const added = await prepareVariants({ api: host.api, assetUrl: host.assetUrl, cast, screen: state.project.screen, key: who, app, files, fail });
    if (added.length === 0) return 0;
    const notes = await updateCast((f) => {
      f.cast[who] ??= { defaultAppearance: "default", appearances: { default: { variants: {} } } };
      if (isNew && !f.speakers.includes(who)) f.speakers.push(who);
      const a = (f.cast[who]!.appearances[app] ??= { variants: {} });
      const first = Object.keys(a.variants).length === 0;
      for (const v of added) a.variants[v.key] = v.variant;
      // 最初の差分を追加する際、normal / default 名の差分がなければ先頭差分を defaultVariant に設定する
      if (first && !a.defaultVariant && !added.some((v) => v.key === "normal" || v.key === "default")) a.defaultVariant = added[0]!.key;
    });
    for (const n of notes) host.notify(n);
    return added.length;
  } catch (e) {
    fail(e);
    return 0;
  }
}

interface DropImportViewProps {
  rows: readonly DropRow[];
  names: readonly string[] | null;
  /** 現在選択されている登録先キャラクター ID（新規作成時は `NEW`）。 */
  who: string;
  sprite: SpriteState;
  running: boolean;
  canAi?: boolean;
  newNameRef(el: HTMLInputElement): void;
  runRef(el: HTMLButtonElement): void;
  /** 登録先キャラクターの選択変更ハンドラ。 */
  pickWho(value: string): void;
  close(): void;
  apply(): void;
  aiImport?(): void;
}

/** ドロップ取り込み確認ダイアログの内部ビュー（ファイル一覧行と立ち絵登録先キャラクター欄）。 */
export function DropImportView(props: DropImportViewProps) {
  const T = S.dropImport;
  const siblings = createMemo(() => props.rows.map((r) => r.file.name));
  let select: HTMLSelectElement | undefined;
  // `<option>` 要素群の描画後に選択値を反映する（キャスト一覧の非同期到着時にも追従）
  createEffect(
    () => [props.names, props.who] as const,
    ([, who]) => {
      if (select) select.value = who;
    },
  );
  return (
    <div class="dialog drop-import" role="dialog" aria-modal="true" aria-label={T.title}>
      <h3>{T.title}</h3>
      <p class="muted">{T.intro}</p>
      <ul class="drop-import-list">
        <For each={props.rows}>{(row) => <DropImportRow row={row} siblings={siblings()} />}</For>
      </ul>
      <section class="drop-import-sprite" hidden={props.sprite.hidden}>
        <h4>{T.spriteHeading}</h4>
        <div class="drop-import-who">
          <select aria-label={T.spriteHeading} ref={(el) => (select = el)} onChange={(e) => props.pickWho(e.currentTarget.value)}>
            <Show when={props.names}>
              {(names) => (
                <>
                  <For each={names()}>{(n) => <option value={n}>{n}</option>}</For>
                  <option value={NEW}>{T.newCharacter}</option>
                </>
              )}
            </Show>
          </select>
          <input type="text" class="mono" placeholder={T.newName} aria-label={T.newName} hidden={props.sprite.newNameHidden} ref={(el) => props.newNameRef(el)} />
        </div>
        <p class="muted">{props.sprite.note}</p>
      </section>
      <footer>
        <button type="button" class="ghost" onClick={() => props.close()}>
          {T.cancel}
        </button>
        <Show when={props.canAi && props.aiImport}>
          <button type="button" class="drop-import-ai" title={T.aiImportTitle} disabled={props.running} onClick={() => props.aiImport?.()}>
            <Icon name="spark" />
            {T.aiImport}
          </button>
        </Show>
        <button type="button" class="primary" disabled={props.running} ref={(el) => props.runRef(el)} onClick={() => props.apply()}>
          {props.running ? T.running : T.run}
        </button>
      </footer>
    </div>
  );
}

/** ファイル1件分の行コンポーネント（サムネイル・ファイル名と補足情報・カテゴリ選択セレクト）。 */
function DropImportRow(props: { row: DropRow; siblings: readonly string[] }) {
  let select: HTMLSelectElement | undefined;
  // `<option>` 描画後に自動判定されたカテゴリ値をセレクト要素へ同期する（中身解析後の再判定にも追従）
  createEffect(
    () => props.row.kind(),
    (kind) => {
      if (select) select.value = kind;
    },
  );
  return (
    <li class={["drop-import-row", { "is-off": !props.row.media }]}>
      <span class="drop-import-thumb">
        {"url" in props.row.thumb ? <img src={props.row.thumb.url} alt="" decoding="async" /> : <span class="asset-glyph">{props.row.thumb.glyph}</span>}
      </span>
      <span class="drop-import-name">
        <span class="mono" title={props.row.file.name}>{middleTruncated(props.row.file.name, props.siblings)}</span>
        <small class={["muted", { warn: props.row.warn }]}>{props.row.meta()}</small>
      </span>
      <select
        aria-label={props.row.file.name}
        disabled={!props.row.media}
        ref={(el) => (select = el)}
        onChange={(e) => props.row.setKind(e.currentTarget.value as AssetKind | "skip")}
      >
        <For each={props.row.kinds}>{(k) => <option value={k}>{S.assets.kinds[k] ?? k}</option>}</For>
        <option value="skip">{S.dropImport.skip}</option>
      </select>
    </li>
  );
}

/** 画像ファイルの解像度と透過ピクセルの有無を検査する（デコード失敗時は `null`）。 */
async function probeImage(file: File): Promise<{ width: number; height: number; alpha: boolean } | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    if (!img) return null;
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height) return null;
    // JPEG 形式はアルファチャンネルを持たないためピクセル走査を省略する
    if (/\.jpe?g$/i.test(file.name)) return { width, height, alpha: false };
    const scale = Math.min(1, PROBE_SIZE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return { width, height, alpha: false };
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let alpha = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! < 250) {
        alpha = true;
        break;
      }
    }
    return { width, height, alpha };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 音声ファイルの再生時間（秒）を取得する（取得失敗時は `undefined`）。 */
function probeDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (value: number | undefined) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      audio.removeAttribute("src");
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), 5000);
    audio.preload = "metadata";
    audio.addEventListener("loadedmetadata", () => finish(Number.isFinite(audio.duration) ? audio.duration : undefined), { once: true });
    audio.addEventListener("error", () => finish(undefined), { once: true });
    audio.src = url;
  });
}
