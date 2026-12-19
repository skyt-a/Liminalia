import type { Argument, Diagnostic, Inline, Script, Statement } from "./ast.ts";
import { cgShown, redundantCgUnlocks, unlockOf, unshownCg } from "./cg.ts";
import type { ChapterInfo } from "./chapters.ts";
import { CORE_COMMANDS, createRegistry, type Registry } from "./registry.ts";

/**
 * おまけ（ギャラリー）の設定。liminalia.json の extra に定義し、タイトル画面の「おまけ」および @open-screen extra の画面に表示する。
 *
 * - cg: CG 鑑賞。images のいずれかを @cg-unlock または CG 解放対象のパラメータ（@bg など）で表示すると解放される。解放済みの差分画像のみ順番に閲覧できる
 * - cgAuto: CG の自動登録。シナリオで表示される指定フォルダ内の画像のうち cg に未登録のものを、1枚ずつ CG として追加する（expandExtra）
 * - replay: 回想。@replay-unlock id で解放し、target から再生して @replay-end または終端で元の画面に戻る
 * - music: 音楽鑑賞。@bgm で一度再生した楽曲を聴ける
 * - achievements: 実績。@achieve id で解放する。hidden が true の場合は解放までタイトルと説明を伏せる。goal を指定するとカウント型の実績になり、@achieve-progress で進捗を加算して goal に到達すると解放される。
 *   endings（エンディング種別）を指定すると、該当種別の到達済みエンディング数で進捗を更新する
 * - flowchart: フローチャート、エンディング一覧、既読率を表示する（シナリオから自動生成。true または { titles }）
 * - glossary: 用語集（TIPS）。本文に term または aliases が出現するか @glossary-unlock id の実行で解放し、本文中の該当語句にリンクを付けてクリック時に説明を表示する
 * - chapters: 章選択。target の最初のページに初めて到達した時点の状態をスナップショットとして保存・解放し、そこから再開できるようにする（synopsis はあらすじ）
 */
export interface ExtraConfig {
  cg?: ExtraCg[];
  cgAuto?: ExtraCgAuto;
  replay?: ExtraReplay[];
  music?: ExtraMusic[];
  achievements?: ExtraAchievement[];
  flowchart?: boolean | ExtraFlowchart;
  glossary?: ExtraGlossary[];
  chapters?: ExtraChapter[];
  /** 立ち絵の鑑賞対象キャラクター一覧。ゲーム内で表示済みの差分のみ閲覧できる。 */
  characters?: ExtraCharacter[];
  /** ムービー鑑賞の一覧（@movie で再生済みの動画を解放する）。 */
  movies?: ExtraMovie[];
  /** おまけ画面にエンディング一覧タブを表示するか（フローチャート上のエンディングのうち到達済みのもののみタイトルを表示する）。 */
  endings?: boolean;
}

export interface ExtraCharacter {
  /** キャラクター ID（cast.json の cast キー）。 */
  who: string;
  /** 一覧での表示名（省略時はキャラクター ID）。 */
  name?: string;
}

export interface ExtraMovie {
  /** 動画ファイルのパス（video フォルダからの相対パス。@movie で指定するファイル）。 */
  file: string;
  title?: string;
  /** サムネイル画像のパス（image フォルダからの相対パス）。 */
  thumb?: string;
  /** 字幕ファイルのパス（video フォルダからの相対パス、WebVTT 形式）。 */
  subtitles?: string;
}

export interface ExtraGlossary {
  id: string;
  /** 見出し語（本文に出現すると解放され、用語リンクが付く）。 */
  term: string;
  /** 読み仮名（一覧のソート順および見出しのルビに使用）。 */
  reading?: string;
  /** 別表記の一覧（本文に出現した場合も解放および用語リンクの対象になる）。 */
  aliases?: string[];
  description: string;
  /** 一覧表示時のグループ見出し。 */
  group?: string;
  /** 本文中の語句に用語リンクを付けるか（既定値 true。false の場合は解放のみ行う）。 */
  link?: boolean;
}

export interface ExtraChapter {
  /** 章の ID。title 省略時は liminalia.json の chapters にある同 ID の章タイトルを使用する。 */
  id: string;
  title: string;
  /** 章の開始位置（`ファイル` または `ファイル#ラベル`）。 */
  target: string;
  /** あらすじ。 */
  synopsis?: string;
  /** サムネイル画像のパス（backgrounds フォルダからの相対パス）。 */
  thumb?: string;
}

export interface ExtraFlowchart {
  /** シーン ID（"ファイル#ラベル"）からフローチャート上の表示タイトルへのマップ（未指定時はシーン冒頭の本文）。 */
  titles?: Record<string, string>;
}

export interface ExtraCg {
  id: string;
  title?: string;
  /** 一覧表示時のグループ見出し（章など）。同じ group を持つ項目を連続して並べる。 */
  group?: string;
  /** 章 ID（liminalia.json の chapters の id）。group 未指定時は該当する章の見出し（章番号またはタイトル）を group として使用する。 */
  chapter?: string;
  /** 説明文（シーンの補足など）。 */
  description?: string;
  /** images の基準フォルダ（既定値 "backgrounds"）。 */
  folder?: "backgrounds" | "characters";
  /** 差分画像のパス一覧（folder からの相対パス）。thumb 未指定時は先頭の画像を一覧のサムネイルにする。 */
  images: string[];
  /** サムネイル画像のパス（backgrounds フォルダからの相対パス）。 */
  thumb?: string;
  /** cgAuto によって自動追加された項目か（expandExtra が付与する内部フラグ。liminalia.json には記述しない）。 */
  auto?: boolean;
}

export interface ExtraCgAuto {
  /** backgrounds 内の対象サブフォルダ。@bg などの CG 解放対象パラメータまたは @cg-unlock で表示されたこのフォルダ配下の画像を CG として登録する。 */
  folder: string;
  /** folder 直下のサブフォルダ名から一覧のグループ見出し（group）へのマップ。未指定時はサブフォルダ名をそのまま見出しにする。 */
  groups?: Record<string, string>;
}

export interface ExtraReplay {
  /** @replay-unlock で指定する回想 ID。 */
  id: string;
  title?: string;
  /** 回想の再生開始位置（`ファイル` または `ファイル#ラベル`）。 */
  target: string;
  /** サムネイル画像のパス（backgrounds フォルダからの相対パス）。 */
  thumb?: string;
  /**
   * 回想開始前に設定する初期変数マップ（"game.x" や "temp.x" → 値）。本編で決まるルートや主人公名などを回想シーンへ渡す際に使う。
   * 回想再生中かどうかは式内の replaying() で判定できる。
   */
  variables?: Record<string, unknown>;
}

export interface ExtraMusic {
  /** BGM ファイルのパス（bgm フォルダからの相対パス）。 */
  file: string;
  title?: string;
  /** アーティスト名（作曲者、歌手など）。 */
  artist?: string;
  /** 楽曲の解説文（音楽鑑賞画面で選択中の曲の下に表示される）。 */
  description?: string;
}

export interface ExtraAchievement {
  /** @achieve で指定する実績 ID。 */
  id: string;
  title: string;
  description?: string;
  /** 解放されるまでタイトルと説明文を非表示にするか。 */
  hidden?: boolean;
  /** アイコン画像のパス（image フォルダからの相対パス）。 */
  icon?: string;
  /** カウント型実績の目標値（1 以上の整数）。@achieve-progress で進捗を加算してこの値に到達すると解放され、一覧には「現在値 / goal」が表示される。 */
  goal?: number;
  /**
   * 到達済みエンディング数で進捗を更新する実績の対象エンディング種別（"*" は全種別）。エンディング到達コマンド（@title-screen ending=）の実行時に、
   * 該当種別の到達数（式の endings() と同じ集計）を進捗値とし、goal に到達したら自動解放する（@achieve-progress の記述は不要）。
   */
  endings?: string;
}

/** カウント型実績の目標値マップ（id → goal）を抽出し、ランタイムの achievementGoals 用に返す。 */
export function achievementGoals(extra: ExtraConfig | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of Array.isArray(extra?.achievements) ? extra.achievements : []) if (typeof a?.id === "string" && typeof a.goal === "number" && a.goal > 0) out[a.id] = a.goal;
  return out;
}

/** おまけ設定（extra）から参照されている全素材の一覧を返す。 */
export function extraAssetReferences(extra: ExtraConfig | undefined): { folder: string; path: string; where: string }[] {
  const out: { folder: string; path: string; where: string }[] = [];
  for (const c of extra?.cg ?? []) {
    for (const image of c.images ?? []) out.push({ folder: c.folder ?? "backgrounds", path: image, where: `extra.cg ${c.id}` });
    if (c.thumb) out.push({ folder: "backgrounds", path: c.thumb, where: `extra.cg ${c.id}` });
  }
  for (const r of extra?.replay ?? []) if (r.thumb) out.push({ folder: "backgrounds", path: r.thumb, where: `extra.replay ${r.id}` });
  for (const c of extra?.chapters ?? []) if (c.thumb) out.push({ folder: "backgrounds", path: c.thumb, where: `extra.chapters ${c.id}` });
  for (const m of extra?.music ?? []) out.push({ folder: "bgm", path: m.file, where: "extra.music" });
  for (const a of extra?.achievements ?? []) if (a.icon) out.push({ folder: "images", path: a.icon, where: `extra.achievements ${a.id}` });
  for (const m of extra?.movies ?? []) {
    out.push({ folder: "video", path: m.file, where: "extra.movies" });
    if (m.thumb) out.push({ folder: "images", path: m.thumb, where: "extra.movies" });
    if (m.subtitles) out.push({ folder: "video", path: m.subtitles, where: "extra.movies" });
  }
  return out;
}

const FILE = "liminalia.json";

/**
 * おまけ設定（extra）を検証し、スキーマ不正、ID 重複、存在しない回想開始位置をエラーとして報告する。
 * - シナリオ内の @cg-unlock / @replay-unlock / @achieve 等が未登録の ID や画像を指している場合は警告を返す。
 * - CG については、どのシナリオからも表示・解放されない画像を警告（unshown-cg）、表示時に自動解放されるため不要な @cg-unlock を情報として返す（cg.ts）。
 * - registry: CG 解放対象のパラメータを持つコマンド定義（省略時は組み込みコマンドのみ）。
 * - dataCg: プラグインがプロジェクトデータから CG 解放対象として抽出した画像パス集合（`フォルダ/パス` 形式、dataCgImages）。unshown-cg チェックで表示済みとして扱う。
 */
export function checkExtra(extra: unknown, scripts: ReadonlyMap<string, Script>, registry: Registry = createRegistry(CORE_COMMANDS), chapters?: readonly ChapterInfo[], dataCg?: ReadonlySet<string>): Diagnostic[] {
  if (extra === undefined) return [];
  const out: Diagnostic[] = [];
  const error = (message: string, hint?: string) => out.push({ severity: "error", code: "bad-extra", message, file: FILE, line: 1, ...(hint ? { hint } : {}) });
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
    error("extra はオブジェクトで書きます");
    return out;
  }
  const e = extra as Record<string, unknown>;
  const list = <T>(key: string): T[] => {
    const v = e[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      error(`extra.${key} は配列で書きます`);
      return [];
    }
    return v as T[];
  };
  const ids = (key: string, items: { id?: unknown }[]) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (typeof item?.id !== "string" || item.id === "") error(`extra.${key} に id のないものがあります`);
      else if (seen.has(item.id)) error(`extra.${key} の id ${item.id} が重複しています`);
      else seen.add(item.id);
    }
    return seen;
  };
  // liminalia.json の chapters に定義された章 ID の集合
  const chapterIds = new Set(Array.isArray(chapters) ? chapters.flatMap((c) => (typeof c?.id === "string" ? [c.id] : [])) : []);
  const cg = list<ExtraCg>("cg");
  ids("cg", cg);
  const auto = e.cgAuto as Partial<ExtraCgAuto> | undefined;
  if (auto !== undefined) {
    if (!auto || typeof auto !== "object" || Array.isArray(auto) || typeof auto.folder !== "string" || auto.folder === "") error("extra.cgAuto は { \"folder\": \"backgrounds の中のフォルダ\" } の形で書きます", '"cgAuto": { "folder": "stills" }');
    else if (auto.groups !== undefined && (!auto.groups || typeof auto.groups !== "object" || Array.isArray(auto.groups) || Object.values(auto.groups).some((v) => typeof v !== "string"))) error("extra.cgAuto.groups はフォルダの名前 → 見出しの文字列で書きます");
  }
  const autoPrefix = auto && typeof auto.folder === "string" && auto.folder !== "" ? `${auto.folder.replace(/\/+$/, "")}/` : null;
  for (const c of cg) if (!Array.isArray(c?.images) || c.images.length === 0 || c.images.some((i) => typeof i !== "string")) error(`extra.cg ${c?.id ?? ""} に images（画像のパスの配列）がありません`);
  for (const c of cg) if (c?.chapter !== undefined && !chapterIds.has(c.chapter)) error(`extra.cg ${c?.id ?? ""} の chapter ${String(c.chapter)} が liminalia.json の chapters にありません`);
  const replay = list<ExtraReplay>("replay");
  const replayIds = ids("replay", replay);
  for (const r of replay) {
    if (typeof r?.target !== "string" || r.target === "") {
      error(`extra.replay ${r?.id ?? ""} に target（再生を始める位置）がありません`);
      continue;
    }
    const [file = "", label] = r.target.split("#");
    const script = scripts.get(file);
    if (!script) error(`extra.replay ${r.id} の target のファイル ${file} がありません`);
    else if (label !== undefined && !labelsOf(script.body).has(label)) error(`extra.replay ${r.id} の target のラベル #${label} が ${file} にありません`);
    const vars = r.variables;
    if (vars !== undefined) {
      if (!vars || typeof vars !== "object" || Array.isArray(vars)) error(`extra.replay ${r.id} の variables は "game.x" → 値 の形で書きます`, '"variables": { "game.route": "a" }');
      else for (const key of Object.keys(vars)) if (!/^(game|temp)\.[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(key)) error(`extra.replay ${r.id} の variables の ${key} は game.x か temp.x の形で書きます`);
    }
  }
  if (e.endings !== undefined && typeof e.endings !== "boolean") error("extra.endings は true か false で書きます");
  const flowchart = e.flowchart;
  if (flowchart !== undefined && typeof flowchart !== "boolean") {
    const titles = (flowchart as ExtraFlowchart | null)?.titles;
    if (!flowchart || typeof flowchart !== "object" || Array.isArray(flowchart) || (titles !== undefined && (!titles || typeof titles !== "object" || Object.values(titles).some((v) => typeof v !== "string")))) {
      error('extra.flowchart は true か { "titles": { "ファイル#ラベル": "タイトル" } } で書きます');
    }
  }
  const glossary = list<ExtraGlossary>("glossary");
  const glossaryIds = ids("glossary", glossary);
  for (const g of glossary) {
    if (typeof g?.term !== "string" || g.term === "") error(`extra.glossary ${g?.id ?? ""} に term（用語）がありません`);
    if (typeof g?.description !== "string") error(`extra.glossary ${g?.id ?? ""} に description（説明）がありません`);
    if (g?.aliases !== undefined && (!Array.isArray(g.aliases) || g.aliases.some((a) => typeof a !== "string" || a === ""))) error(`extra.glossary ${g?.id ?? ""} の aliases は文字列の配列で書きます`);
  }
  const extraChapters = list<ExtraChapter>("chapters");
  ids("chapters", extraChapters);
  for (const c of extraChapters) {
    if ((typeof c?.title !== "string" || c.title === "") && !chapterIds.has(c?.id)) error(`extra.chapters ${c?.id ?? ""} に title がありません`);
    if (typeof c?.target !== "string" || c.target === "") {
      error(`extra.chapters ${c?.id ?? ""} に target（章の始まりの位置）がありません`);
      continue;
    }
    const [file = "", label] = c.target.split("#");
    const script = scripts.get(file);
    if (!script) error(`extra.chapters ${c.id} の target のファイル ${file} がありません`);
    else if (label !== undefined && !labelsOf(script.body).has(label)) error(`extra.chapters ${c.id} の target のラベル #${label} が ${file} にありません`);
  }
  const music = list<ExtraMusic>("music");
  for (const m of music) if (typeof m?.file !== "string" || m.file === "") error("extra.music に file のないものがあります");
  const characters = list<ExtraCharacter>("characters");
  for (const c of characters) if (typeof c?.who !== "string" || c.who === "") error("extra.characters に who（キャラクター ID）のないものがあります");
  const movies = list<ExtraMovie>("movies");
  for (const m of movies) if (typeof m?.file !== "string" || m.file === "") error("extra.movies に file のないものがあります");
  const achievements = list<ExtraAchievement>("achievements");
  const achievementIds = ids("achievements", achievements);
  for (const a of achievements) if (typeof a?.title !== "string" || a.title === "") error(`extra.achievements ${a?.id ?? ""} に title がありません`);
  for (const a of achievements) if (a?.goal !== undefined && (typeof a.goal !== "number" || !Number.isInteger(a.goal) || a.goal < 1)) error(`extra.achievements ${a?.id ?? ""} の goal は 1 以上の整数で書きます`);
  const goalIds = new Set(achievements.flatMap((a) => (typeof a?.id === "string" && typeof a.goal === "number" ? [a.id] : [])));

  // シナリオ内の解放系コマンドが extra に未登録の ID や画像を指していないか検証する
  const cgImages = new Set(cg.flatMap((c) => (Array.isArray(c?.images) ? c.images : [])));
  // 解放対象を指定するパラメータ名（名前なしのパラメータでも key= 指定でも unlockOf と同様に解決する）
  const ID_ARG: Readonly<Record<string, string>> = { "glossary-unlock": "id", achieve: "id", "achieve-progress": "id", "replay-unlock": "id", "cg-unlock": "image" };
  for (const [name, script] of scripts) {
    for (const s of commands(script.body)) {
      const idArg = ID_ARG[s.name];
      if (idArg === undefined) continue;
      const arg = s.args.find((a) => a.key === idArg) ?? s.args.find((a) => a.key === null);
      const value = arg?.value.kind === "string" ? arg.value.value : null;
      if (value === null) continue;
      const warn = (message: string) => out.push({ severity: "warning", code: "not-in-extra", message, file: name, line: s.line });
      if (s.name === "glossary-unlock" && e.glossary !== undefined && !glossaryIds.has(value)) warn(`用語 ${value} が liminalia.json の extra.glossary にありません（おまけに表示されません）`);
      if (s.name === "achieve" && !achievementIds.has(value)) warn(`実績 ${value} が liminalia.json の extra.achievements にありません（おまけに表示されません）`);
      if (s.name === "achieve-progress" && !achievementIds.has(value)) warn(`実績 ${value} が liminalia.json の extra.achievements にありません（おまけに表示されません）`);
      else if (s.name === "achieve-progress" && !goalIds.has(value)) warn(`実績 ${value} に goal（数える目標）がありません（数を進めても解除されません）`);
      if (s.name === "replay-unlock" && e.replay !== undefined && !replayIds.has(value)) warn(`回想 ${value} が liminalia.json の extra.replay にありません（おまけに表示されません）`);
      if (s.name === "cg-unlock" && e.cg !== undefined && !cgImages.has(value) && !(autoPrefix && value.startsWith(autoPrefix))) warn(`CG ${value} が liminalia.json の extra.cg の images にありません（おまけに表示されません）`);
    }
  }
  // スキーマエラーがある場合は CG の参照チェックをスキップする（設定自体のエラー修正を優先させるため）
  if (out.some((d) => d.severity === "error")) return out;
  const config = e as ExtraConfig;
  out.push(...unshownCg(config, scripts, registry, dataCg), ...redundantCgUnlocks(scripts, config, registry));
  return out;
}

/** 旧仕様の afterLoad 設定が残っている場合にマイグレーション案内を返す。 */
export function checkAfterLoad(target: unknown): Diagnostic[] {
  if (target === undefined) return [];
  return [{
    severity: "error",
    code: "bad-after-load",
    message: "afterLoad は廃止されました",
    messageEn: "afterLoad has been removed",
    file: FILE,
    line: 1,
    hint: "変数の移行と画面の復元をそれぞれ実装してから、この設定を削除します",
    hintEn: "Migrate saved variables and restore the screen from state, then remove this setting",
  }];
}

function labelsOf(body: Statement[], out = new Set<string>()): Set<string> {
  for (const s of body) {
    if (s.kind === "label") out.add(s.name);
    if (s.kind === "if") for (const b of s.branches) labelsOf(b.body, out);
  }
  return out;
}

/** シナリオ本文からトップレベル、インライン（{@…}）、@if や @define ブロック内の全コマンドを列挙する。 */
function* commands(body: Statement[]): Generator<{ name: string; args: Argument[]; line: number }> {
  for (const s of body) {
    if (s.kind === "command") yield s;
    if (s.kind === "say" || s.kind === "prose") yield* inlineCommands(s.content, s.line);
    if (s.kind === "choice") for (const o of s.options) yield* inlineCommands(o.content, o.line);
    if (s.kind === "if") for (const b of s.branches) yield* commands(b.body);
    if (s.kind === "define") yield* commands(s.body);
  }
}

function* inlineCommands(nodes: readonly Inline[], line: number): Generator<{ name: string; args: Argument[]; line: number }> {
  for (const n of nodes) {
    if (n.kind === "command") yield { name: n.name, args: n.args, line };
    else if ("children" in n) yield* inlineCommands(n.children, line);
  }
}

/**
 * シナリオ内で表示される背景画像（@bg などの CG 解放対象パラメータおよび @cg-unlock に文字列リテラルで指定されたもの。@if や @define 内も含む）を、
 * シナリオ順に重複なく収集する。ファイル名は数値順ソート（chapter4_10 は chapter4_9 の後）、ファイル内は記述順とする。
 * registry は CG 解放対象パラメータの判定に使うコマンド定義（省略時は組み込みコマンドのみ）。
 */
export function shownImages(scripts: Iterable<readonly [string, Script]>, registry: Registry = createRegistry(CORE_COMMANDS)): string[] {
  const seen = new Set<string>();
  const sorted = [...scripts].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  for (const [, script] of sorted) {
    for (const s of commands(script.body)) {
      if (s.name === "cg-unlock") {
        const u = unlockOf(s.args);
        if (u && u !== "dynamic" && u.folder === "backgrounds") seen.add(u.image);
        continue;
      }
      for (const shown of cgShown(registry.get(s.name), s.args).shown) if (shown.folder === "backgrounds") seen.add(shown.image);
    }
  }
  return [...seen];
}

/**
 * cgAuto 設定を展開し、shown（shownImages の結果）のうち cgAuto.folder 配下にあり既存の cg に未登録の画像を 1枚ずつ CG エントリ（auto: true）として追加する。
 * 挿入位置はシナリオ上で直前に表示された CG の直後（group が異なる場合は同一 group 内の近傍位置）とし、既存の cg 定義順は維持する。
 * cgAuto が未設定の場合は extra をそのまま返す。
 */
export function expandExtra(extra: ExtraConfig | undefined, shown: readonly string[]): ExtraConfig | undefined {
  const auto = extra?.cgAuto;
  if (!extra || !auto || typeof auto.folder !== "string" || auto.folder === "") return extra;
  const prefix = `${auto.folder.replace(/\/+$/, "")}/`;
  const list: ExtraCg[] = [...(Array.isArray(extra.cg) ? extra.cg : [])];
  const entryOf = new Map<string, ExtraCg>();
  for (const c of list) for (const image of Array.isArray(c?.images) ? c.images : []) if (!entryOf.has(image)) entryOf.set(image, c);
  // シナリオ上で直前に出現した CG エントリ（全体および group ごと）を追跡する
  let anchor: ExtraCg | null = null;
  const anchorOf = new Map<string | undefined, ExtraCg>();
  for (const image of shown) {
    const known = entryOf.get(image);
    if (known) {
      anchor = known;
      anchorOf.set(known.group, known);
      continue;
    }
    if (!image.startsWith(prefix)) continue;
    const rest = image.slice(prefix.length);
    const sub = rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : null;
    const group = sub === null ? undefined : (auto.groups?.[sub] ?? sub);
    const entry: ExtraCg = { id: `auto:${image}`, ...(group !== undefined ? { group } : {}), images: [image], auto: true };
    list.splice(insertAt(list, anchor, anchorOf.get(group), group), 0, entry);
    entryOf.set(image, entry);
    anchor = entry;
    anchorOf.set(group, entry);
  }
  return { ...extra, cg: list };
}

/**
 * 自動追加する CG の挿入インデックスを返す。直前の CG と同じ group ならその直後、異なる場合（回想で別章の CG を表示した後など）は
 * 同一 group で直前に出現した CG の直後、それも無ければ同一 group の先頭、同一 group 自体が無ければ直前の CG の直後とする。
 */
function insertAt(list: readonly ExtraCg[], anchor: ExtraCg | null, sameGroup: ExtraCg | undefined, group: string | undefined): number {
  if (anchor && anchor.group === group) return list.indexOf(anchor) + 1;
  if (sameGroup) return list.indexOf(sameGroup) + 1;
  const first = list.findIndex((c) => c.group === group);
  if (first >= 0) return first;
  return anchor ? list.indexOf(anchor) + 1 : 0;
}
