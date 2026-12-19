import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  collectTranslatable,
  CORE_COMMANDS,
  createRegistry,
  ENDING_KIND_LABELS,
  endingKindOfText,
  endingKinds,
  migrateCommandDefaults,
  migrateEndingSource,
  migrateSource,
  OTHER_ENDING,
  parse,
  projectTextKey,
  queryKind,
  SCRIPT_FORMAT,
  translationKey,
  voiceLines,
  type EndingChange,
  type MigrationChange,
  type Registry,
  type TranslationEntry,
  type TranslationFile,
  type Script,
  type VoiceLock,
} from "@liminalia/lang";
import { assertScenariosUtf8, CONFIG_FILE, listScenarioFiles, loadCommandPlugins, loadProject, projectPacks, readCast, readScenarioFile } from "@liminalia/project";
import { combinePlugins } from "@liminalia/plugin-host";
import { BEHAVIOR_CHANGES, behaviorCandidates, setAt, type BehaviorCandidate } from "../behavior-changes.ts";

/** 英語の件数と名詞の単複表記を整形する（1 の場合のみ単数形）。 */
const pl = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

/** マイグレーション計画・実行結果のレポート（シナリオ行および liminalia.json・翻訳・ボイスロックの変更内容）。 */
export interface MigrateReport {
  /**
   * フォーマットバージョンの移行情報（from は現在の liminalia.json の format で未指定や不正値なら null、不正値が入っていた場合は元の値を was に保持）。
   */
  format: { from: number | null; to: number; was?: unknown };
  files: { file: string; changes: MigrationChange[] }[];
  /**
   * ゲーム終了コマンドの ending= パラメータを文字列表記から種別（ending=）とタイトル（title=）へ移行した結果（format 3 対応、@liminalia/lang の migrateEndingSource）。
   * whole が true の場合は元の文字列全体が種別名だったもの、それ以外で種別が bad 等の場合は先頭から種別を分離して残りを title= にしたもの。
   */
  endings: { file: string; changes: EndingChange[] }[];
  /** 画面上の表示ラベルを従来と同じに保つため liminalia.json の endingKinds に追記した定義（旧表記が種別のデフォルト表示名と異なっていたもの）。 */
  endingKinds: { kind: string; label: string }[];
  /** 同一種別に対して複数の異なる旧表記が混在していたためデフォルト表示名のままにした種別と、検出された表記一覧。 */
  endingSpellings: { kind: string; spellings: string[] }[];
  /** liminalia.json の playtest.avoidEndings を旧ラベル文字列からエンディング種別名へ移行した項目一覧。 */
  avoidEndings: { from: string; to: string }[];
  /**
   * 翻訳ファイル（lang/*.json および packs/<id>/lang/*.json）内でキーを移行した項目一覧。
   * to は移行先キー（title= のキー、プロジェクト設定テキストのキー、UI 文言キーなど）で、不要になり削除したものは null。
   * kept が true の項目は旧キーも併せて残したもの（本体とパックの同名シナリオのうち未移行側が引き続き旧キーを参照するケース）。
   */
  translations: { file: string; moved: { from: string; to: string | null; kept?: true }[] }[];
  commandDefaults: { from: string; to: string }[];
  /** commandDefaults 内で旧パラメータ名（fade 等）と新パラメータ名（time 等）が両方指定されていたため削除した旧キー一覧（例: "chara.fade"）。 */
  commandDefaultsDropped: { from: string; kept: string }[];
  /** liminalia.json の import.ink.commands / import.yarn.commands テンプレート内で旧パラメータ名を新名へ更新した項目一覧（例: "ink.flash"）。 */
  importCommands: string[];
  /**
   * ボイス番号ロック（voice-lock.json）においてインラインコマンド書き換え等で原文テキストが変化した台詞のキー・原文移行結果（ボイス番号自体は維持し、要再収録フラグは付けない）。
   * パース不能な voice-lock.json は更新しない（lim check 側で bad-voice-lock として報告する）。kept は未移行シナリオとの共存のため旧キーも残した件数（moved の内数）。
   */
  voiceLock?: { file: string; moved: number; kept: number };
  /**
   * 0.1.17 以前の旧フォーマット設定オブジェクト（format 内の indent / expressions）を fmt フィールドへ移行した結果。
   * moved は移行したキー名、dropped は既に fmt 側に同名キーが存在したため破棄した旧キー名。
   */
  fmt?: { moved: string[]; dropped: string[] };
  /** UTF-8 としてデコードできなかったため移行をスキップしたシナリオファイル一覧。 */
  skipped: string[];
  /**
   * プロジェクトの旧 format バージョン以降にデフォルトの見た目や挙動が変わった項目一覧（behavior-changes.ts）。
   * setting がある項目は --keep-behavior で従来の挙動を維持する設定を書き込め、書き込み済みのものは kept が true になる。setting が無い項目は設定で戻せない変更（manual に手動手順を保持）。
   */
  behavior: BehaviorCandidate[];
}

/** 従来の挙動を維持する設定の対象指定（true なら全候補、配列なら指定した変更 ID のみ）。 */
export type KeepBehavior = true | readonly string[];

/**
 * プロジェクトを最新のフォーマットバージョンへ移行する変更計画を作成する（ファイルへの書き込みは行わない）。
 * - 旧バージョンのコマンド名・パラメータ名を現在の名前へ更新し（@liminalia/lang の RENAMED_COMMANDS。プロジェクト内に同名マクロがある場合は除外）、
 *   liminalia.json の commandDefaults も更新して format を最新バージョン番号にする。
 * - format フィールドが 0.1.17 以前の整形設定オブジェクト（`"format": { "indent": 2, "expressions": false }`）だった場合は fmt へ移行してから数値に置き換える
 *   （format が 1 以上の整数でない場合は重複キーを避けるため JSON 全体を再シリアライズする）。
 * - ゲーム終了コマンドの ending= 文字列を種別と title= に分離し（例: `ending="BAD END"` → `ending=bad`、`ending="通り雨"` → `ending=other title="通り雨"`）、
 *   旧表記がデフォルトラベルと異なりプロジェクト内で表記が統一されていれば表示維持のため endingKinds に記録する。
 * - playtest.avoidEndings の種別名化と翻訳ファイルのキー移行（moveEndingTranslations）も行う。
 * - 追加パック（packs/<id>/）内のシナリオも同様に移行し、本体・パック双方の翻訳ファイルと本体の voice-lock.json のキーを更新する。
 */
export async function planMigration(dir: string, o: { keepBehavior?: KeepBehavior } = {}): Promise<{ report: MigrateReport; texts: Map<string, string>; config: string | null; langs: Map<string, string> }> {
  const project = loadProject(dir, { skipBrokenPlugins: true });
  // ゲーム終了コマンドの判定に必要なコマンド仕様レジストリを構築する（プロジェクトのプラグインコマンドも含む）
  const plugins = combinePlugins(await loadCommandPlugins(project, { skipBroken: true }).catch(() => []));
  const registry: Registry = createRegistry(CORE_COMMANDS, plugins.specs);
  const scenario = project.paths.scenario;
  const files = listScenarioFiles(scenario);
  const sources = new Map<string, { path: string; text: string }>();
  const skipped: string[] = [];
  for (const { name, path } of files) {
    const { text, encoding } = readScenarioFile(path);
    if (encoding) {
      skipped.push(`${name}.lim`);
      continue;
    }
    sources.set(name, { path, text });
  }
  // 追加パック（packs/*/scenario）内のシナリオも移行対象に含める（レポート上のファイル名はプロジェクトルートからの相対パス）
  const packs = projectPacks(project);
  const packSources = new Map<string, { path: string; text: string; name: string; pack: string }>();
  for (const pack of packs) {
    for (const { name, path } of listScenarioFiles(join(pack, "scenario"))) {
      const shown = `${relative(project.root, path).split(sep).join("/")}`;
      const { text, encoding } = readScenarioFile(path);
      if (encoding) skipped.push(shown);
      else packSources.set(shown, { path, text, name, pack });
    }
  }
  // プロジェクト内で定義されたマクロ（@define）名を収集する。旧組み込みコマンドと同名のマクロはユーザー定義マクロの呼び出しであるため書き換えない。
  // シナリオから呼び出せるマクロは同一ファイル内および @use 先の定義に限られるため（他ファイルでは組み込みコマンドが動く）、ファイル単位で有効スコープを判定する
  const parsed = new Map<string, Script>();
  for (const [name, { text }] of sources) parsed.set(name, parse(text, name));
  for (const [shown, { text, name }] of packSources) parsed.set(shown, parse(text, name));
  const definesIn = (script: Script | undefined) => new Set((script?.body ?? []).flatMap((s) => (s.kind === "define" && s.name !== "" ? [s.name] : [])));
  const macros = new Set<string>();
  for (const script of parsed.values()) for (const m of definesIn(script)) macros.add(m);
  /** 指定シナリオ（key は parsed のキー）から参照可能なマクロ名セットを返す（自身と @use 先の定義。パック内シナリオでは同一パック内のファイルを優先解決する）。 */
  const macrosFor = (key: string, packDir?: string): Set<string> => {
    const script = parsed.get(key);
    const out = definesIn(script);
    for (const s of script?.body ?? []) {
      if (s.kind !== "use") continue;
      const inPack = packDir !== undefined ? [...packSources].find(([, p]) => p.name === s.file && p.path.startsWith(packDir))?.[0] : undefined;
      for (const m of definesIn(parsed.get(inPack ?? s.file))) out.add(m);
    }
    return out;
  };
  const texts = new Map<string, string>();
  const changed: MigrateReport["files"] = [];
  const configPath = join(project.root, CONFIG_FILE);
  const raw = readFileSync(configPath, "utf8");
  const json = JSON.parse(raw) as Record<string, unknown>;
  const kinds = endingKinds(json.endingKinds);
  const endings: MigrateReport["endings"] = [];
  /** 移行後のシナリオ本文マップ（シナリオ名 → 本文配列。パックが同名シナリオを上書きする場合は本体とパックの両方を保持し、翻訳キーの使用判定に使う）。 */
  const after = new Map<string, string[]>();
  const keepAfter = (name: string, text: string) => after.set(name, [...(after.get(name) ?? []), text]);
  /**
   * 移行元ごとの翻訳キー更新情報（"" は本体、それ以外はパックのディレクトリパス → エンディング変更と原文が変化した本文・選択肢行）。
   * ここでの endings 内の file は翻訳キー生成に合わせるためシナリオ名とし、レポート用の endings にはプロジェクトルートからの相対パスを入れる。
   */
  const moves = new Map<string, { endings: MigrateReport["endings"]; lines: Map<string, MovedLine> }>();
  const movesOf = (origin: string) => moves.get(origin) ?? moves.set(origin, { endings: [], lines: new Map() }).get(origin)!;
  // インラインコマンド書き換え（例: {@bg ... fade=1s} → time=1s）で原文が変わった行・選択肢の翻訳キーを移行するため、台詞キー生成に必要な話者一覧を取得する
  let speakers: string[] = [];
  try {
    speakers = readCast(project).speakers;
  } catch {
    // cast.json の読み込み失敗は lim check 側で診断するため、ここでは話者リストを空にして続行する（台詞の翻訳キー移行はスキップ）
  }
  /** インラインコマンド変更等で原文が変わった台詞のボイスロック移行情報一覧。 */
  const voiceMoves: { from: string; to: string; before: string; source: string }[] = [];
  /**
   * 移行後の本体および全パックのシナリオで実際に使用される翻訳キーとボイスロックキー（キー → 原文セット）を記録する。
   * 本体とパックに同名シナリオがあり一方のみ移行されなかった場合（片方にだけ組み込みと同名のマクロがある等）、未移行側が参照する旧キーを削除せず残すために使用する。
   * 翻訳キーは所属元とシナリオ名ごとに保持し、各翻訳ファイルがカバーするシナリオ範囲に応じて liveLinesFor で集計する。
   */
  const add = (map: Map<string, Set<string>>, key: string, source: string) => (map.get(key) ?? map.set(key, new Set()).get(key)!).add(source);
  const liveLines = new Map<string, Map<string, Map<string, Set<string>>>>();
  const liveVoices = new Map<string, Set<string>>();
  const addLive = (origin: string, text: string, name: string, said: readonly string[]) => {
    const script = parse(text, name, { speakers: [...said] });
    const keys = new Map<string, Set<string>>();
    for (const t of collectTranslatable(script, registry)) add(keys, t.key, t.source);
    (liveLines.get(origin) ?? liveLines.set(origin, new Map()).get(origin)!).set(name, keys);
    for (const l of voiceLines(script)) add(liveVoices, l.key, l.source);
  };
  /**
   * 指定した翻訳ファイル（"" は本体の lang、それ以外は該当パックの lang）がカバーする全シナリオの「翻訳キー → 原文セット」を返す。
   * 本体の翻訳ファイルは本体と全パックのシナリオから参照され得る（独自翻訳を持たないパックは本体の翻訳を使うため）。
   * パックの翻訳ファイルは本体にそのパックをオーバーレイしたシナリオ群（同名シナリオはパック側で置換）および他パックのシナリオを対象とする（lim check と同じスコープ規則）。
   */
  const liveLinesFor = (origin: string): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    const own = liveLines.get(origin);
    for (const [o, scripts] of liveLines) {
      for (const [name, keys] of scripts) {
        if (origin !== "" && o === "" && own?.has(name)) continue;
        for (const [key, set] of keys) for (const source of set) add(out, key, source);
      }
    }
    return out;
  };
  for (const [name, { path, text }] of sources) {
    const own = macrosFor(name);
    const r = migrateSource(text, own);
    const m = movesOf("");
    if (r.changes.length > 0) changed.push({ file: `${name}.lim`, changes: r.changes });
    if (r.changes.length > 0) for (const [from, to] of renamedLineKeys(text, r.text, name, registry, speakers)) m.lines.set(from, { ...to, macros: own });
    // ending= の文字列指定をエンディング種別と title= に分離する
    const e = migrateEndingSource(r.text, parse(r.text, name), registry, kinds);
    if (e.changes.length > 0) {
      endings.push({ file: `${name}.lim`, changes: e.changes });
      m.endings.push({ file: `${name}.lim`, changes: e.changes });
    }
    if (r.changes.length > 0 || e.changes.length > 0) texts.set(path, e.text);
    if (r.changes.length > 0) voiceMoves.push(...movedVoiceLines(text, r.text, name, speakers));
    keepAfter(name, e.text);
    addLive("", e.text, name, speakers);
  }
  // パック内シナリオも本体と同様に翻訳キーとボイスロックキーを移行する。キー生成にはランタイムと同じくシナリオ名を使用する。
  // なおパックは独自の voice-lock.json を持たず、ランタイムでもパック内の台詞に対して本体の voice-lock.json が参照される
  for (const [shown, { path, text, name, pack }] of packSources) {
    const own = macrosFor(shown, pack);
    const said = packSpeakers(pack, speakers);
    const r = migrateSource(text, own);
    const m = movesOf(pack);
    if (r.changes.length > 0) changed.push({ file: shown, changes: r.changes });
    if (r.changes.length > 0) for (const [from, to] of renamedLineKeys(text, r.text, name, registry, said)) m.lines.set(from, { ...to, macros: own });
    const e = migrateEndingSource(r.text, parse(r.text, name), registry, kinds);
    if (e.changes.length > 0) {
      endings.push({ file: shown, changes: e.changes });
      m.endings.push({ file: `${name}.lim`, changes: e.changes });
    }
    if (r.changes.length > 0 || e.changes.length > 0) texts.set(path, e.text);
    if (r.changes.length > 0) voiceMoves.push(...movedVoiceLines(text, r.text, name, said));
    keepAfter(name, e.text);
    addLive(pack, e.text, name, said);
  }
  // 画面上の表示名を従来どおり維持するため、種別ごとの旧表記が 1 通りに統一されておりデフォルトラベルと異なる場合は endingKinds に追加する
  const spellings = new Map<string, Set<string>>();
  for (const f of endings) for (const c of f.changes) if (c.phrase !== undefined && c.kind !== OTHER_ENDING) (spellings.get(c.kind) ?? spellings.set(c.kind, new Set()).get(c.kind)!).add(c.phrase);
  const labels: MigrateReport["endingKinds"] = [];
  const uneven: MigrateReport["endingSpellings"] = [];
  for (const [kind, set] of spellings) {
    if (kind in kinds.labels) continue;
    const list = [...set];
    if (list.length > 1) uneven.push({ kind, spellings: list });
    else if (list[0] !== ENDING_KIND_LABELS[kind]) labels.push({ kind, label: list[0]! });
  }
  // playtest.avoidEndings の旧ラベル文字列をエンディング種別名へ変換する
  const playtest = json.playtest && typeof json.playtest === "object" && !Array.isArray(json.playtest) ? (json.playtest as Record<string, unknown>) : null;
  const avoid = Array.isArray(playtest?.avoidEndings) ? (playtest!.avoidEndings as unknown[]) : null;
  const avoided: MigrateReport["avoidEndings"] = [];
  const nextAvoid = avoid?.map((q) => {
    if (typeof q !== "string") return q;
    const kind = queryKind(q, kinds);
    if (typeof kind !== "string" || kind === q) return q;
    avoided.push({ from: q, to: kind });
    return kind;
  });
  // 翻訳ファイル内のキー移行
  const langs = new Map<string, string>();
  const translations: MigrateReport["translations"] = [];
  if ([...moves.values()].some((m) => m.endings.length > 0 || m.lines.size > 0)) {
    // 本体の lang ディレクトリ内の全 JSON（languages 未登録の言語も含む）および各パックの lang/<言語>.json（適用時は当該言語の本体翻訳と丸ごと置換される）を更新する。
    // 本体翻訳は翻訳ファイルを持たないパックのシナリオにも使われ、パック翻訳も本体シナリオと併用されるため、各翻訳ファイルに全シナリオの変更を適用する。
    // 同一キーの移行先が本体とパックの同名シナリオ間で異なる場合は、その翻訳ファイルの所属元（本体または該当パック）の変更を優先する
    const files = [{ dir: project.paths.lang, origin: "" }, ...packs.map((pack) => ({ dir: join(pack, "lang"), origin: pack }))];
    const labelMap = new Map(labels.map((l) => [l.kind, l.label]));
    for (const { dir, origin } of files) {
      const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")).sort() : [];
      const order = [origin, ...[...moves.keys()].filter((o) => o !== origin)].flatMap((o) => moves.get(o) ?? []);
      const lineKeys = new Map<string, MovedLine>();
      for (const m of order) for (const [from, to] of m.lines) if (!lineKeys.has(from)) lineKeys.set(from, to);
      const endingMoves = order.flatMap((m) => m.endings);
      for (const name of names) {
        const path = join(dir, name);
        let file: TranslationFile;
        try {
          file = JSON.parse(readFileSync(path, "utf8")) as TranslationFile;
        } catch {
          // パースできない翻訳ファイルは更新をスキップする（lim check 側で bad-translation として報告される）
          continue;
        }
        const moved = [...moveEndingTranslations(file, endingMoves, after, registry, labelMap), ...moveLineTranslations(file, lineKeys, liveLinesFor(origin))];
        if (moved.length === 0) continue;
        langs.set(path, `${JSON.stringify(file, null, 2)}\n`);
        translations.push({ file: relative(project.root, path).split(sep).join("/"), moved });
      }
    }
  }
  const value = json.format;
  const from = typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
  // format が有効な正整数バージョンでない場合（旧整形設定オブジェクトや文字列・小数など）はテキスト置換ではなく JSON 全体を再構築する
  const invalid = value !== undefined && from === null;
  const fmt = invalid ? movedFormatSettings(value, json.fmt) : null;
  const defaults = json.commandDefaults && typeof json.commandDefaults === "object" && !Array.isArray(json.commandDefaults) ? migrateCommandDefaults(json.commandDefaults as Record<string, unknown>, macros) : null;
  const renamed = defaults?.changes ?? [];
  const dropped = defaults?.dropped ?? [];
  // Ink / Yarn インポート設定（import.ink.commands / import.yarn.commands）内のコマンドテンプレートにおける旧パラメータ名を移行する（例: "@mask fade={1:s}"）
  const imports = migrateImportCommands(json.import, macros);
  // voice-lock.json のキーと原文テキストの移行
  let voiceLock: MigrateReport["voiceLock"];
  if (voiceMoves.length > 0 && existsSync(project.paths.voiceLock)) {
    let lock: VoiceLock | null = null;
    try {
      lock = JSON.parse(readFileSync(project.paths.voiceLock, "utf8")) as VoiceLock;
    } catch {
      // パースできない voice-lock.json は更新をスキップする（lim check 側で bad-voice-lock として報告される）
    }
    const moved = lock?.lines ? moveVoiceLock(lock, voiceMoves, liveVoices) : { moved: 0, kept: 0 };
    if (lock && moved.moved > 0) {
      langs.set(project.paths.voiceLock, `${JSON.stringify(lock, null, 2)}\n`);
      voiceLock = { file: relative(project.root, project.paths.voiceLock).split(sep).join("/"), ...moved };
    }
  }
  // 旧 format バージョンからのデフォルト挙動変更の候補を抽出し、指定された項目については従来の挙動を維持する設定を書き込む
  const behavior = behaviorCandidates(from, { config: json, scripts: new Map([...sources].map(([name, s]) => [name, s.text])) });
  if (o.keepBehavior && o.keepBehavior !== true) {
    const known = new Set(behavior.filter((b) => b.setting).map((b) => b.id));
    const unknown = o.keepBehavior.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      const all = BEHAVIOR_CHANGES.map((b) => b.id);
      throw new Error(`--keep-behavior の ${unknown.join("、")} は、この作品で前の動きに戻せるものではありません（戻せるもの: ${[...known].join("、") || "なし"}。すべての名前: ${all.join("、")}）`);
    }
  }
  const keep = behavior.filter((b) => b.setting && (o.keepBehavior === true || (o.keepBehavior ?? []).includes(b.id)));
  for (const b of keep) b.kept = true;
  let config: string | null = null;
  if (renamed.length > 0 || dropped.length > 0 || imports.changes.length > 0 || invalid || labels.length > 0 || avoided.length > 0 || keep.length > 0) {
    // liminalia.json を既存のキー順序を保って再構築する（新規追加する fmt や endingKinds は build の手前に配置する）
    const next = Object.fromEntries(
      Object.entries(json).map(([k, v]) => [
        k,
        k === "commandDefaults" && defaults ? defaults.defaults : k === "fmt" && fmt ? fmt.fmt : k === "playtest" && avoided.length > 0 ? { ...playtest, avoidEndings: [...new Set(nextAvoid)] } : k === "import" && imports.changes.length > 0 ? imports.value : v,
      ]),
    );
    if (fmt && !("fmt" in json)) placeBefore(next, "fmt", fmt.fmt, "build");
    if (labels.length > 0) {
      const own = { ...((json.endingKinds as Record<string, string> | undefined) ?? {}), ...Object.fromEntries(labels.map((l) => [l.kind, l.label])) };
      if ("endingKinds" in json) next.endingKinds = own;
      else placeBefore(next, "endingKinds", own, "build");
    }
    for (const b of keep) {
      // 元の json オブジェクトを破壊しないよう対象のトップレベルプロパティをディープコピーしてから設定値を書き込む
      const top = b.setting!.path[0]!;
      next[top] = structuredClone(next[top] ?? {});
      if (!setAt(next, b.setting!.path, b.setting!.value)) b.kept = false;
    }
    if (from === null || from < SCRIPT_FORMAT) withFormat(next);
    config = `${JSON.stringify(next, null, 2)}\n`;
  } else if (from === null || from < SCRIPT_FORMAT) {
    config = setFormatText(raw, json);
  }
  const report: MigrateReport = {
    format: { from, to: SCRIPT_FORMAT, ...(invalid ? { was: value } : {}) },
    files: changed,
    endings,
    endingKinds: labels,
    endingSpellings: uneven,
    avoidEndings: avoided,
    translations,
    commandDefaults: renamed,
    commandDefaultsDropped: dropped,
    importCommands: imports.changes,
    ...(voiceLock ? { voiceLock } : {}),
    ...(fmt ? { fmt: { moved: fmt.moved, dropped: fmt.dropped } } : {}),
    skipped,
    behavior,
  };
  return { report, texts, config, langs };
}

/** インラインコマンド変更等で原文が変わった本文行・選択肢の新キーと新原文（before は変更前の原文、macros は訳文内インラインコマンドの移行時に除外するマクロ集合）。 */
export interface MovedLine {
  key: string;
  source: string;
  before: string;
  macros?: ReadonlySet<string>;
}

/**
 * マイグレーション前後のシナリオを比較し、インラインコマンド書き換え（例: `{@chara-hide ... fade=1s}` → `time=1s`）によって原文が変わった本文行と選択肢について
 * 「旧翻訳キー → 新キーと新原文」のマップを返す。行数は変化しないため同一行・同種の翻訳対象項目を順番に対応付ける。
 * 固定行 ID（#line:ID）付きの行はキー自体は変わらないが、翻訳ファイル内の source と訳文内コマンドを更新できるよう同一キーのまま新原文を記録する。
 */
export function renamedLineKeys(before: string, after: string, name: string, registry: Registry, speakers: readonly string[] = []): Map<string, MovedLine> {
  const place = (list: ReturnType<typeof collectTranslatable>) => {
    const out = new Map<string, { key: string; source: string }>();
    const count = new Map<string, number>();
    for (const t of list) {
      if (t.kind !== "line" && t.kind !== "option") continue;
      const at = `${t.line}:${t.kind}`;
      const n = count.get(at) ?? 0;
      count.set(at, n + 1);
      out.set(`${at}:${n}`, { key: t.key, source: t.source });
    }
    return out;
  };
  const was = place(collectTranslatable(parse(before, name, { speakers: [...speakers] }), registry));
  const now = place(collectTranslatable(parse(after, name, { speakers: [...speakers] }), registry));
  const out = new Map<string, MovedLine>();
  for (const [at, old] of was) {
    const next = now.get(at);
    if (next && (next.key !== old.key || next.source !== old.source)) out.set(old.key, { ...next, before: old.source });
  }
  return out;
}

/**
 * パック内シナリオのパースに使用する話者一覧を返す。パック側に cast.json がある場合、ランタイムでは本体の cast.json がそれで置き換わるため、パック側の話者も追加する
 * （読み取れない場合は本体側の話者一覧のみ使用する。lim pack と同様）。
 */
function packSpeakers(pack: string, speakers: readonly string[]): string[] {
  const path = join(pack, "cast.json");
  if (!existsSync(path)) return [...speakers];
  try {
    const own = (JSON.parse(readFileSync(path, "utf8")) as { speakers?: unknown }).speakers;
    return [...new Set([...speakers, ...(Array.isArray(own) ? own.filter((s): s is string => typeof s === "string") : [])])];
  } catch {
    // パックの cast.json がパースできない場合は本体の話者一覧のみでフォールバックする（lim pack と同様）
    return [...speakers];
  }
}

/** マイグレーション前後のシナリオを比較し、原文が変化した台詞のボイスロックキー（from → to）と新旧原文を抽出する（行数が変わらないため行番号で対応付ける）。 */
function movedVoiceLines(before: string, after: string, name: string, speakers: readonly string[]): { from: string; to: string; before: string; source: string }[] {
  const was = new Map(voiceLines(parse(before, name, { speakers: [...speakers] })).map((l) => [l.line, l]));
  const out: { from: string; to: string; before: string; source: string }[] = [];
  for (const l of voiceLines(parse(after, name, { speakers: [...speakers] }))) {
    const old = was.get(l.line);
    if (old && old.source !== l.source) out.push({ from: old.key, to: l.key, before: old.source, source: l.source });
  }
  return out;
}

/**
 * voice-lock.json（lock オブジェクトを直接更新）内の、原文が変化した台詞のキーと原文テキストを移行する。発話内容自体は変わらないためボイス番号は維持し、要再収録フラグも付与しない。
 * ロック記録時の原文が移行前原文と既に異なっている項目（ロック後に台詞自体が編集されたもの）や、移行先キーが既に存在する項目は変更しない。
 * 移行後のシナリオ群（live: キー → 原文セット）で旧キー＋旧原文がまだ使用されている場合（本体とパックの同名シナリオで片方のみ未移行のケース）は、旧エントリも残したまま新キーを追加する。
 * 固定行 ID でキーが変わらず原文のみ変わる台詞についても、未移行側で旧原文が使われていれば更新しない。移行件数と旧キー保持件数を返す。
 */
function moveVoiceLock(lock: VoiceLock, moves: readonly { from: string; to: string; before: string; source: string }[], live: ReadonlyMap<string, ReadonlySet<string>>): { moved: number; kept: number } {
  let moved = 0;
  let kept = 0;
  for (const m of moves) {
    const entry = lock.lines[m.from];
    if (!entry || entry.source !== m.before || (m.to !== m.from && lock.lines[m.to])) continue;
    const used = live.get(m.from)?.has(m.before) === true;
    if (used && m.to === m.from) continue;
    if (used) kept++;
    else delete lock.lines[m.from];
    lock.lines[m.to] = { ...entry, source: m.source };
    moved++;
  }
  return { moved, kept };
}

/**
 * liminalia.json の import.ink.commands および import.yarn.commands（インポート用コマンド変換テンプレート）に含まれる旧パラメータ名を新名へ書き換える（例: "@mask fade={1:s}" → "time="）。
 * テンプレート内の `{1}` などのプレースホルダはパラメータ値リテラルとして扱い、更新後の import 設定オブジェクトと変更箇所一覧を返す。
 */
function migrateImportCommands(raw: unknown, macros: ReadonlySet<string>): { value: unknown; changes: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { value: raw, changes: [] };
  const changes: string[] = [];
  const value: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const kind of ["ink", "yarn"]) {
    const section = value[kind];
    if (!section || typeof section !== "object" || Array.isArray(section)) continue;
    const commands = (section as { commands?: unknown }).commands;
    if (!commands || typeof commands !== "object" || Array.isArray(commands)) continue;
    const next: Record<string, unknown> = {};
    for (const [name, template] of Object.entries(commands as Record<string, unknown>)) {
      if (typeof template !== "string") {
        next[name] = template;
        continue;
      }
      const r = migrateSource(template, macros);
      if (r.changes.length > 0) changes.push(`${kind}.${name}`);
      next[name] = r.text;
    }
    value[kind] = { ...(section as Record<string, unknown>), commands: next };
  }
  return { value, changes };
}

/**
 * 翻訳ファイル内の、インラインコマンド更新等で原文が変わった本文行・選択肢のエントリを新キーへ移行し（file を直接更新）、移行結果を返す。訳文内のインラインコマンドも同様に更新する。
 * 移行先キーに既にエントリがある場合は旧キーの削除のみ行う。固定行 ID の行（新旧キーが同一）は、翻訳ファイル側の記録原文が移行前原文と一致する場合のみ原文と訳文内コマンドを更新する
 * （翻訳後に原文テキスト自体が編集されていた項目は、従来どおり原文変更済み状態のまま維持する）。
 * live（この翻訳ファイルを参照する移行後シナリオ群の「キー → 原文セット」）で旧キー＋旧原文がまだ参照されている場合は、旧エントリを残したまま新キーへ複製する（kept）。
 * 逆に新キーがこの翻訳ファイルの参照範囲で使われない場合（パックで上書きされる本体側シナリオのみが移行されたときのパック側翻訳ファイルなど）は新キーを作成しない。
 * 固定行 ID の行で旧原文を参照するシナリオが残っている場合も更新しない。
 */
export function moveLineTranslations(file: TranslationFile, keys: ReadonlyMap<string, MovedLine>, live?: ReadonlyMap<string, ReadonlySet<string>>): { from: string; to: string | null; kept?: true }[] {
  const lines = file.lines;
  if (!lines || keys.size === 0) return [];
  const moved: { from: string; to: string | null; kept?: true }[] = [];
  for (const [from, to] of keys) {
    const entry = lines[from];
    if (!entry) continue;
    const macros = to.macros ?? new Set<string>();
    const used = live?.get(from)?.has(to.before) === true;
    if (from === to.key) {
      if (entry.source !== to.before || used) continue;
      lines[from] = { ...entry, source: to.source, text: typeof entry.text === "string" ? migrateSource(entry.text, macros).text : entry.text };
      moved.push({ from, to: to.key });
      continue;
    }
    if (used && live && !live.has(to.key)) continue;
    if (!used) delete lines[from];
    if (!lines[to.key] || lines[to.key]!.text === "") {
      lines[to.key] = { ...entry, source: to.source, text: typeof entry.text === "string" ? migrateSource(entry.text, macros).text : entry.text };
    }
    moved.push(used ? { from, to: to.key, kept: true } : { from, to: to.key });
  }
  return moved;
}

/**
 * 翻訳ファイル内の旧 ending= パラメータ文字列に対する訳文を新しいキー構造へ移行し（file を直接更新）、移行結果を返す。
 * - `ending=other title="..."` に変換された項目: ファイル名と原文から生成される翻訳キーが同一のためそのまま利用される
 * - 先頭の種別名を分離して残りを title= にした項目（例: "BAD END 2：沈黙"）: 訳文側からも先頭の種別表記を分離できれば切り出して title のキーへ移し、分離できなければ訳文を空にして旧訳を previous に残す
 * - 文字列全体が種別名だった項目（例: "BAD END"）: 旧表記を endingKinds に書き出した場合はプロジェクト設定テキストのキーへ移し、デフォルト表記のままで訳文がデフォルトと異なる場合のみ
 *   UI 文言キー `ending.kinds.<種別>` へ移す（複数ある場合は先頭を採用）
 * 移行後のシナリオ群で参照されなくなった旧キーは削除する。
 */
export function moveEndingTranslations(file: TranslationFile, endings: MigrateReport["endings"], after: ReadonlyMap<string, readonly string[]>, registry: Registry, labels: ReadonlyMap<string, string>): { from: string; to: string | null }[] {
  const lines = (file.lines ??= {});
  const moved: { from: string; to: string | null }[] = [];
  const used = new Map<string, Set<string>>();
  const usedIn = (name: string): Set<string> => {
    let set = used.get(name);
    // パックが本体と同名のシナリオを上書きする場合は、本体・パックのいずれかで使用されているキーを保持対象にする
    if (!set) used.set(name, (set = new Set((after.get(name) ?? []).flatMap((text) => collectTranslatable(parse(text, name), registry).map((t) => t.key)))));
    return set;
  };
  const put = (key: string, entry: TranslationEntry) => {
    if (!lines[key] || lines[key]!.text === "") lines[key] = entry;
  };
  for (const f of endings) {
    const name = f.file.replace(/\.lim$/, "");
    for (const c of f.changes) {
      const key = translationKey(name, "arg", c.from);
      const entry = lines[key];
      if (!entry) continue;
      const text = typeof entry.text === "string" ? entry.text : "";
      const keep = { ...(entry.note ? { note: entry.note } : {}), ...(entry.contexts ? { contexts: entry.contexts } : {}) };
      let to: string | null = null;
      if (c.title !== undefined && c.title !== c.from) {
        // 先頭の種別表記を除いた後半部分を title= に分離したケース
        const next = translationKey(name, "arg", c.title);
        const read = text ? endingKindOfText(text) : null;
        put(next, read && read.kind === c.kind && read.title ? { source: c.title, text: read.title, ...keep } : { source: c.title, text: "", ...keep, ...(text ? { previous: { source: c.from, text } } : {}) });
        to = next;
      } else if (c.title === undefined && text !== "") {
        const label = labels.get(c.kind);
        if (label !== undefined) {
          // 旧表示ラベルを endingKinds に書き出したケース: プロジェクト設定テキストの翻訳キーへ移す
          const next = projectTextKey(label);
          put(next, { source: label, text, note: "endingKinds" });
          to = next;
        } else if (text !== ENDING_KIND_LABELS[c.kind]) {
          const ui = (file.ui ??= {});
          const uiKey = `ending.kinds.${c.kind}`;
          if (ui[uiKey] === undefined) ui[uiKey] = text;
          to = `ui:${uiKey}`;
        }
      }
      if (to === key) continue;
      if (!usedIn(name).has(key)) {
        delete lines[key];
        moved.push({ from: key, to });
      } else if (to !== null) moved.push({ from: key, to });
    }
  }
  return moved;
}

/**
 * 0.1.17 以前の旧フォーマット設定オブジェクト（format 内の indent / expressions）を fmt オブジェクトへ統合する。既に fmt 側に同名キーがある場合は fmt 側の値を優先する。
 * format がオブジェクトでない場合は null を返す。
 */
function movedFormatSettings(format: unknown, current: unknown): { fmt: Record<string, unknown>; moved: string[]; dropped: string[] } | null {
  if (!format || typeof format !== "object" || Array.isArray(format)) return null;
  const fmt = current && typeof current === "object" && !Array.isArray(current) ? { ...(current as Record<string, unknown>) } : {};
  const moved: string[] = [];
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(format as Record<string, unknown>)) {
    if (Object.hasOwn(fmt, k)) dropped.push(k);
    else {
      fmt[k] = v;
      moved.push(k);
    }
  }
  return { fmt, moved, dropped };
}

/** オブジェクト json のプロパティ順序を保ちつつ、指定キー before の直前に key を挿入する（before が存在しない場合は末尾に追加）。 */
function placeBefore(json: Record<string, unknown>, key: string, value: unknown, before: string): void {
  const entries = Object.entries(json).filter(([k]) => k !== key);
  const at = entries.findIndex(([k]) => k === before);
  entries.splice(at < 0 ? entries.length : at, 0, [key, value]);
  for (const k of Object.keys(json)) delete json[k];
  Object.assign(json, Object.fromEntries(entries));
}

/** オブジェクト json の format を最新のフォーマットバージョンに設定し、version または title の直後（無ければ先頭）に配置する。 */
function withFormat(json: Record<string, unknown>): void {
  const entries = Object.entries(json).filter(([k]) => k !== "format");
  const at = Math.max(0, entries.findIndex(([k]) => k === "version") + 1 || entries.findIndex(([k]) => k === "title") + 1);
  entries.splice(at, 0, ["format", SCRIPT_FORMAT]);
  for (const k of Object.keys(json)) delete json[k];
  Object.assign(json, Object.fromEntries(entries));
}

/**
 * liminalia.json のテキスト上の整形やキー順序を保ったまま format フィールドの値のみを最新バージョンに書き換える（未記載なら version または title 行の直後に挿入する）。
 * 既存の format が 1 以上の整数または未指定の場合にのみ使用する（その他の不正値の場合は planMigration 側で JSON 全体を再構築する）。
 */
function setFormatText(raw: string, json: Record<string, unknown>): string {
  if (typeof json.format === "number") {
    const number = /("format"\s*:\s*)-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/;
    if (number.test(raw)) return raw.replace(number, `$1${SCRIPT_FORMAT}`);
  }
  const rows = raw.split("\n");
  const key = "version" in json ? "version" : "title";
  const i = rows.findIndex((r) => new RegExp(`^\\s*"${key}"\\s*:`).test(r));
  if (i >= 0 && /,\s*$/.test(rows[i]!)) {
    const indent = /^\s*/.exec(rows[i]!)![0];
    rows.splice(i + 1, 0, `${indent}"format": ${SCRIPT_FORMAT},`);
    return rows.join("\n");
  }
  const next = { ...json };
  withFormat(next);
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * lim migrate [プロジェクト] [--check] [--json] — プロジェクトを最新のフォーマットに移行する
 * （旧コマンド名・パラメータ名の更新、ending= 文字列の種別＋title= への分離、liminalia.json の format 更新、翻訳ファイルや voice-lock.json のキー移行）。
 * --check 指定時はファイルを書き換えず、未移行の項目があれば false を返す（CI での旧記法チェック用）。
 */
export async function runMigrate(dir: string, o: { check: boolean; json: boolean; language?: "ja" | "en"; keepBehavior?: KeepBehavior }): Promise<boolean> {
  const en = o.language === "en";
  // UTF-8 で読み込めないシナリオが 1 つでもあれば、他ファイルや format バージョンも一切更新せず中断する（format だけ上がって未移行ファイルが取り残されるのを防ぐため）
  assertScenariosUtf8(loadProject(dir, { skipBrokenPlugins: true }).paths.scenario, en ? "en" : "ja");
  const { report, texts, config, langs } = await planMigration(dir, o.keepBehavior ? { keepBehavior: o.keepBehavior } : {});
  const pending = report.files.length > 0 || report.endings.length > 0 || report.commandDefaults.length > 0 || report.commandDefaultsDropped.length > 0 || config !== null || langs.size > 0;
  if (!o.check) {
    for (const [path, text] of [...texts, ...langs]) {
      writeFileSync(`${path}.tmp`, text);
      renameSync(`${path}.tmp`, path);
    }
    if (config !== null) {
      const path = join(loadProject(dir, { skipBrokenPlugins: true }).root, CONFIG_FILE);
      writeFileSync(`${path}.tmp`, config);
      renameSync(`${path}.tmp`, path);
    }
  }
  if (o.json) {
    console.log(JSON.stringify({ ok: !o.check || !pending, written: !o.check && pending, ...report }, null, 2));
    return !o.check || !pending;
  }
  const shown = (file: string) => relative(process.cwd(), join(dir, file)).split(sep).join("/") || file;
  for (const f of report.files) for (const c of f.changes) console.log(`${f.file}:${c.line}  @${c.from} → @${c.to}`);
  // ending= 文字列からエンディング種別と title= への移行結果を出力
  for (const f of report.endings)
    for (const c of f.changes) {
      const now = `ending=${c.kind}${c.title !== undefined ? ` title=${JSON.stringify(c.title)}` : ""}`;
      const guessed = !c.whole && c.kind !== OTHER_ENDING;
      console.log(`${f.file}:${c.line}  ending=${JSON.stringify(c.from)} → ${now}${guessed ? (en ? " (kind read from the start of the text; check the title)" : "（種類は文言の頭から読みました。title を確かめます）") : ""}`);
    }
  for (const l of report.endingKinds) console.log(en ? `${CONFIG_FILE}  endingKinds.${l.kind}: ${JSON.stringify(l.label)} (keeps the wording on screen)` : `${CONFIG_FILE}  endingKinds.${l.kind}: ${JSON.stringify(l.label)}（画面の文言を前と同じにします）`);
  for (const u of report.endingSpellings)
    console.log(en ? `${CONFIG_FILE}  ${u.kind}: written as ${u.spellings.join(", ")}; the screen shows the kind's default wording (set it in endingKinds to change it)` : `${CONFIG_FILE}  ${u.kind}: 表記が ${u.spellings.join("、")} とそろっていないため、画面は種類の既定の文言にします（替えるなら endingKinds に書きます）`);
  for (const a of report.avoidEndings) console.log(`${CONFIG_FILE}  playtest.avoidEndings: ${a.from} → ${a.to}`);
  for (const t of report.translations)
    for (const m of t.moved) {
      if (m.to === null) console.log(en ? `${t.file}  ${m.from}: removed (no longer used)` : `${t.file}  ${m.from}: 外します（今の台本で使わない訳）`);
      else if (m.kept) console.log(en ? `${t.file}  ${m.from} → ${m.to} (the old key is kept too; a scenario that wasn't migrated still uses it)` : `${t.file}  ${m.from} → ${m.to}（前の鍵も残します。移らない台本がまだ使います）`);
      else console.log(`${t.file}  ${m.from} → ${m.to}`);
    }
  for (const c of report.commandDefaults) console.log(`${CONFIG_FILE}  commandDefaults.${c.from} → ${c.to}`);
  for (const d of report.commandDefaultsDropped) console.log(en ? `${CONFIG_FILE}  commandDefaults.${d.from}: removed (not used; ${d.kept} is set)` : `${CONFIG_FILE}  commandDefaults.${d.from}: 外します（${d.kept} があり、使われていません）`);
  for (const c of report.importCommands) console.log(en ? `${CONFIG_FILE}  import.${c.replace(".", ".commands.")}: the parameter names were updated` : `${CONFIG_FILE}  import.${c.replace(".", ".commands.")}: 引数の名前を今の名前にしました`);
  if (report.voiceLock)
    console.log(
      en
        ? `${report.voiceLock.file}  moved the keys of ${pl(report.voiceLock.moved, "line")} whose text changed (the numbers stay the same${report.voiceLock.kept > 0 ? `; the old keys of ${report.voiceLock.kept} are kept too, since a scenario that wasn't migrated still uses them` : ""})`
        : `${report.voiceLock.file}  原文が変わった ${report.voiceLock.moved} 行の鍵を移しました（番号はそのまま${report.voiceLock.kept > 0 ? `。うち ${report.voiceLock.kept} 行は、移らない台本がまだ使うので前の鍵も残しました` : ""}）`,
    );
  // 0.1.17 以前の旧整形設定（format オブジェクト内）から fmt への移行結果を出力
  for (const k of report.fmt?.moved ?? []) console.log(`${CONFIG_FILE}  format.${k} → fmt.${k}`);
  for (const k of report.fmt?.dropped ?? []) console.log(en ? `${CONFIG_FILE}  format.${k}: removed (fmt.${k} is already set)` : `${CONFIG_FILE}  format.${k}: 外します（fmt.${k} があるため）`);
  const was = "was" in report.format ? JSON.stringify(report.format.was) : (report.format.from ?? (en ? "(none)" : "（なし）"));
  // format バージョン番号が実際に変化する場合のみ表示する（他項目のみの更新時に "format: 4 → 4" と出さないため）
  if (config !== null && report.format.from !== report.format.to) console.log(`${CONFIG_FILE}  format: ${was} → ${report.format.to}`);
  for (const f of report.skipped) console.log(en ? `${f}: not UTF-8, skipped` : `${f}: UTF-8 で読めないため移しませんでした`);
  printBehavior(report.behavior, o.check, en);
  const count = report.files.reduce((n, f) => n + f.changes.length, 0) + report.endings.reduce((n, f) => n + f.changes.length, 0);
  const fileCount = new Set([...report.files, ...report.endings].map((f) => f.file)).size;
  if (!pending) console.log(en ? `Already in the current format (format ${SCRIPT_FORMAT})` : `今の書式（format ${SCRIPT_FORMAT}）です。移すものはありません`);
  else if (o.check && count === 0) console.log(en ? `\n${CONFIG_FILE} has settings to migrate. Run lim migrate ${shown(".")} to rewrite it` : `\n${CONFIG_FILE} に移すものがあります。lim migrate ${shown(".")} で書き換えます`);
  else if (o.check) console.log(en ? `\n${pl(count, "line")} to migrate. Run lim migrate ${shown(".")} to rewrite them` : `\n移す行が ${count} 行あります。lim migrate ${shown(".")} で書き換えます`);
  else if (count === 0) console.log(en ? `\nMigrated ${CONFIG_FILE} to format ${SCRIPT_FORMAT}` : `\n${CONFIG_FILE} を、今の書式（format ${SCRIPT_FORMAT}）に移しました`);
  else console.log(en ? `\nMigrated ${pl(count, "line")} in ${pl(fileCount, "file")} to format ${SCRIPT_FORMAT}` : `\n${fileCount} ファイルの ${count} 行を、今の書式（format ${SCRIPT_FORMAT}）に移しました`);
  return !o.check || !pending;
}

/** デフォルトの見た目・挙動変更に関する案内を表示する（適用済み設定、--keep-behavior で維持可能な候補、手動対応が必要な項目）。 */
function printBehavior(behavior: readonly BehaviorCandidate[], check: boolean, en: boolean): void {
  if (behavior.length === 0) return;
  const value = (v: unknown) => JSON.stringify(v);
  const kept = behavior.filter((b) => b.kept);
  const open = behavior.filter((b) => b.setting && !b.kept);
  const manual = behavior.filter((b) => !b.setting);
  for (const b of kept) {
    const path = b.setting!.path.join(".");
    console.log(en ? `${CONFIG_FILE}  ${path}: ${value(b.setting!.value)} (keeps the behavior before ${b.version}: ${b.id})` : `${CONFIG_FILE}  ${path}: ${value(b.setting!.value)}（${b.version} より前の動きを残します: ${b.id}）`);
  }
  if (open.length > 0) {
    console.log(en ? `\nDefaults that changed since this project's format (to keep the old behavior, add --keep-behavior, or --keep-behavior ${open[0]!.id},… for some):` : `\nこの作品の書式から既定が変わったもの（前の動きを残すなら --keep-behavior。一部だけなら --keep-behavior ${open[0]!.id},…）:`);
    for (const b of open) console.log(`  ${b.id} (${b.version}): ${en ? b.text.en : b.text.ja}\n    ${en ? "keep with" : "残す設定"}: ${b.setting!.path.join(".")} = ${value(b.setting!.value)}`);
    if (!check) console.log(en ? "  (after migrating, the project is in the current format, so this list isn't shown again)" : "  （移すと今の書式になるので、この一覧はもう出ません）");
  }
  if (manual.length > 0) {
    console.log(en ? "\nChanges a setting can't undo:" : "\n設定では戻せない変更:");
    for (const b of manual) console.log(`  ${b.id} (${b.version}): ${en ? b.text.en : b.text.ja}${b.manual ? `\n    ${en ? b.manual.en : b.manual.ja}` : ""}`);
  }
}
