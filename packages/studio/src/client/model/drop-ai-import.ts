import type { ExtraConfig } from "@liminalia/lang";
import { TASK_ATTACHMENTS_DIR } from "@liminalia/editor/agent-types";
import type { AssetKind } from "./asset-kind.ts";

const EXISTING_LIMIT_PER_KIND = 40;
const CG_LIMIT = 24;

export interface DropAiImportItem {
  /** ドロップされた元のファイル名。 */
  fileName: string;
  /** ダイアログ上で自動判定または手動選択された素材カテゴリ。 */
  kind: AssetKind;
  /** 素材カテゴリの表示名（例: `"背景"`, `"立ち絵"`, `"BGM"`）。 */
  kindLabel: string;
  /** 画像解像度や音声再生時間などの補足メタデータ文字列。 */
  meta?: string | undefined;
}

export interface DropAiImportInput {
  items: readonly DropAiImportItem[];
  screen?: { width: number; height: number } | null;
  /** 現在 Studio エディタで開いているシナリオファイル・シーン・カーソル行情報。 */
  currentScript?: { file: string; line: number; scene?: string | null } | null;
  /** 関連カテゴリフォルダ内の既存ファイル一覧（`kind -> 相対パス配列`、命名規則や既存スチル判定の参考用）。 */
  existingAssets?: Readonly<Record<string, readonly string[]>>;
  /** `liminalia.json` の `extra` 設定（CG ギャラリー構成や `cgAuto` フォルダの参考用）。 */
  extra?: ExtraConfig | null;
  /** 立ち絵の登録先として選択されたキャラクター名。 */
  characterName?: string | null;
  lang?: "ja" | "en";
}

function summarizeCg(extra: ExtraConfig | null | undefined, lang: "ja" | "en"): string[] {
  if (!extra) return [];
  const lines: string[] = [];
  if (extra.cgAuto?.folder) {
    lines.push(
      lang === "en"
        ? `- Auto CG folder (\`extra.cgAuto.folder\`): \`assets/backgrounds/${extra.cgAuto.folder}/\``
        : `- 自動 CG フォルダ（\`extra.cgAuto.folder\`）: \`assets/backgrounds/${extra.cgAuto.folder}/\``,
    );
  }
  const cgs = extra.cg ?? [];
  for (const cg of cgs.slice(0, CG_LIMIT)) {
    const folder = cg.folder ?? "backgrounds";
    const imgs = cg.images.slice(0, 6).map((p) => `\`${folder}/${p}\``).join(", ");
    const more = cg.images.length > 6 ? ` (+${cg.images.length - 6})` : "";
    const label = cg.title ? `${cg.id} (${cg.title})` : cg.id;
    lines.push(`- ${label}: ${imgs}${more}`);
  }
  if (cgs.length > CG_LIMIT) lines.push(`- … (+${cgs.length - CG_LIMIT})`);
  return lines;
}

function summarizeExisting(existing: Readonly<Record<string, readonly string[]>> | undefined): string[] {
  if (!existing) return [];
  const lines: string[] = [];
  for (const [kind, paths] of Object.entries(existing)) {
    if (paths.length === 0) continue;
    const shown = paths.slice(0, EXISTING_LIMIT_PER_KIND);
    lines.push(`- \`assets/${kind}/\`: ${shown.map((p) => `\`${p}\``).join(", ")}${paths.length > shown.length ? ` (+${paths.length - shown.length})` : ""}`);
  }
  return lines;
}

/**
 * ドロップされた素材ファイル群を AI に自動分類・命名・配置・設定反映させるための依頼プロンプトを組み立てる。
 */
export function buildDropAiImportPrompt(input: DropAiImportInput): string {
  const lang = input.lang ?? "ja";
  const hasBg = input.items.some((i) => i.kind === "backgrounds" || i.kind === "images");
  const hasSprite = input.items.some((i) => i.kind === "characters");
  const hasVisual = hasBg || hasSprite;
  const cgLines = summarizeCg(input.extra, lang);
  const existingLines = summarizeExisting(input.existingAssets);

  if (lang === "en") {
    const lines: string[] = [
      "Please inspect the dropped asset file(s), identify what each asset is, choose clean names following existing project conventions, place them into the appropriate folders, and update any required config or scenario references.",
      "",
      "## Dropped files",
      `- Attachment location: \`${TASK_ATTACHMENTS_DIR}/\``,
      ...input.items.map((item) => `- \`${item.fileName}\` (provisional kind: ${item.kindLabel} / \`${item.kind}\`${item.meta ? `, ${item.meta}` : ""})`),
      ...(input.screen ? [`- Screen resolution: ${input.screen.width}x${input.screen.height}`] : []),
      ...(input.characterName ? [`- Selected character: ${input.characterName}`] : []),
      ...(input.currentScript
        ? [`- Currently open script: \`scenario/${input.currentScript.file}.lim:${input.currentScript.line}\`${input.currentScript.scene ? ` (scene: #${input.currentScript.scene})` : ""}`]
        : []),
    ];
    if (cgLines.length > 0) {
      lines.push("", "## Existing CG gallery / stills (`liminalia.json` `extra`)", ...cgLines);
    }
    if (existingLines.length > 0) {
      lines.push("", "## Existing asset files (for naming conventions & matching)", ...existingLines);
    }
    lines.push(
      "",
      "## Tasks",
      "1. **Identify content & naming**: Inspect each attached file (do not keep raw generator filenames such as `render-001.png`). Determine whether it is a new background (and which location / time-of-day it depicts), a variation of an existing background, a variation of an existing event still / CG, a character sprite, or audio/video, and choose clean names matching existing conventions.",
      ...(hasBg
        ? ["2. **Backgrounds & stills placement/config**: If it is a variation of an existing still/CG, place it in the same folder with matching naming and register it in `liminalia.json` (`extra.cg` / `extra.cgAuto` as appropriate). If it is a background, identify the location/time-of-day from the image, existing backgrounds, and current script, place it into the matching subfolder under `assets/backgrounds/`, and adjust `ui.backgroundTones` if needed."]
        : []),
      ...(hasSprite
        ? [`${hasBg ? 3 : 2}. **Sprites & \`cast.json\`**: Place character sprites into the character's folder under \`assets/characters/\`, align \`frame\` (\`width\`, \`height\`, \`positions\`) against existing variants, and register them in \`cast.json\`.`]
        : []),
      ...(!hasVisual
        ? ["2. **Placement & config**: Place audio/video files into the appropriate folder under `assets/` matching existing naming conventions and update config if needed."]
        : []),
      `${(hasBg ? 1 : 0) + (hasSprite ? 1 : 0) + (!hasVisual ? 1 : 0) + 2}. **Scenario integration**: If the asset clearly belongs to the currently open scene or an existing reference in \`scenario/*.lim\`, integrate it (or propose concrete placement/usage lines if ambiguous).`,
      `${(hasBg ? 1 : 0) + (hasSprite ? 1 : 0) + (!hasVisual ? 1 : 0) + 3}. **Verify & summarize**: Run \`check\` to confirm there are no errors or broken references, and report the identified subject, final path(s), config changes, and any scenario updates.`,
    );
    return lines.join("\n");
  }

  const lines: string[] = [
    "ドロップされた素材ファイルの中身を確認し、何の素材か（どの場所・時間帯の背景か、既存スチルの差分か、立ち絵か等）を自動判定したうえで、命名、適切なフォルダへの配置、必要な設定、シナリオへの組み込み案（または組み込み）までまとめて対応してください。",
    "",
    "## ドロップされたファイル",
    `- 添付ファイルの配置先: \`${TASK_ATTACHMENTS_DIR}/\``,
    ...input.items.map((item) => `- \`${item.fileName}\`（仮判定: ${item.kindLabel} / \`${item.kind}\`${item.meta ? `、${item.meta}` : ""}）`),
    ...(input.screen ? [`- 画面サイズ: ${input.screen.width}×${input.screen.height}`] : []),
    ...(input.characterName ? [`- 選択されたキャラクター: ${input.characterName}`] : []),
    ...(input.currentScript
      ? [`- いま開いているシナリオ: \`scenario/${input.currentScript.file}.lim:${input.currentScript.line}\`${input.currentScript.scene ? `（シーン: #${input.currentScript.scene}）` : ""}`]
      : []),
  ];
  if (cgLines.length > 0) {
    lines.push("", "## 既存のスチル・CG ギャラリー設定（`liminalia.json` の `extra`）", ...cgLines);
  }
  if (existingLines.length > 0) {
    lines.push("", "## 既存素材ファイル（命名規則・既存背景/スチル判定の参考）", ...existingLines);
  }

  const tasks: string[] = [
    "1. **内容の自動判定と命名**: 添付ファイルの中身（画像なら被写体・場所・時間帯・表情など）を確認し、`render-001.png` のような生成時の仮ファイル名は使わず、作品の既存命名規則に沿った自然なファイル名を決めてください。仮判定の種類と中身が食い違う場合（例: 背景ではなくスチル差分や立ち絵）は適切な種類へ修正してください。",
  ];
  if (hasBg) {
    tasks.push(
      `${tasks.length + 1}. **背景・スチルの配置と設定**: 既存スチル（CG）の差分であれば親スチルと同じフォルダ・命名規則に揃えて配置し、\`liminalia.json\` の \`extra.cg\`（\`images\` の配列やグループ等）や \`extra.cgAuto\` の構成にも合わせて設定してください。背景であれば、画像と既存背景・シナリオからどの場所・時間帯の背景かを判定して \`assets/backgrounds/\` の適切なフォルダへ配置し、必要なら \`liminalia.json\` の \`ui.backgroundTones\` も整えてください。`,
    );
  }
  if (hasSprite) {
    tasks.push(
      `${tasks.length + 1}. **立ち絵の配置と \`cast.json\`**: 対象キャラクター・立ち絵セットのフォルダ（\`assets/characters/\`）へ配置し、既存差分と \`frame\`（\`width\` / \`height\` / \`positions\`）を見比べて位置・サイズを揃えたうえで \`cast.json\` に登録してください。`,
    );
  }
  if (!hasVisual) {
    tasks.push(
      `${tasks.length + 1}. **配置と設定**: 既存のフォルダ構成と命名規則に合わせて \`assets/\` 配下へ配置し、必要な設定を更新してください。`,
    );
  }
  tasks.push(
    `${tasks.length + 1}. **シナリオへの組み込み・配置案**: いま開いているシナリオや関連シーンに明確な組み込み先があれば組み込み、判断が分かれる場合は配置と設定まで完了したうえで具体的な組み込み案を提示してください。`,
  );
  tasks.push(
    `${tasks.length + 1}. **確認と報告**: チェックを実行してエラーや参照切れが無いことを確認し、判定した内容（場所・既存スチルとの関係等）、最終的な配置パス、更新した設定ファイルを簡潔に報告してください。`,
  );

  lines.push("", "## お願いしたい作業", ...tasks);
  return lines.join("\n");
}
