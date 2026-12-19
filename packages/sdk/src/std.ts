import { t, type ParamDefinition } from "./command.ts";
import { forwardFunction } from "./host.ts";
import type * as Std from "@liminalia/std/commands";

/** 標準コマンド（@liminalia/std）の共通ヘルパーのうち、カスタムコマンドプラグインからも利用できるユーティリティ。 */

/** 演出終了時に暗転マスクを残すかを指定する共通パラメータ定義。mask 指定時は黒画面のまま次の行へ進み、後続の @mask-off で解除する。 */
export const leaveParam = (def: "none" | "mask"): ParamDefinition =>
  t.enum(["none", "mask"], "終わったあと（mask は黒で覆ったまま次へ進み、次の @mask-off で開く。none は元の画面に戻す）", def);

/** leave=mask 対応コマンドの実行ヘルパー。演出完了を待機し、待機完了時に暗転マスク状態をステージへ記録する（標準コマンドと同一挙動）。 */
export const presentLeaving = forwardFunction<typeof Std.presentLeaving>("std", "presentLeaving");
