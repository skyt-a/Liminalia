import { parseExpr, type DataDeclaration } from "@liminalia/lang";
import { EvalError, truthy, type CommandContext, type PickOutcome, type Value } from "@liminalia/runtime";
import { d, nativeInteraction, t, type CommandDefinition } from "@liminalia/plugin-host";

/**
 * 調査パート（@investigate）。背景上の矩形スポットをプレイヤーに選択させ、対応するシーンをサブルーチン呼び出しする。
 * 呼び出されたシーンは次のラベルまたはファイル末尾に到達すると（@return を省略しても）調査画面へ戻り、調査済みフラグと完了判定はコマンド側で管理する。
 * 必須スポットをすべて調査すると完了時ジャンプ先（done）へ遷移する（未指定時は @investigate の次行へ進む）。
 * - 視点（views）ごとに切り替えタブ用の顔アイコン（face）を表示でき、初回切り替え時に導入シーン（enter）を挟める。
 * - 2 回目以降の調査時は again シーン（未指定時は target）を呼び出す。シーン内では初回調査時のみ temp.first_visit が true になる。
 * - 未完了のまま「調べ終える」を押した際の遷移先（視点単位の end、または全体の incomplete）を設定すると途中終了が可能になる。
 * - 初回開始時に導入タイトル（opening）を大きく表示できる。
 * データ定義は data/investigation.json（スキーマは INVESTIGATION_DATA。Studio 上で背景画像に矩形をドラッグして編集可能）。
 */

export interface InvestigationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InvestigationSpot {
  id: string;
  label: string;
  labelEn?: string;
  /** ステージ座標系（px）でのクリック判定矩形。 */
  rect: InvestigationRect;
  /** 調査時に呼び出すシーン（`#ラベル` のみの場合は調査定義の file 内のラベルを指す）。 */
  target: string;
  /** 2 回目以降の調査時に呼び出すシーン（省略時は target。シーン内の temp.first_visit でも分岐可能）。 */
  again?: string;
  /** 調査完了条件に含める必須スポットか（既定値は true）。 */
  required?: boolean;
  /** 調査時に true をセットするゲーム変数名（`game.x` または `x`。省略時も内部の調査済み記録は保持される）。 */
  flag?: string;
  /** スポットの表示条件式（評価結果が真でない間は非表示）。 */
  if?: string;
  /** ホバー時に表示するツールチップ説明文。 */
  tip?: string;
  /** true の場合、一度調査した後はスポットを非表示にする。 */
  once?: boolean;
}

export interface InvestigationView {
  id: string;
  label: string;
  labelEn?: string;
  /** 背景画像のパス（backgrounds フォルダ基準。extra.cg に登録された画像であれば表示時に CG 解放も行う）。 */
  background: string;
  /** 視点切り替えタブに表示するアイコン画像のパス（images フォルダ基準）。 */
  face?: string;
  /** タブ操作でこの視点へ初めて切り替えた際に呼び出すシーン（次のラベルで調査画面のこの視点へ戻る）。 */
  enter?: string;
  /** この視点へ入った際に true をセットするゲーム変数名（`game.x` または `x`。省略時も内部の訪問済み記録は保持される）。 */
  enterFlag?: string;
  /** 未完了のままこの視点で「調べ終える」を押した際のジャンプ先（全体の incomplete より優先）。 */
  end?: string;
  spots: InvestigationSpot[];
}

export interface Investigation {
  title?: string;
  titleEn?: string;
  /** 初回開始時に大きく表示する導入タイトル（省略時は非表示）。 */
  opening?: string;
  openingEn?: string;
  /** シーン定義ファイル名（各スポットの `#ラベル` 解決先）。 */
  file: string;
  views: InvestigationView[];
  /** 必須スポットをすべて調査し終えた際のジャンプ先（省略時は @investigate の次行へ進む）。 */
  done?: string;
  /** 未完了のまま「調べ終える」を押した際のジャンプ先（視点の end が未指定の場合に使用。指定すると完了前でも終了ボタンを押せる）。 */
  incomplete?: string;
  /** 完了時の遷移方式。auto は全必須スポット調査後に即座に done へ進み、button は「調べ終える」ボタン押下で進む（完了前でも incomplete / end があれば押下可能）。 */
  finish?: "auto" | "button";
  /** スポットの当たり判定を中心基準で縮小する倍率（0.1〜1、既定値は 1）。画像端での誤クリック防止用。 */
  hitScale?: number;
  /** ヘッダー横に必須スポットの調査進捗（「1 / 3」など）を表示するか。 */
  progress?: boolean;
  /** 調査画面中も常駐テキスト（@hud-text）を表示するか（常駐ボタンは非表示）。 */
  hud?: boolean;
}

export interface InvestigationData {
  places: Record<string, Investigation>;
  /** マップ選択画面のデータ定義マップ（@map-choice 用、map-choice.ts で処理）。 */
  maps?: Record<string, unknown>;
}

export const INVESTIGATION_FILE = "investigation.json";

const L = (label: string, labelEn: string, doc?: string, docEn?: string) => ({ label, labelEn, ...(doc ? { doc } : {}), ...(docEn ? { docEn } : {}) });

/** マップ選択画面（@map-choice）のデータスキーマ定義（data/investigation.json の maps セクション）。 */
const MAPS_DATA = d.map(
  d.record(
    {
      title: d.string(L("見出し", "Title"), { translate: true }),
      titleEn: d.string(L("見出し（英語）", "Title (English)")),
      prompt: d.text(L("案内", "Prompt", "見出しの下に出す短い文", "A short line under the title"), { translate: true }),
      promptEn: d.text(L("案内（英語）", "Prompt (English)")),
      file: d.file(L("場面のファイル", "Scene file", "地点の飛び先に書いた #ラベル は、このファイルのラベルを指す", "#label targets are labels in this file")),
      background: d.required(d.asset("backgrounds", L("地図", "Map", "backgrounds から探し、無ければ image から探す（図鑑の地図と同じ）", "Looked up in backgrounds, then in image (the same as the archive map)"), { also: ["images"] })),
      confirm: d.bool(L("決める前に確かめる", "Confirm", "地点を押すと説明を出し、決めるボタンで選ぶ（既定）。切ると押した地点にすぐ決める", "Pressing a spot shows its details and the Go button picks it (default). Off picks the spot at once")),
      panel: d.enum(["right", "left", "bottom"], L("説明の欄の位置", "Panel position")),
      hud: d.bool(L("常駐の文字を見せる", "Show HUD text", "出している間も @hud-text の文字を上に見せる（常駐のボタンは出さない）", "Keeps @hud-text visible on top while the map is shown (HUD buttons stay hidden)")),
      spots: d.list(
        d.record(
          {
            id: d.required(d.string(L("ID", "Id"))),
            label: d.required(d.string(L("名前", "Name"), { translate: true })),
            labelEn: d.string(L("名前（英語）", "Name (English)")),
            rect: d.required(d.rect(L("場所", "Area"), { image: "background" })),
            target: d.scene(L("飛び先", "Target", "省くと @map-choice の次の行へ進む（選んだ地点は result の変数で分ける）", "Without it, play goes on after @map-choice (branch on the result variable)"), { base: "file" }),
            desc: d.text(L("説明", "Description"), { translate: true }),
            descEn: d.text(L("説明（英語）", "Description (English)")),
            image: d.asset("images", L("説明の絵", "Picture")),
            if: d.expr(L("出す条件", "Show if")),
            locked: d.expr(L("押せない条件", "Locked if", "真なら出すが選べない", "Shown but can't be picked while true")),
            lockedDesc: d.text(L("押せない理由", "Locked reason", "押せないときに説明の欄に出す", "Shown in the panel while the spot is locked"), { translate: true }),
            lockedDescEn: d.text(L("押せない理由（英語）", "Locked reason (English)")),
          },
          L("地点", "Spot"),
          { title: "label" },
        ),
        L("地点", "Spots"),
        { sortable: true, key: "id" },
      ),
    },
    L("地図", "Map"),
    { title: "title" },
  ),
  L("地図で選ぶ", "Map choices"),
);

/** data/investigation.json のスキーマ宣言（静的チェック・Studio のフォーム編集・リネーム追従で使用）。 */
export const INVESTIGATION_DATA: DataDeclaration = {
  file: INVESTIGATION_FILE,
  title: "調べる場所",
  titleEn: "Investigation",
  root: d.record({
    places: d.map(
      d.record(
        {
          title: d.string(L("見出し", "Title"), { translate: true }),
          titleEn: d.string(L("見出し（英語）", "Title (English)")),
          opening: d.string(L("扉の題", "Opening title", "初めて入ったときに大きく出す", "Shown large the first time the place opens"), { translate: true }),
          openingEn: d.string(L("扉の題（英語）", "Opening title (English)")),
          file: d.required(d.file(L("場面のファイル", "Scene file", "場所の飛び先に書いた #ラベル は、このファイルのラベルを指す", "#label targets are labels in this file"))),
          finish: d.enum(["auto", "button"], L("終わり方", "Finish", "auto は調べ終えたらすぐ終わり、button は「調べ終える」を押したら終わる", "auto finishes at once, button waits for the finish button")),
          done: d.scene(L("完了の飛び先", "Done target", "省くと @investigate の次の行へ進む", "Without it, play goes on after @investigate"), { base: "file" }),
          incomplete: d.scene(L("調べ足りないまま終える飛び先", "Unfinished target", "書くと、調べ終える前でも「調べ終える」を押せる（視点の終わりの飛び先のほうを優先する）", "With it, the finish button works before everything is examined (a view's end target comes first)"), { base: "file" }),
          hitScale: d.number(L("当たり判定の大きさ", "Hit area scale", "場所の矩形を、中心を変えずに縮める率（0.1〜1）", "Shrinks spot areas around their centers (0.1 to 1)"), { min: 0.1, max: 1 }),
          progress: d.bool(L("調べた数を出す", "Show progress", "見出しの横に、調べた必須の場所の数を出す（1 / 3）", "Shows how many required spots are examined next to the title (1 / 3)")),
          hud: d.bool(L("常駐の文字を見せる", "Show HUD text", "出している間も @hud-text の文字を上に見せる（常駐のボタンは出さない）", "Keeps @hud-text visible on top while the place is shown (HUD buttons stay hidden)")),
          views: d.list(
            d.record(
              {
                id: d.required(d.string(L("ID", "Id"))),
                label: d.required(d.string(L("見出し", "Label"), { translate: true })),
                labelEn: d.string(L("見出し（英語）", "Label (English)")),
                background: d.required(d.asset("backgrounds", L("背景", "Background"), { cg: true })),
                face: d.asset("images", L("札の顔", "Face", "視点を切り替える札に出す顔", "The face on the view's tab")),
                enter: d.scene(L("初めて入るときの場面", "First entry scene", "札で初めて切り替えたときに呼び、次のラベルで戻る", "Called the first time the tab is used; returns at the next label"), { base: "file" }),
                enterFlag: d.flag("set", L("入ったフラグ", "Entered flag")),
                end: d.scene(L("終わりの飛び先", "End target", "調べ足りないまま、この視点で終えたとき", "When finishing in this view before everything is examined"), { base: "file" }),
                spots: d.list(
                  d.record(
                    {
                      id: d.required(d.string(L("ID", "Id"))),
                      label: d.required(d.string(L("見出し", "Label"), { translate: true })),
                      labelEn: d.string(L("見出し（英語）", "Label (English)")),
                      rect: d.required(d.rect(L("場所", "Area"), { image: "background" })),
                      target: d.required(d.scene(L("調べたときの場面", "Scene"), { base: "file" })),
                      again: d.scene(L("二度目からの場面", "Revisit scene", "省くと同じ場面（temp.first_visit で分けられる）", "Without it, the same scene (branch on temp.first_visit)"), { base: "file" }),
                      required: d.bool(L("必須", "Required")),
                      flag: d.flag("set", L("完了のフラグ", "Done flag")),
                      if: d.expr(L("出す条件", "Show if")),
                      tip: d.string(L("説明", "Tip"), { translate: true }),
                      once: d.bool(L("調べたら隠す", "Hide when done")),
                    },
                    L("場所", "Spot"),
                    { title: "label" },
                  ),
                  L("調べる場所", "Spots"),
                  { sortable: true, key: "id" },
                ),
              },
              L("視点", "View"),
              { title: "label" },
            ),
            L("視点", "Views"),
            { sortable: true, key: "id" },
          ),
        },
        L("調べる場所", "Place"),
        { title: "title" },
      ),
      L("調べる場所", "Places"),
    ),
    maps: MAPS_DATA,
  }),
};

/** スポット調査済みフラグを保持する内部ゲーム変数キー（式からは直接参照不可。調査 ID → スポット ID → true）。 */
export const INVESTIGATION_KEY = "@investigation";
/** 調査パートごとの進行状態を保持する内部ゲーム変数キー（調査 ID → { view: 現在の視点, entered: 訪問済み視点マップ, opened: 導入タイトル表示済みか }）。 */
export const INVESTIGATION_STATE_KEY = "@investigation-state";
/** 呼び出された調査シーン内で初回調査かどうかを参照するための一時変数名。 */
export const FIRST_VISIT = "temp.first_visit";

type Scope = Record<string, Value>;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** データから指定 ID の調査定義を取得する（未定義またはスキーマ不一致時は null）。 */
export function readInvestigation(data: unknown, id: string): Investigation | null {
  const place = isRecord(data) && isRecord(data.places) ? data.places[id] : undefined;
  if (!isRecord(place) || typeof place.file !== "string" || !Array.isArray(place.views)) return null;
  return place as unknown as Investigation;
}

/** ジャンプ先指定を `ファイル#ラベル` 形式に正規化する（`#ラベル` のみの場合は place.file を補完）。 */
export function sceneTarget(place: { file?: string }, target: string): string {
  return target.startsWith("#") && place.file ? `${place.file}${target}` : target;
}

/** hitScale を適用して中心基準で縮小した当たり判定矩形を返す。 */
export function hitRect(rect: InvestigationRect, scale: number | undefined): InvestigationRect {
  const s = typeof scale === "number" && scale > 0 && scale < 1 ? Math.max(0.1, scale) : 1;
  if (s === 1) return rect;
  const width = rect.width * s;
  const height = rect.height * s;
  return { x: rect.x + (rect.width - width) / 2, y: rect.y + (rect.height - height) / 2, width, height };
}

const exprCache = new Map<string, ReturnType<typeof parseExpr> | null>();
/**
 * 条件式の評価関数を生成する（構文エラー時は true とし、静的チェック側で診断を報告する）。
 * 未初期化変数の数値比較など実行時評価エラーが発生した場合は、診断を報告したうえで false 扱いとする（@if や選択肢の if= と同様、暗黙に条件成立側へ進めない）。
 */
export function exprEvaluator(ctx: CommandContext): (src: string) => Value {
  return (src) => {
    let e = exprCache.get(src);
    if (e === undefined) {
      try {
        e = parseExpr(src);
      } catch {
        e = null;
      }
      exprCache.set(src, e);
    }
    if (!e) return true;
    try {
      return ctx.runtime.eval(e);
    } catch (err) {
      if (!(err instanceof EvalError)) throw err;
      ctx.runtime.report("error", "runtime", `条件の式を計算できないため、偽として扱いました（${err.message}）`);
      return false;
    }
  };
}

/** スポットの表示条件を判定する（条件未指定または評価関数なしの場合は表示）。 */
function shown(spot: InvestigationSpot, evaluate: ((src: string) => Value) | null): boolean {
  if (!spot.if || !evaluate) return true;
  return truthy(evaluate(spot.if));
}

/** 現在表示されるスポット一覧（視点別）と必須スポットの全完了フラグを計算する。 */
export function investigationState(place: Investigation, examined: Scope, evaluate: ((src: string) => Value) | null): { visible: Map<string, InvestigationSpot[]>; complete: boolean } {
  const visible = new Map<string, InvestigationSpot[]>();
  let complete = true;
  for (const v of place.views) {
    const list = (v.spots ?? []).filter((s) => shown(s, evaluate));
    for (const s of list) if (s.required !== false && examined[s.id] !== true) complete = false;
    visible.set(
      v.id,
      list.filter((s) => !(s.once && examined[s.id] === true)),
    );
  }
  return { visible, complete };
}

/** 未完了終了時のジャンプ先を解決する（現在視点の end を優先し、なければ全体の incomplete、どちらもなければ null）。 */
export function incompleteTarget(place: Investigation, view: string): string | null {
  const end = place.views.find((v) => v.id === view)?.end || place.incomplete;
  return end ? sceneTarget(place, end) : null;
}

/** 調査 UI から返されるユーザー操作イベント。 */
export type InvestigationAnswer =
  | { action: "spot"; view: string; spot: string }
  | { action: "finish" | "enter" | "view"; view: string }
  | { action: "reveal" | "dismiss" };

/** スポット調査時に呼び出すシーンターゲットを解決する（調査済みかつ again 指定がある場合は again を使用）。 */
export function spotTarget(place: Investigation, spot: InvestigationSpot, examined: boolean): string {
  return sceneTarget(place, examined && spot.again ? spot.again : spot.target);
}

/**
 * 選択可能な遷移候補一覧を構築する（ctx.pick およびストーリーマップの矢印生成で使用）。
 * 先頭要素はヘッドレス実行時の既定選択となり、現在視点から順に未調査の必須スポット（全完了時は「調べ終える」）を優先配置する。
 * 未訪問視点の導入シーン（enter）や途中終了（incomplete / end）の経路は末尾に並べる。
 */
export function investigationOutcomes(place: Investigation, view: string, visible: Map<string, InvestigationSpot[]>, examined: Scope, complete: boolean, entered: Scope = {}): PickOutcome<InvestigationAnswer>[] {
  const order = [view, ...place.views.map((v) => v.id).filter((v) => v !== view)];
  const all: { o: PickOutcome<InvestigationAnswer>; first: boolean }[] = [];
  for (const v of order) {
    for (const s of visible.get(v) ?? []) {
      all.push({ o: { label: s.label, target: spotTarget(place, s, examined[s.id] === true), value: { action: "spot", view: v, spot: s.id } }, first: s.required !== false && examined[s.id] !== true });
    }
  }
  const out = [...all.filter((x) => x.first), ...all.filter((x) => !x.first)].map((x) => x.o);
  if (complete) out.unshift({ label: "調べ終える", target: place.done ? sceneTarget(place, place.done) : null, value: { action: "finish", view } });
  for (const v of place.views) {
    if (v.id !== view && v.enter && entered[v.id] !== true) out.push({ label: `${v.label}（初めて入る）`, target: sceneTarget(place, v.enter), value: { action: "enter", view: v.id } });
  }
  if (!complete) {
    const end = incompleteTarget(place, view);
    if (end) out.push({ label: "調べ足りないまま終える", target: end, value: { action: "finish", view } });
  }
  return out;
}

const loadInvestigation = () => import("./investigate-interaction.ts");

const investigate = nativeInteraction({
  name: "investigate",
  summary:
    "調べる場所。背景の上の場所を選ばせ、その場面を呼ぶ（場面は次のラベルで @return なしに戻る）。必須の場所を調べ終えたら done へ進む。視点の顔の札、初めて入る視点の場面、二度目からの場面（temp.first_visit）、調べ足りないまま終える飛び先も書ける。場所は data/investigation.json",
  positional: ["id"],
  params: {
    id: t.required(t.dataKey(INVESTIGATION_FILE, "places", "調べる場所の名前（data/investigation.json の places の名前）")),
    view: t.string("最初の視点（views の id）。省くと views の最初の視点。場面から戻ったときは、最後に見ていた視点"),
    opening: t.bool("初めて入ったときに扉の題（opening）を出す", true),
  },
  example: "@investigate room",
  waits: true,
  category: "flow",
  keywords: ["調べる", "探索", "クリック", "ポイント", "現場", "investigate"],
  run: async (args, ctx) => (await loadInvestigation()).runInvestigate(args, ctx),
  // 自動再生・プレイテスト時は UI 描画を省略し、同一の候補一覧から自動選択する
  autoplay: () => undefined,
  targets: (args, data) => {
    const place = readInvestigation(data(INVESTIGATION_FILE), args.id ?? "");
    if (!place) return { targets: [] };
    const targets = new Set<string>();
    for (const v of place.views) {
      for (const s of v.spots ?? []) {
        targets.add(sceneTarget(place, s.target));
        if (s.again) targets.add(sceneTarget(place, s.again));
      }
      if (v.enter) targets.add(sceneTarget(place, v.enter));
      if (v.end) targets.add(sceneTarget(place, v.end));
    }
    if (place.done) targets.add(sceneTarget(place, place.done));
    if (place.incomplete) targets.add(sceneTarget(place, place.incomplete));
    // done が指定されていれば完了時・途中終了時ともに必ずジャンプするため次行へフォールスルーしない（incomplete や視点の end のみの場合は完了後に次行へ進む）
    return { targets: [...targets], leaves: !!place.done };
  },
}, { id: "std.investigation", load: async () => (await loadInvestigation()).investigationContract });

const investigateReset: CommandDefinition = {
  name: "investigate-reset",
  summary: "調べる場所の調べた印と、入った視点の印を消す（もう一度はじめから調べさせる）。完了のフラグは消さない",
  positional: ["id"],
  params: {
    id: t.required(t.dataKey(INVESTIGATION_FILE, "places", "調べる場所の名前")),
  },
  example: "@investigate-reset room",
  category: "flow",
  keywords: ["調べる", "やり直す"],
  async run(args, ctx) { (await loadInvestigation()).resetInvestigation(args, ctx); },
};

export const COMMANDS: CommandDefinition[] = [investigate, investigateReset];
