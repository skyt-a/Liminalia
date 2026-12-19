import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack, type Accessor } from "solid-js";
import type { StageState } from "@liminalia/runtime";
import type { PlaytestPending, PlaytestReaction, PlaytestRunView } from "@liminalia/editor/playtest-types";
import type { StageMessage, StageReply } from "../protocol.ts";
import { fromGame, gameOrigin, gameUrl } from "./game-origin.ts";
import { openMenu } from "./menu.tsx";
import { reactionPill } from "./model/playtest-view.ts";
import { answeredUpto, frameDelay, frameOfPage, framePage, frameSeen, frameStill, latestFrame, stillOf, watchFrames, WATCH_SPEEDS, type WatchFrame, type WatchSpeed } from "./model/playtest-watch.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * テストプレイのステージ再生プレビュー。プレイ順タブの上部に配置し、AI が読み進めた各ページを当時のステージ状態（スナップショット）と
 * 本文・反応オーバーレイ付きで順番に再生する（選択肢では AI が選んだ項目と選択理由も重ねて表示する）。
 * 実行中は AI 応答が届いた区切りまで再生し、追いついたら次の応答を待機（「思考中」表示）する。完了済みの記録は最初からリプレイできる。
 * 内部プレイヤーは `/?studio=1` で起動し、`stage-still` メッセージで静止ステージ状態のみを反映する（ユーザー入力は無効、音声はデフォルト消音）。
 */
export interface PlaytestWatchSource {
  /** プレビュー用 Web プレイヤーのベース URL（`/?studio=1` など。オリジン解決は gameUrl が行う）。 */
  playerUrl(): string;
  /** プロジェクトの画面解像度（プレビュー枠のアスペクト比計算に使用）。 */
  screen(): { width: number; height: number };
  /** 指定した実行記録のステージ状態スナップショット（ページの scene インデックスに対応する StageState）を取得する。 */
  scene(id: string, index: number): Promise<StageState>;
}

const P = () => S.agents.playtest;
const W = () => S.agents.playtest.watch;

/** 再生速度・ミュート状態・折りたたみ状態は記録を切り替えても Studio セッション中維持する。 */
const [speed, setSpeed] = createSignal<WatchSpeed>("normal");
const [muted, setMuted] = createSignal(true);
const [collapsed, setCollapsed] = createSignal(false);

/** プレイヤー iframe から描画完了応答が返らない場合に次の描画リクエストを送るまでのタイムアウト（ミリ秒）。 */
const SHOWN_WAIT = 5000;
/** メモリ上に保持するステージ状態スナップショットの最大キャッシュ件数（シーク往復用）。 */
const SCENE_CACHE = 200;

function reactionText(r: PlaytestReaction): string {
  const label = P().reactions[r.kind] ?? r.kind;
  return r.kind === "guessed" && r.hit !== undefined ? P().hit(label, r.hit) : label;
}

/** 「思考中」バッジ横に表示する進行状況テキスト（読解中ページ範囲、選択肢検討中、総評作成中、セッション引き継ぎ中）。 */
function pendingText(p: PlaytestPending): string {
  return p.final ? P().finalTurn : p.handoff ? P().handoff : p.from <= p.to ? P().pages(p.from, p.to) : P().choice;
}

/**
 * プレイ順ログの該当行を、上部固定プレビューの直下位置へスクロールする（行側の scroll-margin-top で高さを調整。近距離ならスムーズスクロール）。
 * 画面外の未マウントチャンクは推定高で配置されているため、長距離ジャンプ時は即座に移動したあと次フレームで実測位置に合わせ直す。
 */
function bringUp(row: HTMLElement): void {
  const far = Math.abs(row.getBoundingClientRect().top) > window.innerHeight * 1.5;
  row.scrollIntoView({ block: "start", behavior: far ? "instant" : "smooth" });
  if (far) requestAnimationFrame(() => requestAnimationFrame(() => row.isConnected && row.scrollIntoView({ block: "start", behavior: "instant" })));
}

const reactionsOf = (f: WatchFrame | null): PlaytestReaction[] => (f?.kind === "page" ? f.reactions : []);
const choiceOf = (f: WatchFrame | null) => (f?.kind === "choice" ? f.choice : null);

export function PlaytestWatch(props: { src: PlaytestWatchSource; view: PlaytestRunView; running: boolean; visible?: Accessor<boolean>; rec: () => HTMLElement | null; onPage?: (page: number) => void }) {
  /** プレビュー本体（記録 ID ごとに親側で再マウントされる）。 */
  const id = untrack(() => props.view.id);
  const url = gameUrl(untrack(() => props.src.playerUrl()));
  const frames = createMemo(() => watchFrames(props.view));
  const [index, setIndex] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  /** 最終フレームまで再生し終えて次の AI 応答を待機している状態か（実行中のみ true になる）。 */
  const [held, setHeld] = createSignal(false);
  /** ブラウザウィンドウ自体が非表示状態か（最小化や背面隠れ時は再生タイマーを停止する）。 */
  const [docHidden, setDocHidden] = createSignal(typeof document !== "undefined" ? document.hidden : false);
  onSettled(() => {
    const sync = () => setDocHidden(document.hidden);
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  });
  /** タブが表示中かつプレビューが展開されているか（非アクティブ時は再生タイマー・iframe 描画・先読み・自動スクロールを停止）。 */
  const active = () => (props.visible ? props.visible() : true) && !collapsed() && !docHidden();
  const current = (): WatchFrame | null => frames()[index()] ?? null;
  const total = () => props.view.pages.at(-1)?.n ?? 0;
  const at = () => {
    const f = current();
    return f ? framePage(f) : 0;
  };
  /**
   * 「思考中」バッジを表示するか（実行中で到着済みフレームを再生し終えたか、まだ最初のフレームが未到着の場合）。
   * 開始直後のエージェント起動待ちなど pending 区切り情報がまだない段階でもバッジ自体は表示する（補足テキストは pending があるときのみ）。
   */
  const waiting = () => props.running && (frames().length === 0 || (held() && index() === frames().length - 1));
  /** 「最新へ」ボタンのジャンプ先フレームインデックス（直近で応答が届いた区切りの先頭。既にその位置以降にいる場合は無効化）。 */
  const latest = () => latestFrame(frames(), props.view);
  const caughtUp = () => frames().length === 0 || index() >= latest();
  const pct = (n: number) => `${total() > 0 ? Math.min(100, (n / total()) * 100) : 0}%`;
  const screen = () => props.src.screen();
  /** プレビュー枠の最大表示幅（標準 584px、縦画面プロジェクトでは高さ 420px に収まる幅に縮小）。 */
  const width = () => Math.min(584, Math.round((420 * screen().width) / Math.max(1, screen().height)));

  // ---- フレーム位置と自動再生制御 ----
  /** 次回のフレーム変更時にプレイ順ログ側も追従スクロールさせるか（自動再生進行・「最新へ」・先頭からの再生時は true、ログ行クリックでのシーク時は false）。 */
  let follow = false;
  const seek = (i: number, o: { follow?: boolean } = {}) => {
    const n = untrack(frames).length;
    if (n === 0) return;
    setHeld(false);
    follow = o.follow !== false;
    setIndex(Math.max(0, Math.min(i, n - 1)));
  };
  // 初期再生位置: 実行中なら直近で到着した区切りの先頭から自動再生し、完了済み記録なら 1 ページ目で一時停止状態にする
  let placed = false;
  createEffect(
    () => frames().length,
    (n) => {
      if (placed || n === 0) return;
      placed = true;
      if (untrack(() => props.running)) {
        follow = true;
        setIndex(latestFrame(untrack(frames), untrack(() => props.view)));
        setPlaying(true);
      } else setIndex(0);
    },
  );
  // フレーム表示時間が経過したら次フレームへ進める。末尾フレームに達した場合は、実行中なら応答待機（held）に入り、完了済みなら停止する。
  // 一時停止からの再開時やフレーム切り替え時は現在フレームの表示時間を最初から計測する（新規フレーム追加で配列が伸びただけではリセットしない）
  let timerKey = "";
  let frameStart = 0;
  createEffect(
    () => ({ i: index(), on: playing(), n: frames().length, sp: speed(), h: held(), act: active() }),
    (v) => {
      const key = `${v.i}|${v.on}|${v.act}`;
      if (key !== timerKey) {
        timerKey = key;
        frameStart = performance.now();
      }
      if (!v.on || v.h || v.n === 0 || !v.act) return;
      const f = untrack(frames)[v.i];
      if (!f) return;
      const left = Math.max(0, frameDelay(f, v.sp) - (performance.now() - frameStart));
      const timer = setTimeout(() => {
        if (v.i < untrack(frames).length - 1) {
          follow = true;
          setIndex(v.i + 1);
        }
        else if (untrack(() => props.running)) setHeld(true);
        else setPlaying(false);
      }, left);
      return () => clearTimeout(timer);
    },
  );
  // 応答待機（held）中に新しいフレームが到着したら続きから再生を再開する（一時停止中なら待機フラグのみ解除）
  createEffect(
    () => frames().length,
    (n) => {
      if (!untrack(held)) return;
      const i = untrack(index);
      if (i >= n - 1) return;
      setHeld(false);
      if (untrack(playing)) {
        follow = true;
        setIndex(i + 1);
      }
    },
  );
  // テストプレイ実行が完了したら応答待機フラグを解除する
  createEffect(
    () => props.running,
    (on) => {
      if (on || !untrack(held)) return;
      setHeld(false);
      setPlaying(false);
    },
  );
  const toggle = () => {
    if (playing()) return setPlaying(false);
    // 完了済み記録の末尾フレームで再生ボタンを押した場合は先頭フレームから再生する
    if (!props.running && index() >= frames().length - 1) seek(0);
    setPlaying(true);
  };

  // ---- プレイヤー iframe 通信 ----
  let frame: HTMLIFrameElement | undefined;
  let ready = false;
  /** iframe 側のステージ描画完了待ちフラグ。待機中に発生した更新リクエストは最新の 1 件のみ queued に保持する。 */
  let busy = false;
  let busyTimer: ReturnType<typeof setTimeout> | undefined;
  let queued: StageState | null = null;
  /** 直近で送信したステージ状態（iframe がリロードされた際の再送用）。 */
  let last: StageState | null = null;
  const post = (msg: StageMessage) => frame?.contentWindow?.postMessage(msg, gameOrigin());
  const show = (stage: StageState) => {
    last = stage;
    if (!ready || busy) {
      queued = stage;
      return;
    }
    queued = null;
    busy = true;
    clearTimeout(busyTimer);
    busyTimer = setTimeout(shown, SHOWN_WAIT);
    post({ type: "liminalia:stage-still", stage });
  };
  function shown() {
    clearTimeout(busyTimer);
    busy = false;
    const next = queued;
    if (next) show(next);
  }
  onSettled(() => {
    const received = (e: MessageEvent) => {
      if (!fromGame(e, frame?.contentWindow)) return;
      const m = e.data as StageReply;
      if (m?.type === "liminalia:stage-ready") {
        ready = true;
        busy = false;
        clearTimeout(busyTimer);
        post({ type: "liminalia:stage-mute", muted: untrack(muted) });
        if (last) show(last);
      } else if (m?.type === "liminalia:stage-still-shown") shown();
    };
    window.addEventListener("message", received);
    return () => {
      window.removeEventListener("message", received);
      clearTimeout(busyTimer);
    };
  });
  createEffect(
    () => muted(),
    (m) => {
      if (ready) post({ type: "liminalia:stage-mute", muted: m });
    },
  );

  // ---- ステージ状態スナップショットの取得と LRU キャッシュ ----
  const scenes = new Map<number, Promise<StageState | null>>();
  const sceneAt = (i: number): Promise<StageState | null> => {
    let p = scenes.get(i);
    if (!p) {
      // スナップショットを取得できない場合（削除済み記録や旧形式の記録）はエラーにせず直前の画面を維持する
      p = props.src.scene(id, i).catch(() => null);
      scenes.set(i, p);
      if (scenes.size > SCENE_CACHE) scenes.delete(scenes.keys().next().value!);
    }
    return p;
  };
  const sceneOfFrame = (f: WatchFrame | undefined): number | undefined => (f ? frameStill(f)?.scene : undefined);
  /** 現在 iframe に反映済みのステージ識別キー（ポーリングで配列が再構築されても同一ステージなら再送しない）。 */
  let shownKey = "";
  let want = 0;
  createEffect(
    () => {
      if (!active()) return null;
      const f = current() ?? undefined;
      const hide = waiting();
      const page = f ? frameStill(f) : null;
      return { scene: sceneOfFrame(f), page, hide, i: index() };
    },
    (t) => {
      if (!t) return;
      // 後続の数フレーム分のステージ状態を先読みしてキャッシュしておく
      const list = untrack(frames);
      for (let k = t.i + 1; k <= t.i + 3 && k < list.length; k++) {
        const s = sceneOfFrame(list[k]);
        if (s !== undefined) void sceneAt(s);
      }
      if (t.scene === undefined) return;
      const key = `${t.scene}|${t.hide ? "" : (t.page?.n ?? "")}|${t.hide}`;
      if (key === shownKey) return;
      shownKey = key;
      const mine = ++want;
      void sceneAt(t.scene).then((scene) => {
        if (mine === want && scene) show(stillOf(scene, t.hide ? null : t.page, t.hide));
      });
    },
  );

  // ---- プレイ順ログとの双方向連動（現在行のハイライトと行クリックでのシーク） ----
  let activeRow: HTMLElement | null = null;
  createEffect(
    () => at(),
    (n) => {
      props.onPage?.(n);
    },
  );
  createEffect(
    () => ({ rec: props.rec(), n: at(), vis: active(), len: frames().length }),
    (v) => {
      if (!v.rec) return;
      if (activeRow && activeRow.getAttribute("data-page") !== String(v.n)) {
        activeRow.classList.remove("is-on");
        activeRow = null;
      }
      const row = v.n > 0 ? v.rec.querySelector<HTMLElement>(`.pt-pgl[data-page="${v.n}"]`) : null;
      if (row) {
        row.classList.add("is-on");
        activeRow = row;
      }
      if (!follow || !v.vis) return;
      follow = false;
      if (row) bringUp(row);
    },
  );
  let pin: HTMLDivElement | undefined;
  createEffect(
    () => props.rec(),
    (rec) => {
      if (!rec || !pin) return;
      const box = pin;
      const measure = () => rec.style.setProperty("--pt-pin", `${box.offsetHeight}px`);
      measure();
      const watcher = new ResizeObserver(measure);
      watcher.observe(box);
      return () => {
        watcher.disconnect();
        rec.style.removeProperty("--pt-pin");
      };
    },
  );
  createEffect(
    () => props.rec(),
    (rec) => {
      if (!rec) return;
      rec.classList.add("is-watch");
      const clicked = (e: MouseEvent) => {
        const target = e.target instanceof Element ? e.target : null;
        // 指摘バッジ・リンク等のボタン操作時やテキスト選択中はシークしない
        if (!target || target.closest("button, a") || (window.getSelection()?.toString() ?? "") !== "") return;
        const row = target.closest<HTMLElement>(".pt-pgl[data-page]");
        if (row) seek(frameOfPage(untrack(frames), Number(row.dataset.page)), { follow: false });
      };
      rec.addEventListener("click", clicked);
      return () => {
        rec.removeEventListener("click", clicked);
        rec.classList.remove("is-watch");
        for (const el of rec.querySelectorAll(".pt-pgl.is-on")) el.classList.remove("is-on");
      };
    },
  );

  const pickSpeed = (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu(
      Math.round(r.left),
      Math.round(r.bottom + 4),
      WATCH_SPEEDS.map((s) => ({ label: W().speeds[s] ?? s, current: s === speed(), run: () => setSpeed(s) })),
    );
  };

  return (
    <div class="pt-w-pin" ref={(el) => (pin = el)}>
    <div class={["pt-w", { "is-collapsed": collapsed() }]} style={{ width: `min(${width()}px, 100%)` }}>
      <div class="pt-w-stage" style={{ "aspect-ratio": `${screen().width} / ${screen().height}` }}>
        <iframe class="pt-w-frame" ref={(el) => (frame = el)} src={url} title={W().frame} tabindex="-1" allow="autoplay" />
        <Show when={!waiting() && reactionsOf(current()).length > 0 ? reactionsOf(current()) : null}>
          {(rs) => (
            <div class="pt-w-rxs">
              <For each={rs()}>
                {(r) => (
                  <div class="pt-w-rx" data-kind={r.kind}>
                    <span class={["pt-pill", `is-${reactionPill(r.kind)}`]}>{reactionText(r)}</span>
                    <span>{r.text}</span>
                  </div>
                )}
              </For>
            </div>
          )}
        </Show>
        <Show when={!waiting() ? choiceOf(current()) : null}>
          {(c) => (
            <div class="pt-w-chv">
              <For each={c().options}>
                {(o, i) => (
                  <div class={["pt-w-op", { "is-ai": i() === c().picked }]}>
                    <Show when={i() === c().picked}>
                      <Icon name="check" />
                    </Show>
                    <span>{o}</span>
                  </div>
                )}
              </For>
              <Show when={c().reason}>
                <div class="pt-w-rsn">{P().reason(c().reason)}</div>
              </Show>
            </div>
          )}
        </Show>
        <Show when={!waiting() && current() !== null && frameSeen(current()!)}>
          <span class="pt-w-seen">
            <Icon name="eye" />
            {W().seen}
          </span>
        </Show>
        <Show when={waiting()}>
          <div class="pt-w-wt">
            <span class="pt-pill is-ac">{P().thinking}</span>
            <Show when={props.view.pending}>{(p) => <span>{pendingText(p())}</span>}</Show>
          </div>
        </Show>
      </div>
      <div class="pt-w-ctl">
        <button type="button" class="ghost icon-btn pt-w-play" aria-label={playing() ? W().pause : W().play} title={playing() ? W().pause : W().play} disabled={frames().length === 0} onClick={toggle}>
          <Icon name={playing() ? "pause" : "play"} />
        </button>
        <button type="button" class="ghost icon-btn pt-w-mute" aria-label={muted() ? W().unmute : W().mute} title={muted() ? W().unmute : W().mute} onClick={() => setMuted(!muted())}>
          <Icon name={muted() ? "soundOff" : "sound"} />
        </button>
        <div class="pt-w-tl" aria-hidden="true">
          <i class="a" style={{ width: pct(answeredUpto(props.view)) }} />
          <i class="p" style={{ width: pct(at()) }} />
        </div>
        <span class="pt-s pt-mut pt-tn pt-w-at">{W().position(at(), total())}</span>
        <button type="button" class="pt-w-speed" aria-haspopup="menu" onClick={pickSpeed}>
          {W().speed(W().speeds[speed()] ?? speed())}
        </button>
        <Show when={props.running}>
          <button type="button" class="ghost pt-btn sm pt-w-latest" disabled={caughtUp()} onClick={() => seek(latest())}>
            {W().latest}
          </button>
        </Show>
        <button type="button" class={["ghost icon-btn pt-w-fold", { "is-folded": collapsed() }]} aria-label={collapsed() ? W().expand : W().collapse} title={collapsed() ? W().expand : W().collapse} aria-expanded={collapsed() ? "false" : "true"} onClick={() => setCollapsed(!collapsed())}>
          <Icon name="chevron" />
        </button>
      </div>
    </div>
    </div>
  );
}
