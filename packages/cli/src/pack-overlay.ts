import { join } from "node:path";
import { parse, type Script } from "@liminalia/lang";
import { listPackScenarioFiles, loadScenarioSource, packScenarioPlace, projectDataReader } from "@liminalia/project";
import { runtimeOptionsOf, type Context } from "./context.ts";

/**
 * 本体のシナリオに追加パック（`packs/<フォルダ>/scenario`）をオーバーレイして解析・実行するユーティリティ（`lim coverage` / `lim reach` 用）。
 * プレイヤー実行時と同様に、同名のシナリオやデータ（`packs/<フォルダ>/data`）は `pack.json` の `order` → `id` 順で後方のパックが優先される。
 * ランタイム上はシナリオ名で解決されるため、レポート出力時はパック由来のシナリオを `packs/<フォルダ>/scenario/<名前>` のパスに変換する。
 */

/** オーバーレイ対象の追加パック 1 件分の情報（適用順）。 */
export interface OverlayPack {
  /** パックの相対ディレクトリ名（`packs/<フォルダ>`）。 */
  dir: string;
  /** パック内の `scenario` ディレクトリの絶対パス。 */
  scenario: string;
  /** パックに含まれるシナリオ名一覧（名前昇順）。 */
  names: string[];
  /** パック内の `cast.json` で定義された話者一覧。 */
  speakers: string[];
}

/** プロジェクト内のシナリオを含む追加パック一覧をランタイムでの適用順に取得する。 */
export function overlayPacks(ctx: Context): OverlayPack[] {
  const out = new Map<string, OverlayPack>();
  for (const f of listPackScenarioFiles(ctx.project.root)) {
    const pack = out.get(f.pack) ?? out.set(f.pack, { dir: f.pack, scenario: join(ctx.project.root, f.pack, "scenario"), names: [], speakers: f.speakers }).get(f.pack)!;
    pack.names.push(f.name);
  }
  return [...out.values()];
}

/** 本体プロジェクトにパック群を重ね合わせたオーバーレイ環境。 */
export interface Overlay {
  packs: readonly OverlayPack[];
  /** 指定名のシナリオを上書き・提供する最優先（最後方）のパックを返す（本体側のシナリオなら null）。 */
  owner(name: string): OverlayPack | null;
  /** 表示用のシナリオ識別パスを返す（パック由来なら `packs/<フォルダ>/scenario/<名前>`、本体由来ならシナリオ名のまま）。 */
  place(name: string): string;
  /** オーバーレイ解決後のシナリオ本文を読み込む（不正な UTF-8 は例外を投げる。`loadScenarioSource` と同仕様）。 */
  loadSource(name: string): Promise<string>;
  /** 有効な話者名一覧（本体の話者に各パックの `cast.json` の話者を追加したもの）。 */
  speakers: string[];
  /** パックの話者とデータをオーバーレイしたランタイム実行オプション。 */
  runtime: ReturnType<typeof runtimeOptionsOf>;
  /** パックの `data` をオーバーレイしたデータ参照関数（ジャンプ先解決やフローグラフ構築で使用）。 */
  data: (name: string) => unknown;
  /** 本体と全パックを統合したシナリオ名一覧（名前昇順）。 */
  names(mainNames: readonly string[]): string[];
  /** オーバーレイ後の全シナリオをパースして `名前 → { script, text }` のマップを返す。 */
  read(mainNames: readonly string[]): Map<string, { script: Script; text: string }>;
}

/**
 * 特定のパックを検証対象とするオーバーレイを構築する。本体に全パックを重ねたうえで、対象パックを末尾（最優先）に配置する。
 * パック内のシナリオから他パックのシナリオへジャンプする場合があるため、対象パック単体ではなく全パックを含めて解決する必要がある。
 */
export function overlayForPack(ctx: Context, packs: readonly OverlayPack[], pack: OverlayPack): Overlay {
  return overlayOf(ctx, [...packs.filter((p) => p !== pack), pack]);
}

export function overlayOf(ctx: Context, packs: readonly OverlayPack[]): Overlay {
  const owner = (name: string) => [...packs].reverse().find((p) => p.names.includes(name)) ?? null;
  const speakers = [...new Set([...ctx.cast.speakers, ...packs.flatMap((p) => p.speakers)])];
  const loadSource = async (name: string) => {
    const p = owner(name);
    return loadScenarioSource(p ? p.scenario : ctx.project.paths.scenario, name);
  };
  const names = (mainNames: readonly string[]) => [...new Set([...mainNames, ...packs.flatMap((p) => p.names)])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const data = projectDataReader(ctx.project, packs.map((p) => p.dir));
  return {
    packs,
    owner,
    place: (name) => {
      const p = owner(name);
      return p ? packScenarioPlace(p.dir, name) : name;
    },
    loadSource,
    speakers,
    runtime: { ...runtimeOptionsOf(ctx), speakers, loadData: data },
    data,
    names,
    read: (mainNames) => {
      const out = new Map<string, { script: Script; text: string }>();
      for (const name of names(mainNames)) {
        const p = owner(name);
        const text = loadScenarioSource(p ? p.scenario : ctx.project.paths.scenario, name);
        out.set(name, { script: parse(text, name, { speakers }), text });
      }
      return out;
    },
  };
}
