import { createMemo, createSignal, For, runWithOwner, Show } from "solid-js";
import type { StudioContext } from "../plugin.ts";
import { pluginOwner } from "./plugin-owner.ts";
import type { AssetField, AssetFieldOptions } from "../plugin/api.ts";

export type { AssetField, AssetFieldOptions } from "../plugin/api.ts";
import { S } from "./strings.ts";
import { BrowsePathButton } from "./path-picker.tsx";



const IMAGE_KINDS = new Set(["backgrounds", "characters", "images"]);
let serial = 0;

/**
 * プラグイン向けのアセット選択フィールドを生成する。独立したリアクティブルートは作らず、`ctx` に紐づく親画面・ペインの `Owner` 配下で構築する（`plugin-owner.ts`）。
 * `dispose` は親 `Owner` 配下の Memo を再評価して内部のリアクティブ購読を解除する（生成済み DOM 要素自体は残る）。
 */
export function assetField(ctx: Pick<StudioContext, "project" | "assetUrl" | "onProjectChanged">, o: AssetFieldOptions): AssetField {
  const owner = pluginOwner(ctx, "assetField");
  const id = `plugin-asset-field-${++serial}`;
  // 現在値は同期参照できるようプレーン変数で保持し、UI 描画用のみ Signal 化する。プラグインは `mount` 内や任意の計算中から `set` を呼びうるため、
  // オーナー配下からの書き込みも許可する `{ ownedWrite: true }` 付き Signal とする
  let value = o.value ?? "";
  const [shown, setShown] = createSignal(value, { ownedWrite: true });
  const [paths, setPaths] = createSignal<readonly string[]>(ctx.project.assets[o.kind] ?? [], { ownedWrite: true });
  /** フィールドの生存フラグ（`dispose` で `false` にすると下の Memo が再実行され内部のリアクティブ購読が破棄される）。 */
  const [alive, setAlive] = createSignal(true, { ownedWrite: true });
  let input!: HTMLInputElement;
  let el!: HTMLElement;

  /** 確定値を Signal と `<input>` 要素へ反映する（未確定の入力途中テキストも確定値へ戻す）。 */
  const sync = () => {
    setShown(value);
    input.value = value;
  };
  const refresh = () => {
    setPaths(ctx.project.assets[o.kind] ?? []);
    sync();
  };
  const commit = () => {
    const next = input.value.trim();
    if (next === "" && o.allowEmpty === false) return sync();
    if (next === value) return sync();
    value = next;
    sync();
    o.onChange?.(value);
  };
  // フィールドの UI コンポーネントを親 `Owner` 配下の Memo 内で生成し、`dispose` 時に自動クリーンアップされるようにする
  runWithOwner(owner, () =>
    createMemo(() => {
      if (!alive()) return;
      el = (
        <AssetFieldView
          id={id}
          value={shown()}
          paths={paths()}
          folder={o.kind}
          placeholder={o.placeholder ?? (o.allowEmpty === false ? "" : S.plugins.assetNone)}
          label={o.label}
          preview={o.preview ?? IMAGE_KINDS.has(o.kind)}
          url={(path) => ctx.assetUrl(o.kind, path)}
          inputRef={(e) => (input = e)}
          commit={commit}
          revert={sync}
        />
      ) as HTMLElement;
    }),
  );
  // 初期確定値を `<input>` の `value` プロパティへ反映する
  input.value = value;
  const off = ctx.onProjectChanged(refresh);
  return {
    el,
    get value() {
      return value;
    },
    set(next) {
      value = next;
      sync();
    },
    refresh,
    dispose() {
      off();
      setAlive(false);
    },
  };
}

/**
 * アセット選択フィールドの UI コンポーネント（テキスト入力欄、候補データリスト、画像サムネイルプレビュー）。
 * 入力途中の文字列が他属性の更新で消えないよう、`<input>` の `value` 書き戻しは確定時に呼び出し側で行う。
 */
export function AssetFieldView(props: {
  id: string;
  value: string;
  paths: readonly string[];
  /** アセット種別ディレクトリ名（ファイル選択ダイアログの起点ディレクトリ）。 */
  folder: string;
  placeholder: string;
  label: string | undefined;
  preview: boolean;
  url(path: string): string;
  inputRef(el: HTMLInputElement): void;
  commit(): void;
  revert(): void;
}) {
  const missing = () => props.value !== "" && !props.paths.includes(props.value);
  // プレビュー非表示への遷移中は直前の画像 `src` を保持する
  let lastSrc: string | undefined;
  let input!: HTMLInputElement;
  const src = () => {
    if (props.value !== "" && !missing()) lastSrc = props.url(props.value);
    return lastSrc;
  };
  return (
    <span class="plugin-asset-field" style="display:inline-flex;align-items:center;gap:6px" data-missing={missing() ? "" : undefined}>
      <input
        type="text"
        class="mono"
        spellcheck="false"
        placeholder={props.placeholder}
        list={props.id}
        aria-label={props.label}
        aria-description={S.plugins.assetCount(props.paths.length)}
        title={missing() ? S.plugins.assetMissing(props.value) : props.value}
        ref={(el) => {
          input = el;
          props.inputRef(el);
        }}
        onChange={() => props.commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.isComposing) props.commit();
          if (e.key === "Escape") props.revert();
        }}
      />
      <BrowsePathButton
        source={{ base: "assets", under: props.folder, paths: () => props.paths }}
        current={() => input.value}
        pick={(path) => {
          input.value = path;
          props.commit();
        }}
      />
      <datalist id={props.id}>
        <For each={props.paths}>{(p) => <option value={p} />}</For>
      </datalist>
      <Show when={props.preview}>
        <img
          class="plugin-asset-field-preview"
          alt=""
          style="width:32px;height:32px;object-fit:contain;border-radius:var(--r-s, 4px);background:var(--el, transparent)"
          hidden={props.value === "" || missing()}
          src={src()}
        />
      </Show>
    </span>
  );
}
