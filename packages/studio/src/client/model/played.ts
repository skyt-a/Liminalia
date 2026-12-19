import type { Value } from "@liminalia/runtime";
import type { Origin, RouteStep, StagePlayed } from "../../protocol.ts";
import type { LineView } from "../editor/context.ts";

/**
 * プレビュー追従時に、プレビュー内でのプレイ進行後の状態を「現在の状態」パネルやルート表示に反映するためのモデル。
 * プレイヤーからは直近の stage-show 以降の差分（変数代入行や選択した選択肢）のみが返るため、
 * 開始ページの静的解析状態（StageBase）に差分を合成してプレイ後の状態を構築する。
 */

/** プレビューに表示させた起点ページ（直近の stage-show）の解析状態と到達ルート。 */
export interface StageBase {
  view: LineView;
  /** エントリポイント（routed=false ならファイル先頭）から起点ページまでに選択した選択肢の履歴。 */
  route: RouteStep[];
  routed: boolean;
}

/** プレビュー内で進行して到達したページ（または選択肢）時点の合成状態。 */
export interface PlayedView {
  /** 状態インスペクタ（facts ペイン）に渡す LineView（kind は "page"）。 */
  view: LineView;
  /** プレビュー内で値が変化したが代入元の行が特定できない変数パス集合（カスタムシステム画面が onAssign を転送しない場合など）。 */
  unknown: ReadonlySet<string>;
  /** エントリポイント（routed=false ならファイル先頭）から現在位置までに選択した全選択肢履歴。 */
  route: RouteStep[];
  /** route 末尾のうちプレビュー内でのプレイ中に選択された件数。 */
  playedChoices: number;
  routed: boolean;
}

/**
 * 起点状態（StageBase）とプレイ進行データ（StagePlayed）を合成する。
 * 変数の代入元行は、プレビュー内で記録された代入行（ネストパスの場合は配下の最終代入行）を優先し、
 * 未記録で値が起点と同じなら起点の代入元を引き継ぎ、値が変化しているのに代入行が不明なら unknown に分類する。
 */
export function playedView(base: StageBase, played: StagePlayed): PlayedView {
  const reported = Object.entries(played.assigned);
  const assigned: Record<string, Origin> = { ...base.view.assigned, ...played.assigned };
  const unknown = new Set<string>();
  const settle = (scope: "game" | "temp", vars: Record<string, Value>, before: Record<string, Value>) => {
    for (const [name, value] of Object.entries(vars)) {
      const path = `${scope}.${name}`;
      const last = reported.findLast(([p]) => p === path || p.startsWith(`${path}.`));
      if (last) assigned[path] = last[1];
      else if (sameValue(before[name], value)) {
        const from = base.view.assigned[path];
        if (from) assigned[path] = from;
      } else {
        delete assigned[path];
        unknown.add(path);
      }
    }
  };
  settle("game", played.save.game, base.view.game);
  settle("temp", played.temp, base.view.temp);
  return {
    view: { kind: "page", save: played.save, stage: played.save.stage, game: played.save.game, temp: played.temp, assigned, choices: played.choices },
    unknown,
    route: [...base.route, ...played.choices],
    playedChoices: played.choices.length,
    routed: base.routed,
  };
}

function sameValue(a: Value | undefined, b: Value): boolean {
  if (a === b) return true;
  if (a === undefined || typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
