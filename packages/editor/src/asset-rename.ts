import { posix } from "node:path";
import { assetReferences, extraAssetReferences, itemAssetReferences, projectMacros, resolveCssReference, uiAssetReferences, type ExtraConfig, type Registry, type Script, type UiConfig } from "@liminalia/lang";
import { assetTextUses, type AssetTextSource } from "@liminalia/project/asset-uses";
import type { AssetUse } from "./protocol.ts";

/**
 * アセット名変更のうち、ファイル I/O を伴わずインメモリで完結する処理（プロジェクト内 CSS のパス書き換えと手動修正箇所の検出）。
 * CLI（lim rename asset）、Studio（manage.ts の renameAsset）、VS Code 拡張の F2 リネーム（packages/vscode の rename.ts）で共有する。
 * シナリオは name-rename.ts の rewriteAssetInScript、翻訳ファイルは rewriteInlineAssets で書き換える（いずれもプロジェクトのマクロ定義 projectMacros を渡す）。
 */

/** ファイルパス比較用の Unicode NFC 正規化（濁点・半濁点の結合文字表現の差異を吸収する）。 */
const nfc = (path: string) => path.normalize("NFC");

/** アセット名変更時に url() と @import を書き換える対象のプロジェクト CSS ファイルか判定する（assetTextFiles の source が "css" かつ拡張子が .css のもの）。 */
export function isRenamedCss(source: AssetTextSource, file: string): boolean {
  return source === "css" && /\.css$/i.test(file);
}

/**
 * CSS 内の url() および @import "…" のうち、指定アセットディレクトリ（kindDir: プロジェクトルート相対）配下の移動対象（moves）を指すパスを新ファイル名に書き換える。
 * CSS ファイル（cssFile: プロジェクトルート相対）からの相対パスで出力し、元の引用符スタイルを維持する（空白等を含む場合はダブルクォートで囲む）。
 */
export function renameCssAssets(text: string, cssFile: string, kindDir: string, moves: ReadonlyMap<string, string>): string {
  const to = new Map([...moves].map(([a, b]) => [nfc(a), b]));
  const swap = (value: string): string | null => {
    const r = resolveCssReference(cssFile, value);
    if (!("path" in r) || !r.path.startsWith(`${kindDir}/`)) return null;
    const next = to.get(nfc(r.path.slice(kindDir.length + 1)));
    if (next === undefined) return null;
    const dir = cssFile.includes("/") ? cssFile.slice(0, cssFile.lastIndexOf("/")) : "";
    return posix.relative(dir, `${kindDir}/${next}`);
  };
  const quoted = (q: string, url: string) => (q === "" && /[\s"'()\\]/.test(url) ? JSON.stringify(url) : `${q}${url}${q}`);
  return text
    .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (m, q: string, value: string) => {
      const url = swap(value);
      return url === null ? m : `url(${quoted(q, url)})`;
    })
    .replace(/@import\s+(["'])([^"']*)\1/gi, (m, q: string, value: string) => {
      const url = swap(value);
      return url === null ? m : `@import ${q}${url}${q}`;
    });
}

/** アセット名書き換え後のプロジェクト状態（手動修正が必要な残存参照の検出用）。 */
export interface AssetRenameAfter {
  /** シナリオ一覧（ファイル名、テキスト内容、パース済み AST）。 */
  scenarios: readonly { file: string; text: string; script: Script }[];
  /** シナリオ内で自動書き換えできなかった参照行（rewriteAssetInScript の left）。 */
  scriptLeft: readonly { file: string; line: number }[];
  /** パース済みの liminalia.json 設定。 */
  config: { extra?: unknown; items?: unknown; ui?: unknown };
  /** 旧アセット名の文字列出現を検索するテキストファイル一覧（@liminalia/project の assetTextFiles。where はプロジェクトルート相対パス、外部ファイルは絶対パス）。 */
  texts: readonly { where: string; text: string; source: AssetTextSource }[];
}

/**
 * アセット名変更後に自動書き換えできず手動確認・修正が必要な箇所を検出する。
 * シナリオ内の未書き換え参照、liminalia.json（ui / extra / items）に残った参照、および旧名が文字列として出現する箇所（式内文字列・データ・翻訳・テンプレート・プラグイン等）の順に返す。
 */
export function assetRenameLeft(after: AssetRenameAfter, commands: Registry, kind: string, moves: ReadonlyMap<string, string>): AssetUse[] {
  const left: AssetUse[] = after.scriptLeft.map((l) => ({ in: "script", file: l.file, line: l.line }));
  const config = [...extraAssetReferences(after.config.extra as ExtraConfig | undefined), ...itemAssetReferences(after.config.items), ...uiAssetReferences(after.config.ui as UiConfig | undefined)];
  for (const r of config) if (r.folder === kind && moves.has(r.path)) left.push({ in: "config", where: r.where });
  addAssetMentions(left, after, commands, kind, moves);
  return left;
}

/**
 * リネーム後も旧アセット名が文字列として残っている箇所を追記する（シナリオは行番号、その他はプロジェクトルート相対パスと行番号）。
 * 検索対象は lim unused と同じ assetTextFiles。ファイル名変更時は旧ファイル名（拡張子あり・なし両方）、ディレクトリ移動のみの場合は旧相対パスで検索する。
 */
function addAssetMentions(left: AssetUse[], after: AssetRenameAfter, commands: Registry, kind: string, moves: ReadonlyMap<string, string>): void {
  const names = new Set(after.scenarios.map((s) => s.file));
  // シナリオ内のアセット参照行を集める（対象ディレクトリの参照は書き換え済みか scriptLeft に入っているため、別ディレクトリの同名アセット誤検出を防ぐために除外する）
  const macros = projectMacros(after.scenarios.map((s) => [s.file, s.script] as const));
  const refLines = new Map(after.scenarios.map((s) => [s.file, new Set(assetReferences(s.script, commands, macros).map((r) => r.line))]));
  // liminalia.json と cast.json は構造解析で書き換え済みのため除外する（残りの同名文字列は別ディレクトリの同名アセットであることが多いため）
  const texts = [...after.scenarios.map((s) => ({ where: s.file, text: s.text })), ...after.texts.filter((t) => !["scenario", "theme", "config", "cast"].includes(t.source))];
  const seen = new Set(left.map((use) => JSON.stringify(use)));
  const add = (where: string, line: number) => {
    if (refLines.get(where)?.has(line)) return;
    const use: AssetUse = names.has(where) ? { in: "script", file: where, line } : { in: "text", where, line, scenario: false };
    const key = JSON.stringify(use);
    if (seen.has(key)) return;
    seen.add(key);
    left.push(use);
  };
  const renamed = [...moves].filter(([a, b]) => posix.basename(a) !== posix.basename(b)).map(([a]) => ({ folder: kind, path: a }));
  for (const uses of assetTextUses(texts, renamed).values()) for (const u of uses) if (u.how === "name") add(u.where, u.line);
  const moved = [...moves].filter(([a, b]) => posix.basename(a) === posix.basename(b)).map(([a]) => nfc(a));
  if (moved.length > 0) {
    for (const t of texts) {
      const text = nfc(t.text);
      for (const old of moved) {
        if (!old) continue;
        let line = 1;
        let newline = text.indexOf("\n");
        for (let i = text.indexOf(old); i >= 0; i = text.indexOf(old, i + 1)) {
          while (newline >= 0 && newline < i) {
            line++;
            newline = text.indexOf("\n", newline + 1);
          }
          add(t.where, line);
        }
      }
    }
  }
}

/** 手動修正箇所の表示用ロケーション文字列を整形する（lim rename asset の出力および VS Code 拡張の通知用）。 */
export function assetUsePlace(use: AssetUse): string {
  return use.in === "script" ? `${use.file}.lim:${use.line}` : use.in === "cast" ? `cast.json ${use.who}` : use.in === "text" ? `${use.where}:${use.line}` : `liminalia.json ${use.where}`;
}
