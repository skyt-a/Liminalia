import { baseVariant, type CastAppearance, type CastVariant } from "@liminalia/lang";
import { TASK_ATTACHMENTS_DIR } from "@liminalia/editor/agent-types";

export interface CharacterAiImportInput {
  characterId: string;
  displayName: string | null;
  appearanceKey: string;
  appearanceLabel?: string | undefined;
  /** `assets/characters/` 配下の配置先サブフォルダ（例: `"chara/星野ニナ"`、空文字なら `assets/characters/` 直下）。 */
  folder: string;
  screen?: { width: number; height: number } | null;
  appearance: CastAppearance;
  fileNames: readonly string[];
  lang?: "ja" | "en";
}

const EXISTING_VARIANT_LIMIT = 16;

/**
 * 新規立ち絵の位置・サイズ合わせの基準とする既存差分を1つ選出する。
 * 1. 標準差分（`baseVariant`）に `frame` 設定があればそれを使用
 * 2. 他に `frame` を持つ差分があれば最初のものを使用
 * 3. いずれもなければ標準差分（なければ先頭差分）を使用
 */
export function pickReferenceVariant(appearance: CastAppearance): { key: string; variant: CastVariant } | null {
  const entries = Object.entries(appearance.variants);
  if (entries.length === 0) return null;
  const baseKey = baseVariant(appearance);
  const base = baseKey ? appearance.variants[baseKey] : undefined;
  if (baseKey && base?.frame) return { key: baseKey, variant: base };
  const withFrame = entries.find(([, v]) => !!v.frame);
  if (withFrame) return { key: withFrame[0], variant: withFrame[1] };
  if (baseKey && base) return { key: baseKey, variant: base };
  const first = entries[0]!;
  return { key: first[0], variant: first[1] };
}

function formatTargetDir(folder: string, refImage?: string): string {
  if (refImage) {
    const slash = refImage.lastIndexOf("/");
    if (slash > 0) {
      const refDir = refImage.slice(0, slash).replace(/^\/+|\/+$/g, "");
      if (refDir) return `assets/characters/${refDir}/`;
    }
  }
  const clean = folder.replace(/^\/+|\/+$/g, "");
  return clean ? `assets/characters/${clean}/` : "assets/characters/";
}

function summarizeExistingVariants(appearance: CastAppearance, refKey: string | null): string[] {
  const entries = Object.entries(appearance.variants);
  if (entries.length === 0) return [];
  const picked: [string, CastVariant][] = [];
  if (refKey && appearance.variants[refKey]) {
    picked.push([refKey, appearance.variants[refKey]!]);
  }
  for (const entry of entries) {
    if (picked.length >= EXISTING_VARIANT_LIMIT) break;
    if (entry[0] === refKey) continue;
    picked.push(entry);
  }
  const lines = picked.map(([k, v]) => `- ${k}: ${v.image}`);
  if (entries.length > picked.length) {
    lines.push(`- … (+${entries.length - picked.length})`);
  }
  return lines;
}

/**
 * キャラクター画面から立ち絵画像群を AI に渡して自動命名・配置・位置合わせ・`cast.json` 登録を行う依頼プロンプトを組み立てる。
 */
export function buildCharacterAiImportPrompt(input: CharacterAiImportInput): string {
  const lang = input.lang ?? "ja";
  const ref = pickReferenceVariant(input.appearance);
  const targetDir = formatTargetDir(input.folder, ref?.variant.image);
  const existing = summarizeExistingVariants(input.appearance, ref?.key ?? null);
  const appText = input.appearanceLabel && input.appearanceLabel !== input.appearanceKey
    ? `${input.appearanceKey}（${input.appearanceLabel}）`
    : input.appearanceKey;
  const charText = input.displayName && input.displayName !== input.characterId
    ? `${input.characterId}（表示名: ${input.displayName}）`
    : input.characterId;

  if (lang === "en") {
    const appTextEn = input.appearanceLabel && input.appearanceLabel !== input.appearanceKey
      ? `${input.appearanceKey} (${input.appearanceLabel})`
      : input.appearanceKey;
    const charTextEn = input.displayName && input.displayName !== input.characterId
      ? `${input.characterId} (display name: ${input.displayName})`
      : input.characterId;
    const lines: string[] = [
      "Please register the attached standing-sprite image(s) as new expression variant(s) for this character, handling file naming, placement, sprite alignment, and cast.json configuration.",
      "",
      "## Target",
      `- Character ID: ${charTextEn}`,
      `- Appearance: ${appTextEn}`,
      `- Destination folder: \`${targetDir}\``,
      ...(input.screen ? [`- Screen resolution: ${input.screen.width}x${input.screen.height}`] : []),
      `- Attached image(s) (placed under \`${TASK_ATTACHMENTS_DIR}/\`): ${input.fileNames.map((n) => `\`${n}\``).join(", ")}`,
    ];
    if (existing.length > 0) {
      lines.push("", "## Existing variants (for naming conventions)", ...existing);
    }
    if (ref) {
      lines.push("", `## Reference variant for alignment: \`${ref.key}\` (\`${ref.variant.image}\`)`);
      if (ref.variant.frame) {
        lines.push("```json", JSON.stringify(ref.variant.frame, null, 2), "```");
      }
    }
    lines.push(
      "",
      "## Tasks",
      `1. **Naming & placement**: Inspect the attached image(s), choose clean variant key(s) and file name(s) that match the existing naming conventions (do not keep raw generator filenames), and copy/place them into \`${targetDir}\`.`,
      "2. **Position & scale alignment**: Compare each new image against the reference variant image and its `frame` (`width`, `height`, `positions`) so head size, vertical alignment, and horizontal positions match existing sprites cleanly.",
      "3. **Update `cast.json`**: Add the new variant(s) under the target character and appearance with `image` (relative to `assets/characters/`) and the aligned `frame`.",
      "4. **Verify & summarize**: Verify `cast.json` is valid JSON/schema, and briefly report the chosen variant key(s), file path(s), and `frame` adjustments.",
    );
    return lines.join("\n");
  }

  const lines: string[] = [
    "添付した立ち絵画像を、このキャラクターの新しい表情差分として登録してください。命名・配置・立ち絵の位置合わせ・cast.json の設定までまとめてお願いします。",
    "",
    "## 対象",
    `- キャラクター: ${charText}`,
    `- 立ち絵セット: ${appText}`,
    `- 画像の配置先フォルダ: \`${targetDir}\``,
    ...(input.screen ? [`- 画面サイズ: ${input.screen.width}×${input.screen.height}`] : []),
    `- 添付画像（\`${TASK_ATTACHMENTS_DIR}/\` に配置されます）: ${input.fileNames.map((n) => `\`${n}\``).join("、")}`,
  ];
  if (existing.length > 0) {
    lines.push("", "## 既存の差分（命名規則の参考）", ...existing);
  }
  if (ref) {
    lines.push("", `## 位置合わせの基準差分: \`${ref.key}\`（\`${ref.variant.image}\`）`);
    if (ref.variant.frame) {
      lines.push("```json", JSON.stringify(ref.variant.frame, null, 2), "```");
    }
  }
  lines.push(
    "",
    "## お願いしたい作業",
    `1. **命名と配置**: 添付画像の表情や内容を確認し、既存の差分キー・ファイル名の命名規則に沿った自然な名前を決めて（生成時の仮ファイル名や長すぎる名前は使わない）、\`${targetDir}\` へ配置してください。`,
    "2. **立ち絵の位置・サイズ合わせ**: 基準差分の画像と `frame`（`width` / `height` / `positions`）を見比べ、頭の位置・大きさや縦横の基準が他の差分と自然に揃うように `frame` を調整してください。",
    "3. **`cast.json` の設定**: 対象キャラクター・立ち絵セットの `variants` に新しい差分を追加し、`image`（`assets/characters/` からの相対パス）と調整した `frame` を設定してください。",
    "4. **確認と報告**: `cast.json` の整合性を確認したうえで、決めた差分キー・ファイルパス・位置調整の内容を簡潔にまとめて報告してください。",
  );
  return lines.join("\n");
}
