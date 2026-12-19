import { isAbsolute, join, relative, sep } from "node:path";
import { assetTextUses, readAssetTextFiles } from "@liminalia/project";
import type { AssetUse } from "../protocol.ts";
import { autoVoiceUses, type ParsedScriptsInput } from "./voices.ts";
import type { StudioWorkspace } from "./workspace.ts";

/**
 * 通常のコマンド引数・インラインコマンド・キャスト・設定参照（assets.ts の directReferences）以外で素材が使用されている箇所を補完検出する。
 * 未使用素材を一括でゴミ箱へ移動する機能があるため、静的に特定できる参照は漏れなく拾う。
 * - `@voice-auto` による連番ボイス参照
 * - ビルド用アプリアイコン（`build.icon`）が素材ディレクトリ内に配置されている場合
 * これらでも見つからない素材は `textAssetUses` でテキスト検索にかける。
 */
export function moreAssetUses(ws: StudioWorkspace, parsed?: ParsedScriptsInput): { folder: string; path: string; use: AssetUse }[] {
  const out = autoVoiceUses(ws, parsed);
  const icon = ws.readConfig().build?.icon;
  if (icon) {
    const rel = relative(ws.project.paths.assets, isAbsolute(icon) ? icon : join(ws.project.root, icon));
    const [folder, ...rest] = rel.split(sep);
    if (folder && folder !== ".." && rest.length > 0) out.push({ folder, path: rest.join("/"), use: { in: "config", where: "build.icon" } });
  }
  return out;
}

// ---- 文字列一致による参照候補検出 ----

type TextSource = { where: string; text: string };
type AssetPath = { folder: string; path: string };
type LocatedUse = AssetPath & { use: AssetUse };

const textUsage = new WeakMap<StudioWorkspace, {
  sources: TextSource[];
  assets: readonly AssetPath[];
  uses: LocatedUse[];
}>();

/**
 * 構文解析では参照が見つからなかった素材について、ファイル名文字列として出現する箇所を検索する。
 * 検索対象とルールは `lim unused` と同一（`@liminalia/project` の assetTextFiles / assetTextUses: 全シナリオ・データ・設定・cast.json・テーマ・カスタム CSS/テンプレート・パック・翻訳・プラグイン・立ち絵モデル）。
 * マクロ引数・変数代入文字列・条件式リテラル・テーマ・ビルド設定・連番テンプレート・文字列結合の一部などはここで「使用の可能性あり」として検出される。
 */
export function textAssetUses(ws: StudioWorkspace, assets: readonly AssetPath[], parsed?: ParsedScriptsInput): LocatedUse[] {
  if (assets.length === 0) return [];
  const scenarios = parsed ? parsed.map(([file, s]) => ({ where: file, text: s.text })) : ws.files().map((file) => ({ where: file, text: ws.script(file).text }));
  // シナリオテキストはディスクから再読み込みせず StudioWorkspace 上のメモリキャッシュを使用する
  const others = readAssetTextFiles({ ...ws.project, config: ws.readConfig() }).filter((t) => t.source !== "scenario");
  const sources = [...scenarios, ...others];
  const previous = textUsage.get(ws);
  if (previous?.sources.length === sources.length && previous.assets.length === assets.length &&
    sources.every((source, i) => source.where === previous.sources[i]!.where && source.text === previous.sources[i]!.text) &&
    assets.every((asset, i) => asset.folder === previous.assets[i]!.folder && asset.path === previous.assets[i]!.path)) return previous.uses;

  const names = new Set(scenarios.map((t) => t.where));
  const uses = assetTextUses(sources, assets);
  const located = assets.flatMap((a) => (uses.get(`${a.folder}/${a.path}`) ?? []).map((u) => ({ folder: a.folder, path: a.path, use: { in: "text" as const, where: u.where, line: u.line, scenario: names.has(u.where) } })));
  textUsage.set(ws, { sources, assets, uses: located });
  return located;
}
