import { createMemo, createProjection, For, onSettled, Show, useContext } from "solid-js";
import { S } from "../strings.ts";
import { castPanel } from "./panel.tsx";
import { LookFace } from "../look.tsx";
import { SpeakerLinesBox } from "../speaker-lines.tsx";
import { Icon } from "../ui/icon.tsx";
import { PanelSplitter } from "../splitter.tsx";
import { CharCtx, MODES, saysOf, SORTS, speakerOf, type CharSort } from "./deps.ts";

/**
 * キャラクター画面の全体レイアウト。左にキャラクター一覧（ソート切替・新規追加欄）、中央にヘッダー行（選択キャラクター名、
 * 設定 / 台詞 / 位置の切替、「AI に相談」、変更履歴）とメインペイン、右に AI サイドパネル（開いている間のみ）を配置する。
 * 「位置」モードの Caster `iframe` は初回表示時に一度だけマウントして破棄せず維持する（再生成による未保存変更の消失を防ぐため）。
 * また Caster 自身がキャラクター一覧を持つため、「位置」モード中は左一覧を非表示にする。
 */
export function CharacterScreen() {
  const d = useContext(CharCtx);
  const v = d.view;
  /** 右側の AI サイドパネルを表示中か（この画面がアクティブな間のみ有効）。 */
  const aiSide = createMemo(() => v.shown() && !!d.ai?.open());
  /** ヘッダータイトル（選択中キャラクターの表示名、なければ ID、未選択時は画面タイトル）。 */
  const title = createMemo(() => {
    const state = v.state();
    const who = v.who();
    const entry = state && who !== null ? state.file.cast[who] : undefined;
    return state && who !== null && entry ? (speakerOf(state.file.speakers, who, entry) ?? who) : S.castView;
  });
  const picked = () => v.who() !== null && !!v.state()?.file.cast[v.who()!];
  let mainEl!: HTMLDivElement;
  return (
    <div class={["chars-layout", { "has-ai": aiSide() }]}>
      <div class={["chars-main", { "is-position": v.mode() === "position" }]} ref={(el) => (mainEl = el)}>
        <CharList />
        <div class="chars-right">
          <div class="chars-bar">
            <h2 class="page-title chars-who">{title()}</h2>
            <div class="segmented" role="group" aria-label={S.castView}>
              <For each={MODES}>
                {(m) => (
                  <button type="button" class="seg" aria-pressed={v.mode() === m ? "true" : "false"} onClick={() => d.act.setMode(m)}>
                    {S.cast.modes[m]}
                  </button>
                )}
              </For>
            </div>
            <span class="spacer" />
            {/* 選択中キャラクターとの対話を右 AI パネルで開くボタン（AI 有効時のみ表示） */}
            <Show when={d.ai && picked()}>
              <button type="button" class="chars-ask" onClick={() => d.ai?.ask()}>
                <Icon name="comment" />
                {S.agents.character.title(title())}
              </button>
            </Show>
            <button type="button" class="ghost chars-history" onClick={() => d.act.openHistory()}>
              {S.cast.history}
            </button>
          </div>
          <div class="chars-body" hidden={v.mode() === "position"} ref={(el) => d.body(el)}>
            <CharBody />
          </div>
          <div class="chars-position" hidden={v.mode() !== "position"}>
            <Show when={v.framed()}>
              <iframe class="cast-frame" title={S.castView} src={d.casterSrc()} ref={(el) => d.frame(el)} />
            </Show>
          </div>
        </div>
        <Show when={v.mode() !== "position"}>
          <PanelSplitter
            options={{
              side: "left",
              variable: () => "--chars-list",
              min: 180,
              max: (w) => Math.max(240, Math.floor(w * 0.4)),
              storageKey: (v) => `liminalia.studio.width.${v}`,
            }}
            host={() => mainEl}
          />
        </Show>
      </div>
      <Show when={aiSide()}>{d.ai!.side()}</Show>
    </div>
  );
}

/** 左一覧の1キャラクター分の描画データ（作成後は不変とし、選択ハイライトのみキー単位で購読する）。 */
interface CharItem {
  key: string;
  count: number;
  /** 一覧行の補足テキスト配列（台詞件数とシナリオ登場行数。0件の項目は省略）。 */
  parts: string[];
}

/** 左ペインのキャラクター一覧（`cast.json` 登録キャラクターのみを表示し、話者名のみの未登録人物は除外）とソート切替・追加フォーム。 */
function CharList() {
  const d = useContext(CharCtx);
  const v = d.view;
  // キャラクターが数百人に及ぶ場合でも全行を再描画しないよう、createProjection で選択が変化した前後の2行のみ更新する
  let prev: string | null = null;
  const on = createProjection<Record<string, boolean>>((draft) => {
    const now = v.who();
    if (prev !== null && prev !== now) draft[prev] = false;
    if (now !== null) draft[now] = true;
    prev = now;
  }, {});
  const items = createMemo((): CharItem[] | null => {
    const state = v.state();
    if (!state) return null;
    const usage = v.usage();
    const sort = v.sort();
    // 顔切り出し設定が更新されたら一覧の顔アイコンを再生成する
    v.listRev();
    const speakers = state.file.speakers;
    const list = Object.entries(state.file.cast).map(([key, entry]) => {
      const says = saysOf(usage, d.look, speakers, key, entry);
      const lines = usage.cast[key]?.length ?? 0;
      // ソート用の総登場回数（発話台詞数＋シナリオ内での立ち絵・コマンド参照行数）を集計する
      return { key, count: says + lines, parts: says > 0 ? [S.cast.sayCount(says), ...(lines > 0 ? [S.cast.lines(lines)] : [])] : [S.cast.lines(lines)] };
    });
    const byName = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key, "ja");
    list.sort((a, b) => (sort === "most" ? b.count - a.count || byName(a, b) : sort === "fewest" ? a.count - b.count || byName(a, b) : sort === "nameAsc" ? byName(a, b) : byName(b, a)));
    return list;
  });
  return (
    <nav class="chars-list" hidden={v.mode() === "position"} ref={(el) => d.list(el)}>
      <Show when={items()} fallback={<p class="chars-empty">{S.cast.loading}</p>}>
        {(list) => (
          <>
            <div class="chars-list-head">
              <span class="chars-list-title">{S.castView}</span>
              <select class="chars-sort" aria-label={S.cast.sort} onChange={(e) => d.act.setSort(e.currentTarget.value as CharSort)}>
                <For each={SORTS}>
                  {(k) => (
                    <option value={k} selected={v.sort() === k}>
                      {S.cast.sorts[k]}
                    </option>
                  )}
                </For>
              </select>
            </div>
            <For each={list()}>{(item) => charRow(item)}</For>
            <Show when={list().length === 0}>
              <p class="chars-empty">{S.cast.empty}</p>
            </Show>
            <Show
              when={v.adding()}
              fallback={
                <button type="button" class="chars-add" onClick={() => d.act.startAdd()}>
                  {S.cast.add}
                </button>
              }
            >
              <AddForm />
            </Show>
          </>
        )}
      </Show>
    </nav>
  );

  function charRow(item: CharItem) {
    return (
      <button type="button" class={["chars-item", { on: on[item.key] === true }]} onClick={() => d.act.pickWho(item.key)}>
        <LookFace look={d.look} who={item.key} class="face-40" />
        <span class="chars-name" title={item.key}>
          {item.key}
        </span>
        <span class="chars-note" title={item.parts.join("  ")}>
          <For each={item.parts}>{(part) => <span>{part}</span>}</For>
        </span>
      </button>
    );
  }
}

/**
 * キャラクター新規追加フォーム。表示名（ゲーム内の台詞話者名）とキャラクター ID（`@chara` 指定および立ち絵フォルダ名）を入力する。
 * ID 空欄時は表示名から自動生成する（かな・英数字はローマ字化し、変換不能なら表示名をそのまま使用: `model/cast-id.ts`）。
 */
function AddForm() {
  const d = useContext(CharCtx);
  let name!: HTMLInputElement;
  let id!: HTMLInputElement;
  onSettled(() => name.focus());
  return (
    <form
      class="chars-add-form"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          d.act.cancelAdd();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void d.act.add(name.value.trim(), id.value.trim()).then((bad) => {
          if (bad === "name") name.focus();
          else if (bad === "id") id.focus();
        });
      }}
    >
      <label>
        <span class="chars-label">{S.cast.speaker}</span>
        <input ref={name} type="text" class="chars-input" aria-label={S.cast.speaker} onInput={() => (id.placeholder = d.act.suggestId(name.value))} />
      </label>
      <label>
        <span class="chars-label">{S.cast.castName}</span>
        <input ref={id} type="text" class="chars-input mono" aria-label={S.cast.castName} />
      </label>
      <footer>
        <button type="button" class="ghost" onClick={() => d.act.cancelAdd()}>
          {S.confirm.cancel}
        </button>
        <button type="submit" class="primary">
          {S.cast.addOk}
        </button>
      </footer>
    </form>
  );
}

/** 中央メインペイン。読み込み中は空、登録0件なら空案内、「台詞」モードなら台詞一覧、それ以外は選択キャラクターの設定パネルを描画する。 */
function CharBody() {
  const d = useContext(CharCtx);
  const v = d.view;
  // キャラクター切り替え時、および保存後の再読み込み時に設定パネルを再構築して非制御入力欄の値も最新状態に揃える
  const current = createMemo(() => {
    const state = v.state();
    const who = v.who();
    const entry = state && who !== null ? state.file.cast[who] : undefined;
    return state && entry ? { key: who!, entry, state, usage: v.usage(), images: v.images(), models: v.models() } : null;
  });
  return (
    <Show when={v.state()}>
      <Show when={current() !== null} fallback={<p class="chars-empty">{S.cast.empty}</p>}>
        <Show when={v.bodyMode() === "lines"} fallback={<Show when={current()} keyed>{(c) => castPanel(c)}</Show>}>
          <SpeakerLinesBox src={d.says} />
        </Show>
      </Show>
    </Show>
  );
}
