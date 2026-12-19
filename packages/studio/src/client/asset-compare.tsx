import { createSignal, For, onCleanup, Show } from "solid-js";
import { extOf } from "./model/asset-kind.ts";
import { S } from "./strings.ts";

type Candidate = { file: File; url: string };

export function AssetCompare(props: { path: string; url: string; adopt(file: File): Promise<boolean> }) {
  const T = S.assets;
  const [choices, setChoices] = createSignal<Candidate[]>([]);
  const [selected, setSelected] = createSignal(-1);
  const [bad, setBad] = createSignal(false);
  const [loaded, setLoaded] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const current = () => choices()[selected()];
  const url = () => current()?.url ?? props.url;
  onCleanup(() => choices().forEach((item) => URL.revokeObjectURL(item.url)));

  const load = (files: readonly File[]) => {
    choices().forEach((item) => URL.revokeObjectURL(item.url));
    const sameType = files.filter((file) => extOf(file.name) === extOf(props.path));
    setBad(sameType.length !== files.length);
    setChoices(sameType.map((file) => ({ file, url: URL.createObjectURL(file) })));
    setSelected(-1);
  };

  const adopt = async () => {
    const item = current();
    if (!item || item.url !== loaded() || saving()) return;
    setSaving(true);
    try {
      if (await props.adopt(item.file)) {
        load([]);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="assets-compare">
      <div class="assets-preview">
        <img src={url()} alt={current()?.file.name ?? T.compareCurrent} onLoad={(e) => setLoaded(e.currentTarget.src)} onError={() => { setLoaded(""); setBad(true); }} />
      </div>
      <label class="assets-compare-picker">
        {T.compareChoose}
        <input type="file" multiple accept={`.${extOf(props.path)}`} disabled={saving()} onChange={(e) => load(Array.from(e.currentTarget.files ?? []))} />
      </label>
      <Show when={bad()}><p class="assets-heavy" role="status">{T.compareFormat}</p></Show>
      <Show when={choices().length}>
        <div class="assets-compare-options">
          <select aria-label={T.compareImage} value={String(selected())} onChange={(e) => setSelected(Number(e.currentTarget.value))} disabled={saving()}>
            <option value="-1">{T.compareCurrent}</option>
            <For each={choices()}>{(item, i) => <option value={String(i())}>{item.file.name}</option>}</For>
          </select>
          <button type="button" disabled={!current() || loaded() !== url() || saving()} onClick={() => void adopt()}>{T.compareAdopt}</button>
        </div>
      </Show>
    </div>
  );
}
