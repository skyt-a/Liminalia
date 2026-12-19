import { checkData, dataPointer, mergeJson, sceneOf, type DataDeclaration, type DataField, type DataPath, type Diagnostic } from "@liminalia/lang";
import { assetChoices, assetFolderOf, fieldImage } from "./data-assets.ts";
import { createSignal, flush, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { S, studioLanguage } from "./strings.ts";
import { type BuiltinView, type HostedPlugin, type Screen, type ScreenProps } from "./views.tsx";
import { withPathPicker } from "./path-picker.tsx";
import "./views-data.css";

/**
 * プラグイン（および標準コマンド）がスキーマ宣言したプロジェクトデータ（`data/*.json`）の自動生成編集フォーム。
 * フィールド型に応じた入力 UI（素材ピッカー・並べ替え対応リスト・背景画像上の矩形ドラッグ編集・座標クリック指定など）を構築する。
 * 編集後はデバウンスして自動保存し、外部更新との競合時は JSON の3方向マージ（`@liminalia/lang` の `mergeJson`）を行って再保存する。
 * 「プラグイン」タブの左サイドバー先頭に「データ」セクションとしてまとめて表示する。
 */

const D = S.dataForm;
const en = () => studioLanguage() === "en";
const label = (f: DataField, fallback: string) => (en() ? (f.labelEn ?? f.label) : f.label) ?? fallback;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const IMAGE_FOLDERS = new Set(["backgrounds", "characters", "images"]);
/** 自動保存までのデバウンス待機時間（ミリ秒）。キー入力中は書き込みを遅延させる。 */
const SAVE_DELAY = 700;

/** フィールド宣言に対応する初期値（新規要素追加時のデフォルト値）を生成する。 */
export function emptyValue(f: DataField): unknown {
  switch (f.kind) {
    case "record":
      return Object.fromEntries(Object.entries(f.fields).flatMap(([k, x]) => (x.required ? [[k, emptyValue(x)]] : [])));
    case "list":
      return [];
    case "map":
      return {};
    case "number":
    case "int":
      return f.min ?? 0;
    case "bool":
      return false;
    case "enum":
      return f.values[0] ?? "";
    case "rect":
      return { x: 0, y: 0, width: 100, height: 100 };
    case "point":
      // 同一レコード内の別フィールド2つ（x, y）へ座標を書き込む point 欄は、フィールド自体には独立した値を持たない
      return f.keys ? undefined : { x: 50, y: 50 };
    case "json":
      return null;
    default:
      return "";
  }
}

/** フォーム項目コンポーネントへ親から引き渡す描画・編集スコープ。 */
interface Scope {
  /** 画面共通プロパティ（プロジェクト情報・素材 URL 生成・通知コールバック）。 */
  screen: ScreenProps;
  root: () => unknown;
  /** ルートデータ全体のフィールド宣言（`ref` 参照先の定義探索に使用）。 */
  rootField: DataField;
  /** 内側から外側へ順に並べた親レコード値とそのフィールド宣言のスタック。 */
  records: readonly { value: Record<string, unknown>; field: Extract<DataField, { kind: "record" }> }[];
  changed(structure: boolean): void;
  open: Set<string>;
}

let datalistSeq = 0;
/** `<datalist>` による入力候補付きのテキスト入力欄（`wrong` 指定時は外枠に `is-wrong` クラスを付与）。 */
function suggestInput(value: string, options: readonly string[], onInput: (v: string) => void, cls = "", wrong = false): JSX.Element {
  const id = `dform-list-${++datalistSeq}`;
  return (
    <span class={["dform-suggest", { "is-wrong": wrong }]}>
      <input type="text" class={["dform-input", cls]} value={value} list={id} onInput={(e) => onInput(e.currentTarget.value)} />
      {/* 候補リストに同名項目が含まれる場合があるため、キー付き For ではなく初期配列の順序のまま描画する */}
      <datalist id={id}>{options.slice(0, 2000).map((o) => <option value={o} />)}</datalist>
    </span>
  );
}

/** 単一プリミティブ値の入力コントロール。初期値のみを設定する非制御入力とし、データ構造自体が変化した際はフォーム全体を再構築する。 */
function valueInput(f: DataField, value: unknown, set: (v: unknown) => void, path: DataPath, s: Scope): JSX.Element {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  const project = s.screen.project();
  switch (f.kind) {
    case "string":
      if (f.multiline) return <textarea class="dform-input dform-text" rows={3} value={text} onInput={(e) => set(e.currentTarget.value)} />;
      return f.suggest ? suggestInput(text, f.suggest, set) : <input type="text" class="dform-input" value={text} onInput={(e) => set(e.currentTarget.value)} />;
    case "number":
    case "int":
      return (
        <input
          type="number"
          class="dform-input dform-num"
          value={typeof value === "number" ? String(value) : ""}
          step={f.kind === "int" ? "1" : "any"}
          onInput={(e) => {
            const v = e.currentTarget.value;
            set(v === "" ? undefined : Number(v));
          }}
        />
      );
    case "bool":
      return <input type="checkbox" class="dform-check" checked={value === true} onChange={(e) => set(e.currentTarget.checked)} />;
    case "enum":
      return (
        <select class="dform-input" onChange={(e) => set(e.currentTarget.value || undefined)}>
          <option value="">{D.none}</option>
          {f.values.map((v) => (
            <option value={v} selected={v === value}>
              {v}
            </option>
          ))}
        </select>
      );
    case "asset": {
      // フォールバックフォルダ（also）の素材も候補に含め、プレビュー画像は実在するフォルダ側から取得する
      const files = assetChoices(f, project.assets);
      const folder = text ? assetFolderOf(f, text, project.assets) : f.folder;
      return (
        <span class="dform-asset">
          {withPathPicker(suggestInput(text, files, (v) => set(v)), { base: "assets", under: f.folder, paths: () => files })}
          {IMAGE_FOLDERS.has(folder) && text ? <img class="dform-thumb" src={s.screen.assetUrl(folder, text)} alt="" /> : null}
        </span>
      );
    }
    case "cast":
      return suggestInput(text, Object.keys(project.cast), set);
    case "file":
      return withPathPicker(suggestInput(text, project.files.map((x) => x.file), set), { base: "project", ext: ".lim", paths: () => project.files.map((x) => x.file) });
    case "scene": {
      // `#ラベル` 形式の候補には、親レコードの base フィールドが指すシナリオファイル内のラベル一覧を使用する
      const base = f.base ? s.records.map((r) => r.value[f.base!]).find((v): v is string => typeof v === "string") : undefined;
      const own = project.files.find((x) => x.file === base)?.labels.map((l) => `#${l.name}`) ?? [];
      const all = project.files.flatMap((x) => [x.file, ...x.labels.map((l) => `${x.file}#${l.name}`)]);
      const known = !text || (() => {
        const t = f.bare && !text.includes("#") ? { file: base ?? null, label: text } : sceneOf(text, base ?? null);
        const file = project.files.find((x) => x.file === t.file);
        return !!file && (!t.label || file.labels.some((l) => l.name === t.label));
      })();
      return suggestInput(text, f.bare ? own.map((l) => l.slice(1)) : [...own, ...all], set, "dform-mono", !known);
    }
    case "ref": {
      let v: unknown = s.root();
      for (const part of f.to.split("/").filter((p) => p !== "")) v = isRecord(v) ? v[part] : undefined;
      const names = Array.isArray(v) ? v.flatMap((x) => (isRecord(x) && typeof x.id === "string" ? [x.id] : [])) : isRecord(v) ? Object.keys(v) : [];
      return suggestInput(text, names, set);
    }
    case "flag":
    case "expr":
      return <input type="text" class="dform-input dform-mono" value={text} spellcheck={false} onInput={(e) => set(e.currentTarget.value)} />;
    case "rect": {
      const r = isRecord(value) ? value : {};
      return (
        <span class="dform-rect">
          {(["x", "y", "width", "height"] as const).map((k) => (
            <label class="dform-rect-part">
              {k}
              <input type="number" class="dform-input dform-num" value={typeof r[k] === "number" ? String(r[k]) : ""} onInput={(e) => set({ ...r, [k]: Number(e.currentTarget.value) })} />
            </label>
          ))}
        </span>
      );
    }
    case "point":
      return pointBoard(f, isRecord(value) ? value : {}, set, s);
    case "json": {
      const [wrong, setWrong] = createSignal(false);
      return (
        <textarea
          class={["dform-input", "dform-text", "dform-mono", { "is-wrong": wrong() }]}
          rows={3}
          title={D.json}
          // 初期値はマウント時に1回だけ設定する（is-wrong クラスの切り替えで編集中の文字列が巻き戻らないようにする）
          ref={(el) => (el.value = value === undefined ? "" : JSON.stringify(value, null, 2))}
          onChange={(e) => {
            const t = e.currentTarget.value;
            try {
              set(t.trim() === "" ? undefined : JSON.parse(t));
              setWrong(false);
            } catch {
              // JSON パースエラーの間は保存せず、入力欄をエラー表示にして修正を待つ
              setWrong(true);
            }
          }}
        />
      );
    }
    default:
      return fieldBlock(f, value, set, path, s);
  }
}

/** 複合型フィールド（レコード・配列リスト・辞書マップ）のブロック描画。 */
function fieldBlock(f: DataField, value: unknown, set: (v: unknown) => void, path: DataPath, s: Scope): JSX.Element {
  if (f.kind === "record") {
    const rec = isRecord(value) ? value : {};
    const inner: Scope = { ...s, records: [{ value: rec, field: f }, ...s.records] };
    return (
      <div class="dform-record">
        {Object.entries(f.fields).map(([k, x]) =>
          x.kind === "point" && x.keys
            ? // 同一レコード内の2フィールド（x と y）に座標を格納する point フィールドの描画
              row(
                x,
                k,
                { x: rec[x.keys[0]], y: rec[x.keys[1]] },
                (v) => {
                  const p = isRecord(v) ? v : {};
                  set({ ...(isRecord(value) ? value : {}), [x.keys![0]]: p.x, [x.keys![1]]: p.y });
                },
                [...path, k],
                inner,
              )
            : row(
                x,
                k,
                rec[k],
                (v) => {
                  const next = { ...(isRecord(value) ? value : {}) };
                  if (v === undefined || (v === "" && !x.required)) delete next[k];
                  else next[k] = v;
                  set(next);
                },
                [...path, k],
                inner,
              ),
        )}
      </div>
    );
  }
  if (f.kind === "list") return listBlock(f, Array.isArray(value) ? value : [], set, path, s);
  if (f.kind === "map") return mapBlock(f, isRecord(value) ? value : {}, set, path, s);
  return <span />;
}

/** 折りたたみセクション（`<details>`）の開閉状態を記録し、フォーム再構築時も復元できるようにする。 */
const remember = (s: Scope, pointer: string) => (e: Event) => ((e.currentTarget as HTMLDetailsElement).open ? s.open.add(pointer) : s.open.delete(pointer));

/** ラベルと入力コントロールから成る1項目分の行を描画する（ネストされた複合項目は折りたたみ可能）。 */
function row(f: DataField, key: string, value: unknown, set: (v: unknown) => void, path: DataPath, s: Scope): JSX.Element {
  const name = label(f, key);
  const doc = en() ? (f.docEn ?? f.doc) : f.doc;
  const req = f.required ? <span class="dform-req">*</span> : null;
  if (f.kind === "record" || f.kind === "list" || f.kind === "map") {
    const pointer = dataPointer(path);
    return (
      <details class="dform-group" open={s.open.has(pointer) || path.length <= 1} onToggle={remember(s, pointer)}>
        <summary class="dform-label">
          {name}
          {req}
        </summary>
        {doc ? <p class="dform-doc">{doc}</p> : null}
        {fieldBlock(f, value, set, path, s)}
      </details>
    );
  }
  return (
    <label class="dform-row">
      <span class="dform-label">
        {name}
        {req}
      </span>
      {valueInput(f, value, set, path, s)}
      {doc ? <span class="dform-doc">{doc}</span> : null}
    </label>
  );
}

/** リスト・辞書要素の見出し文字列を決定する（レコードの `title` 欄 → `key` 欄 → 連番の順）。 */
function itemTitle(of: DataField, item: unknown, i: number, key?: string): string {
  if (isRecord(item)) {
    const t = of.kind === "record" && of.title ? item[of.title] : undefined;
    const k = key ? item[key] : undefined;
    if (typeof t === "string" && t !== "") return typeof k === "string" && k !== "" && k !== t ? `${t}${S.paren(k)}` : t;
    if (typeof k === "string" && k !== "") return k;
  }
  if (typeof item === "string" && item !== "") return item;
  return D.item(i + 1);
}


/** 配列リスト編集ブロック（上下移動・追加・削除に対応し、要素が矩形フィールドを持つ場合は上部にビジュアル配置ボードを表示）。 */
function listBlock(f: Extract<DataField, { kind: "list" }>, list: unknown[], set: (v: unknown) => void, path: DataPath, s: Scope): JSX.Element {
  const replace = (next: unknown[], structure = true) => {
    set(next);
    s.changed(structure);
  };
  const simple = f.of.kind !== "record" && f.of.kind !== "list" && f.of.kind !== "map";
  const rectKey = f.of.kind === "record" ? Object.entries(f.of.fields).find(([, x]) => x.kind === "rect")?.[0] : undefined;
  const tool = (title: string, text: string, disabled: boolean, run: () => void) => (
    <button
      type="button"
      class="ghost dform-tool"
      title={title}
      disabled={disabled}
      onClick={(e) => {
        e.preventDefault();
        run();
      }}
    >
      {text}
    </button>
  );
  // 配列要素には同一値が並ぶ場合があるため、For ではなく生成時点の順序で描画する（構造変更時はフォーム全体を再生成）
  const items = list.map((item, i) => {
    const pointer = dataPointer([...path, i]);
    const tools = (
      <span class="dform-tools">
        {f.sortable !== false ? tool(D.up, "↑", i === 0, () => replace(move(list, i, i - 1))) : null}
        {f.sortable !== false ? tool(D.down, "↓", i === list.length - 1, () => replace(move(list, i, i + 1))) : null}
        {tool(D.remove, "×", false, () => replace(list.filter((_, j) => j !== i)))}
      </span>
    );
    const setItem = (v: unknown) => {
      const next = [...list];
      next[i] = v;
      set(next);
    };
    if (simple)
      return (
        <div class="dform-item dform-item-inline">
          {valueInput(f.of, item, setItem, [...path, i], s)}
          {tools}
        </div>
      );
    return (
      <details class="dform-item" open={s.open.has(pointer)} data-pointer={pointer} onToggle={remember(s, pointer)}>
        <summary class="dform-item-head">
          <span class="dform-item-title">{itemTitle(f.of, item, i, f.key)}</span>
          {tools}
        </summary>
        {fieldBlock(f.of, item, setItem, [...path, i], s)}
      </details>
    );
  });
  return (
    <div class="dform-list">
      {rectKey ? rectBoard(f, list, rectKey, replace, path, s) : null}
      {items}
      <button
        type="button"
        class="ghost dform-add"
        onClick={() => {
          const item = withKey(f, emptyValue(f.of), list);
          s.open.add(dataPointer([...path, list.length]));
          replace([...list, item]);
        }}
      >
        {`＋ ${D.add}`}
      </button>
    </div>
  );
}

/** 新規追加するリスト要素に対し、既存要素と重複しない連番キー（`spot1` など）を自動採番する。 */
function withKey(f: Extract<DataField, { kind: "list" }>, item: unknown, list: readonly unknown[]): unknown {
  if (!f.key || !isRecord(item)) return item;
  const taken = new Set(list.map((x) => (isRecord(x) ? x[f.key!] : undefined)));
  let n = list.length + 1;
  while (taken.has(`item${n}`)) n++;
  return { ...item, [f.key]: `item${n}` };
}

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x!);
  return next;
}

/** 辞書マップ（キー → 値）編集ブロック（キーのリネーム・エントリ追加・削除に対応）。 */
function mapBlock(f: Extract<DataField, { kind: "map" }>, map: Record<string, unknown>, set: (v: unknown) => void, path: DataPath, s: Scope): JSX.Element {
  return (
    <div class="dform-list">
      {Object.entries(map).map(([k, item]) => {
        const pointer = dataPointer([...path, k]);
        const rename = (e: Event) => {
          const input = e.currentTarget as HTMLInputElement;
          const next = input.value.trim();
          if (next === k || next === "") return;
          if (next in map) {
            s.screen.notify(D.keyTaken(next));
            input.value = k;
            return;
          }
          set(Object.fromEntries(Object.entries(map).map(([a, b]) => [a === k ? next : a, b])));
          s.changed(true);
        };
        const remove = (e: Event) => {
          e.preventDefault();
          const next = { ...map };
          delete next[k];
          set(next);
          s.changed(true);
        };
        return (
          <details class="dform-item" open={s.open.has(pointer)} onToggle={remember(s, pointer)}>
            <summary class="dform-item-head">
              <input class="dform-input dform-key" value={k} title={D.key} onChange={rename} onClick={(e) => e.stopPropagation()} />
              <span class="dform-tools">
                <button type="button" class="ghost dform-tool" title={D.remove} onClick={remove}>
                  ×
                </button>
              </span>
            </summary>
            {fieldBlock(f.of, item, (v) => set({ ...map, [k]: v }), [...path, k], s)}
          </details>
        );
      })}
      <button
        type="button"
        class="ghost dform-add"
        onClick={() => {
          let n = Object.keys(map).length + 1;
          while (`new${n}` in map) n++;
          s.open.add(dataPointer([...path, `new${n}`]));
          set({ ...map, [`new${n}`]: emptyValue(f.of) });
          s.changed(true);
        }}
      >
        {`＋ ${D.add}`}
      </button>
    </div>
  );
}

type Rect = { x: number; y: number; width: number; height: number };

/** ピクセル座標の矩形をボード上のパーセンテージ CSS スタイルに変換する。 */
function placeStyle(r: Rect, screen: { width: number; height: number }) {
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return { left: pct(r.x, screen.width), top: pct(r.y, screen.height), width: pct(r.width, screen.width), height: pct(r.height, screen.height) };
}

/** ポインタキャプチャを開始し、ドラッグ中の `pointermove` を `moveTo` へ、ボタン解放時の終了処理を `end` へ渡す。 */
function drag(el: HTMLElement, e: PointerEvent, moveTo: (ev: PointerEvent) => void, end: () => void): void {
  el.setPointerCapture(e.pointerId);
  const done = () => {
    el.removeEventListener("pointermove", moveTo);
    el.removeEventListener("pointerup", done);
    el.removeEventListener("pointercancel", done);
    end();
  };
  el.addEventListener("pointermove", moveTo);
  el.addEventListener("pointerup", done);
  el.addEventListener("pointercancel", done);
}

/**
 * 背景画像上の矩形編集ボード。配列要素の矩形を背景上に重ねて描画し、ドラッグ移動・右下ハンドルでのリサイズ・空き領域ドラッグでの新規追加を行う。
 * 背景画像は矩形フィールドの `image` 指定から親レコードの素材フィールドを解決し、座標系はゲーム画面解像度のピクセル値を使う。
 */
function rectBoard(f: Extract<DataField, { kind: "list" }>, list: unknown[], rectKey: string, replace: (next: unknown[], structure?: boolean) => void, path: DataPath, s: Scope): JSX.Element {
  const of = f.of as Extract<DataField, { kind: "record" }>;
  const rectField = of.fields[rectKey] as Extract<DataField, { kind: "rect" }>;
  const screen = s.screen.project().screen;
  const image = fieldImage(rectField.image, s.records, { value: s.root(), field: s.rootField }, s.screen.project().assets);
  let board!: HTMLDivElement;
  const toStage = (e: PointerEvent) => {
    const b = board.getBoundingClientRect();
    return { x: Math.round(((e.clientX - b.left) / b.width) * screen.width), y: Math.round(((e.clientY - b.top) / b.height) * screen.height) };
  };
  const rectOf = (item: unknown) => {
    const r = isRecord(item) && isRecord(item[rectKey]) ? (item[rectKey] as Record<string, unknown>) : null;
    return r && ["x", "y", "width", "height"].every((k) => typeof r[k] === "number") ? (r as Rect) : null;
  };
  // 空き領域ドラッグ中の新規矩形プレビュー（ドラッグ開始から実際にポインタが動くまでは矩形を表示しない）
  const [ghost, setGhost] = createSignal<{ r: Rect | null } | null>(null);
  const box = (item: unknown, i: number, r: Rect) => {
    const [at, setAt] = createSignal(r);
    const title = itemTitle(of, item, i, f.key);
    return (
      <div
        class="dform-box"
        title={title}
        style={placeStyle(at(), screen)}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          const resize = (e.target as HTMLElement).classList.contains("dform-box-handle");
          const start = toStage(e);
          const from = { ...r };
          let now = { ...r };
          drag(
            e.currentTarget,
            e,
            (ev) => {
              const p = toStage(ev);
              const dx = p.x - start.x;
              const dy = p.y - start.y;
              now = resize ? { ...from, width: Math.max(8, from.width + dx), height: Math.max(8, from.height + dy) } : { ...from, x: from.x + dx, y: from.y + dy };
              setAt(now);
            },
            () => {
              s.open.add(dataPointer([...path, i]));
              const next = [...list];
              next[i] = { ...(item as Record<string, unknown>), [rectKey]: now };
              replace(next);
            },
          );
        }}
      >
        <span class="dform-box-label">{title}</span>
        <span class="dform-box-handle" />
      </div>
    );
  };
  return (
    <div class="dform-board-wrap">
      <div
        class="dform-board"
        style={`aspect-ratio: ${screen.width} / ${screen.height}`}
        ref={(el) => (board = el)}
        // 空き領域の左ドラッグで新規矩形要素を追加する
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const start = toStage(e);
          setGhost({ r: null });
          let r = { x: start.x, y: start.y, width: 0, height: 0 };
          drag(
            board,
            e,
            (ev) => {
              const p = toStage(ev);
              r = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), width: Math.abs(p.x - start.x), height: Math.abs(p.y - start.y) };
              setGhost({ r });
            },
            () => {
              setGhost(null);
              if (r.width < 8 || r.height < 8) return;
              const item = { ...(withKey(f, emptyValue(of), list) as Record<string, unknown>), [rectKey]: r };
              s.open.add(dataPointer([...path, list.length]));
              replace([...list, item]);
            },
          );
        }}
      >
        {image ? <img class="dform-board-bg" src={s.screen.assetUrl(image.folder, image.path)} alt="" draggable="false" /> : <p class="dform-board-empty">{D.noImage}</p>}
        {list.map((item, i) => {
          const r = rectOf(item);
          return r ? box(item, i, r) : null;
        })}
        <Show when={ghost()}>{(g) => <div class="dform-box is-new" style={g().r ? placeStyle(g().r!, screen) : undefined} />}</Show>
      </div>
      <p class="dform-doc">{D.draw}</p>
    </div>
  );
}

/**
 * 背景画像上の座標点（`point`）編集ボード。クリックまたはドラッグで座標を指定する。
 * パーセント指定（既定）は画像左上基準の `0〜100`、ピクセル指定はゲーム画面解像度基準で扱い、画像未設定時はゲーム画面比率の空ボードを表示する。
 */
function pointBoard(f: Extract<DataField, { kind: "point" }>, at: Record<string, unknown>, set: (v: unknown) => void, s: Scope): JSX.Element {
  const screen = s.screen.project().screen;
  const px = f.unit === "px";
  const image = fieldImage(f.image, s.records, { value: s.root(), field: s.rootField }, s.screen.project().assets);
  // パーセント座標かつ画像ありの場合は画像本来のアスペクト比で表示し、ピクセル座標または画像なしの場合はゲーム画面比率にする
  const fitImage = !!image && !px;
  const span = { x: px ? screen.width : 100, y: px ? screen.height : 100 };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const [point, setPoint] = createSignal<{ x: number | null; y: number | null }>({ x: num(at.x), y: num(at.y) });
  const placed = () => {
    const p = point();
    return p.x !== null && p.y !== null ? { x: p.x, y: p.y } : null;
  };
  let board!: HTMLDivElement;
  const toPoint = (e: PointerEvent) => {
    const b = board.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    const round = (v: number) => (px ? Math.round(v) : Math.round(v * 10) / 10);
    return { x: round(clamp((e.clientX - b.left) / b.width) * span.x), y: round(clamp((e.clientY - b.top) / b.height) * span.y) };
  };
  return (
    <span class="dform-board-wrap">
      <div
        class={["dform-board", "dform-point-board", { "is-fit": fitImage }]}
        style={fitImage ? undefined : `aspect-ratio: ${screen.width} / ${screen.height}`}
        ref={(el) => (board = el)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          let now = toPoint(e);
          setPoint(now);
          drag(
            board,
            e,
            (ev) => {
              now = toPoint(ev);
              setPoint(now);
            },
            () => set({ ...at, x: now.x, y: now.y }),
          );
        }}
      >
        {image ? <img class="dform-board-bg" src={s.screen.assetUrl(image.folder, image.path)} alt="" draggable="false" /> : <p class="dform-board-empty">{D.noImage}</p>}
        <span class="dform-point-dot" hidden={placed() === null} style={placed() ? { left: `${(placed()!.x / span.x) * 100}%`, top: `${(placed()!.y / span.y) * 100}%` } : undefined} />
      </div>
      <span class="dform-point-at">{placed() ? `${placed()!.x}, ${placed()!.y}` : ""}</span>
    </span>
  );
}

/**
 * データ編集フォームの共通フレーム（ヘッダー・バリデーション診断一覧・フォーム本体領域）。
 * `form` オブジェクトが差し替わるたびに前回の DOM とリアクティブスコープを破棄して再構築する。
 */
export function DataFormFrame(props: { title: string; file: string; status: string; problems: readonly Diagnostic[] | null; form: { make: () => JSX.Element } | null }) {
  return (
    <>
      <div class="proj-bar">
        <h2 class="page-title">{props.title}</h2>
        <span class="dform-file">{`data/${props.file}`}</span>
        <span class="dform-status" role="status">
          {props.status}
        </span>
      </div>
      <div class="proj-scroll">
        <details class="dform-problems" hidden={!props.problems || props.problems.length === 0}>
          <Show when={props.problems}>
            {(list) => (
              <>
                <summary>{D.problems(list().length)}</summary>
                <ul class="dform-problem-list">
                  <For each={list().slice(0, 200)}>{(d) => <li class={["dform-problem", `is-${d.severity}`]}>{en() ? (d.messageEn ?? d.message) : d.message}</li>}</For>
                </ul>
              </>
            )}
          </Show>
        </details>
        <div class="proj-body dform-body">
          <Show when={props.form} keyed>
            {(form) => form.make()}
          </Show>
        </div>
      </div>
    </>
  );
}

export function dataViewId(file: string): string {
  return `data-${file.replace(/\.json$/, "").replace(/[^a-z0-9-]/gi, "-").toLowerCase()}`;
}

/** 単一のデータ宣言（`DataDeclaration`）に対応する組み込み画面を生成する。 */
function dataView(decl: DataDeclaration): BuiltinView {
  const title = () => (en() ? (decl.titleEn ?? decl.title) : decl.title);
  const screen: Screen = { component: (p) => <DataFormScreen screen={p} decl={decl} title={title} />, class: ["proj-view", "dform-view"] };
  return {
    id: dataViewId(decl.file),
    title: title(),
    screen,
  };
}

/** 単一データ宣言の編集フォーム画面コンポーネント（`section.view-surface.proj-view.dform-view`）。 */
export function DataFormScreen(props: { screen: ScreenProps; decl: DataDeclaration; title(): string }) {
  const decl = props.decl;
  const [status, setStatus] = createSignal("");
  const [problems, setProblems] = createSignal<readonly Diagnostic[] | null>(null);
  const [form, setForm] = createSignal<{ make: () => JSX.Element } | null>(null);
  const page = <DataFormFrame title={props.title()} file={decl.file} status={status()} problems={problems()} form={form()} />;
  /** 直近に読み込みまたは保存が完了したベース値（競合時の3方向マージの基準）。 */
  let base: unknown = undefined;
  let value: unknown = undefined;
  let hash: string | null = null;
  let exists = false;
  let indent: string | number = 2;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  const open = new Set<string>();

  /**
   * フォーム本体を白紙から再構築する（前回の描画ツリーとリアクティブ購読を破棄）。
   * 再構築途中の DOM 取り外しで `blur` / `change` が発火して再保存ループにならないよう、フォーカス中の入力欄があれば先に blur する。
   */
  const draw = (make: () => JSX.Element) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && props.screen.host.contains(active) && active.closest(".dform-body")) active.blur();
    setForm({ make });
  };

  const validate = () => {
    const labels = new Map(props.screen.project().files.map((f) => [f.file, new Set(f.labels.map((l) => l.name))]));
    const list: Diagnostic[] = checkData(decl, value, {
      fileName: `data/${decl.file}`,
      labels,
      assetExists: (folder, p) => (props.screen.project().assets[folder] ?? []).includes(p),
      cast: new Set(Object.keys(props.screen.project().cast)),
    });
    setProblems(list);
  };

  const render = () => {
    const scrollTop = props.screen.host.querySelector(".proj-scroll")?.scrollTop ?? 0;
    if (!exists) {
      draw(() => (
        <>
          <p class="dform-doc">{D.missing(decl.file)}</p>
          <button
            type="button"
            class="primary"
            onClick={() => {
              value = emptyValue(decl.root);
              exists = true;
              dirty = true;
              render();
              void save();
            }}
          >
            {D.create}
          </button>
        </>
      ));
      return;
    }
    const scope: Scope = {
      screen: props.screen,
      root: () => value,
      rootField: decl.root,
      records: [],
      open,
      changed: (structure) => {
        if (structure) render();
        touch();
      },
    };
    const shown = value;
    draw(() =>
      valueInput(
        decl.root,
        shown,
        (v) => {
          value = v;
          touch();
        },
        [],
        scope,
      ),
    );
    validate();
    // フォーム項目と上部の診断リストを同期描画してからスクロール位置を復元する
    flush();
    const scroller = props.screen.host.querySelector(".proj-scroll");
    if (scroller) scroller.scrollTop = scrollTop;
  };

  const touch = () => {
    dirty = true;
    setStatus(D.saving);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY);
  };


  const textOf = (v: unknown) => `${JSON.stringify(v, null, indent)}\n`;

  async function save(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    if (saving) {
      await saving;
      if (!dirty) return;
    }
    if (!dirty) return;
    saving = (async () => {
      try {
        for (let tries = 0; tries < 3; tries++) {
          const wrote = value;
          const r = await props.screen.writeData(decl.file, textOf(wrote), exists && hash !== null ? hash : hash);
          if (r.ok) {
            hash = r.hash;
            base = structuredClone(wrote);
            dirty = value !== wrote;
            setStatus(D.saved);
            validate();
            return;
          }
          // 外部でファイルが更新されていた場合は、読み込み時の base を基準にローカル変更と外部変更を3方向マージする
          const theirs = JSON.parse(r.current.text) as unknown;
          const m = mergeJson(base, value, theirs);
          value = m.value;
          base = theirs;
          hash = r.current.hash;
          props.screen.notify(m.conflicts.length > 0 ? D.conflicts(decl.file, m.conflicts.map((p) => dataPointer(p) || "/").join(S.listSep)) : D.merged(decl.file));
          render();
        }
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        setStatus(D.failed(why));
        throw why;
      } finally {
        saving = null;
      }
    })();
    await saving;
  }

  const load = async () => {
    // ファイルが存在しない・読み取れない場合は未作成状態として表示する（「作成」ボタンから新規生成可能）
    const data = await props.screen.readData(decl.file).catch(() => null);
    if (!data) {
      exists = false;
      hash = null;
      base = undefined;
      value = undefined;
      render();
      return;
    }
    try {
      value = JSON.parse(data.text) as unknown;
    } catch (e) {
      const why = D.broken(decl.file, e instanceof Error ? e.message : String(e));
      draw(() => <p class="dform-doc is-wrong">{why}</p>);
      return;
    }
    const m = /\n([ \t]+)\S/.exec(data.text);
    indent = m ? (m[1]!.startsWith("\t") ? "\t" : m[1]!.length) : 2;
    base = structuredClone(value);
    hash = data.hash;
    exists = true;
    dirty = false;
    setStatus("");
    render();
  };

  props.screen.onDataChanged((name) => {
    // ローカルに未保存変更がある場合は即時リロードせず、次回の保存時マージで統合する
    if (name === decl.file && !dirty && !saving) void load();
  });
  props.screen.onProjectChanged(() => {
    if (!dirty) render();
  });
  void load();
  props.screen.handle({
    flush: () => save(),
    refresh: () => (dirty ? save() : load()),
    navState: () => [...open],
    restoreNav: (state) => {
      open.clear();
      for (const p of Array.isArray(state) ? state : []) if (typeof p === "string") open.add(p);
      render();
    },
  });
  return page;
}

/** スキーマ宣言された全データフォームを「プラグイン」タブ左サイドバー用の「データ」グループにまとめる（宣言が0件なら `null`）。 */
export function dataPlugin(data: readonly { plugin: string; decl: DataDeclaration }[] | undefined): HostedPlugin | null {
  if (!data || data.length === 0) return null;
  return { name: D.group, views: data.map((d) => dataView(d.decl)) };
}
