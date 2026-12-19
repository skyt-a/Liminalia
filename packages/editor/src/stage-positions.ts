import { castPositionCheck, shownPositions, type AutoLayoutContext, type Cast } from "@liminalia/lang";
import type { Sprite } from "@liminalia/runtime";

/**
 * ステージ上の各立ち絵の現在の立ち位置名を解決する（Studio の持続演出トラックおよびシーン情報表示用）。
 * Web プレイヤーの描画ロジック（packages/web の layoutSprites）と同じ規則で解決する:
 * - cast から差分定義を引けない立ち絵も表示人数のカウントに含める（画面には描画されないが人数には含まれる）
 * - autoLayout.byCount の割り当て先立ち位置がその差分の frame に定義されていなければ読み替えない（差分未定義の立ち絵は指定された立ち位置のまま維持）
 * - cast 未指定時はすべての枠で読み替え先の立ち位置が利用可能とみなす
 */
export function stagePositions(sprites: Readonly<Record<string, Sprite>>, layout?: AutoLayoutContext, cast?: Readonly<Cast>): Map<string, string> {
  return shownPositions(Object.entries(sprites), layout, castPositionCheck(sprites, cast));
}
