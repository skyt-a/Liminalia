import type { Value } from "@liminalia/runtime";
import { dataText, systemText, type RenderContext, type Renderer, type ScreenHandle } from "@liminalia/web";
import { hitRect, INVESTIGATION_FILE, type Investigation, type InvestigationAnswer } from "../commands/investigate.ts";
import "./investigate.css";

/**
 * @investigate（クリック調査画面）の描画処理。
 * 背景上に調査スポットのボタン群を配置した画面を開き、プレイヤーが選択したスポット（または「調べ終える」・初回進入視点）を返す。
 * 標準システム画面のクラス（lm-tab / lm-button）を使用するためテーマの配色・形状がそのまま適用される。
 * スポット矩形はステージ論理解像度に対する % で配置し（縦画面やリサイズでも位置ずれしない）、hitScale 指定で当たり判定を縮小できる。
 * 視点タブには顔アイコン（face）を表示でき、初回進入時は導入タイトル（opening）を一時表示する（クリックで即時スキップ可）。
 * スポット名ツールチップ（tip または label）はマウスホバー・キーボードフォーカス時に表示し、タッチ操作（および Studio のモバイルプレビュー）では
 * 1回目のタップでツールチップと枠を表示（data-armed）、2回目のタップまたはツールチップ自体のタップで調査を実行する。
 * 「場所を示す」トグルボタンで全スポットのハイライト表示を切り替えられ、progress 有効時は必須スポットの達成数をヘッダーに表示する。
 */

const english = () => (document.documentElement.lang || "").toLowerCase().startsWith("en");
/** 現在の表示言語に応じたテキストを返す（英語表示かつ英語フィールドがあればそれを使い、なければ data/investigation.json の翻訳または原文を返す）。 */
const pick = (ja: string | undefined, en: string | undefined) => (english() && en ? en : dataText(INVESTIGATION_FILE, ja ?? ""));
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** 調査画面のシステム文言を取得する（プロジェクト側の UI 文言定義 investigate.* で上書き可能）。 */
const t = (k: "finish" | "done" | "unfinished" | "reveal") => systemText().investigate[k];

/** 初回進入時の導入タイトルを表示維持する時間（ミリ秒、フェード時間を除く）。 */
const OPENING_HOLD = 1200;
const OPENING_FADE = 400;

/** 調査画面の DOM を構築する（ランタイム描画およびテストから共用）。 */
export function buildInvestigation(
  ctx: Pick<RenderContext, "asset" | "screen"> & Partial<Pick<RenderContext, "skipping">>,
  place: Investigation,
  o: {
    view: string;
    complete: boolean;
    examined: readonly string[];
    visible: Readonly<Record<string, readonly string[]>>;
    /** 既に進入済みの視点 ID 一覧（初回進入イベント enter を持つ視点の判定に使用）。 */
    entered?: readonly string[];
    /** 初回進入時に中央へ表示する導入タイトル（未指定時は表示しない）。 */
    opening?: string;
    reveal: boolean;
    answer(a: InvestigationAnswer): void;
    /** 未調査スポットが残った状態で「調べ終える」を押した際の確認ダイアログ関数（続行なら true を返す。未指定時は確認なしで終了）。 */
    confirmFinish?(): Promise<boolean>;
  },
): HTMLElement {
  const root = el("div", "lm-investigate");
  const picture = el("div", "lm-investigate-stage");
  const bg = el("img", "lm-investigate-bg");
  bg.alt = "";
  picture.append(bg);
  const spots = el("div", "lm-investigate-spots");
  picture.append(spots);
  const head = el("div", "lm-investigate-head");
  const title = pick(place.title, place.titleEn);
  if (title) head.append(el("h2", "lm-investigate-title", title));
  // 必須スポットの調査進捗（現在可視のスポットと調査後に非表示になったスポットが母数。required: false は除外）
  if (place.progress) {
    const required = place.views.flatMap((v) => (v.spots ?? []).filter((s) => s.required !== false && ((o.visible[v.id] ?? []).includes(s.id) || o.examined.includes(s.id))));
    const done = required.filter((s) => o.examined.includes(s.id)).length;
    head.append(el("span", "lm-investigate-progress", `${done} / ${required.length}`));
  }
  const tabs = el("nav", "lm-tabs lm-investigate-views");
  if (place.views.length > 1) head.append(tabs);
  const entered = new Set(o.entered ?? []);
  const unfinishedEnd = (viewId: string) => !!(place.views.find((v) => v.id === viewId)?.end || place.incomplete);
  const finish = el("button", "lm-button lm-investigate-finish", t("finish"));
  finish.type = "button";
  let asking = false;
  finish.addEventListener("click", (e) => {
    e.stopPropagation();
    if (o.complete) return o.answer({ action: "finish", view: current });
    if (!unfinishedEnd(current) || asking) return;
    // 未調査スポットを残したまま終了するルート（incomplete / end）では確認ダイアログを通してから終了する
    const view = current;
    if (!o.confirmFinish) return o.answer({ action: "finish", view });
    asking = true;
    void o.confirmFinish().then((yes) => {
      asking = false;
      if (yes && finish.isConnected) o.answer({ action: "finish", view });
    });
  });
  // 調査可能な全スポットのハイライト表示をトグルするボタン
  const reveal = el("button", "lm-button lm-investigate-reveal", t("reveal"));
  reveal.type = "button";
  if (o.reveal) root.dataset.reveal = "true";
  reveal.setAttribute("aria-pressed", String(o.reveal));
  reveal.addEventListener("click", (e) => {
    e.stopPropagation();
    o.answer({ action: "reveal" });
  });
  head.append(reveal);
  // 「調べ終える」ボタンは finish: "button" の場合、または途中終了ルート（incomplete / 視点ごとの end）がある場合のみ表示する
  if (place.finish === "button" || place.incomplete || place.views.some((v) => v.end)) head.append(finish);
  root.append(picture, head);
  const tip = el("div", "lm-investigate-tip");
  tip.hidden = true;
  root.append(tip);
  const current = o.view;
  /** 直前のポインタ入力がタッチ操作か（Studio プレビューのモバイルエミュレーション時もタッチ操作として扱う）。 */
  let touch = false;
  root.addEventListener(
    "pointerdown",
    (e) => {
      touch = e.pointerType === "touch" || e.pointerType === "pen" || document.documentElement.classList.contains("lm-emulate-touch");
    },
    true,
  );
  /** タッチ操作の1回目タップでラベル表示中のスポット状態（再タップで調査を実行する）。 */
  let armed: { id: string; examine: () => void } | null = null;
  const disarm = () => {
    armed = null;
    for (const b of spots.children) delete (b as HTMLElement).dataset.armed;
    tip.classList.remove("is-armed");
  };
  // タッチ操作でのラベル表示中はラベル自体のタップでも調査を実行する
  tip.addEventListener("click", (e) => {
    e.stopPropagation();
    armed?.examine();
  });
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  const show = (viewId: string) => {
    disarm();
    tip.hidden = true;
    const view = place.views.find((v) => v.id === viewId) ?? place.views[0]!;
    bg.src = ctx.asset("backgrounds", view.background);
    finish.disabled = !(o.complete || unfinishedEnd(view.id));
    finish.dataset.complete = String(o.complete);
    for (const b of tabs.children) b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.view === view.id));
    const ids = new Set(o.visible[view.id] ?? []);
    spots.replaceChildren(
      ...view.spots
        .filter((s) => ids.has(s.id))
        .map((s) => {
          const b = el("button", "lm-investigate-spot");
          b.type = "button";
          b.dataset.spot = s.id;
          const label = pick(s.label, s.labelEn);
          b.setAttribute("aria-label", label);
          if (o.examined.includes(s.id)) b.dataset.done = "true";
          const r = hitRect(s.rect, place.hitScale);
          b.style.left = pct(r.x, ctx.screen.width);
          b.style.top = pct(r.y, ctx.screen.height);
          b.style.width = pct(r.width, ctx.screen.width);
          b.style.height = pct(r.height, ctx.screen.height);
          const text = (s.tip ? dataText(INVESTIGATION_FILE, s.tip) : "") || label;
          const showTip = () => {
            tip.textContent = o.examined.includes(s.id) ? `${text}（${t("done")}）` : text;
            tip.hidden = false;
          };
          /** ツールチップを非表示にする（タッチでスポットを仮選択中の間は維持する）。 */
          const hideTip = () => {
            if (armed) return;
            tip.hidden = true;
          };
          const examine = () => o.answer({ action: "spot", view: view.id, spot: s.id });
          b.addEventListener("pointerenter", (e) => {
            if (e.pointerType === "mouse") showTip();
          });
          b.addEventListener("focus", () => {
            if (!armed) showTip();
          });
          b.addEventListener("pointerleave", (e) => {
            if (e.pointerType === "mouse") hideTip();
          });
          b.addEventListener("blur", hideTip);
          b.addEventListener("click", (e) => {
            e.stopPropagation();
            // タッチ操作では初回タップで名前と枠のみを表示して誤タップを防ぎ、キーボード決定（detail === 0）やマウスクリックは即座に調査する
            if (touch && e.detail > 0 && armed?.id !== s.id) {
              disarm();
              armed = { id: s.id, examine };
              b.dataset.armed = "true";
              tip.classList.add("is-armed");
              showTip();
              return;
            }
            examine();
          });
          return b;
        }),
    );
  };
  for (const v of place.views) {
    const b = el("button", "lm-tab lm-investigate-view");
    b.type = "button";
    b.dataset.view = v.id;
    // 視点切り替えタブの顔アイコン
    if (v.face) {
      const face = el("img", "lm-investigate-face");
      face.alt = "";
      face.src = ctx.asset("images", v.face);
      b.append(face);
      b.dataset.face = "true";
    }
    b.append(el("span", "lm-investigate-view-label", pick(v.label, v.labelEn)));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (v.id === current) return;
      // 初回進入イベント（enter）が設定された未進入視点ならコマンド側へ返してシーンを呼び出し、復帰後にこの視点を開く
      if (v.enter && !entered.has(v.id)) {
        o.answer({ action: "enter", view: v.id });
        return;
      }
      o.answer({ action: "view", view: v.id });
    });
    tabs.append(b);
  }
  show(o.view);
  // 初回進入時の導入タイトルオーバーレイ（タップで即時消去、スキップ再生中は省略）
  if (o.opening && !ctx.skipping) {
    const card = el("div", "lm-investigate-opening");
    card.append(el("p", "lm-investigate-opening-title", o.opening));
    card.setAttribute("role", "status");
    root.append(card);
    const gone = () => {
      if (card.isConnected) o.answer({ action: "dismiss" });
    };
    card.addEventListener("click", (e) => {
      e.stopPropagation();
      gone();
    });
    const anim = card.animate([{ opacity: 0 }, { opacity: 1, offset: OPENING_FADE / (OPENING_FADE * 2 + OPENING_HOLD) }, { opacity: 1, offset: (OPENING_FADE + OPENING_HOLD) / (OPENING_FADE * 2 + OPENING_HOLD) }, { opacity: 0 }], { duration: OPENING_FADE * 2 + OPENING_HOLD, fill: "forwards" });
    void anim.finished.then(gone, gone);
  }
  return root;
}

/** 自動録画（lim shot --video）時に選択スポットのツールチップを見せてからクリックするまでの待機時間（ms）。 */
const POINT_MS = 700;

/**
 * 自動テスト・自動録画用の選択肢リストを生成する（ヘッドレス実行時の優先順と同じく未調査の必須スポットが先頭）。
 * 現在の視点内のスポットが選ばれた場合はフォーカスを当ててツールチップを表示してからクリックする。
 */
function investigationOffer(
  ctx: Pick<RenderContext, "delay">,
  outcomes: readonly { event: string; label: string; target: string | null }[],
  root: () => HTMLElement | null,
  answer: (event: string) => void,
) {
  return {
    options: outcomes.map((o) => o.label),
    targets: outcomes.map((o) => o.target),
    async choose(i: number) {
      const event = outcomes[i]?.event;
      if (!event) return;
      const a = JSON.parse(event) as InvestigationAnswer;
      const spot = a.action === "spot" ? root()?.querySelector<HTMLButtonElement>(`.lm-investigate-spot[data-spot="${CSS.escape(a.spot)}"]`) : null;
      if (spot) {
        // クリック前にフォーカスを当ててスポット名のツールチップを見せる
        spot.focus({ preventScroll: true });
        await ctx.delay(POINT_MS);
        if (spot.isConnected) spot.click();
        return;
      }
      answer(event);
    },
  };
}

export const renderers: Record<string, Renderer> = {
  investigate: async (ctx: RenderContext, args: Record<string, Value>) => {
    const place = args.place as unknown as Investigation;
    if (!place || !ctx.system) return null;
    const handle: ScreenHandle<string> = ctx.system.openScreen<string>(
      (h) =>
        buildInvestigation(ctx, place, {
          view: String(args.view ?? ""),
          complete: args.complete === true,
          examined: Array.isArray(args.examined) ? (args.examined as string[]) : [],
          visible: (args.visible ?? {}) as Record<string, string[]>,
          entered: Array.isArray(args.entered) ? (args.entered as string[]) : [],
          ...(typeof args.openingTitle === "string" && args.openingTitle !== "" ? { opening: pick(args.openingTitle, place.openingEn) } : {}),
          reveal: args.reveal === true,
          answer: (a) => h.close(JSON.stringify(a)),
          confirmFinish: () => ctx.system?.ask(t("unfinished"), "investigate-finish") ?? Promise.resolve(true),
        }),
      { name: "investigate", allowMenu: true },
    );
    // hud: true 指定時は調査画面表示中も常駐 HUD テキストを前面に表示する（data-lm-hud）
    if (place.hud) handle.el.dataset.lmHud = "true";
    // 自動テスト・自動録画向けに通常の選択肢と同じ offer フックを登録する
    const routes = args.routes as unknown as { event: string; label: string; target: string | null }[];
    const withdraw = ctx.offer?.(investigationOffer(ctx, routes, () => handle.el, (event) => handle.close(event)));
    const answer = await handle.result.finally(() => withdraw?.());
    return answer ?? null;
  },
};
