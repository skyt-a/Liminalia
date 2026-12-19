import { createMemo, createSignal, For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { appearanceKey, AUTO_POSITION, commandExample, positionNames, type Cast, type CommandSpec, type ParamSpec } from "@liminalia/lang";
import type { AssetIndex } from "../../protocol.ts";
import { assetCandidates, filterCandidates, isImage } from "../model/assets.ts";
import { acceptFor } from "../model/asset-kind.ts";
import { currentValues, formatValue, type ArgEdits } from "../model/rewrite.ts";
import { middleTruncated } from "../dom.ts";
import { Icon } from "../ui/icon.tsx";
import { S, specDoc, specSummary, specSummaryHead, studioLanguage } from "../strings.ts";
import { FaceGrid } from "../face-picker.tsx";
import { pickAsset } from "../asset-picker-modal.tsx";
import { CameraInspectorTools, type CameraInspectorContext } from "../camera-gizmo.tsx";
import type { Look } from "../look.tsx";
import type { StudioAssetRef } from "../../plugin.ts";
import type { PluginAssetButton } from "../plugin-asset-actions.ts";

/**
 * コマンドチップ選択時に右ペインへ表示するコマンド編集フォーム（インスペクタ）。
 *
 * Inspector コンポーネントの props（値は Accessor）:
 * - body: 表示内容（null は未選択、form はコマンド編集フォーム、gone は対象行のコマンドが削除された状態）。
 *   form.src にはコマンド文字列と各種参照データ（CommandSpec、キャスト、アセット一覧、ジャンプ先候補など）を渡す。
 *   新しいオブジェクトが渡されるたびにフォーム全体を再構築する（入力中の値は DOM 側が保持）。見出しは form.src から生成し、gone の間は直前の見出しを維持する。
 * - edit(edits): パラメータ変更時に対象行を書き換えるコールバック。close(): 閉じるボタンのコールバック。
 *
 * 外枠の <section class="pane inspector"> と hidden 制御は呼び出し元（app/right.tsx）が担当する。
 * フォーム再構築時にフォーカス中だった入力欄がアンマウントされて change イベントを発火し edit が呼ばれることがあるが、描画中の二重 flush は app.ts 側で抑止される。
 */

/** インスペクタのフォーム構築に必要な入力コンテキスト。 */
export interface InspectorSource {
  file: string;
  line: number;
  /** `@` を除いたコマンド行のソース文字列。 */
  source: string;
  spec: CommandSpec | undefined;
  cast: Cast;
  /** アセット一覧（ファイル系パラメータの入力候補）。 */
  assets: AssetIndex;
  assetUrl(folder: string, path: string): string;
  /** 選択したローカルファイルを該当アセットフォルダへアップロードし、追加された相対パスを返す（キャンセル・失敗時は null。未指定なら「ファイルから追加」を非表示）。 */
  upload?(folder: string, file: File): Promise<string | null>;
  /** 指定アセットを OS のファイラ（Finder / Explorer）で選択表示する。 */
  revealAsset?(folder: string, path: string): void;
  /** 指定アセットに対して表示するプロジェクトプラグインのカスタムアクション一覧（未指定なら非表示）。 */
  pluginActions?(asset: StudioAssetRef): PluginAssetButton[];
  /** このコマンドの指定パラメータに対して現在ファイル内で既に使用されている値の一覧（候補の上位表示用）。 */
  used(param: string): string[];
  /** ジャンプ先（ラベル・ファイル）の候補一覧。 */
  targets: string[];
  /** キャラクター顔サムネイル描画用の Look（指定時は表情差分を顔一覧グリッドから選択できる）。 */
  look?: Look;
  /** コマンドのリファレンスページ URL（組み込み・標準コマンドのみ。null / undefined ならリンク非表示）。 */
  docUrl?: string | null;
  /** `@camera` のプリセットおよびキャラクターフォーカス選択用コンテキスト（ステージ解析の完了にリアクティブに追従する）。 */
  cameraContext?: () => CameraInspectorContext;
}

/** インスペクタの表示状態（form: コマンド編集フォーム、gone: 対象行のコマンド消滅）。更新のたびに新しいオブジェクトを渡してフォームを再構築する。 */
export type InspectorBody = { kind: "form"; src: InspectorSource } | { kind: "gone" };

/** インスペクタヘッダーの表示情報（コマンド種別名、`@command` 名、ファイル・行位置）。 */
interface InspectorHead {
  heading: string;
  name: string;
  where: string;
}

/** コマンド仕様（CommandSpec）からパラメータ型に応じたフォームコントロールを生成し、変更時に対象行を書き換える。 */

/** インスペクタヘッダーの表示情報（「立ち絵」などの表示名、`@chara` などのコマンド名、ファイル・行番号）を生成する。 */
function headOf(src: InspectorSource): InspectorHead {
  const name = commandName(src);
  return { heading: S.blocks.names[name] ?? (src.spec ? specSummaryHead(src.spec) : S.inspector), name: `@${name}`, where: S.inspectorLine(src.file, src.line) };
}

function commandName(src: InspectorSource): string {
  return /^@?([a-z][a-z0-9-]*)/.exec(src.source)?.[1] ?? "?";
}

/** コマンドインスペクタの本体（ヘッダーとフォーム）。外枠の <section class="pane inspector"> と hidden 制御は呼び出し元が管理する。 */
export function Inspector(props: { body: Accessor<InspectorBody | null>; edit(edits: ArgEdits): void; close(): void }) {
  // ヘッダーはフォーム表示時点のコマンド情報から生成する（対象コマンドが消滅して gone になっている間は直前のヘッダーを維持する）
  const head = createMemo<InspectorHead | null>((prev) => {
    const b = props.body();
    return b?.kind === "form" ? headOf(b.src) : (prev ?? null);
  });
  return (
    <>
      <header>
        <h5>{head()?.heading ?? S.inspector}</h5>
        <span class="muted" title={head()?.where}>
          {head()?.name}
        </span>
        <button type="button" class="ghost icon-btn" title={S.inspectorClose} aria-label={S.inspectorClose} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </header>
      <div class="inspector-body">
        <Show when={props.body()} keyed>
          {(b) => (b.kind === "gone" ? <p class="muted">{S.inspectorGone}</p> : inspectorForm(b.src, (edits) => props.edit(edits)))}
        </Show>
      </div>
    </>
  );
}

/** コマンド編集フォームを生成する（表示対象更新のたびに再構築し、入力値は DOM が保持して変更時に onEdit を呼ぶ）。 */
function inspectorForm(src: InspectorSource, onEdit: (edits: ArgEdits) => void): JSX.Element {
  const spec = src.spec;
  if (!spec) {
    return (
      <>
        <p>{S.inspectorUnknown(commandName(src))}</p>
        <code>{`@${src.source}`}</code>
      </>
    );
  }
  const values = currentValues(src.source, spec);
  const text = (p: string) => values.get(p)?.text ?? "";
  const given = new Map([...values].map(([k, v]) => [k, v.text]));
  const names = [...spec.positional, ...Object.keys(spec.params).filter((n) => !spec.positional.includes(n))];
  const fields = names.map((param) => field(src, spec, param, spec.params[param]!, text(param), values.get(param)?.literal.kind === "expr", given, onEdit));
  return (
    <>
      <p class="inspector-cmd">
        {specSummary(spec)}
        {src.docUrl ? (
          <a class="inspector-more" href={src.docUrl} target="_blank" rel="noopener">
            {S.blocks.card.more}
          </a>
        ) : null}
      </p>
      {spec.example ? (
        <p class="inspector-example">
          <span>{S.blocks.card.example}</span>
          <code>{commandExample(spec, studioLanguage() === "en")}</code>
        </p>
      ) : null}
      {commandName(src) === "camera" && src.cameraContext ? (
        <CameraInspectorTools source={src.source} spec={spec} context={src.cameraContext} look={src.look} onEdit={onEdit} />
      ) : null}
      <div class="inspector-fields">{fields}</div>
      <code class="inspector-src">{`@${src.source}`}</code>
    </>
  );
}

/** 単一パラメータの型に応じた入力フィールドを生成する。 */
function field(src: InspectorSource, spec: CommandSpec, param: string, p: ParamSpec, current: string, isExpr: boolean, given: Map<string, string>, onEdit: (edits: ArgEdits) => void): JSX.Element {
  const set = (raw: string | null) => onEdit({ [param]: raw === null ? null : formatValue(p.type, raw) });
  const label = () => (
    <span class="field-name">
      {param}
      {p.required ? <em>{S.inspectorRequired}</em> : null}
      {p.default !== undefined ? <small>{p.projectDefault ? S.inspectorProjectDefault(p.default) : S.inspectorDefault(p.default)}</small> : null}
    </span>
  );
  const doc = specDoc(p);
  const wrap = (input: JSX.Element, extra?: JSX.Element) => (
    <label class="field" title={doc}>
      {label()}
      {input}
      {extra ?? null}
      <span class="field-doc">{doc}</span>
    </label>
  );
  const changed = (e: Event & { currentTarget: HTMLInputElement | HTMLSelectElement }) => set(e.currentTarget.value || null);

  if (isExpr) {
    return wrap(<input type="text" value={current} onChange={(e) => set(e.currentTarget.value)} />, <small class="muted">{S.inspectorExpr}</small>);
  }
  const select = (options: string[], labels?: (v: string) => string) => {
    const all = current !== "" && !options.includes(current) ? [current, ...options] : options;
    // 現在値が未指定で任意パラメータの場合は、先頭の空オプション（「なし」）を選択状態にする
    return (
      <select onChange={changed}>
        {p.required ? null : <option value="">{S.inspectorNone}</option>}
        {all.map((v) => (
          <option value={v} selected={v === current}>
            {labels ? labels(v) : v}
          </option>
        ))}
      </select>
    );
  };
  const whoParam = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "cast");
  const entry = whoParam ? src.cast[given.get(whoParam) ?? ""] : undefined;
  const appearanceParam = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "appearance");
  const appearance = entry ? appearanceKey(entry, appearanceParam ? given.get(appearanceParam) : undefined) : "";
  const t = p.type;
  switch (t.kind) {
    case "enum":
      return wrap(select([...t.values]));
    case "bool": {
      const on = current === "" ? p.default === "true" : current === "true";
      return wrap(<input type="checkbox" checked={on} onChange={(e) => set(String(e.currentTarget.checked))} />);
    }
    case "duration": {
      const ms = /^(-?\d+(?:\.\d+)?)(ms|s)$/.exec(current);
      const value = ms ? String(Number(ms[1]) * (ms[2] === "s" ? 1000 : 1)) : "";
      return wrap(
        <span class="with-unit">
          <input type="number" min={0} step={50} value={value} placeholder={p.default ?? ""} onChange={changed} />
          <span>ms</span>
        </span>,
      );
    }
    case "number":
    case "int":
      return wrap(<input type="number" value={current} step={t.kind === "int" ? 1 : "any"} min={t.min ?? undefined} max={t.max ?? undefined} placeholder={p.default ?? ""} onChange={changed} />);
    case "cast":
      return wrap(select(Object.keys(src.cast)));
    case "appearance":
      return wrap(select(entry ? Object.keys(entry.appearances) : []));
    case "variant": {
      const variants = entry?.appearances[appearance]?.variants ?? {};
      // キャラクターが確定しており顔サムネイルを描画できる場合は顔一覧グリッドを表示する（<label> 内に入れるとクリック時に先頭要素へフォーカスが飛ぶため <div> で囲む）
      const look = src.look;
      if (look && entry && whoParam && Object.keys(variants).length > 0) {
        const who = given.get(whoParam)!;
        return (
          <div class="field" title={doc}>
            {label()}
            <FaceGrid look={look} cast={src.cast} who={who} appearance={appearance} current={current} {...(p.required ? {} : { none: S.faces.none })} pick={(v) => set(v || null)} />
            <span class="field-doc">{doc}</span>
          </div>
        );
      }
      const image = variants[current]?.image;
      return wrap(select(Object.keys(variants)), image ? <img class="lim-thumb" src={src.assetUrl("characters", image)} alt="" /> : null);
    }
    case "position": {
      const variantParam = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "variant");
      const variant = entry && variantParam ? entry.appearances[appearance]?.variants[given.get(variantParam) ?? ""] : undefined;
      return wrap(select([...(variant ? positionNames(variant) : ["left", "center", "right"]), AUTO_POSITION], (v) => `${v}${S.paren(S.positions[v] ?? v)}`));
    }
    case "asset": {
      const [input, picker] = assetInput(src, given.get("folder") || t.folder, param, current, set, !p.required);
      return wrap(input, picker);
    }
    case "target": {
      const id = `dl-${param}-${Math.random().toString(36).slice(2, 8)}`;
      return wrap(
        <input type="text" value={current} list={id} onChange={changed} />,
        <datalist id={id}>
          {src.targets.map((v) => (
            <option value={v} />
          ))}
        </datalist>,
      );
    }
    default: {
      // 候補リスト付きの文字列パラメータ（色調やイージングなど）は datalist で選択候補を提示しつつ自由入力も許可する
      const suggest = t.kind === "string" && t.suggest ? [...new Set([...t.suggest, ...src.used(param)])] : [];
      const id = suggest.length > 0 ? `dl-${param}-${Math.random().toString(36).slice(2, 8)}` : undefined;
      return wrap(
        <input type="text" value={current} placeholder={p.default ?? ""} list={id} onChange={changed} />,
        id ? (
          <datalist id={id}>
            {suggest.map((v) => (
              <option value={v} />
            ))}
          </datalist>
        ) : null,
      );
    }
  }
}

/**
 * アセット選択入力欄を構築する。テキスト入力の下に入力文字列で絞り込んだ候補一覧（同一ファイル内で使用中のアセットを優先し、画像はサムネイル付き）を表示し、
 * クリックで選択できるようにする。現在選択中の画像サムネイルも併せて表示する。
 * 「ファイルから追加」ではローカルファイルを該当アセットフォルダへアップロードしてそのまま入力欄へ反映する。
 * フォーム再構築ごとに生成され、ドロップダウンの開閉状態と入力中の文字列のみを内部 Signal で管理する。
 */
function assetInput(src: InspectorSource, folder: string, param: string, current: string, set: (raw: string | null) => void, allowEmpty: boolean): [JSX.Element, JSX.Element] {
  const all = assetCandidates(src.assets, folder, src.used(param));
  let input!: HTMLInputElement;
  let file: HTMLInputElement | undefined;
  /** 現在の入力文字列（候補の絞り込みおよび「場所を開く」ボタンの活性制御に使用）。 */
  const [typed, setTyped] = createSignal(current);
  /** 候補ドロップダウンを一度でも開いたか（初回展開まで候補配列を生成しない）。 */
  const [listed, setListed] = createSignal(false);
  const [listHidden, setListHidden] = createSignal(true);
  const matched = createMemo(() => (listed() ? filterCandidates(all, typed() === current ? "" : typed(), Infinity) : []));
  const shown = createMemo(() => matched().slice(0, ASSET_LIST_LIMIT));
  const known = all.find((c) => c.path === current);
  const kindLabel = S.assets.kinds[folder] ?? folder;
  const openList = () => {
    setTyped(input.value);
    setListed(true);
    setListHidden(false);
  };
  const openPicker = () => {
    setListHidden(true);
    void pickAsset({
      folder,
      paths: src.assets[folder] ?? [],
      assetUrl: src.assetUrl,
      current: input.value.trim() || undefined,
      used: src.used(param),
      allowEmpty,
      ...(src.upload ? { upload: src.upload } : {}),
    }).then((picked) => {
      if (picked === null || !input.isConnected) return;
      input.value = picked;
      setTyped(picked);
      set(picked || null);
    });
  };
  const upload = src.upload;
  const accept = acceptFor(folder);
  const add = upload ? (
    <span class="asset-add">
      {/* <label> 内に配置されるため、ボタン押下時にテキスト入力欄へフォーカスが移らないようデフォルト動作を抑止する */}
      <button
        type="button"
        class="ghost"
        title={S.dropImport.fromFileTitle(folder)}
        onClick={(e) => {
          e.preventDefault();
          file?.click();
        }}
      >
        {S.dropImport.fromFile}
      </button>
      <input
        type="file"
        hidden
        accept={accept || undefined}
        ref={(el) => (file = el)}
        onChange={(e) => {
          const el = e.currentTarget;
          const picked = el.files?.[0];
          el.value = "";
          if (!picked) return;
          void upload(folder, picked).then((path) => {
            if (!path) return;
            input.value = path;
            setTyped(path);
            set(path);
          });
        }}
      />
    </span>
  ) : null;
  const reveal = src.revealAsset ? (
    <button
      type="button"
      class="ghost asset-reveal"
      title={S.inspectorRevealTitle}
      disabled={!all.some((c) => c.path === typed() && c.exists)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        src.revealAsset?.(folder, input.value);
      }}
    >
      {S.inspectorReveal}
    </button>
  ) : null;
  const pluginButtons = createMemo(() => {
    const path = typed();
    if (!src.pluginActions || !path || !all.some((c) => c.path === path && c.exists)) return [];
    return src.pluginActions({ kind: folder, path });
  });
  const kindIcon = folder === "bgm" || folder === "se" || folder === "voice" ? "note" : folder === "video" ? "video" : "image";
  return [
    <span class="asset-input-row">
      <input
        type="text"
        value={current}
        autocomplete="off"
        ref={(el) => (input = el)}
        onChange={(e) => set(e.currentTarget.value || null)}
        onFocus={openList}
        onInput={openList}
        onBlur={() => setListHidden(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setListHidden(true);
        }}
      />
      <button
        type="button"
        class="asset-browse-btn"
        title={S.assetPicker.openTitle(kindLabel)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          openPicker();
        }}
      >
        <Icon name={kindIcon} />
        <span>{S.assetPicker.open}</span>
      </button>
    </span>,
    <div class="asset-picker">
      <span class="asset-current">
        {current && isImage(current) && known?.exists ? (
          <button
            type="button"
            class="ghost asset-thumb-btn"
            title={S.assetPicker.openTitle(kindLabel)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              openPicker();
            }}
          >
            <img class="lim-thumb" src={src.assetUrl(folder, current)} alt="" />
          </button>
        ) : null}
        {current && !known?.exists ? <small class="warn">{S.inspectorAssetMissing(folder)}</small> : null}
      </span>
      <ul class="asset-list" role="listbox" hidden={listHidden()}>
        <For each={shown()}>
          {(c) => (
            <li
              role="option"
              class={{ on: c.path === current, missing: !c.exists }}
              title={c.path}
              // テキスト入力欄の blur で候補リストが閉じる前に選択値を確定させる
              onMouseDown={(e) => {
                e.preventDefault();
                input.value = c.path;
                setTyped(c.path);
                setListHidden(true);
                set(c.path);
              }}
            >
              {isImage(c.path) && c.exists ? <img src={src.assetUrl(folder, c.path)} alt="" loading="lazy" /> : <span class="asset-icon">♪</span>}
              <span class="asset-name mono">{middleTruncated(c.path, shown().map((x) => x.path))}</span>
              {c.used ? <small>{c.exists ? S.inspectorAssetUsed : S.inspectorAssetMissing(folder)}</small> : null}
            </li>
          )}
        </For>
        <Show when={matched().length > shown().length}>
          <li class="asset-more muted">{S.inspectorAssetMore(matched().length - shown().length)}</li>
        </Show>
      </ul>
      <div class="asset-actions">
        {add}
        {reveal}
        <For each={pluginButtons()}>
          {(b) => (
            <button
              type="button"
              class="ghost"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                b.run();
              }}
            >
              {b.title}
            </button>
          )}
        </For>
      </div>
    </div>,
  ];
}

/** アセット候補ドロップダウンに一度に表示する最大件数。 */
const ASSET_LIST_LIMIT = 60;
