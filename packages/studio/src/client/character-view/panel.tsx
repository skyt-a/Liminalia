import { appearanceKey, baseVariant, folderOf, referenceVariantKey, type CastAppearance, type CastEntry, type CastModel, type CastVariant } from "@liminalia/lang";
import { createMemo, createProjection, createSignal, For, onSettled, type ParentProps, Show, useContext } from "solid-js";
import type { JSX } from "@solidjs/web";
import { CAST_NOTE_MAX, FACE_CROP, type CastUsage, type FaceCrop } from "../../protocol.ts";
import type { CastState } from "../asset-import.ts";
import { variantModel, setVariantModel, MODEL_PLUGINS } from "../model/cast-model.ts";
import { spritePicture } from "../parts-editor.tsx";
import { FACE_THUMB } from "../look.tsx";
import { S } from "../strings.ts";
import { setThumb, thumbUrl } from "../thumbs.ts";
import { Icon } from "../ui/icon.tsx";
import { CharCtx, speakerOf, type CharDeps } from "./deps.ts";
import { withPathPicker } from "../path-picker.tsx";

/** キャラクター設定パネル生成時の初期入力（キャラクター切り替え時およびプロジェクト再読み込み時にパネルごと再構築する）。 */
export interface PanelInput {
  key: string;
  entry: CastEntry;
  state: CastState;
  usage: CastUsage;
  images: readonly string[];
  models: { live2d: readonly string[]; spine: readonly string[] };
}

/** 既定の表情差分が確定しているか（`defaultVariant` または `normal` / `default` が存在するか。構文チェックの `castWarnings` と同じ判定）。 */
function variantDecided(a: CastAppearance): boolean {
  return [a.defaultVariant, "normal", "default"].some((k) => !!k && !!a.variants[k]);
}

/** 既定の立ち絵セットが確定しているか（`defaultAppearance` または `default` が存在するか。`castWarnings` と同じ判定）。 */
function appearanceDecided(entry: CastEntry): boolean {
  return [entry.defaultAppearance, "default"].some((k) => !!k && !!entry.appearances[k]);
}

/** 台詞テキスト装飾（`cast.json` の `text`）のプロパティを更新する（`undefined` で削除し、全項目が空になったら `text` 自体を削除）。 */
function setText<K extends keyof NonNullable<CastEntry["text"]>>(e: CastEntry, k: K, value: NonNullable<CastEntry["text"]>[K] | undefined): void {
  const text = { ...e.text };
  if (value === undefined) delete text[k];
  else text[k] = value;
  if (Object.keys(text).length > 0) e.text = text;
  else delete e.text;
}

/** 名前欄画像・メッセージ枠画像（`cast.json` の `nameImage`・`windowImage`）を更新する（`""` で削除）。 */
function setOptional(e: CastEntry, k: "nameImage" | "windowImage", path: string): void {
  if (path) e[k] = path;
  else delete e[k];
}

/** ラベル付きフォーム項目ラッパー（単一入力欄の場合はスクリーンリーダー向けに呼び出し側で `aria-label` も付与する）。 */
function Field(props: ParentProps<{ label: string }>) {
  return (
    <div class="chars-field">
      <span class="chars-label">{props.label}</span>
      <span class="chars-value">{props.children}</span>
    </div>
  );
}

/** インラインの名前編集入力欄（Enter で確定、Esc またはフォーカスアウトでキャンセル）。 */
function InlineInput(props: { value?: string; placeholder?: string; label: string; select?: boolean; commit(value: string): void | Promise<void>; cancel(): void }) {
  let input!: HTMLInputElement;
  let done = false;
  onSettled(() => {
    if (props.select) input.select();
    else input.focus();
  });
  return (
    <input
      ref={input}
      type="text"
      class="chars-input"
      value={props.value}
      placeholder={props.placeholder}
      aria-label={props.label}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          const value = input.value.trim();
          done = true;
          if (value === "") props.cancel();
          else void props.commit(value);
        }
        if (e.key === "Escape") {
          done = true;
          props.cancel();
        }
      }}
      onBlur={() => {
        if (!done) {
          done = true;
          props.cancel();
        }
      }}
    />
  );
}

/** ファイルのドラッグ＆ドロップ受付ディレクティブ（ドロップされたファイル群を `take` に渡す）。 */
function dropTarget(take: (files: File[]) => void): (el: HTMLElement) => void {
  return (target) => {
    target.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      target.classList.add("is-drop");
    });
    target.addEventListener("dragleave", (e) => {
      if (!target.contains(e.relatedTarget as Node | null)) target.classList.remove("is-drop");
    });
    target.addEventListener("drop", (e) => {
      target.classList.remove("is-drop");
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      take(files);
    });
  };
}

/** 名前の表示色（`cast.json` の `color`）入力欄（16px カラースウォッチとカラーコード入力）。 */
function colorInput(value: string, set: (color: string) => void, label: string = S.cast.color): JSX.Element {
  return (
    <span class="chars-color">
      <input type="color" class="chars-swatch" value={value || "#ffffff"} aria-label={label} onChange={(e) => set(e.currentTarget.value)} />
      <span class={["chars-text", "mono", { "chars-soft": !value }]}>{value || S.cast.colorDefault}</span>
      {value ? (
        <button type="button" class="ghost" onClick={() => set("")}>
          {S.cast.colorReset}
        </button>
      ) : null}
    </span>
  );
}

/** `image/` フォルダ内の画像選択セレクトボックス（空選択はプロジェクト既定値）。 */
function imageSelect(images: readonly string[], value: string, label: string, set: (path: string) => void): JSX.Element {
  const list = value && !images.includes(value) ? [value, ...images] : images;
  return (
    <select aria-label={label} onChange={(e) => set(e.currentTarget.value)}>
      <option value="">{S.cast.colorDefault}</option>
      <For each={list}>
        {(p) => (
          <option value={p} selected={p === value}>
            {p}
          </option>
        )}
      </For>
    </select>
  );
}

/**
 * キャラクター詳細設定パネル。上部ヒーロー領域にキャラクターのテーマカラーを敷き、左に立ち絵プレビュー、右に表示名・キャラクター ID・表示色・
 * 既定立ち絵セット・制作メモ・立ち絵操作ボタン（位置調整・口パクとまばたき・画像差し替え）を配置する。
 * 下部には表情差分グリッド、選択中差分の口パク・まばたき設定、Live2D / Spine モデル設定、キャラクター別テキスト装飾、顔切り出し位置、削除ボタンを並べる。
 * 立ち絵セットと差分の選択切り替えはパネル全体を再構築せずリアクティブに更新する。
 */
export function castPanel(c: PanelInput): JSX.Element {
  const d = useContext(CharCtx);
  const { view: v, act } = d;
  const { key, entry, state, usage } = c;
  const speaker = speakerOf(state.file.speakers, key, entry);
  const lines = usage.cast[key]?.length ?? 0;
  const appearances = Object.keys(entry.appearances);
  const a = createMemo(() => {
    const app = v.appearance();
    return app ? entry.appearances[app] : undefined;
  });
  const shownKey = createMemo(() => {
    const name = v.variant();
    const set = a();
    return name && set?.variants[name] ? name : referenceVariantKey(set);
  });
  const shown = createMemo(() => {
    const k = shownKey();
    return k ? a()?.variants[k] : undefined;
  });
  const rendered = () => act.modelThumbnail(shownKey() ?? "");
  /** 表示中の差分が単一画像である場合、その画像に対するプロジェクトプラグインのアクション一覧を返す（パーツ合成や Live2D / Spine モデル差分では非表示）。 */
  const pluginButtons = createMemo(() => {
    const name = shownKey();
    const variant = shown();
    const app = v.appearance();
    if (!name || !variant || !app || !variant.image || variant.parts || variantModel(entry.model, variant)) return [];
    return act.pluginActions({ kind: "characters", path: variant.image, cast: { who: key, appearance: app, variant: name } });
  });
  /** 口パク・まばたき設定欄および Live2D / Spine 差分設定欄の編集対象となる選択中差分。 */
  const detail = createMemo(() => {
    const name = v.variant();
    const app = v.appearance();
    const variant = name ? a()?.variants[name] : undefined;
    return name && app && variant ? { app, name, v: variant } : null;
  });
  const modelDetail = createMemo(() => {
    const x = detail();
    const m = x ? variantModel(entry.model, x.v) : null;
    if (!x || !m) return null;
    const file = typeof m.src === "string" ? m.src : "";
    return { ...x, m, file, names: v.modelNames().get(`${m.type} ${file}`) };
  });
  const face = createMemo(() => {
    const variant = shown();
    return variant ? { app: v.appearance(), a: a(), v: variant } : null;
  });
  const [editing, setEditing] = createSignal<"cast" | "speaker" | "setSpeaker" | null>(null);
  let replace!: HTMLInputElement;
  let aiReplaceInput!: HTMLInputElement;

  const renameInput = (kind: "cast" | "speaker", name: string) => (
    <InlineInput
      value={name}
      label={S.cast.rename}
      select
      commit={async (to) => {
        await act.rename(kind, name, to);
        setEditing(null);
      }}
      cancel={() => setEditing(null)}
    />
  );
  const renameButton = (kind: "cast" | "speaker") => (
    <button type="button" class="ghost chars-rename" onClick={() => setEditing(kind)}>
      {S.cast.rename}
    </button>
  );
  const save = (mutate: Parameters<CharDeps["act"]["save"]>[0]) => void act.save(mutate);

  /** 表示名（ゲーム内の台詞名前欄に出る話者名）項目。話者未設定時は設定用入力欄を表示する。 */
  const speakerField = speaker ? (
    <Field label={S.cast.speaker}>
      <Show
        when={editing() === "speaker"}
        fallback={
          <>
            <span class="chars-text">{speaker}</span>
            {renameButton("speaker")}
          </>
        }
      >
        {renameInput("speaker", speaker)}
      </Show>
    </Field>
  ) : (
    <Field label={S.cast.speaker}>
      <span class="chars-text chars-soft">{S.cast.noSpeaker}</span>
      <Show
        when={editing() === "setSpeaker"}
        fallback={
          <button type="button" class="ghost" onClick={() => setEditing("setSpeaker")}>
            {S.cast.setSpeaker}
          </button>
        }
      >
        <InlineInput
          value={key}
          label={S.cast.speaker}
          select
          commit={(name) =>
            act
              .save((f) => {
                const e = f.cast[key]!;
                if (name === key) delete e.speaker;
                else e.speaker = name;
                if (!f.speakers.includes(name)) f.speakers.push(name);
              })
              .then(() => undefined)
          }
          cancel={() => setEditing(null)}
        />
      </Show>
    </Field>
  );

  return (
    <div class="chars-box" ref={(el) => d.look.paint(el, key)}>
      {/* 上部ヒーロー領域（テーマカラー背景）: 左に立ち絵プレビュー、右に表示名・ID・色・既定立ち絵セット・メモ・立ち絵操作 */}
      <div class="chars-hero">
        <div class="chars-stand">
          <Show when={rendered()} fallback={shown() ? spritePicture(a(), shown()!, act.url) : <span class="chars-stand-empty">{S.cast.noSprite}</span>}>
            <img src={rendered()} alt="" draggable="false" />
          </Show>
        </div>
        <div class="chars-info">
          <div class="chars-fields chars-hero-row">
            {speakerField}
            <Field label={S.cast.castName}>
              <Show
                when={editing() === "cast"}
                fallback={
                  <>
                    <span class="chars-text mono">{key}</span>
                    {renameButton("cast")}
                  </>
                }
              >
                {renameInput("cast", key)}
              </Show>
            </Field>
          </div>
          <div class="chars-fields chars-hero-row is-color">
            <Field label={S.cast.color}>
              {colorInput(entry.color ?? "", (color) =>
                save((f) => {
                  if (color) f.cast[key]!.color = color;
                  else delete f.cast[key]!.color;
                }),
              )}
            </Field>
            {appearances.length > 0 ? (
              <Field label={S.cast.defaultAppearance}>
                <select
                  aria-label={S.cast.defaultAppearance}
                  disabled={appearances.length < 2}
                  onChange={(e) => {
                    const value = e.currentTarget.value;
                    save((f) => {
                      f.cast[key]!.defaultAppearance = value;
                    });
                  }}
                >
                  {/* 立ち絵セットが1つだけなら自動確定とし、2つ以上かつ未指定の場合のみ「未設定」プレースホルダーを表示する */}
                  {appearances.length < 2 || appearanceDecided(entry) ? null : (
                    <option value="" selected disabled>
                      {S.cast.unset(entry.appearances[appearanceKey(entry)]?.label ?? appearanceKey(entry))}
                    </option>
                  )}
                  <For each={appearances}>
                    {(x) => (
                      <option value={x} selected={(appearances.length < 2 || appearanceDecided(entry)) && x === appearanceKey(entry)}>
                        {entry.appearances[x]!.label ?? x}
                      </option>
                    )}
                  </For>
                </select>
              </Field>
            ) : null}
          </div>
          {/* キャラクター制作メモ（設定や声優メモなど。studio.json にのみ保存しゲーム本編には含めない）。フォーカスアウト時に保存 */}
          <label class="chars-field chars-memo-field">
            <span class="chars-label">{S.cast.note}</span>
            <textarea class="chars-memo" rows={3} maxlength={CAST_NOTE_MAX} placeholder={S.cast.notePlaceholder} aria-label={S.cast.note} value={act.note(key)} onChange={(e) => act.setNote(key, e.currentTarget.value.trim())} />
          </label>
        </div>
      </div>
      {/* 下部セクション群: 表情差分一覧、選択差分の口パク・まばたき、モデル設定、キャラクター別テキスト装飾、顔切り出し位置、削除 */}
      <div class="chars-sections">
        {spritesPanel(d, c, {
          parts: () => {
            const app = v.appearance();
            if (app) act.openParts(key, app, shownKey());
          },
          head: () => act.openHead(key, entry),
          shown: () => !!shown(),
          actions: () => (
          <div class="chars-actions chars-hero-actions">
            <button type="button" onClick={() => act.adjust({ who: key, ...(v.appearance() ? { appearance: v.appearance()! } : {}), ...(shownKey() ? { variant: shownKey()! } : {}) })}>
              {S.cast.adjust}
            </button>
            <button type="button" disabled={!shownKey()} onClick={() => act.lipBlink(shownKey())}>
              {S.cast.lipBlink}
            </button>
            <button
              type="button"
              disabled={!shown()}
              onClick={() => {
                const name = shownKey();
                const variant = shown();
                const app = v.appearance();
                void act.chooseFiles(replace, { kind: "characters", folder: variant ? folderOf(variant.image) : act.folderFor(key), accept: replace.accept, multiple: false }, (files) => (files[0] && name && variant && app ? act.replaceImage(key, app, name, variant, files[0]) : Promise.resolve()));
              }}
            >
              {S.cast.replaceImage}
            </button>
            <Show when={d.ai}>
              <button
                type="button"
                class="chars-ai-replace"
                disabled={!shown()}
                title={S.cast.aiReplaceHint}
                ref={dropTarget((files) => {
                  const name = shownKey();
                  const app = v.appearance();
                  if (name && app) act.aiReplaceVariant(key, app, name, files);
                })}
                onClick={() => aiReplaceInput.click()}
              >
                <Icon name="spark" />
                {S.cast.aiReplace}
              </button>
              <input
                ref={aiReplaceInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={() => {
                  const files = [...(aiReplaceInput.files ?? [])];
                  aiReplaceInput.value = "";
                  const name = shownKey();
                  const app = v.appearance();
                  if (name && app && files.length > 0) act.aiReplaceVariant(key, app, name, files);
                }}
              />
            </Show>
            {/* 表示中の差分画像に対するプロジェクトプラグインのアクションボタン */}
            <For each={pluginButtons()}>
              {(b) => (
                <button type="button" onClick={() => b.run()}>
                  {b.title}
                </button>
              )}
            </For>
            <input
              ref={replace}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={() => {
                const file = replace.files?.[0];
                replace.value = "";
                const name = shownKey();
                const variant = shown();
                const app = v.appearance();
                if (file && name && variant && app) void act.replaceImage(key, app, name, variant, file);
              }}
            />
          </div>
          ),
        })}
        <Show when={detail()} keyed>
          {(x) => variantPanel(d, key, x.app, x.name, x.v)}
        </Show>
        <Show when={modelDetail()} keyed>
          {(x) => variantModelPanel(d, key, entry, x.app, x.name, x.v, x.m, x.file, x.names)}
        </Show>
        <section class="chars-section chars-secondary">
          <header class="chars-section-head">
            <h3 class="chars-heading">{S.cast.customHeading}</h3>
          </header>
          <div class="chars-fields">
            {/* 台詞テキストの装飾（cast.json の text）および専用名前欄・メッセージ枠画像 */}
            <Field label={S.cast.textColor}>{colorInput(entry.text?.color ?? "", (color) => save((f) => setText(f.cast[key]!, "color", color || undefined)), S.cast.textColor)}</Field>
            <Field label={S.cast.textFont}>
              {/* フォント（CSS font-family）入力欄。Enter またはフォーカスアウトで保存する */}
              <input type="text" class="chars-plain" value={entry.text?.font ?? ""} placeholder={S.cast.textFontDefault} aria-label={S.cast.textFont} onChange={(e) => {
                  // 保存処理は非同期キュー経由で実行されるため、e.currentTarget がクリアされる前に現在の入力値を読み取る
                  const font = e.currentTarget.value.trim();
                  save((f) => setText(f.cast[key]!, "font", font || undefined));
                }}
              />
            </Field>
            <Field label={S.cast.textItalic}>
              <input type="checkbox" checked={entry.text?.italic === true} aria-label={S.cast.textItalic} onChange={(e) => {
                  const italic = e.currentTarget.checked;
                  save((f) => setText(f.cast[key]!, "italic", italic ? true : undefined));
                }}
              />
            </Field>
            <Field label={S.cast.nameImage}>{imageSelect(c.images, entry.nameImage ?? "", S.cast.nameImage, (path) => save((f) => setOptional(f.cast[key]!, "nameImage", path)))}</Field>
            <Field label={S.cast.windowImage}>{imageSelect(c.images, entry.windowImage ?? "", S.cast.windowImage, (path) => save((f) => setOptional(f.cast[key]!, "windowImage", path)))}</Field>
            <Field label={S.cast.model}>{modelSelect(d, key, entry)}</Field>
            {entry.model?.type === "live2d" || entry.model?.type === "spine" ? <Field label={S.cast.modelFile}>{modelFileSelect(d, c.models, key, entry.model)}</Field> : null}
          </div>
        </section>
        <Show when={face()} keyed>
          {(x) => facePanel(d, key, x.app, x.a, x.v)}
        </Show>
        <div class="chars-actions chars-danger">
          <button type="button" class="ghost danger" onClick={() => void act.removeCast(key, speaker, lines)}>
            {S.cast.remove}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 立ち絵モデル種別（`cast.json` の `model.type`）セレクトボックス。切り替え時はその種別の既定モデル設定を初期化する。 */
function modelSelect(d: CharDeps, key: string, entry: CastEntry): JSX.Element {
  const type = entry.model?.type ?? "";
  const kinds = ["", "sway", ...MODEL_PLUGINS];
  const list = type && !kinds.includes(type) ? [...kinds, type] : kinds;
  return (
    <select
      aria-label={S.cast.model}
      onChange={(e) => {
        const select = e.currentTarget;
        // 必要なプラグインやモデルファイルが未導入の場合は保存せず、セレクトボックスの表示を元の値に戻す（導入案内はブリッジ層が通知）
        if (!d.act.setModel(key, select.value)) select.value = type;
      }}
    >
      <For each={list}>
        {(k) => (
          <option value={k} selected={k === type}>
            {S.cast.models[k || "none"] ?? k}
          </option>
        )}
      </For>
    </select>
  );
}

/** Live2D / Spine モデルファイル（`characters/` 配下）の選択セレクトボックス。 */
function modelFileSelect(d: CharDeps, models: PanelInput["models"], key: string, model: CastModel): JSX.Element {
  const kind = model.type as "live2d" | "spine";
  const value = typeof model.src === "string" ? model.src : "";
  const files = models[kind];
  const list = value && !files.includes(value) ? [value, ...files] : files;
  // 「未選択」オプションは旧データ等で src が空の場合のみ表示し、選択済み状態から空の src へ戻せないようにする
  return withPathPicker(
    <select class="mono" aria-label={S.cast.modelFile} onChange={(e) => d.act.setModelFile(key, model, e.currentTarget.value)}>
      {value ? null : (
        <option value="" selected>
          {S.cast.modelFileNone}
        </option>
      )}
      <For each={list}>
        {(p) => (
          <option value={p} selected={p === value}>
            {p}
          </option>
        )}
      </For>
    </select>,
    { base: "assets", under: "characters", paths: () => files },
  );
}

/** 表情差分セクションから呼び出す立ち絵補助ツール（パーツ合成・頭サイズ揃え・選択差分アクション）。 */
interface SpriteTools {
  parts(): void;
  head(): void;
  /** 現在表示中の差分が存在するか（存在しない場合は「頭のサイズを揃える」を無効化）。 */
  shown(): boolean;
  /** 選択中の差分に対する操作ボタン群（位置調整・口パクとまばたき・画像差し替え・AI 差し替えなど）。 */
  actions(): JSX.Element;
}

/**
 * 表情差分セクション: ヘッダー行（未使用件数・立ち絵セット切替・フォルダ表示・素材から選択・差分追加）と差分カードグリッドを描画する。
 * 画像や PSD ファイルはカードグリッドへのドラッグ＆ドロップでも追加できる。
 */
function spritesPanel(d: CharDeps, c: PanelInput, tools: SpriteTools): JSX.Element {
  const { view: v, act } = d;
  const { key, entry, usage } = c;
  const keys = Object.keys(entry.appearances);
  const [adding, setAdding] = createSignal(false);
  /** 現在選択中の立ち絵セット名（切り替え時に表情差分グリッドを再構築する）。 */
  const app = createMemo(() => {
    const name = v.appearance();
    return name && entry.appearances[name] ? name : null;
  });
  const unusedCount = () => {
    const name = app();
    if (!name) return 0;
    const used = usage.variants?.[key]?.[name] ?? {};
    const set = entry.appearances[name]!;
    return Object.keys(set.variants).filter((k) => !used[k] && k !== baseVariant(set)).length;
  };
  let fileInput!: HTMLInputElement;
  let aiFileInput!: HTMLInputElement;
  const pickFiles = () => {
    const name = app();
    return name ? act.chooseFiles(fileInput, { kind: "characters", folder: act.folderFor(key), accept: fileInput.accept, multiple: true }, (files) => act.addVariants(key, name, files)) : Promise.resolve();
  };
  return (
    <section class="chars-section chars-expressions">
      <header class="chars-section-head">
        <h3 class="chars-heading">{S.cast.expressions}</h3>
        {unusedCount() > 0 ? <span class="chars-soft chars-unused-count">{S.cast.unusedCount(unusedCount())}</span> : null}
        <div class="chars-sets" role="tablist">
          {/* 立ち絵セットが1つのみの場合はセット切替タブを出さず、追加ボタンのみ表示する */}
          <Show when={keys.length > 1}>
            <For each={keys}>
              {(x) => (
                <button type="button" role="tab" class="chars-set mono" aria-selected={v.appearance() === x ? "true" : "false"} onClick={() => act.pickAppearance(x)}>
                  {entry.appearances[x]!.label ?? x}
                </button>
              )}
            </For>
          </Show>
          <Show
            when={adding()}
            fallback={
              <button type="button" class="ghost icon-btn" title={S.cast.addAppearance} aria-label={S.cast.addAppearance} onClick={() => setAdding(true)}>
                <Icon name="plus" />
              </button>
            }
          >
            <InlineInput
              placeholder={S.cast.appearanceName}
              label={S.cast.appearanceName}
              commit={async (raw) => {
                await act.addAppearance(key, entry, raw);
                setAdding(false);
              }}
              cancel={() => setAdding(false)}
            />
          </Show>
        </div>
        <span class="spacer" />
        <button type="button" class="ghost desktop-only" title={`characters/${act.folderFor(key)}`} onClick={() => act.reveal(key)}>
          {S.assets.reveal}
        </button>
        <Show when={app()}>
          {/* 素材フォルダ内の既存画像から選択して差分登録するボタン */}
          <button type="button" class="ghost chars-variant-pick" onClick={() => void act.addFromAssets(key, app()!)}>
            {S.cast.fromAssets}
          </button>
          <button type="button" class="ghost chars-variant-add" title={S.cast.dropHint} onClick={() => void pickFiles()}>
            {S.cast.addVariant}
          </button>
          <Show when={d.ai}>
            <button
              type="button"
              class="ghost chars-ai-import"
              title={S.cast.aiImportHint}
              ref={dropTarget((files) => {
                const name = app();
                if (name) act.aiImportVariants(key, name, files);
              })}
              onClick={() => aiFileInput.click()}
            >
              <Icon name="spark" />
              {S.cast.aiImport}
            </button>
            <input
              ref={aiFileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={() => {
                const files = [...(aiFileInput.files ?? [])];
                aiFileInput.value = "";
                const name = app();
                if (name && files.length > 0) act.aiImportVariants(key, name, files);
              }}
            />
          </Show>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,.psd,.psb"
            multiple
            hidden
            onChange={() => {
              const files = [...(fileInput.files ?? [])];
              fileInput.value = "";
              const name = app();
              if (name) void act.addVariants(key, name, files);
            }}
          />
        </Show>
      </header>
      <Show when={app()} keyed>
        {(name) => variantGrid(d, c, keys, name, tools)}
      </Show>
    </section>
  );
}

/** 選択中立ち絵セットの差分カードグリッドと下部フッター操作行（標準差分指定・パーツ合成・頭サイズ揃え・立ち絵セット削除）。 */
function variantGrid(d: CharDeps, c: PanelInput, keys: readonly string[], app: string, tools: SpriteTools): JSX.Element {
  const { view: v, act } = d;
  const { key, entry, usage } = c;
  const a = entry.appearances[app]!;
  const base = baseVariant(a);
  const used = usage.variants?.[key]?.[app] ?? {};
  const variantUsesMap = usage.variantUses?.[key]?.[app] ?? {};
  const variantKeys = Object.keys(a.variants);
  // 差分が数百件に及ぶ場合でも全カードを再評価しないよう、createProjection で選択が変化した前後の2枚だけを更新する
  let prev: string | null = null;
  const on = createProjection<Record<string, boolean>>((draft) => {
    const now = v.variant();
    if (prev !== null && prev !== now) draft[prev] = false;
    if (now !== null) draft[now] = true;
    prev = now;
  }, {});
  const activeVariant = () => {
    const now = v.variant();
    return now && a.variants[now] ? now : null;
  };
  return (
    <>
      <div class="chars-variants" ref={dropTarget((files) => void act.addVariants(key, app, files))}>
        <For each={Object.entries(a.variants)}>
          {([k, variant]) => {
            const images = act.pictureUrls(a, variant);
            // シナリオ内で明示指定された回数を集計する（標準差分は指定なしでも表示されるため、0回でも未使用扱いしない）
            const n = used[k] ?? 0;
            const unused = n === 0 && k !== base;
            const marks = [variant.lip?.length ? S.cast.lip : "", variant.blink?.length ? S.cast.blink : ""].filter(Boolean).join(" ");
            return (
              <button type="button" class={["chars-variant", { on: on[k] === true, "is-unused": unused }]} title={`${variant.image}\n${unused ? S.cast.unusedTitle : S.cast.usedTitle(n)}`} onClick={() => act.pickVariant(k)}>
                <Show when={act.modelThumbnail(k)} fallback={
                  <span
                    class="chars-variant-image"
                    data-image={JSON.stringify(images)}
                    ref={(el) => {
                      // グリッドの各カードは縮小サムネイルで描画する（パーツ合成レイヤーも同一比率で縮小されるため重なり位置は保たれる）
                      el.style.background = act.faceCss(key, []);
                      void Promise.all(images.map((u) => thumbUrl(u, FACE_THUMB))).then((small) => (el.style.background = act.faceCss(key, small)));
                    }}
                  />
                }>
                  <span
                    class="chars-variant-image"
                    data-image={JSON.stringify([act.modelThumbnail(k)])}
                    style={{ background: act.faceCss(key, [act.modelThumbnail(k)!]) }}
                  />
                </Show>
                <span class="chars-variant-name mono">{k}</span>
                <span class={["chars-soft", "chars-variant-use", { "is-unused": unused }]}>{[unused ? S.cast.unused : n > 0 ? S.cast.used(n) : "", marks].filter(Boolean).join(" ")}</span>
              </button>
            );
          }}
        </For>
      </div>
      {tools.actions()}
      <Show when={activeVariant()}>
        {(name) => {
          const list = () => variantUsesMap[name()] ?? [];
          return (
            <div class="chars-variant-uses">
              <div class="chars-variant-uses-head">
                <span class="chars-variant-uses-title">{S.cast.variantUses}</span>
                <span class="chars-variant-uses-key mono">{name()}</span>
                <span class="chars-soft">{list().length > 0 ? S.cast.used(list().length) : S.cast.variantUsesEmpty}</span>
              </div>
              <Show when={list().length > 0}>
                <ul class="chars-variant-uses-list">
                  <For each={list()}>
                    {(u) => (
                      <li>
                        <button type="button" class="ghost chars-variant-use-link" title={u.preview} onClick={() => act.open(u.file, u.line)}>
                          <span class="chars-variant-use-file mono">{u.file}</span>
                          <span class="chars-variant-use-line">{S.map.line(u.line)}</span>
                          <Show when={u.preview}>
                            <span class="chars-variant-use-preview">{u.preview}</span>
                          </Show>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          );
        }}
      </Show>
      <div class="chars-sprite-row">
        {/* 標準の差分（差分名省略時に使われる既定差分）: 差分が2つ以上ある場合のみ選択欄を表示する */}
        {variantKeys.length > 1 ? (
          <label class="chars-base">
            <span class="chars-label">{S.cast.baseVariant}</span>
            <select
              class="mono"
              aria-label={S.cast.baseVariant}
              onChange={(e) => {
                const value = e.currentTarget.value;
                void act.save((f) => {
                  f.cast[key]!.appearances[app]!.defaultVariant = value;
                });
              }}
            >
              {/* 標準差分が未確定（先頭要素への暗黙フォールバック中）の場合は「未設定」を表示し、明示選択された時点で書き込む */}
              {variantDecided(a) ? null : (
                <option value="" selected disabled>
                  {S.cast.unset(baseVariant(a) ?? "")}
                </option>
              )}
              <For each={variantKeys}>
                {(k) => (
                  <option value={k} selected={variantDecided(a) && k === baseVariant(a)}>
                    {k}
                  </option>
                )}
              </For>
            </select>
          </label>
        ) : null}
        <button type="button" class="ghost" title={S.parts.openTitle} onClick={() => tools.parts()}>
          {S.parts.open}
        </button>
        <button type="button" class="ghost" title={S.cast.head.openTitle} disabled={!tools.shown()} onClick={() => tools.head()}>
          {S.cast.head.open}
        </button>
        <Show when={v.headUndo() === key}>
          <button type="button" class="ghost" onClick={() => act.undoHead()}>
            {S.cast.head.undo}
          </button>
        </Show>
        <span class="spacer" />
        {keys.length > 1 ? (
          <button type="button" class="ghost danger" onClick={() => void act.removeAppearance(key, app, Object.keys(a.variants).length)}>
            {S.cast.removeAppearance}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** 選択中差分の詳細編集パネル（差分名・画像パス・口パクとまばたきのフレーム画像・差分削除）。 */
function variantPanel(d: CharDeps, key: string, app: string, name: string, v: CastVariant): JSX.Element {
  const { act } = d;
  const [renaming, setRenaming] = createSignal(false);
  const frames = (part: "lip" | "blink") => {
    const list = v[part] ?? [];
    let input!: HTMLInputElement;
    return (
      <div class="chars-frames" ref={dropTarget((files) => void act.addFrames(key, app, name, part, files))}>
        {/* 閉じる・半目・開く・半目のように同一画像パスが複数回並ぶことがあるため、インデックス付きで描画する */}
        {list.map((path, i) => (
            <span class="chars-frame" title={path}>
              <img alt="" draggable="false" ref={(el) => setThumb(el, act.url(path))} />
              <button
                type="button"
                class="ghost chars-frame-del"
                title={S.cast.removeFrame}
                aria-label={S.cast.removeFrame}
                onClick={() => {
                  const at = i;
                  void act.save((f) => {
                    const target = f.cast[key]!.appearances[app]!.variants[name]!;
                    const next = (target[part] ?? []).filter((_, j) => j !== at);
                    if (next.length) target[part] = next;
                    else delete target[part];
                  });
                }}
              >
                <Icon name="close" />
              </button>
            </span>
        ))}
        <button type="button" class="ghost" onClick={() => void act.chooseFiles(input, { kind: "characters", folder: act.folderFor(key), accept: input.accept, multiple: true }, (files) => act.addFrames(key, app, name, part, files))}>
          {`＋ ${S.cast.addFrame}`}
        </button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/webp,image/gif"
          multiple
          hidden
          onChange={() => {
            const files = [...(input.files ?? [])];
            input.value = "";
            void act.addFrames(key, app, name, part, files);
          }}
        />
      </div>
    );
  };
  return (
    <section class="chars-section chars-detail">
      <header class="chars-section-head">
        <h3 class="chars-heading">{S.cast.lipBlink}</h3>
        <span class="chars-soft mono">{name}</span>
      </header>
      <div class="chars-fields chars-fields-wide">
        <Field label={S.cast.variantName}>
          <span class="chars-text mono">{name}</span>
          <Show
            when={renaming()}
            fallback={
              <button type="button" class="ghost chars-rename" onClick={() => setRenaming(true)}>
                {S.cast.rename}
              </button>
            }
          >
            <InlineInput
              value={name}
              label={S.cast.variantName}
              select
              commit={async (raw) => {
                await act.renameVariant(key, app, name, raw);
                setRenaming(false);
              }}
              cancel={() => setRenaming(false)}
            />
          </Show>
        </Field>
        <Field label="characters">
          <span class="chars-text chars-soft mono" title={v.image}>
            {v.image}
          </span>
        </Field>
        <Field label={S.cast.lip}>{frames("lip")}</Field>
        <Field label={S.cast.blink}>{frames("blink")}</Field>
      </div>
      <div class="chars-actions">
        <button type="button" class="ghost danger" onClick={() => void act.removeVariant(key, app, name)}>
          {S.cast.removeVariant}
        </button>
      </div>
    </section>
  );
}

/**
 * 差分ごとの Live2D / Spine パラメータ設定パネル（`cast.json` の差分 `model`）。Live2D は表情・モーション、Spine はアニメーション・スキン・ループを設定する。
 * 選択肢はモデルファイルから抽出した定義名（`model/cast-model.ts`）を表示する。
 * 「差分と同じ名前」はプロパティ省略（ランタイム側で差分名と同名の項目を選択）、「なし」は `""` を保存する。バイナリ `.skel` 等で名前抽出できない場合はテキスト入力欄にする。
 */
function variantModelPanel(d: CharDeps, key: string, entry: CastEntry, app: string, name: string, v: CastVariant, m: CastModel, file: string, names: Record<string, string[]> | null | undefined): JSX.Element {
  const { act } = d;
  const type = m.type;
  const own = v.model?.type === type ? v.model : undefined;
  const write = (k: string, value: string | boolean | undefined) =>
    void act.save((f) => {
      const target = f.cast[key]?.appearances[app]?.variants[name];
      if (!target) return false;
      setVariantModel(target, type, k, value);
    });
  const L = S.cast.modelFields;
  const pick = (k: string, none: boolean) => {
    const current = own?.[k];
    const list = names?.[k];
    if (names === null || (names === undefined && !file)) {
      // パラメータ名を抽出できないモデルファイルの場合は自由入力欄にする（空欄は「差分と同じ名前」扱い）
      return (
        <Field label={L[k] ?? k}>
          <input type="text" class="chars-plain mono" value={typeof current === "string" ? current : ""} placeholder={S.cast.modelSameName} data-key={k} aria-label={L[k] ?? k} onChange={(e) => write(k, e.currentTarget.value.trim() || undefined)} />
        </Field>
      );
    }
    const known = list ?? [];
    const extra = typeof current === "string" && current !== "" && !known.includes(current) ? [current] : [];
    const choices: { label: string; value: string | undefined }[] = [{ label: S.cast.modelSameName, value: undefined }, ...(none ? [{ label: S.cast.models.none ?? "", value: "" }] : []), ...[...extra, ...known].map((n) => ({ label: n, value: n }))];
    const at = Math.max(0, choices.findIndex((c) => c.value === current));
    // 「差分と同じ名前」と「なし」はいずれも value が "" になるため、selectedIndex で区別する
    return (
      <Field label={L[k] ?? k}>
        <select class="mono" data-key={k} disabled={names === undefined} aria-label={L[k] ?? k} onChange={(e) => write(k, choices[e.currentTarget.selectedIndex]?.value)}>
          <For each={choices}>
            {(c, i) => (
              <option value={c.value ?? ""} selected={i() === at}>
                {c.label}
              </option>
            )}
          </For>
        </select>
      </Field>
    );
  };
  const fields =
    type === "live2d"
      ? [pick("expression", true), pick("motion", true)]
      : [
          pick("animation", true),
          pick("skin", false),
          <Field label={L.loop!}>
            {/* ループ再生（既定 true）は省略し、キャラクター全体の model.loop が false の場合のみ差分側で明示的に true を書き込む */}
            <input type="checkbox" checked={m.loop !== false} data-key="loop" aria-label={L.loop} onChange={(e) => write("loop", e.currentTarget.checked ? (entry.model?.type === type && entry.model.loop === false ? true : undefined) : false)} />
          </Field>,
        ];
  return (
    <section class="chars-section chars-detail chars-model">
      <header class="chars-section-head">
        <h3 class="chars-heading">{`${S.cast.model}${S.gap}${S.cast.models[type] ?? type}`}</h3>
        <span class="chars-soft mono">{name}</span>
      </header>
      <div class="chars-fields chars-fields-wide">{fields}</div>
    </section>
  );
}

/**
 * 顔切り出し位置パネル: 立ち絵のどの領域を顔アイコンとして切り出すか（一覧・エディタ・フローチャート共通）を設定する。
 * プレビュー枠のドラッグで位置を、ホイールまたはスライダーで倍率を調整し、`studio.json` に保存する。
 * 「ゲームの顔ウィンドウにも使う」を有効にすると、立ち絵画像のピクセル座標へ変換して `cast.json` の `face` にも書き込む。
 */
function facePanel(d: CharDeps, key: string, app: string | null, a: CastAppearance | undefined, v: CastVariant): JSX.Element {
  const { act } = d;
  const images = act.pictureUrls(a, v);
  const image = images.at(-1)!;
  const saved = d.look.faces[key];
  /** ドラッグ操作中の切り出し範囲（リアルタイム描画用に Signal `drawn` へ反映する）。 */
  const crop: FaceCrop = { ...(saved ?? FACE_CROP) };
  const [drawn, setDrawn] = createSignal<FaceCrop>({ ...crop });
  const [hasSaved, setHasSaved] = createSignal(!!saved);
  const draw = () => setDrawn({ ...crop });
  let inGame!: HTMLInputElement;
  let ratio = 1;
  const probe = new Image();
  probe.onload = () => (ratio = probe.naturalHeight / probe.naturalWidth || 1);
  probe.src = image;
  /** 正方形プレビュー上の相対切り出し範囲（サイズ %・位置 %）を、元立ち絵画像のピクセル矩形へ変換する。 */
  const gameFace = (): { x: number; y: number; width: number; height: number } | null => {
    const w = probe.naturalWidth;
    if (!w) return null;
    const k = crop.size / 100;
    const side = Math.round(w / k);
    return { x: Math.max(0, Math.round(((w * (k - 1)) / k) * (crop.x / 100))), y: Math.max(0, Math.round(((w * (k * ratio - 1)) / k) * (crop.y / 100))), width: side, height: side };
  };
  const storeGame = () => {
    if (!app) return;
    const rect = inGame.checked ? gameFace() : null;
    void act
      .save((f) => {
        const target = f.cast[key]?.appearances[app];
        if (!target) return false;
        if (rect) target.face = rect;
        else delete target.face;
      })
      .catch(act.fail);
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const store = (next: FaceCrop | null) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void act
        .storeFace(key, next)
        .then(() => {
          if (inGame.checked) storeGame();
          setHasSaved(!!d.look.faces[key]);
        })
        .catch(act.fail);
    }, 300);
  };
  const clamp = (n: number) => Math.min(100, Math.max(0, n));
  const grab = (preview: HTMLElement, e: PointerEvent) => {
    if (e.button !== 0) return;
    preview.setPointerCapture(e.pointerId);
    const box = preview.getBoundingClientRect();
    let lastX = e.clientX;
    let lastY = e.clientY;
    const move = (ev: PointerEvent) => {
      // CSS background-position の % は「はみ出し幅」に対する比率。ポインタを右へドラッグすると画像も右へ追従する（% 値は減少）
      const overX = box.width * (crop.size / 100 - 1);
      const overY = box.width * (crop.size / 100) * ratio - box.height;
      if (overX > 0) crop.x = clamp(crop.x - ((ev.clientX - lastX) / overX) * 100);
      if (overY > 0) crop.y = clamp(crop.y - ((ev.clientY - lastY) / overY) * 100);
      lastX = ev.clientX;
      lastY = ev.clientY;
      draw();
    };
    const up = () => {
      preview.removeEventListener("pointermove", move);
      preview.removeEventListener("pointerup", up);
      preview.removeEventListener("pointercancel", up);
      store(crop);
    };
    preview.addEventListener("pointermove", move);
    preview.addEventListener("pointerup", up);
    preview.addEventListener("pointercancel", up);
  };
  return (
    <section class="chars-section">
      <header class="chars-section-head">
        <h3 class="chars-heading">{S.cast.face}</h3>
      </header>
      <div class="chars-face-row">
        <span
          class="chars-face-edit"
          title={S.cast.faceHint}
          style={{ background: act.faceCss(key, images, drawn()) }}
          onPointerDown={(e) => grab(e.currentTarget, e)}
          ref={(el) =>
            el.addEventListener(
              "wheel",
              (e) => {
                e.preventDefault();
                crop.size = Math.min(600, Math.max(100, crop.size * (1 - e.deltaY * 0.002)));
                draw();
                store(crop);
              },
              { passive: false },
            )
          }
        />
        <div class="chars-face-tools">
          <label class="chars-face-size">
            <span class="chars-label">{S.cast.faceSize}</span>
            <input
              type="range"
              min="100"
              max="600"
              step="5"
              value={String(Math.round(drawn().size))}
              aria-label={S.cast.faceSize}
              onInput={(e) => {
                crop.size = Number(e.currentTarget.value);
                draw();
                store(crop);
              }}
            />
          </label>
          <p class="chars-soft">{S.cast.faceHint}</p>
          <label class="chars-face-game">
            <input ref={inGame} type="checkbox" checked={!!a?.face} disabled={!app} onChange={storeGame} />
            {S.cast.faceInGame}
          </label>
          <button
            type="button"
            class="ghost"
            disabled={!hasSaved()}
            onClick={() => {
              Object.assign(crop, FACE_CROP);
              draw();
              store(null);
            }}
          >
            {S.cast.faceReset}
          </button>
        </div>
      </div>
    </section>
  );
}
