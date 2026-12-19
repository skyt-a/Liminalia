import { editDistance } from "./distance.ts";
import type { Diagnostic, DiagnosticFix, Script } from "./ast.ts";
import { assetReferences, castAssetReferences, dynamicAssetReferences } from "./assets.ts";
import { extraAssetReferences, type ExtraConfig } from "./extra.ts";
import { itemAssetReferences } from "./items.ts";
import { extensionOf, MEDIA_EXTENSIONS, mediaKindOf } from "./media.ts";
import type { CommandSpec, Registry } from "./registry.ts";
import { defineSpec } from "./check.ts";
import { uiAssetReferences, type UiConfig } from "./ui.ts";

/** 素材参照の抽出元データ一式（シナリオ、cast.json、liminalia.json の各設定）。 */
export interface AssetSources {
  /** シナリオ名（`.lim` 拡張子なし）からパース済み Script へのマップ。診断の `file` にはこのキーが使われる。 */
  scripts: ReadonlyMap<string, Script>;
  registry: Registry;
  /** `cast.json` の生オブジェクト（不正なエントリはスキップされる）と、診断出力用のファイル名。 */
  cast: Readonly<Record<string, unknown>>;
  castFile: string;
  /** `liminalia.json` の `extra`、`items`、`ui` 設定。 */
  extra?: ExtraConfig | undefined;
  items?: unknown;
  ui?: UiConfig | undefined;
}

export interface MissingAssetSources extends AssetSources {
  /** 指定の素材フォルダ（`backgrounds` など）内にパスが存在するか判定する関数。同一パスへの問い合わせ結果はキャッシュされる。 */
  exists: (folder: string, path: string) => boolean;
  /** 指定の素材フォルダ内の実在ファイル一覧を返す関数（タイポ時の近似ファイル候補の提案用。取得不可の場合は undefined）。 */
  files?: (folder: string) => readonly string[] | undefined;
  /**
   * 大文字・小文字を区別せずに探索した実ファイルパス（素材フォルダからの相対パス。存在しなければ null）を返す関数。
   * 指定時は `exists` より優先して使用し、記述パスと大文字・小文字のみ異なる場合は `asset-case-mismatch` として報告する
   * （macOS や Windows では読み込めても、Linux サーバーやモバイル環境では読み込み失敗するため）。
   */
  actual?: (folder: string, path: string) => string | null | undefined;
  /**
   * 素材ファイル先頭の `LFS_HEAD_BYTES` バイトを返す関数（読み込み不可なら null）。
   * 指定時は実体が取得されていない Git LFS ポインタファイルを `lfs-pointer` エラーとして検出する（`git lfs pull` 未実行や CI checkout の `lfs: true` 漏れ）。
   */
  head?: (folder: string, path: string) => Uint8Array | null | undefined;
  /**
   * SVG 素材のテキスト内容を返す関数（`.svg` 以外や読み込み不可の場合は null）。
   * 指定時は `<img>` 表示時にブラウザにブロックされて描画されない外部 `<image href>` 参照を `svg-external-image` として警告する。
   */
  svgText?: (folder: string, path: string) => string | null | undefined;
}

/** Git LFS ポインタファイルの先頭マジック文字列（https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md）。 */
const LFS_POINTER = "version https://git-lfs.github.com/spec/";
/** Git LFS ポインタ判定のために素材ファイル先頭から読み取るバイト数（`MissingAssetSources.head` 用）。 */
export const LFS_HEAD_BYTES = LFS_POINTER.length;

/** ファイル先頭バイト列が Git LFS ポインタ形式か判定する。 */
export function isLfsPointer(head: Uint8Array): boolean {
  if (head.length < LFS_POINTER.length) return false;
  for (let i = 0; i < LFS_POINTER.length; i++) if (head[i] !== LFS_POINTER.charCodeAt(i)) return false;
  return true;
}

/**
 * SVG 内の `<image>` 要素が外部ファイル（`data:` URI 以外）を参照している箇所を検出し、参照先 URL の一覧を返す。
 * `<img>` 要素経由で表示される SVG では外部画像参照がブラウザにブロックされて描画されないため、構文チェックで警告する。
 */
export function svgExternalImages(svg: string): string[] {
  const cleaned = svg.replace(/<!--[\s\S]*?-->/g, "");
  const refs = new Set<string>();
  const tagRe = /<(?:[a-z_][\w-]*:)?image\b([^>]*)>/gi;
  const hrefRe = /\b(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (const tag of cleaned.matchAll(tagRe)) {
    const attrs = tag[1] ?? "";
    for (const m of attrs.matchAll(hrefRe)) {
      const value = (m[1] ?? m[2] ?? "").trim();
      if (!value || value.startsWith("#") || /^data:/i.test(value)) continue;
      refs.add(value);
    }
  }
  return [...refs];
}

/**
 * 大文字・小文字を区別せずに実ファイルパスを解決する関数（`MissingAssetSources.actual` 用）を生成する。
 * `list` はディレクトリ階層 `[素材種別フォルダ, ...サブフォルダ]` 内のエントリ名一覧を返す関数（存在しなければ null）。同一ディレクトリは1回のみ問い合わせる。
 * 完全一致（または NFC 正規化一致・大小文字無視一致）が見つかれば実際のファイル名によるパスを返し、無ければ null、`.` や `..` を含むパスでは undefined を返す。
 */
export function assetNameResolver(list: (segments: readonly string[]) => readonly string[] | null): (folder: string, path: string) => string | null | undefined {
  // NFC 一致なら要求された表記を返す。大小文字だけが異なる場合は、
  // 同名の候補が複数あってもディレクトリの列挙順で最初の実名を返す。
  type Directory = { names: readonly string[]; index?: Map<string, string | string[]> };
  const cache = new Map<string, Directory | null>();
  function lookup(segments: readonly string[], part: string): string | null {
    const key = segments.join("/");
    let dir = cache.get(key);
    if (dir === undefined) {
      const names = list(segments);
      dir = names && { names };
      cache.set(key, dir);
      // 一度しか参照しないディレクトリは完全一致なら索引を作らずに済む。
      if (names?.includes(part)) return part;
    }
    if (!dir) return null;
    if (!dir.index) {
      dir.index = new Map();
      for (const name of dir.names) {
        const lower = name.normalize("NFC").toLowerCase();
        const previous = dir.index.get(lower);
        if (previous === undefined) dir.index.set(lower, name);
        else if (typeof previous === "string") dir.index.set(lower, [previous, name]);
        else previous.push(name);
      }
    }
    const nfc = part.normalize("NFC");
    const found = dir.index.get(nfc.toLowerCase());
    if (found === undefined) return null;
    if (typeof found === "string") return found.normalize("NFC") === nfc ? part : found;
    return found.some((name) => name.normalize("NFC") === nfc) ? part : found[0]!;
  }
  return (folder, path) => {
    const parts = path.split("/");
    if (parts.some((p) => p === "" || p === "." || p === "..")) return undefined;
    const done: string[] = [];
    for (const part of parts) {
      const found = lookup([folder, ...done], part);
      if (found === null) return null;
      done.push(found);
    }
    return done.join("/");
  };
}

/**
 * 見つからない素材パスに最も近い実在ファイル名を検索し、修正候補として返す。
 * 拡張子のみ異なるファイル（大小文字無視）を最優先し、無ければ編集距離が近いもの（距離2以下かつ文字数の1/4以下）を返す。候補がなければ null。
 */
export function nearestAsset(path: string, files: readonly string[]): string | null {
  const stem = (p: string) => p.replace(/\.[^./]+$/, "").toLowerCase();
  const target = stem(path);
  const sameStem = files.find((f) => stem(f) === target);
  if (sameStem !== undefined) return sameStem;
  const lower = path.toLowerCase();
  let limit = Math.max(2, Math.floor(path.length / 4));
  let best: string | null = null;
  for (const f of files) {
    const candidate = f.toLowerCase();
    // 長さの差が 8 を超える候補は従来どおり除外する。
    if (Math.abs(lower.length - candidate.length) > 8) continue;
    const d = editDistance(lower, candidate, limit);
    if (d === 0) return f;
    if (d <= limit) {
      best = f;
      limit = d - 1;
    }
  }
  return best;
}

/** 欠落素材に対するヒント文と（シナリオ行内の参照であれば）自動置換用の修正案を生成する。 */
export function missingAssetHint(path: string, files: readonly string[] | undefined, inScript: boolean): { hint?: string; fix?: DiagnosticFix } {
  const near = files ? nearestAsset(path, files) : null;
  if (near === null) return {};
  return { hint: `${near} のことですか？`, ...(inScript ? { fix: { kind: "replace" as const, find: path, with: near } } : {}) };
}

/** 素材参照の1件と診断出力位置。owner は設定ファイル由来の説明文プレフィックス（`"キャラクター ユイ の立ち絵"` など。シナリオ由来の場合は null）。 */
interface Referenced {
  folder: string;
  path: string;
  file: string;
  line: number;
  column?: number;
  owner: { kind: "cast"; who: string } | { kind: "config"; where: string } | null;
}

/** シナリオコマンド、キャラクター定義、`liminalia.json`（おまけ、アイテム、UI 設定）から参照されている全素材を出現箇所ごとに列挙する。 */
function referencedAssets(src: AssetSources): Referenced[] {
  const out: Referenced[] = [];
  // `asset(フォルダ)` 型のパラメータを持つプロジェクト定義マクロ（@define）への参照も収集する
  const macros = projectMacros(src.scripts);
  for (const [file, script] of src.scripts) {
    for (const r of assetReferences(script, src.registry, macros)) out.push({ folder: r.folder, path: r.path, file, line: r.line, column: r.column, owner: null });
  }
  for (const r of castAssetReferences(src.cast)) out.push({ folder: r.folder ?? "characters", path: r.path, file: src.castFile, line: 1, owner: { kind: "cast", who: r.who } });
  for (const r of [...extraAssetReferences(src.extra), ...itemAssetReferences(src.items), ...uiAssetReferences(src.ui)]) {
    out.push({ folder: r.folder, path: r.path, file: "liminalia.json", line: 1, owner: { kind: "config", where: r.where } });
  }
  return out;
}

/** プロジェクト全体で参照されている素材の `"フォルダ/パス"` 集合を返す（`lim unused` で未使用素材を検出するために使用）。 */
export function referencedAssetKeys(src: AssetSources): Set<string> {
  return new Set(referencedAssets(src).map((r) => `${r.folder}/${r.path}`));
}

/** 全シナリオから `@define` マクロの仕様マップを構築する（`asset(フォルダ)` 型パラメータを持つマクロを通常のコマンドと同様に扱うため）。 */
function projectMacros(scripts: ReadonlyMap<string, Script>): Map<string, CommandSpec> {
  const macros = new Map<string, CommandSpec>();
  for (const script of scripts.values()) {
    for (const s of script.body) if (s.kind === "define" && s.name !== "" && !macros.has(s.name)) macros.set(s.name, defineSpec(s)!);
  }
  return macros;
}

/**
 * 素材型パラメータに式が渡されているコマンド呼び出し（静的には使用ファイル名を特定できない箇所）を列挙する。`file` は `.lim` を除いたシナリオ名。
 * `lim build` の未使用素材除外モードでは、ここで検出されたフォルダ配下の素材を除外対象から保護する。
 */
export function dynamicAssetUses(src: Pick<AssetSources, "scripts" | "registry">): { file: string; folder: string; line: number; source: string }[] {
  const macros = projectMacros(src.scripts);
  const out: { file: string; folder: string; line: number; source: string }[] = [];
  for (const [file, script] of src.scripts) for (const r of dynamicAssetReferences(script, src.registry, macros)) out.push({ file, folder: r.folder, line: r.line, source: r.source });
  return out;
}

/** 診断の位置情報を組み立てる。キャラクター立ち絵の場合は対象キャラクター ID も付与する（`placeConfigLines` での行番号解決および Studio で該当キャラクター画面を開くために使用）。 */
const at = (r: Referenced) => ({ file: r.file, line: r.line, ...(r.column !== undefined ? { column: r.column } : {}), ...(r.owner?.kind === "cast" ? { cast: { who: r.owner.who } } : {}) });

/**
 * 参照されているが存在しない素材や問題のある素材（`missing-asset`, `asset-case-mismatch`, `lfs-pointer`, `svg-external-image`）を検査する。
 * シナリオ、キャラクター定義、`liminalia.json`（おまけ、アイテム、UI 設定）を一括で走査し、`lim check`、`lim build`、Studio のチェック画面で共通使用する。
 */
export function missingAssets(src: MissingAssetSources): Diagnostic[] {
  // actual が提供されていれば実ファイル名まで照合し、未提供なら exists による存在確認のみ行う
  const known = new Map<string, string | null>();
  const real = (folder: string, path: string): string | null => {
    const key = `${folder}/${path}`;
    let found = known.get(key);
    if (found === undefined) {
      const actual = src.actual?.(folder, path);
      known.set(key, (found = actual !== undefined ? actual : src.exists(folder, path) ? path : null));
    }
    return found;
  };
  const out: Diagnostic[] = [];
  /** LFS ポインタ検査済みの素材キー集合（同一素材への複数参照では初出のみ報告する）。 */
  const lfsChecked = new Set<string>();
  /** SVG 外部画像参照を検査済みの素材キー集合（同一素材への複数参照では初出のみ報告する）。 */
  const svgChecked = new Set<string>();
  for (const r of referencedAssets(src)) {
    const actual = real(r.folder, r.path);
    if (actual === r.path) {
      const key = `${r.folder}/${r.path}`;
      let isPointer = false;
      if (src.head && !lfsChecked.has(key)) {
        lfsChecked.add(key);
        const head = src.head(r.folder, r.path);
        if (head && isLfsPointer(head)) {
          isPointer = true;
          const message =
            r.owner === null
              ? `素材 ${key} は実体が入っていない参照ファイルのままです（表示や再生ができません）`
              : r.owner.kind === "cast"
                ? `キャラクター ${r.owner.who} の立ち絵 characters/${r.path} は実体が入っていない参照ファイルのままです（表示できません）`
                : `${r.owner.where} の素材 ${key} は実体が入っていない参照ファイルのままです（表示や再生ができません）`;
          out.push({
            severity: "error",
            code: "lfs-pointer",
            message,
            ...at(r),
            hint: "元の素材ファイルを配置し直すか、ファイルの実体を取得してください",
          });
        }
      }
      if (!isPointer && src.svgText && extensionOf(r.path) === ".svg" && !svgChecked.has(key)) {
        svgChecked.add(key);
        const text = src.svgText(r.folder, r.path);
        if (text) {
          const refs = svgExternalImages(text);
          if (refs.length > 0) {
            const list = refs.join("、");
            const message =
              r.owner === null
                ? `SVG 素材 ${key} が外部画像（${list}）を参照しています（<img> 表示では描画されません）`
                : r.owner.kind === "cast"
                  ? `キャラクター ${r.owner.who} の立ち絵 characters/${r.path} が外部画像（${list}）を参照しています（<img> 表示では描画されません）`
                  : `${r.owner.where} の SVG 素材 ${key} が外部画像（${list}）を参照しています（<img> 表示では描画されません）`;
            out.push({
              severity: "warning",
              code: "svg-external-image",
              message,
              ...at(r),
              hint: "下絵を PNG などの画像として別レイヤーに出すか、SVG へ埋め込んでください",
            });
          }
        }
      }
      continue;
    }
    if (actual !== null) {
      // ファイル名の大文字・小文字のみが異なる場合（macOS / Windows では読めるが Linux Web サーバーやモバイルでは読み込めない）
      const message =
        r.owner === null
          ? `素材 ${r.folder}/${r.path} は、ファイルの名前と大文字と小文字が違います（ファイルは ${actual}。Web サーバーやスマホでは読み込めません）`
          : r.owner.kind === "cast"
            ? `キャラクター ${r.owner.who} の立ち絵 characters/${r.path} は、ファイルの名前と大文字と小文字が違います（ファイルは ${actual}。Web サーバーやスマホでは読み込めません）`
            : `${r.owner.where} の素材 ${r.folder}/${r.path} は、ファイルの名前と大文字と小文字が違います（ファイルは ${actual}。Web サーバーやスマホでは読み込めません）`;
      out.push({
        severity: "error",
        code: "asset-case-mismatch",
        message,
        ...at(r),
        hint: `${actual} と書きます`,
        ...(r.owner === null ? { fix: { kind: "replace" as const, find: r.path, with: actual } } : {}),
      });
      continue;
    }
    const message =
      r.owner === null
        ? `素材 ${r.folder}/${r.path} がありません`
        : r.owner.kind === "cast"
          ? `キャラクター ${r.owner.who} の立ち絵 characters/${r.path} がありません`
          : `${r.owner.where} の素材 ${r.folder}/${r.path} がありません`;
    out.push({ severity: "error", code: "missing-asset", message, ...at(r), ...missingAssetHint(r.path, src.files?.(r.folder), r.owner === null) });
  }
  return out;
}

/**
 * 参照されている素材のうち、書き出し対象外の拡張子を持つファイルを検出する（`asset-not-exported`、拡張子が `MEDIA_EXTENSIONS` に未登録のもの）。
 * `lim build` は `MEDIA_EXTENSIONS` に登録された拡張子のファイルのみをバンドルするため、未対応拡張子は書き出し後のゲームで読み込みエラーになる。同一素材は初出のみ報告する。
 */
export function unexportedAssets(src: AssetSources): Diagnostic[] {
  const seen = new Set<string>();
  const out: Diagnostic[] = [];
  const known = Object.values(MEDIA_EXTENSIONS).flat().join(" ");
  for (const r of referencedAssets(src)) {
    const key = `${r.folder}/${r.path}`;
    if (seen.has(key) || mediaKindOf(r.path)) continue;
    seen.add(key);
    const ext = extensionOf(r.path);
    out.push({
      severity: "warning",
      code: "asset-not-exported",
      message: ext ? `素材 ${key} は書き出しに入らない種類のファイルです（${ext}）` : `素材 ${key} は拡張子が無いため、書き出しに入りません`,
      hint: `書き出しに入るのは ${known} です`,
      ...at(r),
    });
  }
  return out;
}
