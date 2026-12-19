import { opaqueBounds, sanitizeFileBase, variantLayers, variantPreview, type Cast, type CastAppearance, type CastVariant } from "@liminalia/lang";
import { createMemo, createSignal, For, onSettled, Show, untrack, type Accessor } from "solid-js";
import { addLayer, addOptions, addPartsVariant, moveLayer, partOf, removeLayer, removeOption, renameLayer, setDefaultOption, setPart } from "./model/parts.ts";
import { S } from "./strings.ts";
import { errorText } from "./errors.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { Icon } from "./ui/icon.tsx";

/*
 * PartsOverlay コンポーネント（立ち絵パーツ合成ダイアログ、外側の `div.overlay` までを含む）
 *   props:
 *     - `target`: `Accessor<PartsTarget | null>`（対象キャラクター・立ち絵セット・初期選択差分。`null` で閉じ、新規オブジェクトで開き直す）
 *     - `cast`: `Accessor<Cast | null>`（現在の `cast.json` データ。更新時に再描画）
 *     - `source`: `PartsSource`（`save`, `upload`, `url`, `folder`, `notify`。保存はキャラクター画面と同じ `cast.json` 更新 API を経由）
 *     - `close(variant)`: 閉じるボタン / Esc / 背景クリック時のコールバック（選択中だった差分名を渡す）
 *     - `handle`: 現在選択中の差分名を外部から参照するハンドル（任意）
 *   選択状態（レイヤー・差分）は内部 Signal で管理し、現在の立ち絵セットに合わせて有効値へ正規化する（削除時は最前面レイヤーまたは先頭のパーツ合成差分へフォールバック）。
 *   描画内容は `cast`・選択状態・保存完了カウンタから生成するスナップショット（`snap`）を基にし、更新のたびに 3 カラムを再構築する（保存失敗時も元の選択状態へ戻る）。
 *   レイヤー並べ替えは HTML ドラッグ＆ドロップで行い、ドラッグ中はインジケータ用クラス（`drop-above` / `drop-below`）のみを切り替える。
 *   キャラクター画面（`character-view.tsx`）から直接マウントされ、`cast` には `cast.json` の Signal が渡される。
 */

/** パーツ合成ダイアログがキャラクター画面から受け取る依存インターフェース（保存処理はキャラクター画面と同じ `cast.json` 更新経路を使用する）。 */
export interface PartsSource {
  /** `cast.json` を変更して保存する。`mutate` はクローンを書き換え、保存不要な場合は `false` を返す。 */
  save(mutate: (cast: Cast) => boolean | void): Promise<boolean>;
  /** `characters` 配下へ画像をアップロードする（同名ファイルがある場合は上書き確認を行う）。保存先パス、またはキャンセル時は `null` を返す。 */
  upload(path: string, file: File): Promise<string | null>;
  /** `characters` 配下の画像アセット URL を解決する。 */
  url(path: string): string;
  /** 指定キャラクターの立ち絵画像を格納するディレクトリ名を返す。 */
  folder(who: string): string;
  notify(text: string): void;
}

const IMAGE_FILE = /\.(png|webp|gif|jpe?g)$/i;

/**
 * 立ち絵（パーツ合成差分）のプレビュー要素を生成する。パーツ合成の場合は各レイヤー画像を背面から同座標で重ね、通常差分は単一 `<img>` を返す。
 * 各レイヤー画像は同一キャンバスサイズ（PSD 書き出し基準）の前提で重ね合わせる（キャラクター画面でも共用）。
 */
export function spritePicture(set: CastAppearance | undefined, variant: CastVariant, url: (path: string, v?: CastVariant) => string) {
  const layers = variantLayers(set, variant);
  if (!layers) return <img src={url(variantPreview(set, variant), variant)} alt="" draggable="false" />;
  return (
    <span class="parts-stack">
      <For each={layers}>{(path) => <img src={url(path)} alt="" draggable="false" />}</For>
    </span>
  );
}

/** レイヤー画像の非透明領域を切り抜いたサムネイルを生成する（目や口などの小パーツは全体キャンバスのままだと縮小時に視認しづらいため）。 */
const thumbs = new Map<string, Promise<string | null>>();
function croppedThumb(url: string, size = 96): Promise<string | null> {
  let p = thumbs.get(url);
  if (p) return p;
  p = (async () => {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      return null;
    }
    // 全ピクセル走査を避けるため縮小キャンバス上で非透明領域の外接矩形を求める
    const k = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const hgt = Math.max(1, Math.round(img.naturalHeight * k));
    const probe = document.createElement("canvas");
    probe.width = w;
    probe.height = hgt;
    const pc = probe.getContext("2d", { willReadFrequently: true });
    if (!pc) return null;
    pc.drawImage(img, 0, 0, w, hgt);
    const box = opaqueBounds(pc.getImageData(0, 0, w, hgt).data, w, hgt);
    if (!box) return null;
    const sx = box.left / k;
    const sy = box.top / k;
    const sw = box.width / k;
    const sh = box.height / k;
    const scale = Math.min(size / sw, size / sh);
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(sw * scale));
    out.height = Math.max(1, Math.round(sh * scale));
    out.getContext("2d")?.drawImage(img, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return out.toDataURL();
  })();
  thumbs.set(url, p);
  return p;
}

/** インライン名前入力欄を表示中の操作種別（レイヤー追加、レイヤー名変更、差分追加）。 */
export type PartsAsking = "addLayer" | "rename" | "addVariant" | null;

/**
 * ダイアログの描画スナップショット。`set` は更新ごとにクローンされるため、スナップショット更新のたび 3 カラムの内容が再構築され、保存失敗時も元の表示に戻る。
 * `layer` と `variant` は現在の立ち絵セットに対して有効な名前へ正規化済み。
 */
export interface PartsSnapshot {
  who: string;
  appearance: string;
  set: CastAppearance | null;
  layer: string | null;
  variant: string | null;
}

/** パーツ合成ダイアログ内の操作コールバック群。 */
export interface PartsActions {
  close(): void;
  ask(what: PartsAsking): void;
  /** インライン名前入力を確定する（`name` はトリム済み文字列）。 */
  named(what: Exclude<PartsAsking, null>, name: string): void;
  selectLayer(name: string): void;
  selectVariant(name: string): void;
  dragStart(name: string, e: DragEvent): void;
  dragging(): string | null;
  dragEnd(): void;
  dropLayer(target: string, above: boolean): void;
  addImages(layer: string, files: File[]): void;
  removeOption(layer: string, name: string): void;
  setDefault(layer: string, option: string | null): void;
  move(layer: string, to: number): void;
  removeLayer(layer: string): void;
  pick(layer: string, option: string | undefined): void;
  url(path: string): string;
}

/** パーツ合成ダイアログで開く対象（キャラクター ID、立ち絵セット名、初期選択差分名）。 */
export interface PartsTarget {
  who: string;
  appearance: string;
  variant: string | null;
}

/** 有効な選択レイヤー名を返す（削除済みの場合は最前面レイヤーにフォールバックし、セット不在時はそのまま返す）。 */
function layerIn(set: CastAppearance | null, pick: string | null): string | null {
  if (!set) return pick;
  const layers = set.layers ?? [];
  return pick && layers.some((l) => l.name === pick) ? pick : (layers.at(-1)?.name ?? null);
}

/** 有効な選択差分名を返す（削除済みの場合は先頭のパーツ合成差分にフォールバックし、セット不在時はそのまま返す）。 */
function variantIn(set: CastAppearance | null, pick: string | null): string | null {
  if (!set) return pick;
  return pick && set.variants[pick] ? pick : (Object.keys(set.variants).find((k) => set.variants[k]!.parts) ?? null);
}

/**
 * パーツ合成ダイアログ（キャラクター画面から開くモーダル、外側の `div.overlay` を含む）。
 * 立ち絵セットのレイヤー順序・候補画像・デフォルト画像と、差分ごとの「レイヤー → 画像」割り当てを編集し、合成プレビューをリアルタイム表示する。
 * 変更のたびに `cast.json` へ保存し、`cast`・選択状態・保存カウンタから生成したスナップショットで再描画する。
 */
export function PartsOverlay(props: {
  target: Accessor<PartsTarget | null>;
  cast: Accessor<Cast | null>;
  source: PartsSource;
  close(variant: string | null): void;
  handle?(h: { variant(): string | null }): void;
}) {
  /** 直近に開いた対象ターゲット（閉じた後も次回オープンまで DOM 内容を維持する）。 */
  const shown = createMemo<PartsTarget | null>((prev) => props.target() ?? prev ?? null);
  const setOf = (t: PartsTarget | null) => (t ? (props.cast()?.[t.who]?.appearances[t.appearance] ?? null) : null);
  const set = createMemo(() => setOf(shown()));
  // 選択状態 Signal（オープン時に立ち絵セットから初期化し、クローズ後も保持）。描画時は現在のセットに正規化した `layer` / `variant` を使う
  const [layerPick, setLayerPick] = createSignal<string | null>((prev) => {
    const t = props.target();
    return t ? untrack(() => layerIn(setOf(t), null)) : (prev ?? null);
  });
  const [variantPick, setVariantPick] = createSignal<string | null>((prev) => {
    const t = props.target();
    return t ? untrack(() => variantIn(setOf(t), t.variant)) : (prev ?? null);
  });
  const layer = createMemo(() => layerIn(set(), layerPick()));
  const variant = createMemo(() => variantIn(set(), variantPick()));
  /** インライン名前入力欄の表示状態（開き直した際はリセットする）。 */
  const [asking, setAsking] = createSignal<PartsAsking>((prev) => (props.target() ? null : (prev ?? null)));
  /** 保存処理の完了カウンタ（保存失敗時にも UI を元の状態へ戻すためスナップショット再生成のトリガーに使う）。 */
  const [saved, setSaved] = createSignal(0);
  /** 現在ドラッグ中のレイヤー名。 */
  let dragging: string | null = null;

  /** 描画用スナップショット（`set` を毎回クローンすることで更新時にカラム内容を再構築し、保存失敗時も元の状態へ戻す）。 */
  const snap = createMemo<PartsSnapshot>(() => {
    saved();
    const t = shown();
    const s = set();
    return { who: t?.who ?? "", appearance: t?.appearance ?? "", set: s ? structuredClone(s) : null, layer: layer(), variant: variant() };
  });

  props.handle?.({ variant: () => variant() });

  /** 立ち絵セットを変更して保存し、再描画をトリガーする（選択中レイヤー・差分は変更後のセットに合わせて正規化する）。 */
  const change = async (mutate: (set: CastAppearance) => void): Promise<boolean> => {
    const t = props.target();
    if (!t) return false;
    const ok = await props.source.save((cast) => {
      const s = cast[t.who]?.appearances[t.appearance];
      if (!s) return false;
      mutate(s);
    });
    const now = setOf(t);
    setLayerPick(layerIn(now, layerPick()));
    setVariantPick(variantIn(now, variantPick()));
    setSaved((n) => n + 1);
    return ok;
  };

  /** 入力された名前でレイヤー追加・差分追加・レイヤー名変更を実行する。 */
  const named = async (what: Exclude<PartsAsking, null>, name: string): Promise<void> => {
    try {
      if (what === "addLayer") {
        let added = "";
        if (
          await change((s) => {
            added = addLayer(s, name);
          })
        )
          setLayerPick(added);
      } else if (what === "rename") {
        const from = layer();
        if (!from) return;
        let next = from;
        if (
          await change((s) => {
            next = renameLayer(s, from, name);
          })
        )
          setLayerPick(next);
      } else {
        const s = set();
        const v = variant();
        const from = v && s ? s.variants[v] : undefined;
        let added = "";
        if (
          await change((x) => {
            added = addPartsVariant(x, name, from?.parts ? from : undefined);
          })
        )
          setVariantPick(added);
      }
    } catch (e) {
      props.source.notify(S.cast.failed(errorText(e)));
      setSaved((n) => n + 1);
    }
  };

  /** 指定レイヤーに候補画像を追加アップロードする（`<キャラ>/<立ち絵セット>/<レイヤー>/` 配下に配置）。 */
  const addImages = async (layerName: string, files: File[]): Promise<void> => {
    const t = props.target();
    const images = files.filter((f) => IMAGE_FILE.test(f.name));
    if (!t || images.length === 0) return;
    const base = props.source.folder(t.who);
    const dir = [base, sanitizeFileBase(t.appearance), sanitizeFileBase(layerName)].filter(Boolean).join("/");
    const placed: { name: string; path: string }[] = [];
    try {
      for (const file of images) {
        const ext = /\.[^.]+$/.exec(file.name)?.[0]?.toLowerCase() ?? ".png";
        const path = await props.source.upload(`${dir}/${sanitizeFileBase(file.name)}${ext}`, file);
        if (path) placed.push({ name: file.name.replace(/\.[^.]+$/, ""), path });
      }
    } catch (e) {
      props.source.notify(S.cast.failed(errorText(e)));
    }
    if (placed.length === 0) return;
    if (await change((s) => addOptions(s, layerName, placed))) props.source.notify(S.parts.added(placed.length));
  };

  /** 選択中差分における指定レイヤーの使用画像を変更する（`undefined` でレイヤーのデフォルト画像に戻す）。 */
  const pick = async (layerName: string, option: string | undefined): Promise<void> => {
    const name = variant();
    if (!name) return;
    setLayerPick(layerName);
    await change((s) => {
      const v = s.variants[name];
      if (v?.parts) setPart(v, layerName, option);
    });
  };

  const actions: PartsActions = {
    close: () => props.close(variant()),
    ask: (what) => setAsking(what),
    named: (what, name) => void named(what, name),
    selectLayer: (name) => setLayerPick(name),
    selectVariant: (name) => setVariantPick(name),
    dragStart: (name, e) => {
      dragging = name;
      e.dataTransfer?.setData("text/plain", name);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    },
    dragging: () => dragging,
    dragEnd: () => (dragging = null),
    dropLayer: (target, above) => {
      const moving = dragging;
      dragging = null;
      if (!moving || moving === target) return;
      void change((s) => {
        const order = (s.layers ?? []).filter((x) => x.name !== moving).map((x) => x.name);
        const at = order.indexOf(target);
        // UI 上は手前のレイヤーほど上に並ぶため、上側へのドロップは配列末尾側（前面）への移動になる
        moveLayer(s, moving, above ? at + 1 : at);
      });
    },
    addImages: (layerName, files) => void addImages(layerName, files),
    removeOption: (layerName, name) => void change((s) => removeOption(s, layerName, name)),
    setDefault: (layerName, option) => void change((s) => setDefaultOption(s, layerName, option)),
    move: (layerName, to) => void change((s) => moveLayer(s, layerName, to)),
    removeLayer: (layerName) =>
      void askConfirm(S.parts.removeLayerConfirm(layerName)).then((ok) => {
        if (ok) void change((s) => removeLayer(s, layerName));
      }),
    pick: (layerName, option) => void pick(layerName, option),
    url: (path) => props.source.url(path),
  };

  return (
    <div
      class="overlay"
      hidden={!props.target()}
      onMouseDown={(e) => e.target === e.currentTarget && actions.close()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          actions.close();
        }
      }}
    >
      <PartsDialog snap={snap()} asking={asking()} actions={actions} />
    </div>
  );
}

/** パーツ合成ダイアログ本体（ヘッダーおよびレイヤー・プレビュー・差分の 3 カラム）。スナップショット更新ごとに各カラムの中身を再構築する。 */
export function PartsDialog(props: { snap: PartsSnapshot; asking: PartsAsking; actions: PartsActions }) {
  return (
    <div class="dialog parts" role="dialog" aria-modal="true" aria-label={S.parts.title}>
      <header class="parts-head">
        <h3>{S.parts.title}</h3>
        <span class="parts-who mono">{props.snap.who === "" && props.snap.appearance === "" ? "" : `${props.snap.who} / ${props.snap.appearance}`}</span>
        <span class="spacer" />
        <button type="button" class="ghost" onClick={() => props.actions.close()}>
          {S.parts.close}
        </button>
      </header>
      {/* スクロール位置を保つ外枠カラムは維持し、内部のみスナップショット単位で再構築する */}
      <div class="parts-body">
        <div class="parts-col parts-layers">
          <Show when={props.snap} keyed>
            {(snap) => (snap.set ? layersColumn(snap.set, snap, () => props.asking, props.actions) : <p class="parts-empty">{S.parts.gone}</p>)}
          </Show>
        </div>
        <div class="parts-col parts-preview">
          <Show when={props.snap} keyed>
            {(snap) => preview(snap, props.actions)}
          </Show>
        </div>
        <div class="parts-col parts-variants">
          <Show when={props.snap} keyed>
            {(snap) => (snap.set ? variantsColumn(snap.set, snap, () => props.asking, props.actions) : null)}
          </Show>
        </div>
      </div>
    </div>
  );
}

/** 中央の合成プレビュー領域（立ち絵セットが存在しない場合は非表示）。 */
function preview(snap: PartsSnapshot, a: PartsActions) {
  const set = snap.set;
  if (!set) return null;
  const v = snap.variant ? set.variants[snap.variant] : undefined;
  return <div class="parts-canvas">{v ? spritePicture(set, v, (path) => a.url(path)) : <span class="parts-empty">{S.parts.noVariant}</span>}</div>;
}

/** カラム見出しの「＋」ボタン（クリックするとその場にインライン名前入力欄を表示する）。 */
function addButton(title: string, what: Exclude<PartsAsking, null>, asking: () => PartsAsking, a: PartsActions, label: string) {
  return (
    <Show
      when={asking() === what}
      fallback={
        <button type="button" class="ghost icon-btn" title={title} aria-label={title} onClick={() => a.ask(what)}>
          <Icon name="plus" />
        </button>
      }
    >
      {nameInput(label, "", what, a)}
    </Show>
  );
}

// ---- レイヤー列 ----

function layersColumn(set: CastAppearance, snap: PartsSnapshot, asking: () => PartsAsking, a: PartsActions) {
  const layers = set.layers ?? [];
  // 前面レイヤーほど上に表示する（一般的なペイントツールと同じ並び順）
  const rows = [...layers].reverse();
  return (
    <>
      <header class="parts-col-head">
        <h4>{S.parts.layers}</h4>
        {addButton(S.parts.addLayer, "addLayer", asking, a, S.parts.layerName)}
      </header>
      <div class="parts-layer-list" role="list">
        {rows.length > 0 ? (
          <For each={rows}>
            {(l) => {
              const half = (e: DragEvent, row: HTMLElement) => {
                const r = row.getBoundingClientRect();
                return e.clientY < r.top + r.height / 2;
              };
              return (
                <button
                  type="button"
                  class={["parts-layer", { on: l.name === snap.layer }]}
                  draggable="true"
                  data-layer={l.name}
                  onClick={() => a.selectLayer(l.name)}
                  onDragStart={(e) => a.dragStart(l.name, e)}
                  onDragOver={(e) => {
                    const dragging = a.dragging();
                    if (!dragging || dragging === l.name) return;
                    e.preventDefault();
                    const above = half(e, e.currentTarget);
                    e.currentTarget.classList.toggle("drop-above", above);
                    e.currentTarget.classList.toggle("drop-below", !above);
                  }}
                  onDragLeave={(e) => e.currentTarget.classList.remove("drop-above", "drop-below")}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.remove("drop-above", "drop-below");
                    a.dropLayer(l.name, half(e, e.currentTarget));
                  }}
                  onDragEnd={() => a.dragEnd()}
                >
                  <span class="parts-layer-name mono">{l.name}</span>
                  <span class="parts-soft">{S.parts.count(Object.keys(l.options).length)}</span>
                </button>
              );
            }}
          </For>
        ) : (
          <p class="parts-empty">{S.parts.noLayers}</p>
        )}
      </div>
      {layerDetail(set, snap, asking, a)}
    </>
  );
}

/** 選択中レイヤーの候補画像・デフォルト画像・順序移動・名前変更・削除セクション。 */
function layerDetail(set: CastAppearance, snap: PartsSnapshot, asking: () => PartsAsking, a: PartsActions) {
  const layers = set.layers ?? [];
  const l = layers.find((x) => x.name === snap.layer);
  if (!l) return <div />;
  const index = layers.indexOf(l);
  const v = snap.variant ? set.variants[snap.variant] : undefined;
  const picked = v?.parts ? partOf(set, v, l.name) : null;
  let input: HTMLInputElement | undefined;
  const dropFiles = (e: DragEvent & { currentTarget: HTMLElement }) => {
    e.currentTarget.classList.remove("is-drop");
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    a.addImages(l.name, files);
  };
  return (
    <section class="parts-layer-detail">
      <header class="parts-col-head">
        <h4 class="mono">{l.name}</h4>
        <Show
          when={asking() === "rename"}
          fallback={
            <button type="button" class="ghost" onClick={() => a.ask("rename")}>
              {S.parts.rename}
            </button>
          }
        >
          {nameInput(S.parts.layerName, l.name, "rename", a)}
        </Show>
      </header>
      <label class="parts-field">
        <span class="parts-label">{S.parts.defaultImage}</span>
        <select aria-label={S.parts.defaultImage} onChange={(e) => e.currentTarget.isConnected && a.setDefault(l.name, e.currentTarget.value === "" ? null : e.currentTarget.value)}>
          <option value="" selected={!l.default}>
            {S.parts.none}
          </option>
          <For each={Object.keys(l.options)}>
            {(k) => (
              <option value={k} selected={l.default === k}>
                {k}
              </option>
            )}
          </For>
        </select>
      </label>
      <div
        class="parts-options"
        onDragOver={(e) => {
          if (!e.dataTransfer?.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          e.currentTarget.classList.add("is-drop");
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove("is-drop");
        }}
        onDrop={dropFiles}
      >
        <For each={Object.entries(l.options)}>
          {([name, option]) => {
            const path = typeof option === "string" ? option : option.image;
            return (
            <div class="parts-option-box">
              <button type="button" class={["parts-option", { on: picked === name }]} title={path} disabled={!v?.parts} onClick={() => a.pick(l.name, name)}>
                <span
                  class="parts-thumb"
                  ref={(thumb) =>
                    void croppedThumb(a.url(path)).then((data) => {
                      if (data) thumb.style.backgroundImage = `url("${data}")`;
                    })
                  }
                />
                <span class="parts-option-name mono">
                  {name}
                  {l.default === name ? <span class="parts-default">{S.parts.isDefault}</span> : null}
                </span>
              </button>
              <button type="button" class="ghost icon-btn parts-option-del" title={S.parts.removeImage} aria-label={S.parts.removeImage} onClick={() => a.removeOption(l.name, name)}>
                <Icon name="close" />
              </button>
            </div>
            );
          }}
        </For>
        <button type="button" class="parts-option is-add" onClick={() => input?.click()}>
          <span class="parts-thumb">
            <Icon name="plus" />
          </span>
          <span class="parts-option-name">{S.parts.addImages}</span>
        </button>
        <input
          type="file"
          accept="image/png,image/webp,image/gif,image/jpeg"
          multiple
          hidden
          ref={(el) => (input = el)}
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = "";
            a.addImages(l.name, files);
          }}
        />
      </div>
      <div class="parts-actions">
        <button type="button" class="ghost" disabled={index === layers.length - 1} onClick={() => a.move(l.name, index + 1)}>
          {S.parts.front}
        </button>
        <button type="button" class="ghost" disabled={index === 0} onClick={() => a.move(l.name, index - 1)}>
          {S.parts.back}
        </button>
        <span class="spacer" />
        <button type="button" class="ghost danger" onClick={() => a.removeLayer(l.name)}>
          {S.parts.removeLayer}
        </button>
      </div>
    </section>
  );
}

// ---- 差分列 ----

function variantsColumn(set: CastAppearance, snap: PartsSnapshot, asking: () => PartsAsking, a: PartsActions) {
  const v = snap.variant ? set.variants[snap.variant] : undefined;
  return (
    <>
      <header class="parts-col-head">
        <h4>{S.parts.variants}</h4>
        {addButton(S.parts.addVariant, "addVariant", asking, a, S.parts.variantName)}
      </header>
      <div class="parts-variant-list" role="listbox" aria-label={S.parts.variants}>
        <For each={Object.entries(set.variants)}>
          {([k, variant]) => (
            <button type="button" role="option" aria-selected={k === snap.variant ? "true" : "false"} class={["parts-variant", { on: k === snap.variant }]} onClick={() => a.selectVariant(k)}>
              <span class="mono">{k}</span>
              {variant.parts ? null : <span class="parts-soft">{S.parts.single}</span>}
            </button>
          )}
        </For>
      </div>
      {v?.parts && (set.layers?.length ?? 0) > 0 ? partPicks(set, v, snap, a) : v ? <p class="parts-empty">{v.parts ? S.parts.noLayers : S.parts.singleNote}</p> : null}
    </>
  );
}

/** 選択中差分のレイヤー別画像ピッカー（前面レイヤー順。「既定」は `parts` からキーを外してレイヤーのデフォルト画像を使用する）。 */
function partPicks(set: CastAppearance, v: CastVariant, snap: PartsSnapshot, a: PartsActions) {
  return (
    <section class="parts-picks">
      <h4>{S.parts.picks(snap.variant ?? "")}</h4>
      <For each={[...(set.layers ?? [])].reverse()}>
        {(l) => {
          const written = !!v.parts && Object.hasOwn(v.parts, l.name);
          return (
            <label class="parts-field">
              <span class="parts-label mono">{l.name}</span>
              <select
                class="mono"
                aria-label={l.name}
                onChange={(e) => {
                  if (!e.currentTarget.isConnected) return;
                  const value = e.currentTarget.value;
                  a.pick(l.name, value === "\u0000" ? undefined : value);
                }}
              >
                <option value={"\u0000"} selected={!written}>
                  {S.parts.useDefault(l.default ?? null)}
                </option>
                <option value="" selected={written && v.parts![l.name] === ""}>
                  {S.parts.none}
                </option>
                <For each={Object.keys(l.options)}>
                  {(k) => (
                    <option value={k} selected={written && v.parts![l.name] === k}>
                      {k}
                    </option>
                  )}
                </For>
              </select>
            </label>
          );
        }}
      </For>
    </section>
  );
}

// ---- 補助 UI コンポーネント ----

/** ボタン位置にインライン表示する名前入力欄（Enter で確定、Esc またはフォーカス喪失でキャンセル）。 */
function nameInput(label: string, value: string, what: Exclude<PartsAsking, null>, a: PartsActions) {
  let input: HTMLInputElement | undefined;
  let done = false;
  const finish = (ok: boolean) => {
    if (done || !input) return;
    done = true;
    const name = input.value.trim();
    a.ask(null);
    if (ok && name !== "" && name !== value) a.named(what, name);
  };
  onSettled(() => {
    input?.focus();
    input?.select();
  });
  return (
    <input
      type="text"
      class="parts-input"
      value={value}
      placeholder={label}
      aria-label={label}
      ref={(el) => (input = el)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }
      }}
      onBlur={(e) => {
        // 再描画で DOM から切り離された際に発火する `blur` イベントは無視する
        if (e.currentTarget.isConnected) finish(false);
      }}
    />
  );
}
