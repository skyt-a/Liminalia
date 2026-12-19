import { DIAGNOSTIC_CODES_EN, PROJECT_RULES, PUNCTUATION_CODES } from "@liminalia/lang";
import type { ProjectSettings } from "../protocol.ts";
import { createSignal, For, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Icon } from "./ui/icon.tsx";
import { S } from "./strings.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { withPathPicker, type PathChoices } from "./path-picker.tsx";

const P = S.project;
const L = P.settingsFields;
const O = P.settingsOptions;

/** プロジェクト設定画面のサブページ種別（「基本」／「書き出し」）。 */
export type SettingsPage = "basic" | "build";

/** パス選択ボタンの参照種別（`file` / `dir` はプロジェクトルート基準、`asset` / `assetdir` はアセットディレクトリ基準、`plugin` は `./` 付きプロジェクト相対パス）。 */
export type SettingsBrowseKind = "file" | "dir" | "plugin" | "asset" | "assetdir";

/** 設定フォームのフィールド定義（`lines` は改行区切り文字列配列、`pairs` はキーと値のペア一覧、`advanced` は「詳細設定」折りたたみ対象）。 */
type Field = { path: string[]; label: string; when?: (s: ProjectSettings) => boolean; advanced?: true; browse?: SettingsBrowseKind } & (
  /** `preview: "icon"` の場合は入力欄横にアプリアイコンのプレビューを表示する。 */
  | { type: "text"; placeholder?: string; targets?: boolean; confirm?: string; preview?: "icon" }
  | { type: "number"; min?: number; max?: number; step?: number; placeholder?: string }
  | { type: "bool"; default: boolean }
  /** チェック時に `true`（既存オブジェクト設定があれば維持）、解除時にプロパティごと削除する有効化トグル。 */
  | { type: "enable" }
  | { type: "select"; options: [value: string, label: string][] }
  | { type: "lines"; placeholder?: string }
  | { type: "pairs"; value: "string" | "number"; keyPlaceholder: string; valuePlaceholder: string }
  /** ビルドバリアント定義（バリアント名ごとの差し替えアセット・除外アセット・表現フィルタ強制設定）。 */
  | { type: "variants" }
  /** ストア販売商品定義（商品名ごとの各ストア商品 ID マッピング）。 */
  | { type: "products" }
  /** 任意の JSON オブジェクト設定（プラグイン固有設定など）。 */
  | { type: "json"; placeholder?: string }
  /** 約物チェック設定（`check.punctuation`。無効化したルールのみ `off` に記録）。 */
  | { type: "punctuation" }
  /** 演出チェックルール設定（`check.rules`。ルールごとの有効／無効、重要度、個別パラメータ）。 */
  | { type: "rules" }
  /** 診断コード別の重要度上書き設定（`check.severity`）。 */
  | { type: "severity" }
  /** フォーマッタのインデント設定（`fmt.indent`。スペース数または `"tab"`）。 */
  | { type: "indent" }
);

const audioOn = (s: ProjectSettings) => s.build?.mobile?.audio !== undefined;
const imagesOn = (s: ProjectSettings) => s.build?.mobile?.images !== undefined;
const steamOn = (s: ProjectSettings) => s.build?.steam?.appId !== undefined;
const steamIntegration = (s: ProjectSettings) => steamOn(s) && s.build?.steam?.integration !== false;
const gameCenterOn = (s: ProjectSettings) => s.build?.gameCenter !== undefined;
const playGamesOn = (s: ProjectSettings) => s.build?.playGames !== undefined;
const macSignOn = (s: ProjectSettings) => !!s.build?.mac?.signIdentity;
const winPfxOn = (s: ProjectSettings) => !!s.build?.windows?.sign?.pfx;
const updateOn = (s: ProjectSettings) => !!s.build?.update?.url;
const installerOn = (s: ProjectSettings) => !!s.build?.windows?.installer;
const winSignOn = (s: ProjectSettings) => winPfxOn(s) || (s.build?.windows?.sign?.command?.length ?? 0) > 0;

/** セクション単位のフィールドグループ定義（`advanced: true` のグループはセクションごと「詳細設定」内に格納）。 */
const GROUPS: Record<SettingsPage, { id: string; fields: Field[]; advanced?: true }[]> = {
  basic: [
    {
      id: "work",
      fields: [
        { path: ["title"], label: L.title!, type: "text" },
        { path: ["author"], label: L.author!, type: "text" },
        { path: ["version"], label: L.version!, type: "text", placeholder: "1.0.0" },
        { path: ["screen", "width"], label: L.screenWidth!, type: "number", min: 1, placeholder: "1280" },
        { path: ["screen", "height"], label: L.screenHeight!, type: "number", min: 1, placeholder: "720" },
        { path: ["entry"], label: L.entry!, type: "text", targets: true },
        { path: ["titleScreen"], label: L.titleScreen!, type: "bool", default: true },
        { path: ["id"], label: L.id!, type: "text", confirm: P.idConfirm, advanced: true },
      ],
    },
    {
      id: "saves",
      fields: [
        { path: ["saves", "location"], label: L.savesLocation!, type: "select", options: [["", O.savesDefault!], ["user", O.savesUser!], ["portable", O.savesPortable!]] },
        { path: ["saves", "protect"], label: L.savesProtect!, type: "bool", default: false, advanced: true },
        { path: ["saves", "carryFrom"], label: L.savesCarryFrom!, type: "pairs", value: "string", keyPlaceholder: "my_game_demo", valuePlaceholder: L.savesCarryTitle!, advanced: true },
      ],
    },
    {
      id: "check",
      advanced: true,
      fields: [
        { path: ["check", "punctuation"], label: L.punctuation!, type: "punctuation" },
        { path: ["check", "rules"], label: L.rules!, type: "rules" },
        { path: ["check", "severity"], label: L.severity!, type: "severity" },
        { path: ["fmt", "indent"], label: L.formatIndent!, type: "indent" },
        { path: ["check", "variables"], label: L.checkVariables!, type: "select", options: [["", O.variablesAll!], ["declared", O.variablesDeclared!]] },
      ],
    },
    {
      id: "paths",
      advanced: true,
      fields: (
        [
          ["scenario", "scenario", "dir"],
          ["assets", "assets", "dir"],
          ["data", "data", "dir"],
          ["cast", "cast.json", "file"],
          ["lang", "lang", "dir"],
          ["voiceLock", "voice-lock.json", "file"],
          ["out", "dist", "dir"],
        ] as const
      ).map(([key, placeholder, browse]): Field => ({ path: ["paths", key], label: L[`paths_${key}`]!, type: "text", placeholder, browse })),
    },
    {
      id: "import",
      advanced: true,
      fields: [
        { path: ["import", "tyrano", "source"], label: L.importSource!, type: "text", browse: "dir" },
        { path: ["import", "tyrano", "profile"], label: L.importProfile!, type: "text", browse: "plugin" },
      ],
    },
  ],
  build: [
    {
      id: "app",
      fields: [
        { path: ["build", "icon"], label: L.icon!, type: "text", placeholder: "icon.png", preview: "icon", browse: "file" },
        { path: ["build", "winIcon"], label: L.winIcon!, type: "text", placeholder: "icon.ico", browse: "file" },
        { path: ["build", "resizable"], label: L.resizable!, type: "bool", default: true },
        { path: ["build", "onlyUsed"], label: L.onlyUsed!, type: "bool", default: false },
        { path: ["build", "encrypt"], label: L.encrypt!, type: "bool", default: false },
        { path: ["build", "browser", "encrypt"], label: L.browserEncrypt!, type: "bool", default: false },
        { path: ["build", "bundleId"], label: L.bundleId!, type: "text", placeholder: "com.example.game", advanced: true },
        { path: ["build", "executableName"], label: L.executableName!, type: "text", placeholder: "", advanced: true },
        { path: ["build", "asar"], label: L.asar!, type: "bool", default: true, advanced: true },
        { path: ["build", "exclude"], label: L.exclude!, type: "lines", browse: "asset", advanced: true },
        { path: ["build", "forbid"], label: L.forbid!, type: "lines", browse: "asset", advanced: true },
        { path: ["build", "browser", "studioOnlyPlugins"], label: L.browserStudioOnlyPlugins!, type: "lines", placeholder: "../studio-tools", advanced: true },
        { path: ["build", "subsetFonts", "files"], label: L.subsetFonts!, type: "lines", placeholder: "others/fonts/main.otf", browse: "asset", advanced: true },
        { path: ["build", "subsetFonts", "text"], label: L.subsetText!, type: "text", when: (s) => (s.build?.subsetFonts?.files?.length ?? 0) > 0, advanced: true },
        { path: ["build", "gpu"], label: L.gpu!, type: "select", options: [["", O.unset!], ["high-performance", O.gpuHigh!], ["default", O.gpuDefault!]], advanced: true },
        { path: ["build", "verifyWait"], label: L.verifyWait!, type: "number", min: 0, step: 100, placeholder: "2500", advanced: true },
        { path: ["build", "crashReport", "url"], label: L.crashReport!, type: "text", placeholder: "https://example.com/crash", advanced: true },
        { path: ["build", "feedback", "url"], label: L.feedback!, type: "text", placeholder: "https://example.com/feedback", advanced: true },
        { path: ["build", "analytics", "url"], label: L.analytics!, type: "text", placeholder: "https://example.com/analytics", advanced: true },
        { path: ["build", "sourcemap"], label: L.sourcemap!, type: "select", options: [["", O.sourcemapNone!], ["separate", O.sourcemapSeparate!], ["include", O.sourcemapInclude!]], advanced: true },
      ],
    },
    {
      id: "variants",
      advanced: true,
      fields: [{ path: ["build", "variants"], label: L.variants!, type: "variants" }],
    },
    {
      id: "signing",
      advanced: true,
      fields: [
        { path: ["build", "mac", "signIdentity"], label: L.macSignIdentity!, type: "text", placeholder: "Developer ID Application: Name (TEAMID)" },
        { path: ["build", "mac", "entitlements"], label: L.macEntitlements!, type: "text", placeholder: "entitlements.plist", when: macSignOn, browse: "file" },
        { path: ["build", "mac", "notaryProfile"], label: L.macNotaryProfile!, type: "text", when: macSignOn },
        { path: ["build", "mac", "notarize"], label: L.macNotarize!, type: "bool", default: true, when: macSignOn },
        { path: ["build", "windows", "sign", "pfx"], label: L.winPfx!, type: "text", placeholder: "certs/code-signing.pfx", browse: "file" },
        { path: ["build", "windows", "sign", "passwordEnv"], label: L.winPasswordEnv!, type: "text", placeholder: "LIMINALIA_WIN_PFX_PASSWORD", when: winPfxOn },
        { path: ["build", "windows", "sign", "command"], label: L.winSignCommand!, type: "lines", placeholder: "jsign\n--storetype\nTRUSTEDSIGNING\n{file}" },
        { path: ["build", "windows", "sign", "timestampUrl"], label: L.winTimestamp!, type: "text", placeholder: "http://timestamp.digicert.com", when: winPfxOn },
        { path: ["build", "windows", "sign", "ifMissing"], label: L.winIfMissing!, type: "select", options: [["", O.unset!], ["fail", O.signFail!], ["skip", O.signSkip!]], when: winSignOn },
      ],
    },
    {
      id: "update",
      advanced: true,
      fields: [
        { path: ["build", "update", "url"], label: L.updateUrl!, type: "text", placeholder: "https://example.com/game/update.json" },
        { path: ["build", "update", "checkOnStartup"], label: L.updateStartup!, type: "bool", default: true, when: updateOn },
        { path: ["build", "update", "steam"], label: L.updateSteam!, type: "bool", default: false, when: updateOn },
      ],
    },
    {
      id: "store",
      advanced: true,
      fields: [
        { path: ["build", "store", "products"], label: L.storeProducts!, type: "products" },
        { path: ["build", "store", "desktop", "module"], label: L.storeModule!, type: "text", placeholder: "plugins/gog/store.cjs", browse: "file" },
        { path: ["build", "store", "desktop", "options"], label: L.storeOptions!, type: "json", placeholder: '{ "clientId": "…" }', when: (s) => !!s.build?.store?.desktop?.module },
        { path: ["build", "store", "android", "libraries"], label: L.storeAndroidLibraries!, type: "lines", placeholder: "libs/billing-8.0.0.aar", browse: "file" },
        { path: ["build", "windows", "wrap"], label: L.winWrap!, type: "lines", placeholder: "drm-tool\n--in\n{file}" },
      ],
    },
    {
      id: "installer",
      advanced: true,
      fields: [
        { path: ["build", "windows", "installer"], label: L.installer!, type: "enable" },
        { path: ["build", "windows", "installer", "perMachine"], label: L.installerPerMachine!, type: "bool", default: false, when: installerOn },
        { path: ["build", "windows", "installer", "desktopShortcut"], label: L.installerDesktop!, type: "bool", default: true, when: installerOn },
        { path: ["build", "windows", "installer", "languages"], label: L.installerLanguages!, type: "lines", placeholder: "ja\nen", when: installerOn },
      ],
    },
    {
      id: "mobile",
      advanced: true,
      fields: [
        { path: ["build", "buildNumber"], label: L.buildNumber!, type: "number", min: 1 },
        { path: ["build", "ios", "team"], label: L.iosTeam!, type: "text" },
        { path: ["build", "ios", "privacyManifest"], label: L.iosPrivacyManifest!, type: "text", placeholder: "PrivacyInfo.xcprivacy", browse: "file" },
        { path: ["build", "android", "keystore"], label: L.androidKeystore!, type: "text", browse: "file" },
        { path: ["build", "android", "alias"], label: L.androidAlias!, type: "text" },
        { path: ["build", "android", "storePasswordEnv"], label: L.androidStorePassword!, type: "text" },
        { path: ["build", "android", "keyPasswordEnv"], label: L.androidKeyPassword!, type: "text" },
        { path: ["build", "mobile", "audio", "format"], label: L.audioFormat!, type: "select", options: [["", O.noCompress!], ["m4a", "AAC"], ["opus", "Opus"]] },
        { path: ["build", "mobile", "audio", "bitrate"], label: L.audioBitrate!, type: "text", placeholder: "64k", when: audioOn },
        { path: ["build", "mobile", "audio", "folders"], label: L.audioFolders!, type: "lines", placeholder: "bgm\nsound\nvoice", when: audioOn, browse: "assetdir" },
        { path: ["build", "mobile", "images", "format"], label: L.imageFormat!, type: "select", options: [["", O.noCompress!], ["webp", "WebP"]] },
        { path: ["build", "mobile", "images", "quality"], label: L.imageQuality!, type: "number", min: 0, max: 100, placeholder: "80", when: imagesOn },
        { path: ["build", "mobile", "images", "folders"], label: L.imageFolders!, type: "lines", placeholder: "backgrounds\nfgimage\nimage", when: imagesOn, browse: "assetdir" },
      ],
    },
    {
      // モバイルの実績連携（Game Center・Google Play Games）
      id: "mobileAchievements",
      advanced: true,
      fields: [
        { path: ["build", "gameCenter"], label: L.gameCenter!, type: "enable" },
        { path: ["build", "gameCenter", "achievements"], label: L.gameCenterAchievements!, type: "pairs", value: "string", keyPlaceholder: "@achieve", valuePlaceholder: "Game Center ID", when: gameCenterOn },
        { path: ["build", "playGames"], label: L.playGames!, type: "enable" },
        { path: ["build", "playGames", "appId"], label: L.playGamesAppId!, type: "text", placeholder: "1234567890", when: playGamesOn },
        { path: ["build", "playGames", "achievements"], label: L.playGamesAchievements!, type: "pairs", value: "string", keyPlaceholder: "@achieve", valuePlaceholder: "CgkI…", when: playGamesOn },
        { path: ["build", "playGames", "libraries"], label: L.playGamesLibraries!, type: "lines", placeholder: "libs/play-services-games-v2-21.0.0.aar", when: playGamesOn, browse: "file" },
      ],
    },
    {
      id: "steam",
      advanced: true,
      fields: [
        { path: ["build", "steam", "appId"], label: L.steamAppId!, type: "number", min: 1 },
        { path: ["build", "steam", "integration"], label: L.steamIntegration!, type: "bool", default: true, when: steamOn },
        { path: ["build", "steam", "achievements"], label: L.steamAchievements!, type: "pairs", value: "string", keyPlaceholder: "@achieve", valuePlaceholder: "API", when: steamIntegration },
        { path: ["build", "steam", "stats"], label: L.steamStats!, type: "pairs", value: "string", keyPlaceholder: "@achieve-progress", valuePlaceholder: "API", when: steamIntegration },
        { path: ["build", "steam", "depots"], label: L.steamDepots!, type: "pairs", value: "number", keyPlaceholder: "windows", valuePlaceholder: L.steamDepotId!, when: steamOn },
        { path: ["build", "steam", "variants"], label: L.steamVariants!, type: "pairs", value: "number", keyPlaceholder: "demo", valuePlaceholder: "App ID", when: steamOn },
        { path: ["build", "steam", "workshop"], label: L.steamWorkshop!, type: "bool", default: false, when: steamIntegration },
        { path: ["build", "steam", "input", "actionSet"], label: L.steamInputSet!, type: "text", placeholder: "InGameControls", when: steamIntegration },
        { path: ["build", "steam", "input", "actions"], label: L.steamInputActions!, type: "pairs", value: "string", keyPlaceholder: "confirm", valuePlaceholder: "a", when: steamIntegration },
      ],
    },
  ],
};

export interface SettingsFormContext {
  /** 編集対象のプロジェクト設定オブジェクト（ミュータブルに直接更新される）。 */
  settings: ProjectSettings;
  /** 設定値変更時の通知コールバック（デバウンス保存の予約用）。 */
  changed(): void;
  /** 表示条件（`when`）の変化等でフィールド構成が変わった際にフォーム全体を再構築するコールバック。 */
  rerender(): void;
  /** ジャンプ先候補（ファイル／ラベル）を提供する `<datalist>` 要素の ID。 */
  targetsId: string;
  /** プロジェクト相対パスからアイコン画像のプレビュー URL を解決する。 */
  iconUrl(path: string): string;
  /** `browse` 指定フィールドに対するパスピッカー設定を返す（未提供環境では選択ボタンを表示しない）。 */
  browse?(kind: SettingsBrowseKind): { source: PathChoices; map?(path: string): string };
  /** 基本設定セクション群と「詳細設定」折りたたみの間に差し込む追加セクション要素（収録用の台本エクスポートなど）。 */
  beforeAdvanced?: HTMLElement[];
  /** 「詳細設定」アコーディオンの開閉状態保持と開閉変更通知コールバック（再描画時も開閉状態を維持）。 */
  advancedOpen?: boolean;
  advancedToggled?(open: boolean): void;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function get(root: unknown, path: readonly string[]): unknown {
  let v = root;
  for (const k of path) v = isObj(v) ? v[k] : undefined;
  return v;
}

/** ネストしたパスへ値を書き込む（`undefined` 指定時はキーを削除し、空になった親オブジェクトも再帰的に除去する）。 */
function put(root: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const [head, ...rest] = path;
  if (head === undefined) return;
  if (rest.length === 0) {
    if (value === undefined) delete root[head];
    else root[head] = value;
    return;
  }
  const child = isObj(root[head]) ? { ...(root[head] as Record<string, unknown>) } : {};
  put(child, rest, value);
  if (Object.keys(child).length === 0) delete root[head];
  else root[head] = child;
}

/** マージ競合解決 UI 等向けに、`liminalia.json` のプロパティパスに対応する設定項目ラベルを返す（該当なしの場合はドット連結パス）。 */
export function settingsPathLabel(path: readonly string[]): string {
  for (const page of Object.values(GROUPS)) for (const g of page) for (const f of g.fields) if (f.path.every((k, i) => path[i] === k)) return f.label;
  return path.join(".");
}

type Setter = (path: readonly string[], value: unknown, rerender?: boolean) => void;

/**
 * プロジェクト設定フォームのセクション要素配列を構築する（基本設定またはビルド設定）。
 * 各入力コントロールは初期値で一度だけ構築され、条件分岐等で表示欄が変わる場合は `ctx.rerender()` で全体を再構築する。
 * 呼び出し元（`project-view.tsx` の Memo）の `Owner` 配下で生成しつつ、内部の不要なリアクティブ追跡は `untrack` で切る。
 */
export function settingsGroups(page: SettingsPage, ctx: SettingsFormContext): HTMLElement[] {
  return untrack(() => settingsGroupsView(page, ctx));
}

function settingsGroupsView(page: SettingsPage, ctx: SettingsFormContext): HTMLElement[] {
  const s = ctx.settings as Record<string, unknown>;
  const set: Setter = (path, value, rerender = false) => {
    // 新規に Steam App ID を設定した場合は配信専用（`integration: false`）を初期値とし、既存プロジェクトの省略設定は変更しない
    if (path.join(".") === "build.steam.appId") {
      if (value !== undefined && get(s, ["build", "steam"]) === undefined) put(s, ["build", "steam", "integration"], false);
      if (value === undefined) put(s, ["build", "steam", "integration"], undefined);
    }
    if (path.join(".") === "build.steam.integration") rerender = true;
    put(s, path, value);
    // 解像度変更時は `width` と `height` の両フィールドが常に揃ったオブジェクトとして書き込む
    if (path[0] === "screen" && isObj(s.screen)) s.screen = { width: 1280, height: 720, ...s.screen };
    // Windows インストーラの詳細項目をすべて空に戻した場合も、インストーラ作成自体は `true` のまま維持する
    if (path.length > 3 && path[1] === "windows" && path[2] === "installer" && get(s, ["build", "windows", "installer"]) === undefined) put(s, ["build", "windows", "installer"], true);
    ctx.changed();
    if (rerender) ctx.rerender();
  };
  /** 1 フィールド分の行要素を構築する（単一入力は `<label>` で紐づけ、複数入力の複合フィールドは `<div class="proj-group">` でまとめる）。 */
  const row = (f: Field) => {
    const id = `ps-${f.path.join("-")}`;
    const single = f.type !== "pairs" && f.type !== "variants" && f.type !== "products" && f.type !== "punctuation" && f.type !== "rules" && f.type !== "severity";
    return (
      <div class="proj-field" data-path={f.path.join(".")}>
        {single ? (
          <label class="proj-label" for={id}>
            {f.label}
          </label>
        ) : (
          <span class="proj-label" id={`${id}-label`}>
            {f.label}
          </span>
        )}
        {control(f, get(s, f.path), set, ctx, id)}
      </div>
    );
  };
  const shown = (f: Field) => !f.when || f.when(ctx.settings);
  const section = (id: string, fields: Field[]) =>
    (
      <section class="proj-section is-settings">
        <div class="proj-section-head">
          <h3>{P.settingsGroups[id]!}</h3>
        </div>
        {fields.map(row)}
      </section>
    ) as HTMLElement;
  const plain = GROUPS[page].filter((g) => !g.advanced).map((g) => ({ id: g.id, fields: g.fields.filter((f) => shown(f) && !f.advanced) }));
  // 「詳細設定」領域: `advanced: true` のグループ全体および通常グループ内の `advanced` 個別フィールドをグループ見出し付きでまとめる
  const advanced = GROUPS[page].map((g) => ({ id: g.id, fields: g.fields.filter((f) => shown(f) && (g.advanced || f.advanced)) })).filter((g) => g.fields.length > 0);
  const out = plain.filter((g) => g.fields.length > 0).map((g) => section(g.id, g.fields));
  if (ctx.beforeAdvanced) out.push(...ctx.beforeAdvanced);
  if (advanced.length > 0) {
    const title = page === "build" ? P.buildAdvanced : P.advanced;
    const note = page === "build" ? P.buildAdvancedNote : P.advancedNote;
    out.push(
      (
        <details class="proj-advanced" open={ctx.advancedOpen === true} onToggle={(e) => ctx.advancedToggled?.(e.currentTarget.open)}>
          <summary>
            <span class="proj-advanced-title">{title}</span>
            <span class="proj-soft">{note}</span>
          </summary>
          {advanced.map((g) => section(g.id, g.fields))}
        </details>
      ) as HTMLElement,
    );
  }
  return out;
}

/** `<select>` 内の `<option>` 要素群を生成し、現在値を選択状態にする。 */
function options(list: readonly (readonly [string, string])[], current: string) {
  return (
    <For each={list}>
      {([v, label]) => (
        <option value={v} selected={v === current}>
          {label}
        </option>
      )}
    </For>
  );
}

/** アイコン画像のサムネイルプレビュー付きテキスト入力欄（読み込み失敗時は未検出メッセージを表示）。 */
function iconTextControl(f: Extract<Field, { type: "text" }>, value: unknown, set: Setter, ctx: SettingsFormContext, id: string) {
  const urlOf = (path: string) => (path ? ctx.iconUrl(path) : undefined);
  const [src, setSrc] = createSignal<string | undefined>(urlOf(typeof value === "string" ? value : ""));
  const [imgHidden, setImgHidden] = createSignal(true);
  const [missingHidden, setMissingHidden] = createSignal(true);
  const show = (path: string) => {
    setImgHidden(true);
    setMissingHidden(true);
    setSrc(urlOf(path));
  };
  return (
    <div class="proj-icon-field">
      {textInput(f, value, set, id, show)}
      <img
        class="proj-icon-preview"
        alt=""
        hidden={imgHidden()}
        src={src()}
        onLoad={() => {
          setImgHidden(false);
          setMissingHidden(true);
        }}
        onError={() => {
          setImgHidden(true);
          setMissingHidden(false);
        }}
      />
      <span class="proj-icon-missing" hidden={missingHidden()}>
        {P.iconMissing}
      </span>
    </div>
  );
}

function textInput(f: Extract<Field, { type: "text" }>, value: unknown, set: Setter, id: string, show?: (path: string) => void) {
  return (
    <input
      type="text"
      id={id}
      value={typeof value === "string" ? value : ""}
      placeholder={f.placeholder ?? ""}
      list={f.targets ? "proj-targets" : undefined}
      onChange={async (e) => {
        const input = e.currentTarget;
        const v = input.value.trim();
        if (f.confirm && v !== (value ?? "") && !(await askConfirm(f.confirm))) {
          input.value = typeof value === "string" ? value : "";
          return;
        }
        set(f.path, v === "" ? undefined : v);
        show?.(v);
      }}
    />
  );
}

/** 項目削除用の「×」アイコンボタンを生成する。 */
function removeButton(run: () => void) {
  return (
    <button type="button" class="ghost" aria-label={P.remove} onClick={run}>
      <Icon name="close" />
    </button>
  );
}

function control(f: Field, value: unknown, set: Setter, ctx: SettingsFormContext, id: string): JSX.Element {
  /** `browse` 指定のあるフィールドにフォルダ／アセット選択ボタンを付加する。 */
  const browsed = (el: JSX.Element): JSX.Element => {
    const b = f.browse && ctx.browse?.(f.browse);
    return b ? withPathPicker(el, b.source, b.map) : el;
  };
  switch (f.type) {
    case "text":
      return browsed(f.preview ? iconTextControl(f, value, set, ctx, id) : textInput(f, value, set, id));
    case "number":
      return (
        <input
          type="number"
          id={id}
          value={typeof value === "number" ? String(value) : ""}
          placeholder={f.placeholder ?? ""}
          min={f.min}
          max={f.max}
          step={f.step ?? 1}
          onChange={(e) => {
            const v = e.currentTarget.value.trim();
            set(f.path, v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v), true);
          }}
        />
      );
    case "bool":
      return <input type="checkbox" id={id} checked={typeof value === "boolean" ? value : f.default} onChange={(e) => set(f.path, e.currentTarget.checked === f.default ? undefined : e.currentTarget.checked)} />;
    case "enable":
      return <input type="checkbox" id={id} checked={value !== undefined && value !== false} onChange={(e) => set(f.path, e.currentTarget.checked ? (isObj(value) ? value : true) : undefined, true)} />;
    case "select": {
      // 圧縮フォーマットを「なし」に戻した場合は親オブジェクトの設定ごと削除する
      const parent = f.path.at(-1) === "format" ? f.path.slice(0, -1) : null;
      return (
        <select
          id={id}
          onChange={(e) => {
            const v = e.currentTarget.value;
            if (v === "" && parent) set(parent, undefined, true);
            else set(f.path, v === "" ? undefined : v, true);
          }}
        >
          {options(f.options, String(value ?? ""))}
        </select>
      );
    }
    case "lines":
      return browsed(
        <textarea
          class="proj-textarea"
          id={id}
          rows={3}
          placeholder={f.placeholder ?? ""}
          spellcheck={false}
          defaultValue={Array.isArray(value) ? value.join("\n") : ""}
          onChange={(e) => {
            const lines = e.currentTarget.value.split("\n").map((x) => x.trim()).filter((x) => x !== "");
            set(f.path, lines.length > 0 ? lines : undefined);
          }}
        />,
      );
    case "variants": {
      const all = (isObj(value) ? value : {}) as Record<string, { forbid?: string[]; exclude?: string[]; contentFilter?: boolean }>;
      const write = (next: Record<string, unknown>) => set(f.path, Object.keys(next).length > 0 ? next : undefined, true);
      const lines = (v: string[] | undefined) => (v ?? []).join("\n");
      const parse = (s: string) => {
        const l = s.split("\n").map((x) => x.trim()).filter(Boolean);
        return l.length > 0 ? l : undefined;
      };
      // バリアントの差し替え・除外アセット欄からもアセットピッカーを開けるようにする
      const assetBrowse = ctx.browse?.("asset");
      const wrapBrowse = (el: JSX.Element): JSX.Element => (assetBrowse ? withPathPicker(el, assetBrowse.source) : el);
      let name!: HTMLInputElement;
      return (
        <div class="proj-pairs" role="group" aria-labelledby={`${id}-label`}>
          <For each={Object.entries(all)}>
            {([key, v]) => {
              let forbid!: HTMLTextAreaElement;
              let exclude!: HTMLTextAreaElement;
              let filter!: HTMLInputElement;
              const update = () => write({ ...all, [key]: { ...(parse(forbid.value) ? { forbid: parse(forbid.value) } : {}), ...(parse(exclude.value) ? { exclude: parse(exclude.value) } : {}), ...(filter.checked ? { contentFilter: true } : {}) } });
              const rest = { ...all };
              delete rest[key];
              return (
                <div class="proj-variant">
                  <div class="proj-pair">
                    <strong>{key}</strong>
                    <label class="proj-inline">
                      <input type="checkbox" checked={v.contentFilter === true} ref={(el) => (filter = el)} onChange={update} />
                      {L.variantFilter!}
                    </label>
                    {removeButton(() => write(rest))}
                  </div>
                  {wrapBrowse(<textarea class="proj-textarea" rows={2} placeholder={L.variantForbid!} defaultValue={lines(v.forbid)} ref={(el) => (forbid = el)} onChange={update} />)}
                  {wrapBrowse(<textarea class="proj-textarea" rows={2} placeholder={L.variantExclude!} defaultValue={lines(v.exclude)} ref={(el) => (exclude = el)} onChange={update} />)}
                </div>
              );
            }}
          </For>
          <div class="proj-pair">
            <input type="text" placeholder="allages" ref={(el) => (name = el)} />
            <button
              type="button"
              onClick={() => {
                const n = name.value.trim();
                if (/^[A-Za-z0-9_-]+$/.test(n) && !all[n]) write({ ...all, [n]: {} });
              }}
            >
              {`＋ ${P.add}`}
            </button>
          </div>
        </div>
      );
    }
    case "json":
      return (
        <textarea
          class="proj-textarea"
          id={id}
          rows={3}
          placeholder={f.placeholder ?? ""}
          spellcheck={false}
          defaultValue={isObj(value) ? JSON.stringify(value, null, 2) : ""}
          onChange={(e) => {
            const area = e.currentTarget;
            const text = area.value.trim();
            if (text === "") return set(f.path, undefined);
            try {
              const parsed = JSON.parse(text) as unknown;
              if (!isObj(parsed)) throw new Error();
              area.removeAttribute("aria-invalid");
              set(f.path, parsed);
            } catch {
              // 有効な JSON オブジェクトとしてパースできない入力中は保存を保留し、`aria-invalid` でエラー表示する
              area.setAttribute("aria-invalid", "true");
            }
          }}
        />
      );
    case "products": {
      type Product = Record<string, string | number>;
      const all = (isObj(value) ? value : {}) as Record<string, Product>;
      const write = (next: Record<string, Product>) => set(f.path, Object.keys(next).length > 0 ? next : undefined, true);
      // `ios`, `android`, `steam` 以外のカスタムストア ID は `ストア名=ID` のカンマ／読点区切り形式で編集する
      const others = (p: Product) =>
        Object.entries(p)
          .filter(([k]) => !["ios", "android", "steam"].includes(k))
          .map(([k, v]) => `${k}=${v}`)
          .join(", ");
      let name!: HTMLInputElement;
      return (
        <div class="proj-pairs" role="group" aria-labelledby={`${id}-label`}>
          <For each={Object.entries(all)}>
            {([key, p]) => {
              let ios!: HTMLInputElement;
              let android!: HTMLInputElement;
              let steam!: HTMLInputElement;
              let other!: HTMLInputElement;
              const update = () => {
                const next: Product = {};
                if (ios.value.trim()) next.ios = ios.value.trim();
                if (android.value.trim()) next.android = android.value.trim();
                if (steam.value.trim() && Number.isInteger(Number(steam.value))) next.steam = Number(steam.value);
                for (const part of other.value.split(/[、,]/)) {
                  const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/.exec(part);
                  if (m && !["ios", "android", "steam"].includes(m[1]!)) next[m[1]!] = m[2]!;
                }
                write({ ...all, [key]: next });
              };
              const rest = { ...all };
              delete rest[key];
              return (
                <div class="proj-variant">
                  <div class="proj-pair">
                    <strong>{key}</strong>
                    {removeButton(() => write(rest))}
                  </div>
                  <div class="proj-pair">
                    <input type="text" value={String(p.ios ?? "")} placeholder={L.productIos!} ref={(el) => (ios = el)} onChange={update} />
                    <input type="text" value={String(p.android ?? "")} placeholder={L.productAndroid!} ref={(el) => (android = el)} onChange={update} />
                  </div>
                  <div class="proj-pair">
                    <input type="number" value={p.steam === undefined ? "" : String(p.steam)} placeholder={L.productSteam!} ref={(el) => (steam = el)} onChange={update} />
                    <input type="text" value={others(p)} placeholder={L.productOthers!} ref={(el) => (other = el)} onChange={update} />
                  </div>
                </div>
              );
            }}
          </For>
          <div class="proj-pair">
            <input type="text" placeholder="full" ref={(el) => (name = el)} />
            <button
              type="button"
              onClick={() => {
                const n = name.value.trim();
                if (/^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(n) && !all[n]) write({ ...all, [n]: {} });
              }}
            >
              {`＋ ${P.add}`}
            </button>
          </div>
        </div>
      );
    }
    case "punctuation": {
      // 全項目オンなら未設定（`undefined`）、全項目オフなら `false`、一部オフなら `{ off: [...] }` として保存する
      const off = new Set(value === false ? PUNCTUATION_CODES : isObj(value) && Array.isArray(value.off) ? (value.off as string[]) : []);
      const boxes: HTMLInputElement[] = [];
      const changed = () => {
        const left = boxes.filter((b) => !b.checked).map((b) => b.dataset.code!);
        set(f.path, left.length === 0 ? undefined : left.length === PUNCTUATION_CODES.length ? false : { off: left });
      };
      return (
        <div class="proj-checks" role="group" aria-labelledby={`${id}-label`}>
          <For each={PUNCTUATION_CODES}>
            {(code) => (
              <label class="proj-inline">
                <input type="checkbox" checked={!off.has(code)} data-code={code} ref={(el) => boxes.push(el)} onChange={changed} />
                {O[`punct:${code}`] ?? code}
              </label>
            )}
          </For>
        </div>
      );
    }
    case "rules": {
      type Rule = Record<string, unknown> & { rule: string };
      const list = (Array.isArray(value) ? value : []).filter((r): r is Rule => isObj(r) && typeof r.rule === "string");
      const write = (next: Rule[]) => set(f.path, next.length > 0 ? next : undefined, true);
      return (
        <div class="proj-pairs proj-rules" role="group" aria-labelledby={`${id}-label`}>
          <For each={PROJECT_RULES}>{(name) => ruleRow(name, list, write)}</For>
        </div>
      );
    }
    case "severity": {
      const LEVELS = ["off", "info", "warning", "error"] as const;
      const entries = Object.entries(isObj(value) ? value : {});
      const write = (next: [string, unknown][]) => set(f.path, next.length > 0 ? Object.fromEntries(next) : undefined, true);
      const levelOptions = (selected: string) => options(LEVELS.map((l) => [l, O[`level:${l}`] ?? l] as const), selected);
      // エンジンの全診断コードを補完候補にする `<datalist>` ID
      const listId = "proj-diagnostic-codes";
      let key!: HTMLInputElement;
      let level!: HTMLSelectElement;
      return (
        <div class="proj-pairs proj-severity" role="group" aria-labelledby={`${id}-label`}>
          <datalist id={listId}>
            <For each={Object.keys(DIAGNOSTIC_CODES_EN).sort()}>{(c) => <option value={c} />}</For>
          </datalist>
          <For each={entries}>
            {([code, lv], i) => (
              <div class="proj-pair">
                <span class="mono">{code}</span>
                <select aria-label={code} onChange={(e) => write(entries.map((x, j) => (j === i() ? [code, e.currentTarget.value] : x)))}>
                  {levelOptions(String(lv))}
                </select>
                {removeButton(() => write(entries.filter((_, j) => j !== i())))}
              </div>
            )}
          </For>
          <div class="proj-pair">
            <input type="text" class="mono" placeholder={O.severityCode!} aria-label={O.severityCode!} list={listId} spellcheck={false} ref={(el) => (key = el)} />
            <select aria-label={O.severityCode!} ref={(el) => (level = el)}>
              {levelOptions("off")}
            </select>
            <button
              type="button"
              onClick={() => {
                const code = key.value.trim();
                if (!/^[a-z][a-z0-9-]*$/.test(code)) return;
                write([...entries.filter(([k]) => k !== code), [code, level.value]]);
              }}
            >
              {`＋ ${P.add}`}
            </button>
          </div>
        </div>
      );
    }
    case "indent": {
      const current = value === "tab" ? "tab" : typeof value === "number" ? String(value) : "";
      return (
        <select
          id={id}
          onChange={(e) => {
            const v = e.currentTarget.value;
            set(f.path, v === "" ? undefined : v === "tab" ? "tab" : Number(v));
          }}
        >
          {options(
            [
              ["", O.indentKeep!],
              ["2", O.indent2!],
              ["4", O.indent4!],
              ["tab", O.indentTab!],
            ],
            current,
          )}
        </select>
      );
    }
    case "pairs": {
      const entries = Object.entries(isObj(value) ? value : {});
      const write = (next: [string, unknown][]) => set(f.path, next.length > 0 ? Object.fromEntries(next) : undefined, true);
      const parse = (v: string) => (f.value === "number" ? (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v)) : v.trim() === "" ? null : v.trim());
      const type = f.value === "number" ? "number" : "text";
      let newKey!: HTMLInputElement;
      let newVal!: HTMLInputElement;
      return (
        <div class="proj-pairs" role="group" aria-labelledby={`${id}-label`}>
          <For each={entries}>
            {([k, v], i) => {
              let key!: HTMLInputElement;
              let val!: HTMLInputElement;
              const update = () => {
                const name = key.value.trim();
                const parsed = parse(val.value);
                if (name === "" || parsed === null) return;
                write(entries.map((e, j) => (j === i() ? [name, parsed] : e)));
              };
              return (
                <div class="proj-pair">
                  <input type="text" value={k} placeholder={f.keyPlaceholder} ref={(el) => (key = el)} onChange={update} />
                  <input type={type} value={String(v)} placeholder={f.valuePlaceholder} ref={(el) => (val = el)} onChange={update} />
                  {removeButton(() => write(entries.filter((_, j) => j !== i())))}
                </div>
              );
            }}
          </For>
          <div class="proj-pair">
            <input type="text" placeholder={f.keyPlaceholder} ref={(el) => (newKey = el)} />
            <input type={type} placeholder={f.valuePlaceholder} ref={(el) => (newVal = el)} />
            <button
              type="button"
              onClick={() => {
                const name = newKey.value.trim();
                const parsed = parse(newVal.value);
                if (name === "" || parsed === null) return;
                write([...entries.filter(([k]) => k !== name), [name, parsed]]);
              }}
            >
              {`＋ ${P.add}`}
            </button>
          </div>
        </div>
      );
    }
  }
}

/** 演出チェックルール 1 件分の設定行（無効時はチェックボックスのみ表示し、有効時に重要度と個別パラメータ欄を展開する）。 */
function ruleRow(name: string, list: readonly (Record<string, unknown> & { rule: string })[], write: (next: (Record<string, unknown> & { rule: string })[]) => void) {
  type Rule = Record<string, unknown> & { rule: string };
  const current = list.find((r) => r.rule === name);
  const title = O[`rule:${name}`] ?? name;
  const update = (patch: Record<string, unknown>) => write(list.map((r) => (r.rule === name ? (Object.fromEntries(Object.entries({ ...r, ...patch }).filter(([, v]) => v !== undefined)) as Rule) : r)));
  const head = (
    <label class="proj-inline">
      <input type="checkbox" checked={!!current} onChange={(e) => write(e.currentTarget.checked ? [...list, { rule: name, ...(name === "appearance-era" ? { eras: {} } : {}) }] : list.filter((r) => r.rule !== name))} />
      {title}
    </label>
  );
  if (!current) return <div class="proj-rule">{head}</div>;
  // ルール個別パラメータ（コマンド名や許可立ち絵セットはカンマ／読点区切り、`eras` は JSON オブジェクト形式）
  const listInput = (key: "commands" | "allow", placeholder: string) => (
    <input
      type="text"
      value={Array.isArray(current[key]) ? (current[key] as string[]).join(", ") : ""}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => {
        const items = e.currentTarget.value.split(/[、,]/).map((x) => x.trim()).filter(Boolean);
        update({ [key]: items.length > 0 ? items : undefined });
      }}
    />
  );
  return (
    <div class="proj-rule">
      <div class="proj-rule-head">
        {head}
        <select aria-label={`${title} ${L.severity}`} onChange={(e) => update({ severity: e.currentTarget.value === "warning" ? undefined : e.currentTarget.value })}>
          {options(
            (["warning", "error", "info"] as const).map((l) => [l, O[`level:${l}`] ?? l] as const),
            String(current.severity ?? "warning"),
          )}
        </select>
      </div>
      {name === "fade-before-file-jump" ? listInput("commands", O.ruleCommands!) : null}
      {name === "no-pov-sprite" ? listInput("allow", O.ruleAllow!) : null}
      {name === "appearance-era" ? (
        <textarea
          class="proj-textarea"
          rows={2}
          placeholder={O.ruleEras!}
          aria-label={O.ruleEras!}
          spellcheck={false}
          defaultValue={isObj(current.eras) ? JSON.stringify(current.eras) : ""}
          onChange={(e) => {
            const eras = e.currentTarget;
            try {
              const parsed = JSON.parse(eras.value.trim() || "{}") as unknown;
              if (!isObj(parsed)) throw new Error();
              eras.removeAttribute("aria-invalid");
              update({ eras: parsed });
            } catch {
              // 有効な JSON オブジェクトでない間は保存せず `aria-invalid` でエラー表示する
              eras.setAttribute("aria-invalid", "true");
            }
          }}
        />
      ) : null}
    </div>
  );
}
