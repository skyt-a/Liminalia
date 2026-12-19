/**
 * 公式プラグイン詳細ページ（/plugins/<id>/）のデータ型と読み込み処理。
 * liminalia-plugin リポジトリの guide/guide.json を scripts/sync-plugin-guides.ts で同期した
 * plugin-guides/<id>.json と public/plugins/<id>/ を参照する（スキーマは Studio 本体の plugin-guide.ts と共通）。
 */

export interface GuideText {
  ja: string;
  en: string;
}

export interface SiteGuideStep {
  id: string;
  kind: "view" | "command" | "file" | "cli" | "link" | "task";
  title: GuideText;
  body?: GuideText;
  code?: string;
  path?: string;
  url?: string;
  /** CLI 手順ステップの入力項目定義（code 内の {名前} プレースホルダに対応し、Web ページ上では <ラベル名> として表示する）。 */
  inputs?: { name: string; label: GuideText }[];
}

/** CLI 手順のコマンド文字列に含まれる {名前} プレースホルダを <ラベル名> に置換する。 */
export function stepCode(step: SiteGuideStep, en: boolean): string | undefined {
  const labels = new Map((step.inputs ?? []).map((i) => [i.name, en ? i.label.en : i.label.ja]));
  return step.code?.replace(/\{([a-z][a-z0-9-]*)\}/g, (all, name: string) => (labels.has(name) ? `<${labels.get(name)}>` : all));
}

export interface SitePluginGuide {
  id: string;
  version: string;
  /** Studio のプラグイン一覧用サムネイル画像のパス（/plugins/<id>/thumbnail.webp）。 */
  thumbnail?: string;
  guide: {
    title?: GuideText;
    caption?: GuideText;
    images: { src: string; caption: GuideText }[];
    features: { title: GuideText; body: GuideText; image?: string }[];
    steps: SiteGuideStep[];
    links?: { title: GuideText; url: string }[];
    notes?: { title: GuideText; body: GuideText }[];
    commands: { name: string; summary: GuideText; example?: string; exampleEn?: string }[];
    data?: string[];
  };
}

const files = import.meta.glob<SitePluginGuide>("./plugin-guides/*.json", { eager: true, import: "default" });

/** プラグイン ID から詳細ページ用ガイドデータへのマップ。 */
export const PLUGIN_GUIDES: ReadonlyMap<string, SitePluginGuide> = new Map(Object.values(files).map((g) => [g.id, g]));
