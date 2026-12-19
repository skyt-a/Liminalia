import type { Cast, CastAppearance, CastVariant } from "@liminalia/lang";
import { TASK_ATTACHMENTS_DIR } from "@liminalia/editor/agent-types";
import type { AssetUse } from "../../protocol.ts";
import { pickReferenceVariant } from "./character-ai-import.ts";

const SIBLING_LIMIT = 16;
const USE_LIMIT = 20;

export interface CharacterAiReplaceInput {
  characterId: string;
  displayName: string | null;
  appearanceKey: string;
  appearanceLabel?: string | undefined;
  variantKey: string;
  variant: CastVariant;
  /** `assets/characters/` 配下の配置先サブフォルダ（空文字なら `assets/characters/` 直下）。 */
  folder: string;
  screen?: { width: number; height: number } | null;
  appearance: CastAppearance;
  fileNames: readonly string[];
  lang?: "ja" | "en";
}

export interface CastMatchRef {
  characterId: string;
  displayName: string | null;
  appearanceKey: string;
  appearanceLabel?: string | undefined;
  variantKey: string;
  variant: CastVariant;
  appearance: CastAppearance;
}

export interface AssetAiReplaceInput {
  /** 素材カテゴリフォルダ名（`"backgrounds"`, `"characters"`, `"image"`, `"bgm"`, `"se"`, `"voice"`, `"video"` など）。 */
  kind: string;
  /** カテゴリの画面表示名（例: `"背景"`, `"立ち絵"`, `"画像"`）。 */
  kindLabel: string;
  /** カテゴリフォルダからの相対パス（例: `"hill_dusk.webp"`, `"akari/smile.webp"`）。 */
  path: string;
  /** 現行素材の画像ピクセル寸法（非画像または不明時は省略）。 */
  size?: { width: number; height: number } | null;
  /** ゲーム画面の解像度。 */
  screen?: { width: number; height: number } | null;
  /** 同一フォルダ内の既存ファイル名一覧（AI が命名規則を合わせるための参考情報）。 */
  siblings?: readonly string[];
  /** 現行プロジェクト内での参照箇所一覧。 */
  uses?: readonly AssetUse[];
  /** `cast.json` 内でこの画像パスを参照している立ち絵差分一覧。 */
  castMatches?: readonly CastMatchRef[];
  /** 添付された差し替え用ファイル名一覧。 */
  fileNames: readonly string[];
  lang?: "ja" | "en";
}

function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

function formatCharacterDir(folder: string, image?: string): string {
  const dir = image ? parentFolder(image) : folder.replace(/^\/+|\/+$/g, "");
  return dir ? `assets/characters/${dir}/` : "assets/characters/";
}

function formatAssetDir(kind: string, path: string): string {
  const dir = parentFolder(path);
  return dir ? `assets/${kind}/${dir}/` : `assets/${kind}/`;
}

function summarizeVariants(appearance: CastAppearance, excludeKey?: string): string[] {
  const entries = Object.entries(appearance.variants);
  if (entries.length === 0) return [];
  const picked: [string, CastVariant][] = [];
  for (const entry of entries) {
    if (picked.length >= SIBLING_LIMIT) break;
    if (entry[0] === excludeKey) continue;
    picked.push(entry);
  }
  const lines = picked.map(([k, v]) => `- ${k}: ${v.image}`);
  const rest = entries.length - picked.length - (excludeKey && appearance.variants[excludeKey] ? 1 : 0);
  if (rest > 0) lines.push(`- … (+${rest})`);
  return lines;
}

function summarizeUses(uses: readonly AssetUse[], lang: "ja" | "en"): string[] {
  const lines: string[] = [];
  for (const u of uses.slice(0, USE_LIMIT)) {
    if (u.in === "script") lines.push(`- scenario/${u.file}.lim:${u.line}`);
    else if (u.in === "cast") lines.push(lang === "en" ? `- cast.json (${u.who})` : `- cast.json（${u.who}）`);
    else if (u.in === "config") lines.push(`- liminalia.json (${u.where})`);
    else lines.push(u.scenario ? `- scenario/${u.where}.lim:${u.line}` : `- ${u.where}:${u.line}`);
  }
  if (uses.length > USE_LIMIT) lines.push(`- … (+${uses.length - USE_LIMIT})`);
  return lines;
}

/**
 * `cast.json` 内を走査し、指定された `characters/` 相対パスを参照しているすべての立ち絵差分エントリを抽出する。
 */
export function findCastMatches(cast: Cast | null | undefined, characterPath: string): CastMatchRef[] {
  if (!cast) return [];
  const normalized = characterPath.replace(/^\/+/, "");
  const out: CastMatchRef[] = [];
  for (const [characterId, entry] of Object.entries(cast)) {
    const displayName = entry.speaker ?? null;
    for (const [appearanceKey, appearance] of Object.entries(entry.appearances ?? {})) {
      for (const [variantKey, variant] of Object.entries(appearance.variants ?? {})) {
        if (variant.image.replace(/^\/+/, "") !== normalized) continue;
        out.push({
          characterId,
          displayName,
          appearanceKey,
          ...(appearance.label ? { appearanceLabel: appearance.label } : {}),
          variantKey,
          variant,
          appearance,
        });
      }
    }
  }
  return out;
}

/**
 * キャラクター画面から既存の立ち絵差分を AI で差し替える際の依頼プロンプトを組み立てる。
 */
export function buildCharacterAiReplacePrompt(input: CharacterAiReplaceInput): string {
  const lang = input.lang ?? "ja";
  const ref = pickReferenceVariant(input.appearance);
  const targetDir = formatCharacterDir(input.folder, input.variant.image);
  const others = summarizeVariants(input.appearance, input.variantKey);

  if (lang === "en") {
    const appText = input.appearanceLabel && input.appearanceLabel !== input.appearanceKey
      ? `${input.appearanceKey} (${input.appearanceLabel})`
      : input.appearanceKey;
    const charText = input.displayName && input.displayName !== input.characterId
      ? `${input.characterId} (display name: ${input.displayName})`
      : input.characterId;
    const lines: string[] = [
      "Please replace this existing standing-sprite variant using the attached image, handling file naming, placement, sprite alignment, cast.json settings, and any scenario references.",
      "",
      "## Target variant",
      `- Character ID: ${charText}`,
      `- Appearance: ${appText}`,
      `- Variant key: \`${input.variantKey}\``,
      `- Current image: \`assets/characters/${input.variant.image}\``,
      `- Destination folder: \`${targetDir}\``,
      ...(input.screen ? [`- Screen resolution: ${input.screen.width}x${input.screen.height}`] : []),
      `- Attached replacement image(s) (under \`${TASK_ATTACHMENTS_DIR}/\`): ${input.fileNames.map((n) => `\`${n}\``).join(", ")}`,
    ];
    if (input.variant.frame) {
      lines.push("", "## Current `frame`", "```json", JSON.stringify(input.variant.frame, null, 2), "```");
    }
    if (ref && ref.key !== input.variantKey) {
      lines.push("", `## Reference variant for alignment: \`${ref.key}\` (\`${ref.variant.image}\`)`);
      if (ref.variant.frame) {
        lines.push("```json", JSON.stringify(ref.variant.frame, null, 2), "```");
      }
    }
    if (others.length > 0) {
      lines.push("", "## Other variants in this appearance (for naming conventions)", ...others);
    }
    lines.push(
      "",
      "## Tasks",
      `1. **Naming & placement**: Inspect the attached image and place it into \`${targetDir}\`. Keep the existing file name when the format and meaning match, or rename cleanly to match existing naming conventions (do not keep raw generator filenames).`,
      "2. **Position & scale alignment**: Compare the new image against the previous sprite and the reference variant (`frame`: `width`, `height`, `positions`) so head size, vertical baseline, and horizontal positions match other variants cleanly.",
      "3. **Update `cast.json` & scenarios**: Update `image` and `frame` for this variant in `cast.json` (and update `scenario/*.lim` if the variant key or references need adjustment so the replacement integrates cleanly).",
      "4. **Verify & summarize**: Run `check` to confirm there are no errors or broken references, and briefly report the final path, `frame` adjustments, and any updated files.",
    );
    return lines.join("\n");
  }

  const appText = input.appearanceLabel && input.appearanceLabel !== input.appearanceKey
    ? `${input.appearanceKey}（${input.appearanceLabel}）`
    : input.appearanceKey;
  const charText = input.displayName && input.displayName !== input.characterId
    ? `${input.characterId}（表示名: ${input.displayName}）`
    : input.characterId;
  const lines: string[] = [
    "添付した画像を使って、この既存の立ち絵差分を差し替えてください。命名、配置、立ち絵の位置とサイズ合わせ、cast.json の設定、必要に応じてシナリオへの組み込みまでまとめてお願いします。",
    "",
    "## 差し替え対象",
    `- キャラクター: ${charText}`,
    `- 立ち絵セット: ${appText}`,
    `- 差分キー: \`${input.variantKey}\``,
    `- 現在の画像: \`assets/characters/${input.variant.image}\``,
    `- 配置先フォルダ: \`${targetDir}\``,
    ...(input.screen ? [`- 画面サイズ: ${input.screen.width}×${input.screen.height}`] : []),
    `- 添付画像（\`${TASK_ATTACHMENTS_DIR}/\` に配置されます）: ${input.fileNames.map((n) => `\`${n}\``).join("、")}`,
  ];
  if (input.variant.frame) {
    lines.push("", "## 現在の `frame`", "```json", JSON.stringify(input.variant.frame, null, 2), "```");
  }
  if (ref && ref.key !== input.variantKey) {
    lines.push("", `## 位置合わせの基準差分: \`${ref.key}\`（\`${ref.variant.image}\`）`);
    if (ref.variant.frame) {
      lines.push("```json", JSON.stringify(ref.variant.frame, null, 2), "```");
    }
  }
  if (others.length > 0) {
    lines.push("", "## 同じ立ち絵セットの他差分（命名規則の参考）", ...others);
  }
  lines.push(
    "",
    "## お願いしたい作業",
    `1. **命名と配置**: 添付画像の内容と形式を確認し、\`${targetDir}\` へ配置してください。形式と意味が合う場合は現在のファイル名を保ち、形式変更や名前整理が必要な場合は既存の命名規則に沿った自然な名前に整えてください（生成時の仮ファイル名は使わない）。`,
    "2. **立ち絵の位置とサイズ合わせ**: 元の画像および基準差分の画像と `frame`（`width` / `height` / `positions`）を見比べ、頭の位置、大きさ、立ち位置が他の差分と自然に揃うように `frame` を調整してください。",
    "3. **`cast.json` とシナリオへの組み込み**: `cast.json` の対象差分の `image` と `frame` を更新し、シナリオ（`scenario/*.lim`）側にも差し替えに伴う参照や表示の調整が必要なら合わせて更新してください。",
    "4. **確認と報告**: チェックを実行してエラーや参照切れが無いことを確認し、最終的な配置パス、位置調整、更新したファイルを簡潔に報告してください。",
  );
  return lines.join("\n");
}

/**
 * 素材画面から既存素材（立ち絵・背景・スチル・画像・音声・動画など）を AI で差し替える際の依頼プロンプトを組み立てる。
 */
export function buildAssetAiReplacePrompt(input: AssetAiReplaceInput): string {
  const lang = input.lang ?? "ja";
  const targetDir = formatAssetDir(input.kind, input.path);
  const fullPath = `assets/${input.kind}/${input.path}`;
  const isCharacter = input.kind === "characters" || (input.castMatches?.length ?? 0) > 0;
  const isVisualScene = input.kind === "backgrounds" || input.kind === "image";
  const siblings = (input.siblings ?? []).filter((p) => p !== input.path).slice(0, SIBLING_LIMIT);
  const uses = summarizeUses(input.uses ?? [], lang);

  if (lang === "en") {
    const lines: string[] = [
      `Please replace the existing ${input.kindLabel} asset using the attached file(s), handling file naming, placement, configuration${isCharacter ? ", sprite alignment in cast.json," : ""} and scenario integration.`,
      "",
      "## Target asset",
      `- Kind: ${input.kindLabel} (\`${input.kind}\`)`,
      `- Current path: \`${fullPath}\``,
      `- Destination folder: \`${targetDir}\``,
      ...(input.size ? [`- Current dimensions: ${input.size.width}x${input.size.height}`] : []),
      ...(input.screen ? [`- Screen resolution: ${input.screen.width}x${input.screen.height}`] : []),
      `- Attached replacement file(s) (under \`${TASK_ATTACHMENTS_DIR}/\`): ${input.fileNames.map((n) => `\`${n}\``).join(", ")}`,
    ];
    if (input.castMatches && input.castMatches.length > 0) {
      lines.push("", "## Linked character variant(s) in `cast.json`");
      for (const m of input.castMatches) {
        const who = m.displayName && m.displayName !== m.characterId ? `${m.characterId} (${m.displayName})` : m.characterId;
        lines.push(`- ${who} / ${m.appearanceKey} / \`${m.variantKey}\``);
        if (m.variant.frame) {
          lines.push("```json", JSON.stringify(m.variant.frame, null, 2), "```");
        }
        const ref = pickReferenceVariant(m.appearance);
        if (ref && ref.key !== m.variantKey && ref.variant.frame) {
          lines.push(`- Reference variant \`${ref.key}\` (\`${ref.variant.image}\`) frame:`, "```json", JSON.stringify(ref.variant.frame, null, 2), "```");
        }
      }
    }
    if (uses.length > 0) {
      lines.push("", "## Current references", ...uses);
    }
    if (siblings.length > 0) {
      lines.push("", "## Other files in the same folder (for naming conventions)", ...siblings.map((p) => `- ${p}`));
    }
    const tasks: string[] = [
      `1. **Naming & placement**: Inspect the attached file(s) and place them into \`${targetDir}\`. Keep the existing path when format and meaning match, or choose a clean name matching existing conventions (never keep raw generator filenames).`,
    ];
    if (isCharacter) {
      tasks.push("2. **Sprite alignment & `cast.json`**: Compare the replacement sprite against existing variants and align `frame` (`width`, `height`, `positions`) and `image` in `cast.json` so expressions match cleanly.");
    } else if (isVisualScene) {
      tasks.push("2. **Display & config alignment**: Check resolution and aspect ratio against the screen size; adjust display parameters or CG gallery (`liminalia.json` `extra`) / `ui/` settings as needed for backgrounds or event stills.");
    } else {
      tasks.push("2. **Settings & metadata**: Check playback parameters (such as loop settings or format/extension) and update `liminalia.json` or related config if needed.");
    }
    tasks.push(
      "3. **Scenario integration**: Update every referencing line in `scenario/*.lim` (and `cast.json` / `liminalia.json`) if the filename, extension, or presentation parameters changed, or integrate the asset cleanly where it is used.",
      "4. **Verify & summarize**: Run `check` to confirm there are no errors or missing asset references, and briefly report the final path, config adjustments, and updated files.",
    );
    lines.push("", "## Tasks", ...tasks);
    return lines.join("\n");
  }

  const lines: string[] = [
    `添付したファイルを使って、この既存の${input.kindLabel}素材を差し替えてください。命名、適切な場所への配置、${isCharacter ? "立ち絵の位置とサイズ合わせや cast.json の設定、" : "必要な設定の調整、"}シナリオへの組み込みまでまとめてお願いします。`,
    "",
    "## 差し替え対象",
    `- 種類: ${input.kindLabel}（\`${input.kind}\`）`,
    `- 現在のパス: \`${fullPath}\``,
    `- 配置先フォルダ: \`${targetDir}\``,
    ...(input.size ? [`- 現在の画像サイズ: ${input.size.width}×${input.size.height}`] : []),
    ...(input.screen ? [`- 画面サイズ: ${input.screen.width}×${input.screen.height}`] : []),
    `- 添付ファイル（\`${TASK_ATTACHMENTS_DIR}/\` に配置されます）: ${input.fileNames.map((n) => `\`${n}\``).join("、")}`,
  ];
  if (input.castMatches && input.castMatches.length > 0) {
    lines.push("", "## `cast.json` で紐付いている立ち絵差分");
    for (const m of input.castMatches) {
      const who = m.displayName && m.displayName !== m.characterId ? `${m.characterId}（${m.displayName}）` : m.characterId;
      lines.push(`- ${who} / ${m.appearanceKey} / \`${m.variantKey}\``);
      if (m.variant.frame) {
        lines.push("```json", JSON.stringify(m.variant.frame, null, 2), "```");
      }
      const ref = pickReferenceVariant(m.appearance);
      if (ref && ref.key !== m.variantKey && ref.variant.frame) {
        lines.push(`- 基準差分 \`${ref.key}\`（\`${ref.variant.image}\`）の \`frame\`:`, "```json", JSON.stringify(ref.variant.frame, null, 2), "```");
      }
    }
  }
  if (uses.length > 0) {
    lines.push("", "## 現在の使用箇所", ...uses);
  }
  if (siblings.length > 0) {
    lines.push("", "## 同じフォルダの既存ファイル（命名規則の参考）", ...siblings.map((p) => `- ${p}`));
  }
  const tasks: string[] = [
    `1. **命名と配置**: 添付ファイルの内容と形式を確認し、\`${targetDir}\` へ配置してください。形式と意味が合う場合は現在のファイル名を保ち、形式変更や名前整理が必要な場合は既存の命名規則に沿った自然な名前に整えてください（生成時の仮ファイル名は使わない）。`,
  ];
  if (isCharacter) {
    tasks.push("2. **立ち絵の位置とサイズ合わせ**: 元の画像および同じ立ち絵セットの基準差分と `frame`（`width` / `height` / `positions`）を見比べ、頭の位置、大きさ、立ち位置が他の差分と自然に揃うように `cast.json` を調整してください。");
  } else if (isVisualScene) {
    tasks.push("2. **表示と設定の調整**: 画面サイズに対する解像度や縦横比を確認し、背景やスチルとして自然に表示されるように表示パラメータや `liminalia.json`（`extra` の CG ギャラリーやタイトル設定など）を必要に応じて更新してください。");
  } else {
    tasks.push("2. **設定の確認と調整**: 拡張子や再生設定（ループ位置や音量など）を確認し、`liminalia.json` や関連設定が必要なら更新してください。");
  }
  tasks.push(
    "3. **シナリオへの組み込み**: ファイル名や拡張子、表示・再生パラメータが変わった場合は参照している `scenario/*.lim` の各行（および `cast.json`、`liminalia.json`）をすべて整合するように更新し、未使用の素材であれば適切な場面へ組み込める形に整えてください。",
    "4. **確認と報告**: チェックを実行してエラーや参照切れが無いことを確認し、最終的な配置パス、設定調整、更新したファイルを簡潔に報告してください。",
  );
  lines.push("", "## お願いしたい作業", ...tasks);
  return lines.join("\n");
}
