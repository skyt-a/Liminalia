/**
 * プラグインの「はじめに」ガイドおよび詳細ページのスキーマ定義（プラグインフォルダ内の guide/guide.json）。
 * 公式プラグインは liminalia-plugin リポジトリの plugins/<id>/guide/ に配置し、配布マニフェスト（.limplugin.json）にも同梱する。
 * 自作プラグインでも guide/guide.json を配置すれば同じ導入ガイドを表示できる。
 *
 * ガイド内容は信頼されない外部データとして扱う。ステップ種別と自動判定は固定語彙に限定し、テキストはプレーン文字列として描画、パスはプロジェクト内相対、
 * リンクは https のみ許可する。画像は guide/ 配下のファイルのみを許可し、Studio UI には data: URL に変換して渡す。
 * 先頭ステップ「再起動して読み込む」は Studio 側が常に自動挿入する（guide.json には記述しない）。
 */

/** 日英ローカライズ文字列。 */
export interface GuideText {
  ja: string;
  en: string;
}

/**
 * ガイドステップの種別。
 * - view: Studio 内の画面を開く（「開く」・「場所を表示」）。view は対象画面 ID
 * - command: シナリオへ行を挿入する（「シナリオに追加」・「コピー」）。対象コマンドがシナリオ内で使用されていれば完了
 * - file: ファイルを配置する（「フォルダを開く」・「もう一度確認」）。path にファイルが存在すれば完了
 * - cli: ターミナルでコマンドを実行する（「コピー」）
 * - link: 外部 Web ページを開く（https のみ）
 * - task: ユーザー自身が手動で行う作業（「完了にする」チェックのみ）
 */
export type GuideStepKind = "view" | "command" | "file" | "cli" | "link" | "task";

export const GUIDE_STEP_KINDS: readonly GuideStepKind[] = ["view", "command", "file", "cli", "link", "task"];

export interface GuideStep {
  /** ステップ ID（完了状態の記録に使用。英小文字始まりで英小文字・数字・ハイフンのみ）。 */
  id: string;
  kind: GuideStepKind;
  title: GuideText;
  body?: GuideText;
  /** command: シナリオへ挿入する行（改行区切りで複数行可）。cli: ターミナルで実行するコマンド。 */
  code?: string;
  /** command: シナリオ内で使用されていれば完了とみなすコマンド名（@ なし。省略時は code 内の最初のコマンド）。 */
  uses?: string;
  /** view: 開く画面の ID（timeline、voices など）。 */
  view?: string;
  /** file: 配置先パス（プロジェクトルートからの相対パス。* によるワイルドカード指定可）。 */
  path?: string;
  /** file: 「フォルダを開く」で開くディレクトリ（省略時は path の * を含まない親ディレクトリ）。 */
  folder?: string;
  /** file: 配置対象の表示名（設定時は一覧に「Cubism Core が見つかりません」のように表示。省略時は非表示）。 */
  label?: GuideText;
  /** link: 開く外部 URL（https のみ）。 */
  url?: string;
  /** cli: コマンド引数用の入力欄定義（code 内の {名前} を入力値で置換し、未入力時は <欄名> を表示する）。 */
  inputs?: GuideInput[];
}

/** cli ステップの入力欄定義。text は自由入力欄、character はプロジェクト内キャラクターの選択欄。 */
export interface GuideInput {
  name: string;
  kind: "text" | "character";
  label: GuideText;
  /** 入力例（text 入力欄のプレースホルダー）。 */
  placeholder?: string;
}

/** 詳細ページに表示する画像 1 枚。file は guide/ からの相対パス。 */
export interface GuideImage {
  file: string;
  caption: GuideText;
}

/** 「できること」の項目 1 件。image は guide/ からの相対パス。 */
export interface GuideFeature {
  title: GuideText;
  body: GuideText;
  image?: string;
}

/**
 * コマンド一覧表の 1 行。@ 始まりのコマンド名は説明・例を省略すると本体のコマンド定義から補完する（定義がなければ非表示）。
 * lim サブコマンドなど本体コマンド定義にないものは説明を明記する。
 */
export interface GuideCommand {
  name: string;
  summary?: GuideText;
  example?: string;
  exampleEn?: string;
}

/** Studio UI に渡すコマンド一覧表の 1 行（説明補完済み）。 */
export interface ShownCommand {
  name: string;
  summary: GuideText;
  example?: string;
  exampleEn?: string;
}

export interface PluginGuide {
  schemaVersion: 1;
  /** プラグイン表示名（左ペインと見出し用。公式プラグインはカタログの name・nameEn と同一。省略時は package.json の name）。 */
  title?: GuideText;
  /** カタログ一覧カードに表示する 1 枚目画像のキャプション。 */
  caption?: GuideText;
  images?: GuideImage[];
  features?: GuideFeature[];
  steps: GuideStep[];
  /** 関連・入手先リンク一覧（https のみ）。 */
  links?: { title: GuideText; url: string }[];
  /** 注意事項・補足情報（配布条件やライセンスなど）。 */
  notes?: { title: GuideText; body: GuideText }[];
  commands?: GuideCommand[];
  /** 使用するデータファイルのパス一覧（プロジェクトルートからの相対パス）。 */
  data?: string[];
}

/** Studio UI へ渡す表示用ガイドデータ（画像を data: URL に変換し、コマンド表を補完したもの）。 */
export interface ShownGuide extends Omit<PluginGuide, "images" | "features" | "commands"> {
  images: { src: string; caption: GuideText }[];
  features: { title: GuideText; body: GuideText; image?: string }[];
  commands: ShownCommand[];
}

/** ステップの現在の達成状態。auto は自動判定で決定された状態（手動解除不可）、status は自動判定の詳細結果。 */
export interface GuideStepState {
  id: string;
  done: boolean;
  auto?: boolean;
  status?: GuideStatus;
}

/** 自動判定の詳細ステータス（表示文言は Studio 側の strings で解決する）。 */
export type GuideStatus =
  | { kind: "loaded"; ok: boolean }
  | { kind: "used"; ok: boolean }
  | { kind: "file"; count: number; glob: boolean };

/** GET /plugins/guide のレスポンス型。 */
export interface PluginGuideResult {
  spec: string;
  guide: ShownGuide;
  steps: GuideStepState[];
}

/** GET /plugins/guides の要素型（左ペインおよび一覧ボタンに表示する進捗サマリー）。 */
export interface PluginGuideSummary {
  spec: string;
  /** ガイドの表示タイトル（未指定時は package.json の name）。 */
  title?: GuideText;
  name: string;
  /** package.json のバージョン文字列。 */
  version: string;
  done: number;
  total: number;
  /** 未配置ファイルがある file ステップの対象名一覧（label が指定されているステップのみ）。 */
  missing: GuideText[];
}

/** Studio が先頭に自動追加する再起動ステップの ID。 */
export const RESTART_STEP = "restart";

const ID = /^[a-z][a-z0-9-]*$/;
const TEXT_MAX = 800;
const CODE_MAX = 2000;
const STEPS_MAX = 12;
/** guide/ 配下の画像相対パスの許容パターン（images/… など）。 */
const IMAGE_PATH = /^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.(?:webp|png|jpg|jpeg)$/;
/** プロジェクトルートからの相対パスの許容パターン（名前に * を使用可。`..`・絶対パス・隠しフォルダは不可）。 */
const PROJECT_PATH = /^(?:[A-Za-z0-9_*][A-Za-z0-9._*-]*\/)*[A-Za-z0-9_*][A-Za-z0-9._*-]*$/;

function fail(where: string, what: string): never {
  throw new Error(`guide.json の ${where}: ${what}`);
}

function obj(v: unknown, where: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(where, "オブジェクトで書いてください");
  return v as Record<string, unknown>;
}

function list(v: unknown, where: string, max: number): unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) fail(where, "配列で書いてください");
  if (v.length > max) fail(where, `${max} 個までです`);
  return v;
}

function str(v: unknown, where: string, max = TEXT_MAX): string {
  if (typeof v !== "string" || v.trim() === "") fail(where, "文字で書いてください");
  if (v.length > max) fail(where, `${max} 文字までです`);
  return v;
}

function text(v: unknown, where: string): GuideText {
  const o = obj(v, where);
  return { ja: str(o.ja, `${where}.ja`), en: str(o.en, `${where}.en`) };
}

function https(v: unknown, where: string): string {
  const s = str(v, where);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    fail(where, "URL として読めません");
  }
  if (url.protocol !== "https:") fail(where, "https の URL だけ使えます");
  return url.href;
}

function projectPath(v: unknown, where: string): string {
  const s = str(v, where, 300);
  if (!PROJECT_PATH.test(s) || s.split("/").some((seg) => seg === "." || seg === ".." || seg.startsWith("."))) fail(where, "プロジェクトのフォルダからのパスで書いてください");
  return s;
}

function imagePath(v: unknown, where: string): string {
  const s = str(v, where, 200);
  if (!IMAGE_PATH.test(s) || s.split("/").some((seg) => seg === "..")) fail(where, "guide/ の中の画像（webp、png、jpg）のパスで書いてください");
  return s;
}

/** command ステップの完了判定に使うコマンド名を返す（uses 指定値、または code 内の最初のコマンド）。 */
export function guideCommandName(step: Pick<GuideStep, "uses" | "code">): string | null {
  if (step.uses) return step.uses;
  for (const line of (step.code ?? "").split("\n")) {
    const m = /^\s*@([A-Za-z][\w-]*)/.exec(line);
    if (m) return m[1]!;
  }
  return null;
}

/** guide.json をパースしてスキーマを検証する（不正な場合は例外を投げる）。未知のプロパティは無視する。 */
export function parseGuide(raw: unknown): PluginGuide {
  const o = obj(raw, "全体");
  if (o.schemaVersion !== 1) fail("schemaVersion", "1 にしてください");
  const ids = new Set<string>();
  const steps = list(o.steps, "steps", STEPS_MAX).map((v, i): GuideStep => {
    const where = `steps[${i}]`;
    const s = obj(v, where);
    const id = str(s.id, `${where}.id`, 40);
    if (!ID.test(id) || id === "restart") fail(`${where}.id`, "英小文字で始め、英小文字、数字、- だけで書いてください（restart は使えません）");
    if (ids.has(id)) fail(`${where}.id`, `${id} が二つあります`);
    ids.add(id);
    const kind = s.kind as GuideStepKind;
    if (!GUIDE_STEP_KINDS.includes(kind)) fail(`${where}.kind`, `${GUIDE_STEP_KINDS.join("、")} のどれかにしてください`);
    const step: GuideStep = { id, kind, title: text(s.title, `${where}.title`), ...(s.body !== undefined ? { body: text(s.body, `${where}.body`) } : {}) };
    if (kind === "command" || kind === "cli") step.code = str(s.code, `${where}.code`, CODE_MAX);
    // ターミナルへコピーさせるコマンドは lim で始まる単一行のみ許可する（シェル連結・置換記号は禁止）
    if (kind === "cli" && !/^lim [^\n;&|`$\\]*$/.test(step.code!)) fail(`${where}.code`, "lim で始まる一行のコマンドで書いてください（; & | ` $ \\ は使えません）");
    if (kind === "command") {
      if (s.uses !== undefined) {
        const uses = str(s.uses, `${where}.uses`, 60);
        if (!/^[A-Za-z][\w-]*$/.test(uses)) fail(`${where}.uses`, "@ を付けないコマンドの名前で書いてください");
        step.uses = uses;
      }
      if (!guideCommandName(step)) fail(`${where}.code`, "@ で始まるコマンドの行を含めてください");
    }
    if (kind === "view") {
      const view = str(s.view, `${where}.view`, 40);
      if (!ID.test(view)) fail(`${where}.view`, "画面の id で書いてください");
      step.view = view;
    }
    if (kind === "file") {
      step.path = projectPath(s.path, `${where}.path`);
      if (s.folder !== undefined) step.folder = projectPath(s.folder, `${where}.folder`);
      if (step.folder?.includes("*")) fail(`${where}.folder`, "* は使えません");
      if (s.label !== undefined) step.label = text(s.label, `${where}.label`);
    }
    if (kind === "link") step.url = https(s.url, `${where}.url`);
    if (kind === "cli" && s.inputs !== undefined) {
      const names = new Set<string>();
      step.inputs = list(s.inputs, `${where}.inputs`, 4).map((v, j): GuideInput => {
        const at = `${where}.inputs[${j}]`;
        const o = obj(v, at);
        const name = str(o.name, `${at}.name`, 30);
        if (!ID.test(name) || names.has(name)) fail(`${at}.name`, "英小文字で始め、英小文字、数字、- だけで、ほかの欄と重ならない名前にしてください");
        names.add(name);
        if (o.kind !== "text" && o.kind !== "character") fail(`${at}.kind`, "text か character にしてください");
        return { name, kind: o.kind, label: text(o.label, `${at}.label`), ...(o.placeholder !== undefined ? { placeholder: str(o.placeholder, `${at}.placeholder`, 120) } : {}) };
      });
      const used = new Set([...step.code!.matchAll(/\{([a-z][a-z0-9-]*)\}/g)].map((m) => m[1]!));
      if ([...used].some((n) => !names.has(n)) || [...names].some((n) => !used.has(n))) fail(`${where}.inputs`, "code の {名前} と inputs の name をそろえてください");
    }
    return step;
  });
  if (steps.length === 0) fail("steps", "段を一つ以上書いてください");
  const guide: PluginGuide = { schemaVersion: 1, steps };
  if (o.title !== undefined) guide.title = text(o.title, "title");
  if (o.caption !== undefined) guide.caption = text(o.caption, "caption");
  const images = list(o.images, "images", 8).map((v, i) => {
    const im = obj(v, `images[${i}]`);
    return { file: imagePath(im.file, `images[${i}].file`), caption: text(im.caption, `images[${i}].caption`) };
  });
  if (images.length > 0) guide.images = images;
  const features = list(o.features, "features", 6).map((v, i) => {
    const f = obj(v, `features[${i}]`);
    return { title: text(f.title, `features[${i}].title`), body: text(f.body, `features[${i}].body`), ...(f.image !== undefined ? { image: imagePath(f.image, `features[${i}].image`) } : {}) };
  });
  if (features.length > 0) guide.features = features;
  const links = list(o.links, "links", 6).map((v, i) => {
    const l = obj(v, `links[${i}]`);
    return { title: text(l.title, `links[${i}].title`), url: https(l.url, `links[${i}].url`) };
  });
  if (links.length > 0) guide.links = links;
  const notes = list(o.notes, "notes", 4).map((v, i) => {
    const n = obj(v, `notes[${i}]`);
    return { title: text(n.title, `notes[${i}].title`), body: text(n.body, `notes[${i}].body`) };
  });
  if (notes.length > 0) guide.notes = notes;
  const commands = list(o.commands, "commands", 40).map((v, i): GuideCommand => {
    const where = `commands[${i}]`;
    const c = obj(v, where);
    const name = str(c.name, `${where}.name`, 120);
    if (c.summary === undefined && !/^@[A-Za-z][\w-]*$/.test(name)) fail(`${where}.summary`, "本体のコマンド（@名前）でなければ説明を書いてください");
    return {
      name,
      ...(c.summary !== undefined ? { summary: text(c.summary, `${where}.summary`) } : {}),
      ...(c.example !== undefined ? { example: str(c.example, `${where}.example`, 300) } : {}),
      ...(c.exampleEn !== undefined ? { exampleEn: str(c.exampleEn, `${where}.exampleEn`, 300) } : {}),
    };
  });
  if (commands.length > 0) guide.commands = commands;
  const data = list(o.data, "data", 10).map((v, i) => projectPath(v, `data[${i}]`));
  if (data.length > 0) guide.data = data;
  return guide;
}

/** シェルへ安全にそのまま渡せる文字列はそのまま返し、それ以外はシングルクォートで囲む（`~` 始まりはチルダ展開を効かせるため許容文字に含める）。 */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_\-./~:@%+=,]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** cli ステップの表示コマンド文字列を組み立てる。入力値（values）で `{名前}` を置換し、未入力欄は `<欄名>` のまま残す。 */
export function cliCode(step: Pick<GuideStep, "code" | "inputs">, values: Readonly<Record<string, string>> | null, en: boolean): string {
  const inputs = new Map((step.inputs ?? []).map((i) => [i.name, i]));
  return (step.code ?? "").replace(/\{([a-z][a-z0-9-]*)\}/g, (all, name: string) => {
    const value = values?.[name]?.trim();
    if (value) return shellQuote(value);
    const input = inputs.get(name);
    return input ? `<${en ? input.label.en : input.label.ja}>` : all;
  });
}

/** guide.json 内で参照されている画像ファイルパス一覧を出現順・重複なしで返す。 */
export function guideImageFiles(guide: PluginGuide): string[] {
  const files = [...(guide.images ?? []).map((im) => im.file), ...(guide.features ?? []).flatMap((f) => (f.image ? [f.image] : []))];
  return [...new Set(files)];
}

/** ガイド全体の進捗（先頭の「再起動して読み込む」を含む総ステップ数と完了数）を返す。 */
export function guideProgress(steps: readonly GuideStepState[]): { done: number; total: number } {
  return { done: steps.filter((s) => s.done).length, total: steps.length };
}
