export type OfficialPluginCategory = "effects" | "gameplay" | "studio" | "import" | "publishing" | "ai" | "motion";
export type OfficialPluginScope = "project" | "tool";

export interface OfficialPluginEntry {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  category: OfficialPluginCategory;
  scope: OfficialPluginScope;
  tags: readonly string[];
  commands?: readonly string[];
  note?: string;
  noteEn?: string;
}

export const PLUGIN_CATEGORY_ORDER: readonly OfficialPluginCategory[] = [
  "motion",
  "studio",
];

export const PLUGIN_CATEGORY_LABELS: Record<OfficialPluginCategory, { ja: string; en: string }> = {
  effects: { ja: "演出", en: "Effects" },
  gameplay: { ja: "ゲーム進行", en: "Gameplay" },
  studio: { ja: "制作画面", en: "Studio" },
  import: { ja: "インポート", en: "Import" },
  publishing: { ja: "配信と書き出し", en: "Publishing" },
  ai: { ja: "AI", en: "AI" },
  motion: { ja: "立ち絵の動き", en: "Sprite motion" },
};

export const PLUGIN_SCOPE_LABELS: Record<OfficialPluginScope, { ja: string; en: string }> = {
  project: { ja: "作品向け", en: "Game plugin" },
  tool: { ja: "制作ツール", en: "Tool plugin" },
};

export const OFFICIAL_PLUGINS: readonly OfficialPluginEntry[] = [
  {
    id: "live2d",
    name: "Live2D",
    nameEn: "Live2D",
    description: "Live2D Cubism のモデルを立ち絵として表示します。差分名で表情とモーションを切り替え、口パクとまばたきにも対応します。",
    descriptionEn: "Shows Live2D Cubism models as character sprites. Variant names switch expressions and motions, with lip sync and blinking.",
    category: "motion",
    scope: "project",
    tags: ["Live2D", "Cubism", "立ち絵", "モーション", "口パク", "まばたき", "sprite", "animation"],
    note: "Cubism Core は同梱していません。使用許諾に同意して入手し、assets/others/live2d/ に置いてください",
    noteEn: "Cubism Core is not bundled. Accept Live2D's license, download it, and place it in assets/others/live2d/",
  },
  {
    id: "spine",
    name: "Spine",
    nameEn: "Spine",
    description: "Spine の骨格アニメーションを立ち絵として表示します。差分名でアニメーションとスキンを切り替え、口パクとまばたきにも対応します。",
    descriptionEn: "Shows Spine skeleton animations as character sprites. Variant names switch animations and skins, with lip sync and blinking.",
    category: "motion",
    scope: "project",
    tags: ["Spine", "骨格", "立ち絵", "モーション", "口パク", "まばたき", "sprite", "skeleton"],
    note: "Spine ランタイムは同梱していません。ライセンス保有者が入手し、assets/others/spine/ に置いてください",
    noteEn: "The Spine runtime is not bundled. Obtain it under your Spine license and place it in assets/others/spine/",
  },
  {
    id: "remote-connect",
    name: "外出先から接続",
    nameEn: "Remote connection",
    description: "Cloudflare Access を通じて外出先の端末から Studio に接続します。",
    descriptionEn: "Connects to Studio remotely through Cloudflare Access.",
    category: "studio",
    scope: "tool",
    tags: ["外出先", "スマホ", "リモート", "LAN", "Cloudflare", "Tunnel", "remote", "mobile"],
    note: "Cloudflare Tunnel と cloudflared の設定が必要です",
    noteEn: "Requires a configured Cloudflare Tunnel and cloudflared",
  },
];
