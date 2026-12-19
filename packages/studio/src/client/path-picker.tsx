import { STUDIO_DESKTOP_GLOBAL, type StudioDesktopApi } from "../protocol.ts";
import { pickAsset } from "./asset-picker-modal.tsx";
import { askChoice } from "./confirm-dialog.tsx";
import type { JSX } from "@solidjs/web";
import { Icon } from "./ui/icon.tsx";
import { S } from "./strings.ts";

/**
 * 設定欄やアセット入力欄の横に配置する「フォルダから選ぶ」ピッカー連携。
 * デスクトップ版では OS ネイティブのファイル選択ダイアログ（Finder / エクスプローラー）や Studio 内アセットモーダルを開き、非対応環境ではボタンを表示しない。
 */
export interface PathChoices {
  /** パス解決の起点ディレクトリ（`"assets"` はアセットディレクトリ、`"project"` はプロジェクトルート）。 */
  base: "assets" | "project";
  /** `base` 配下で選択を許可するサブディレクトリ（`"backgrounds"` 等。省略時は `base` 全体が対象となり、設定値もそこからの相対パスになる）。 */
  under?: string;
  directories?: boolean;
  /** 選択可能な候補値のリストを返す関数。指定時は選択されたファイルパスをこの候補値へマッピングする（シナリオの拡張子省略名など）。 */
  paths?: () => readonly string[];
  /** `paths` の各候補値に補うファイル拡張子（シナリオファイルの `".lim"` など）。 */
  ext?: string;
}

/** OS のファイル選択ダイアログを開く際の初期相対パス（`base` 基準）を算出する。現在値が空なら対象ディレクトリ自体を開く。 */
export function pickStart(source: Pick<PathChoices, "under" | "directories" | "ext">, current: string): string {
  const value = current ? `${current}${source.ext ?? ""}` : "";
  // サブディレクトリ未固定（シナリオディレクトリ等）で拡張子指定がある場合はプロジェクトルートを起点にする
  if (!source.under) return source.ext ? "" : value;
  if (value) return `${source.under}/${value}`;
  // ファイル選択モードでは指定パスの親ディレクトリが開かれるため、対象ディレクトリ自体を開くようダミーのファイル名を付与する
  return source.directories ? source.under : `${source.under}/_`;
}

/** OS ダイアログで選択されたパス（`base` からの相対パス）を入力欄の設定値へ変換する。対象範囲外または候補不一致の場合は `null` を返す。 */
export function pickedValue(source: Pick<PathChoices, "under" | "paths" | "ext">, picked: string): string | null {
  let rest = picked.replace(/\\/g, "/");
  if (source.under) {
    if (rest === source.under) rest = ".";
    else if (rest.startsWith(`${source.under}/`)) rest = rest.slice(source.under.length + 1);
    else return null;
  }
  if (!source.paths) return rest;
  const ext = source.ext ?? "";
  // 候補リストのうち選択パスの末尾と最長一致する項目を採用する（カスタムシナリオディレクトリ名が不明な場合にも対応）
  let best: string | null = null;
  for (const value of source.paths()) {
    const file = `${value}${ext}`;
    if ((rest === file || rest.endsWith(`/${file}`)) && (best === null || value.length > best.length)) best = value;
  }
  return best;
}

function desktopPick(): StudioDesktopApi["pickSettingsPath"] | null {
  const desktop = (window as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL];
  return typeof desktop?.pickSettingsPath === "function" ? (pick) => desktop.pickSettingsPath(pick) : null;
}

/** OS ネイティブのファイル選択ダイアログが利用可能か（デスクトップ版 Studio か）判定する。 */
export function canBrowsePath(): boolean {
  return desktopPick() !== null;
}

/** OS のファイル選択ダイアログを開き、選択結果を設定値に変換して返す（キャンセル時や対象外ファイル選択時はトースト通知して `null` を返す）。 */
export async function browsePath(source: PathChoices, current: string): Promise<string | null> {
  const pick = desktopPick();
  if (!pick) return null;
  let picked: string | null;
  try {
    picked = await pick({ base: source.base, directories: !!source.directories, current: pickStart(source, current) });
  } catch (e) {
    console.error(e);
    return null;
  }
  if (picked === null) return null;
  const value = pickedValue(source, picked);
  if (value === null) void askChoice(source.paths ? S.pathPicker.notListed : S.pathPicker.outside(source.under ?? ""), []);
  return value;
}

function canPickAssetModal(source: PathChoices): source is PathChoices & { base: "assets"; under: string; paths: () => readonly string[] } {
  return source.base === "assets" && !!source.under && !source.directories && typeof source.paths === "function";
}

function defaultAssetUrl(folder: string, path: string): string {
  return `/assets/${encodeURIComponent(folder)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export function BrowsePathButton(props: { source: PathChoices; current(): string; pick(path: string): void }) {
  const source = props.source;
  const assetSource = canPickAssetModal(source) ? source : null;
  if (!assetSource && !canBrowsePath()) return null;
  const kindLabel = assetSource ? (S.assets.kinds[assetSource.under] ?? assetSource.under) : "";
  const label = assetSource ? S.assetPicker.openTitle(kindLabel) : S.pathPicker.browse;
  const iconName = assetSource
    ? assetSource.under === "bgm" || assetSource.under === "se" || assetSource.under === "voice"
      ? "note"
      : assetSource.under === "video"
        ? "video"
        : "image"
    : "folder";
  const run = async (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    e.preventDefault();
    const button = e.currentTarget;
    const path = assetSource
      ? await pickAsset({
          folder: assetSource.under,
          paths: assetSource.paths,
          assetUrl: defaultAssetUrl,
          current: props.current() || undefined,
        })
      : await browsePath(source, props.current());
    if (path !== null && button.isConnected) props.pick(path);
  };
  return <button type="button" class="ghost path-browse" title={label} aria-label={label} onMouseDown={e => e.preventDefault()} onClick={run}><Icon name={iconName} /></button>;
}

/** アセット選択モーダルまたは OS ファイル選択が利用可能な場合、入力コントロール横に選択ボタンを追加する。選択結果は既存コントロールの入力・検証・保存フローを通して反映し、`map` 指定時は値を変換する（`"./"` 付与など）。 */
export function withPathPicker(control: JSX.Element, source: PathChoices, map?: (path: string) => string): JSX.Element {
  if (!canPickAssetModal(source) && !canBrowsePath()) return control;
  const root = control as HTMLElement;
  const field = () => (root.matches("input, select, textarea") ? root : root.querySelector("input:not([type=hidden]), select, textarea")) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  return <span class="path-input">{control}<BrowsePathButton source={source} current={() => field().value.trim().split("\n").at(-1) ?? ""} pick={picked => {
    const path = map ? map(picked) : picked;
    const el = field();
    if (el instanceof HTMLSelectElement && !Array.from(el.options).some(o => o.value === path)) el.add(new Option(path, path));
    el.value = el instanceof HTMLTextAreaElement && el.value.trim() ? el.value.trimEnd() + "\n" + path : path;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }} /></span>;
}
