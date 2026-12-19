import { truthy, type Value } from "@liminalia/runtime";
import { nativeInteraction, t, type CommandDefinition } from "@liminalia/plugin-host";
import { INVESTIGATION_FILE, sceneTarget, type InvestigationRect } from "./investigate.ts";

/**
 * マップ選択コマンド（@map-choice）。背景マップ上のスポットをクリックすると詳細パネルに名称・画像・説明を表示し、「ここに決める」で確定する
 * （confirm: false の場合はスポットクリックで即確定）。選択されたスポット ID を result 変数に格納し、スポットの target へジャンプする（未指定時は次行へ進む）。
 * データ定義は data/investigation.json の maps セクション（Studio 上でマップ画像に矩形をドラッグして編集可能）。
 */

export interface MapSpot {
  id: string;
  label: string;
  labelEn?: string;
  /** ステージ座標系（px）でのクリック判定矩形。 */
  rect: InvestigationRect;
  /** 選択時のジャンプ先シーン（`#ラベル` のみの場合はマップ定義の file 内のラベル。省略時は @map-choice の次行へ進む）。 */
  target?: string;
  desc?: string;
  descEn?: string;
  /** 詳細パネルに表示する画像のパス（images フォルダ基準）。 */
  image?: string;
  /** スポットの表示条件式。 */
  if?: string;
  /** スポットのロック条件式（評価結果が真の場合は表示しつつ選択不可にする）。 */
  locked?: string;
  /** ロック中に詳細パネルへ表示する理由テキスト。 */
  lockedDesc?: string;
  lockedDescEn?: string;
}

export interface ChoiceMap {
  title?: string;
  titleEn?: string;
  prompt?: string;
  promptEn?: string;
  /** 各スポットの `#ラベル` 解決先となるシナリオファイル名。 */
  file?: string;
  /** マップ背景画像のパス（backgrounds フォルダ基準、未検出時は images フォルダを参照。図鑑のマップ表示と同仕様）。 */
  background: string;
  /** スポット選択時に確認ステップを挟むか（既定値は true）。 */
  confirm?: boolean;
  /** 詳細パネルの配置位置（既定値は "right"）。 */
  panel?: "right" | "left" | "bottom";
  /** マップ選択画面中も常駐テキスト（@hud-text）を表示するか（常駐ボタンは非表示）。 */
  hud?: boolean;
  spots: MapSpot[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** データから指定 ID のマップ選択定義を取得する（未定義またはスキーマ不一致時は null）。 */
export function readMap(data: unknown, id: string): ChoiceMap | null {
  const map = isRecord(data) && isRecord(data.maps) ? data.maps[id] : undefined;
  if (!isRecord(map) || typeof map.background !== "string" || !Array.isArray(map.spots)) return null;
  return map as unknown as ChoiceMap;
}

/** 現在表示されるスポット一覧とロック状態のスポット ID 一覧を評価して返す。 */
export function mapState(map: ChoiceMap, evaluate: ((src: string) => Value) | null): { visible: MapSpot[]; locked: string[] } {
  const cond = (src: string | undefined, fallback: boolean) => (!src || !evaluate ? fallback : truthy(evaluate(src)));
  const visible = map.spots.filter((s) => isRecord(s) && typeof s.id === "string" && cond(s.if, true));
  return { visible, locked: visible.filter((s) => cond(s.locked, false)).map((s) => s.id) };
}

/** スポット選択時のジャンプ先を解決する（target 未指定時は null）。 */
export const mapTarget = (map: ChoiceMap, spot: MapSpot): string | null => (spot.target ? sceneTarget(map, spot.target) : null);

export const mapSelection = (id: string): string => JSON.stringify(["select", id]);

const loadMap = () => import("./map-interaction.ts");

const mapChoice = nativeInteraction({
  name: "map-choice",
  summary:
    "地図で行き先を選ばせる。地点を押すと説明の欄に名前、絵、説明を出し、「ここに決める」で選ぶ。選んだ地点の id を result の変数に入れ、地点の飛び先へ飛ぶ（無ければ次の行へ）。地図は data/investigation.json の maps",
  positional: ["id"],
  params: {
    id: t.required(t.dataKey(INVESTIGATION_FILE, "maps", "地図の名前（data/investigation.json の maps の名前）")),
    result: t.variable("選んだ地点の id を入れる変数（temp.where など）"),
  },
  example: "@map-choice town result=temp.where",
  waits: true,
  category: "flow",
  keywords: ["地図", "行き先", "移動", "選ぶ", "マップ", "map"],
  run: async (args, ctx) => (await loadMap()).runMapChoice(args, ctx),
  autoplay: () => undefined,
  targets: (args, data) => {
    const map = readMap(data(INVESTIGATION_FILE), args.id ?? "");
    if (!map) return { targets: [] };
    const targets = map.spots.flatMap((s) => (isRecord(s) && typeof s.target === "string" ? [sceneTarget(map, s.target)] : []));
    // 全スポットに target が設定されていれば必ずいずれかへジャンプするため、次行へフォールスルーしない
    return { targets: [...new Set(targets)], leaves: map.spots.length > 0 && map.spots.every((s) => isRecord(s) && !!s.target) };
  },
}, { id: "std.map-choice", load: async () => (await loadMap()).mapContract });

export const COMMANDS: CommandDefinition[] = [mapChoice];
