import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectExtra, readVoiceLock, type Project } from "@liminalia/project";

/**
 * プレイヤーへ注入するプロジェクト情報（virtual:liminalia/project の project オブジェクト）の組み立て処理。
 * 開発サーバー、本番ビルド（vite.config.ts）、およびブラウザ内モバイル Studio（@liminalia/studio-mobile）から共用する。
 */
/** 連番ボイスの固定マッピング（voice-lock.json）を読み込む（存在しないか読み取れない場合は省略）。 */
function voiceLockOf(p: Project): { voiceLock?: unknown } {
  try {
    const lock = readVoiceLock(p);
    return lock ? { voiceLock: lock } : {};
  } catch {
    return {};
  }
}

/**
 * プロジェクトのカスタム画面テンプレート一覧（liminalia.json の ui.templates: 画面名 → プロジェクトルート内の絶対パス）を解決する。
 * プロジェクトディレクトリ外を指すパスや .html 以外のファイルは除外する（lim check 側で診断報告）。
 */
export function templateFiles(root: string, ui: unknown): Record<string, string> {
  const map = ui && typeof ui === "object" ? (ui as { templates?: unknown }).templates : undefined;
  const out: Record<string, string> = {};
  if (!map || typeof map !== "object" || Array.isArray(map)) return out;
  for (const [screen, file] of Object.entries(map as Record<string, unknown>)) {
    if (typeof file !== "string" || !/\.html$/i.test(file)) continue;
    const abs = resolve(root, file);
    const rel = relative(resolve(root), abs);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
    out[screen] = abs;
  }
  return out;
}

/** カスタム画面テンプレートの HTML 文字列マップ（画面名 → HTML）を毎回ディスクから読み込む（読み取り失敗分は省略）。 */
function templatesOf(root: string, ui: unknown): { templates?: Record<string, string> } {
  const out: Record<string, string> = {};
  for (const [screen, file] of Object.entries(templateFiles(root, ui))) {
    try {
      out[screen] = readFileSync(file, "utf8");
    } catch (e) {
      console.warn(`画面の型 ${file} を読めません`, e);
    }
  }
  return Object.keys(out).length > 0 ? { templates: out } : {};
}

/**
 * liminalia.json のうち開発サーバーの再起動なしでホット反映できる設定項目（変数初期値、UI 設定、おまけ、対応言語、コマンド既定値など）を毎回読み込む。
 * dev モード（開発サーバーおよびモバイル Studio のテストプレイ）では version もここに含める。
 */
export function liveConfig(p: Project, o: { dev?: boolean } = {}): { variables?: unknown; ui?: unknown; templates?: Record<string, string>; extra?: unknown; items?: unknown; languages?: string[]; commandDefaults?: unknown; chapters?: unknown; endingKinds?: unknown; autoLayout?: unknown; version?: string } {
  let raw: { variables?: unknown; ui?: unknown; extra?: unknown; items?: unknown; languages?: string[]; commandDefaults?: unknown; chapters?: unknown; endingKinds?: unknown; autoLayout?: unknown; version?: unknown } = p.config;
  try {
    raw = JSON.parse(readFileSync(join(p.root, "liminalia.json"), "utf8")) as typeof raw;
  } catch {
    // 保存途中などで JSON パースに失敗した場合は起動時の設定値にフォールバックする
  }
  return {
    ...(raw.variables ? { variables: raw.variables } : {}),
    ...(raw.ui ? { ui: raw.ui } : {}),
    // カスタム画面テンプレート（ui.templates で指定された HTML ファイルの内容。編集時に即時反映される）
    ...templatesOf(p.root, raw.ui),
    ...(raw.items ? { items: raw.items } : {}),
    // CG 自動登録（extra.cgAuto）をシナリオ内の参照画像から展開し、
    // 章定義（chapters）から CG グループ見出しや章選択タイトルを補完する
    ...(raw.extra ? { extra: projectExtra(p, raw.extra as Project["config"]["extra"], Array.isArray(raw.chapters) ? (raw.chapters as Project["config"]["chapters"]) : undefined) } : {}),
    ...(Array.isArray(raw.chapters) ? { chapters: raw.chapters } : {}),
    // 単一言語のみの指定（英語単体プロジェクトなど）もそのまま渡し、システム画面の UI 言語に反映させる（未指定時は日本語）
    ...(Array.isArray(raw.languages) && raw.languages.length > 0 ? { languages: raw.languages } : {}),
    ...(raw.commandDefaults && typeof raw.commandDefaults === "object" ? { commandDefaults: raw.commandDefaults } : {}),
    // プロジェクト独自のエンディング種別と表示文言（@title-screen の ending= に対応するラベル）
    ...(raw.endingKinds && typeof raw.endingKinds === "object" && !Array.isArray(raw.endingKinds) ? { endingKinds: raw.endingKinds } : {}),
    // 立ち絵自動配置（autoLayout）の並び順設定
    ...(raw.autoLayout && typeof raw.autoLayout === "object" && !Array.isArray(raw.autoLayout) ? { autoLayout: raw.autoLayout } : {}),
    // プロジェクトバージョン（開発中のみここに含める。本番ビルドではバージョン更新だけで JS バンドルが変化しないよう project/build.json から読み込む: lim patch）。
    // 開発環境には build.json がないためここで渡し、セーブデータのバージョンや式の save.version を本番ビルドと同じ挙動にする。
    ...(o.dev && typeof raw.version === "string" && raw.version !== "" ? { version: raw.version } : {}),
  };
}

/**
 * 言語別差し替えアセット（assets/<種別>/@<言語>/ 配下のファイル）を走査し、言語コード → "種別/相対パス" 配列のマップを返す。
 * サーバー起動時に集計する（開発中に新規追加したファイルは再読み込みで反映）。
 */
function localizedAssetsOf(p: Project): { localizedAssets?: Record<string, string[]> } {
  const out: Record<string, string[]> = {};
  if (!existsSync(p.paths.assets)) return {};
  for (const kind of readdirSync(p.paths.assets, { withFileTypes: true })) {
    if (!kind.isDirectory()) continue;
    for (const lang of readdirSync(join(p.paths.assets, kind.name), { withFileTypes: true })) {
      if (!lang.isDirectory() || !lang.name.startsWith("@")) continue;
      const root = join(p.paths.assets, kind.name, lang.name);
      const walk = (dir: string, rel: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (e.name.startsWith(".")) continue;
          if (e.isDirectory()) walk(join(dir, e.name), `${rel}${e.name}/`);
          else (out[lang.name.slice(1)] ??= []).push(`${kind.name}/${rel}${e.name}`);
        }
      };
      walk(root, "");
    }
  }
  return Object.keys(out).length > 0 ? { localizedAssets: out } : {};
}

/**
 * data/ 配下の JSON ファイル一覧を収集する。
 * 標準図鑑などの機能が存在しないファイルをフェッチして本番検証時に 404 エラーになるのを防ぐため、起動時に実在ファイル一覧を渡す。
 */
function dataFilesOf(p: Project): { dataFiles: string[] } {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}${e.name}/`);
      else if (e.name.endsWith(".json")) out.push(`${rel}${e.name}`);
    }
  };
  walk(p.paths.data, "");
  return { dataFiles: out.sort() };
}

/**
 * lang/ 配下に翻訳 JSON ファイルが実在する言語コード一覧を返す。
 * languages に宣言されていても未作成の言語ファイルを本番環境でフェッチして 404 になるのを防ぐために使用する。
 */
function translationsOf(p: Project): { translations: string[] } {
  if (!existsSync(p.paths.lang)) return { translations: [] };
  return { translations: readdirSync(p.paths.lang).filter((n) => n.endsWith(".json") && !n.startsWith(".")).map((n) => n.slice(0, -".json".length)).sort() };
}

/** プレイヤー初期化用のプロジェクトメタデータを組み立てる（dev は project/build.json が存在しない開発サーバーやモバイル Studio 実行時）。 */
export function playerInfo(p: Project, o: { dev?: boolean } = {}): Record<string, unknown> {
  return {
    id: p.config.id,
    title: p.config.title,
    entry: p.config.entry,
    titleScreen: p.config.titleScreen ?? true,
    screen: p.screen,
    ...(p.config.saves?.protect || p.config.saves?.carryFrom || p.config.saves?.migrations ? { saves: { ...(p.config.saves.protect ? { protect: true } : {}), ...(p.config.saves.carryFrom ? { carryFrom: p.config.saves.carryFrom } : {}), ...(p.config.saves.migrations === undefined ? {} : { migrations: p.config.saves.migrations }) } } : {}),
    ...(p.config.build?.crashReport?.url ? { crashReport: { url: p.config.build.crashReport.url } } : {}),
    // プレイ統計の送信先 URL（任意機能。プレイヤーが同意した場合のみ送信）
    ...(p.config.build?.analytics?.url ? { analytics: { url: p.config.build.analytics.url } } : {}),
    // テストプレイ用のフィードバック機能（lim build --feedback 指定時のみ有効。URL 未設定時はローカルファイル保存）
    ...(process.env.LIMINALIA_FEEDBACK === "1" ? { feedback: p.config.build?.feedback?.url ? { url: p.config.build.feedback.url } : {} } : {}),
    // ストア課金アイテム定義（build.store.products / system.purchases）
    ...(p.config.build?.store?.products ? { store: { products: p.config.build.store.products } } : {}),
    // ビルドバリアント情報（lim build --variant 指定時）
    ...(process.env.LIMINALIA_VARIANT ? { variant: { name: process.env.LIMINALIA_VARIANT, ...(p.config.build?.variants?.[process.env.LIMINALIA_VARIANT]?.contentFilter ? { contentFilter: true } : {}) } } : {}),
    ...voiceLockOf(p),
    ...localizedAssetsOf(p),
    ...dataFilesOf(p),
    ...translationsOf(p),
    // 開発モード時のみ version を含むホットリロード対象設定を展開する
    ...liveConfig(p, o),
  };
}
