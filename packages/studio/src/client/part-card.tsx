import { COMMAND_META, commandExample, type CommandSpec } from "@liminalia/lang";
import { createEffect, createSignal, For, Show, type Accessor } from "solid-js";
import { S, specDoc, specSummary, studioLanguage } from "./strings.ts";
import { gameUrl } from "./game-origin.ts";

/** パーツプレビュー用のサンプルアセット群（背景は backgrounds 配下の相対パス、who は cast.json のキャラクター ID）。 */
export interface PreviewSample {
  bg: string | null;
  bg2: string | null;
  who: string | null;
  /** who に対応する表示話者名（セリフサンプルの表示名）。 */
  speaker: string | null;
  bgm: string | null;
  se: string | null;
  voice: string | null;
}

/** プレビューテンプレート内のプレースホルダ名と PreviewSample プロパティの対応マップ。 */
const SLOTS: Record<string, keyof PreviewSample> = { bg: "bg", bg2: "bg2", who: "who", speaker: "speaker", bgm: "bgm", se: "se", voice: "voice" };

/** カード内に抜粋表示する主要パラメータの最大件数（位置パラメータおよび必須パラメータを優先）。 */
const MAX_PARAMS = 4;
/** ホバー開始からカードを表示するまでの遅延時間（ms。カーソルが通過しただけでは表示しない）。 */
const SHOW_DELAY = 350;
/** パーツからポインタが離れてからカードを閉じるまでの猶予時間（ms。カード側へポインタを移せるようにする）。 */
const LEAVE_DELAY = 200;

/** ツールチップカードの表示データ。preview はライブプレビュー用 iframe の URL、"none" はサンプル用アセット不足、null はプレビュー非対応コマンドを表す。 */
export interface PartCardContent {
  label: string;
  name: string;
  summary: string;
  doc: string | null;
  preview: string | "none" | null;
  example: string | null;
  params: { name: string; doc: string }[];
}

/** PartCard コンポーネントが初期化時に親（parts-pane.tsx）へ公開するホバー制御ハンドル。 */
export interface PartCardHandle {
  /** パーツ項目へのホバー開始を通知する。 */
  hover(anchor: HTMLElement, label: string, spec: CommandSpec): void;
  /** パーツ項目からのポインタ離脱を通知する（猶予時間内にカード本体へ入らなければ非表示にする）。 */
  leave(): void;
  /** ドラッグ開始時やペイン再描画時にカードを即時非表示にする（flush は行わない）。 */
  hide(): void;
}

/**
 * パーツペイン用のコマンド説明カード（div.part-card。ScriptParts の Owner 配下で生成し document.body に配置する）。
 * パーツにホバーすると、概要、記述例、主要パラメータ、およびミニ iframe によるライブプレビュー（`?ui-preview=command`）を横に表示する。
 * 外枠の要素は単一インスタンスを使い回し（iframe は表示のたびに新規生成）、表示タイミングと内容は内部で管理して handle 経由で操作を公開する。
 */
export function PartCard(props: { sample(): PreviewSample; showExample(): boolean; docUrl(name: string): string | null; handle(h: PartCardHandle): void }) {
  /** カード外枠の DOM 要素（PartCardBox の ref で受け取る）。 */
  let el: HTMLElement | null = null;
  /** 現在カードの基準位置となっているパーツ要素。 */
  let anchor: HTMLElement | null = null;
  const [content, setContent] = createSignal<PartCardContent | null>(null);
  /** カードが表示中かを示す非リアクティブフラグ（effect 後半からも参照するため Signal 読み取りを避ける）。 */
  let visible = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const hide = () => {
    cancel();
    // 既に非表示なら更新しない（初回マウント時の effect 後半など書き込み不可タイミングでの setContent を防ぐ）
    if (!visible) return;
    visible = false;
    setContent(null);
  };

  /** コマンドのライブプレビュー用 URL を組み立てる（プレビュー非対応コマンドは null、サンプル用アセット不足時は "none"）。 */
  const previewOf = (name: string): string | "none" | null => {
    const preview = COMMAND_META[name]?.preview;
    if (!preview) return null;
    const now = props.sample();
    const text = [...preview.lines, ...(preview.reset ?? [])].join("\n");
    const needed = [...text.matchAll(/\{([a-z0-9]+)\}/g)].map((m) => SLOTS[m[1]!]).filter((k): k is keyof PreviewSample => k !== undefined);
    if (needed.some((k) => !now[k])) return "none";
    const q = new URLSearchParams({ "ui-preview": "command", cmd: name, "sample-lang": studioLanguage() });
    for (const [k, v] of Object.entries(now)) if (v) q.set(k, v);
    return gameUrl(`/?${q}`);
  };

  const show = (at: HTMLElement, label: string, spec: CommandSpec) => {
    if (!at.isConnected || !el) return;
    visible = true;
    anchor = at;
    const params = [...spec.positional, ...Object.keys(spec.params).filter((p) => !spec.positional.includes(p) && spec.params[p]!.required), ...Object.keys(spec.params)]
      .filter((p, i, all) => all.indexOf(p) === i && p !== "wait" && spec.params[p]?.doc)
      .slice(0, MAX_PARAMS);
    setContent({
      label,
      name: spec.name,
      summary: specSummary(spec),
      doc: props.docUrl(spec.name),
      preview: previewOf(spec.name),
      // Studio の表示言語が英語なら英語用の記述例（exampleEn、無ければ example）を使用する
      example: props.showExample() && spec.example ? commandExample(spec, studioLanguage() === "en") : null,
      params: params.map((p) => ({ name: p, doc: specDoc(spec.params[p]!) })),
    });
  };
  // content 更新でカードを表示した直後にサイズを計測し、画面外にはみ出さないよう対象パーツの右側（または左側）へ配置する
  createEffect(
    () => content(),
    (now) => {
      const card = el;
      if (!now || !card || !anchor?.isConnected) return;
      const r = anchor.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const top = Math.max(8, Math.min(r.top - 8, window.innerHeight - box.height - 8));
      card.style.left = `${Math.round(r.right + 8)}px`;
      card.style.top = `${Math.round(top)}px`;
    },
  );

  props.handle({
    hover: (at, label, spec) => {
      cancel();
      timer = setTimeout(() => show(at, label, spec), SHOW_DELAY);
    },
    leave: () => {
      cancel();
      if (!visible) return;
      timer = setTimeout(hide, LEAVE_DELAY);
    },
    hide,
  });
  // ポインタがカード本体へ移動した間はクローズタイマーを解除して表示を維持する（「詳しく」リンク等をクリック可能にするため）
  return <PartCardBox content={content} ref={(e) => (el = e)} enter={cancel} leave={hide} />;
}

/** カードの外枠コンテナ（.part-card）。content が存在する間のみ表示し、ポインタの進入・離脱を親へ通知する。 */
export function PartCardBox(props: { content: Accessor<PartCardContent | null>; ref(el: HTMLElement): void; enter(): void; leave(): void }) {
  return (
    <div class="part-card" role="tooltip" hidden={props.content() === null} ref={(el) => props.ref(el)} onMouseEnter={() => props.enter()} onMouseLeave={() => props.leave()}>
      <PartCardView content={props.content()} />
    </div>
  );
}

/** カード内部の表示ビュー。表示対象が切り替わるたびに keyed で再生成し、ライブプレビューの iframe を新規ロードする。 */
export function PartCardView(props: { content: PartCardContent | null }) {
  const c = S.blocks.card;
  return (
    <Show when={props.content} keyed>
      {(card) => (
        <>
          <div class="part-card-head">
            <strong>{card.label}</strong>
            <code>{`@${card.name}`}</code>
            <Show when={card.doc}>
              {(doc) => (
                <a class="part-card-more" href={doc()} target="_blank" rel="noopener">
                  {c.more}
                </a>
              )}
            </Show>
          </div>
          <p class="part-card-summary">{card.summary}</p>
          <Show when={card.preview === "none"}>
            <p class="part-card-note">{c.noPreview}</p>
          </Show>
          <Show when={card.preview !== "none" ? card.preview : null}>
            {(src) => (
              <div class="part-card-sec">
                <div class="part-card-title">{c.preview}</div>
                <iframe class="part-card-frame" tabindex="-1" aria-hidden="true" src={src()} />
              </div>
            )}
          </Show>
          <Show when={card.example}>
            {(example) => (
              <div class="part-card-sec">
                <div class="part-card-title">{c.example}</div>
                <code class="part-card-example">{example()}</code>
              </div>
            )}
          </Show>
          <Show when={card.params.length > 0}>
            <div class="part-card-sec">
              <div class="part-card-title">{c.params}</div>
              <dl class="part-card-params">
                <For each={card.params}>
                  {(p) => (
                    <>
                      <dt>{p.name}</dt>
                      <dd>{p.doc}</dd>
                    </>
                  )}
                </For>
              </dl>
            </div>
          </Show>
        </>
      )}
    </Show>
  );
}
