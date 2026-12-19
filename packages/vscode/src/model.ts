import { blockLookup, type Block } from "@liminalia/lang/line-syntax";
import {
  castProblems,
  defineSpec,
  englishDiagnostic,
  parse,
  type Cast,
  type CastEntry,
  type CommandSpec,
  type Diagnostic,
  type JsonSchema,
  type ProjectFileCheckCache,
  type Registry,
  type Script,
  type Statement,
} from "@liminalia/lang";
import { projectDiagnostics, type CommandPlugin, type ProjectCheckConfig, type ProjectCheckInput } from "@liminalia/plugin-host";

/**
 * 拡張機能が扱う単一プロジェクトのインメモリモデル（シナリオテキスト・コマンド仕様・話者・キャスト）。
 * ファイルシステムや VS Code API には直接触れず、渡された入力データのみから構文チェック・補完・ホバー説明・定義位置を計算する。
 */

/** 単一のシナリオファイル。Map のキー名は拡張子を除いた識別子（ジャンプ先の `ファイル` 指定と同形式）。 */
export interface ScenarioFile {
  uri: string;
  text: string;
}

export interface ProjectInput {
  registry: Registry;
  speakers: readonly string[];
  /** cast.json の cast オブジェクト（スキーマ不正の状態も許容する）。 */
  cast: Readonly<Record<string, unknown>>;
  files: ReadonlyMap<string, ScenarioFile>;
  /** liminalia.json のうち構文チェックや整形で参照する設定項目。 */
  config?: { extra?: unknown; afterLoad?: unknown; ui?: unknown; items?: unknown; variables?: unknown; allowScript?: unknown; punctuation?: unknown; severity?: unknown; indent?: unknown; formatExpressions?: unknown; sourceLanguage?: string | undefined; commandDefaults?: unknown; chapters?: unknown; baseRegistry?: Registry; languages?: unknown; entry?: unknown; sound?: unknown };
  /** 原文以外の各言語の翻訳ファイル内容（ファイルが存在しない場合は null）。 */
  translations?: readonly { language: string; text: string | null }[];
  /** 指定アセットフォルダ（backgrounds など）内のファイル一覧（フォルダからの相対パス）を返す関数。 */
  assets?: (folder: string) => readonly string[];
  /** 指定アセットフォルダ内に該当パスが存在するかを返す関数（未指定時はアセットの実在チェックを行わない）。 */
  assetExists?: (folder: string, path: string) => boolean;
  /** アセットの実ファイル名を解決する関数を生成するファクトリ（大文字・小文字の不一致検出用。チェック実行ごとに再生成する。@liminalia/lang の assetNameResolver）。 */
  assetActual?: () => (folder: string, path: string) => string | null | undefined;
  /** アセットファイルの先頭バイト列を返す関数（Git LFS ポインタのままのアセットを検出する。@liminalia/project の assetHeads と同等）。 */
  assetHead?: (folder: string, path: string) => Uint8Array | null;
  /** SVG アセットのテキスト内容を返す関数（外部 <image> 参照を検出する。@liminalia/project の assetSvgTexts と同等）。 */
  assetSvgText?: (folder: string, path: string) => string | null;
  /** 読み込みに失敗したプラグイン一覧（エラー理由付き）。存在する場合は未知コマンドのエラーを警告に緩和する。 */
  pluginFailures?: readonly string[];
  /**
   * lim check と同等のプロジェクト全体チェックに使用する追加データ（@liminalia/plugin-host の projectDiagnostics に渡す。project.ts の buildInput で生成）。
   * 未指定時（プロジェクト外の単体ファイルなど）はシナリオ・キャスト・上記の config のみでチェックする。
   */
  work?: ProjectWork;
}

/** lim check と同等のプロジェクト全体チェック用にプロジェクトディレクトリから読み込んだデータ群。 */
export interface ProjectWork {
  root: string;
  /** パース済みの liminalia.json 設定オブジェクトと元の生テキスト。 */
  config: ProjectCheckConfig;
  configText: string | null;
  /** cast.json の生テキストと診断出力用のファイル名（プロジェクトルートからの相対パス）。 */
  castText: string | null;
  castFile: string;
  /** 読み込み済みプラグイン一覧（標準コマンドを含む。別プロセスで読み込んだプラグインはコマンド仕様とデータ宣言のみ保持）。 */
  plugins: readonly CommandPlugin[];
  data: (name: string) => unknown;
  dataText: (name: string) => string | undefined;
  dataFolder: string;
  voiceLockText: string | null;
  /** シナリオパックのシナリオと翻訳データ（@liminalia/project の listPackSources、lim check と共通）。 */
  packs?: ProjectCheckInput["packs"];
  /** プロジェクトディレクトリ内の任意ファイル参照（カスタム CSS の ui.css とその url() 参照先の検証用。エディタで開いている場合は未保存テキストを優先）。 */
  projectFiles?: { text(path: string): string | null; exists(path: string): boolean };
  readFont: (file: string) => Uint8Array | null;
  /**
   * 翻訳ファイル検証用の JSON Schema（読み込み失敗時は null）。
   * liminalia.json と cast.json のスキーマ検証は VS Code 標準の JSON 検証（package.json の jsonValidation）が同じ Schema で担うため、ここでは JSON 構文エラーのみを報告する。
   */
  langSchema: JsonSchema | null;
  /** UTF-8 として不正なシナリオファイル（シナリオ名 → 推定エンコーディング名）。該当ファイルは bad-encoding のみを報告する。 */
  encodings?: ReadonlyMap<string, string>;
  /** カスタム画面テンプレート（ui.templates）の検証用データ（@liminalia/plugin-host の ProjectCheckInput["screenTemplates"]）。 */
  screenTemplates?: ProjectCheckInput["screenTemplates"];
}

/** 単一ファイル内で定義された @define マクロの情報。 */
export interface DefineInfo {
  name: string;
  file: string;
  line: number;
  spec: CommandSpec;
  node: Extract<Statement, { kind: "define" }>;
}

export class LimProject {
  input: ProjectInput;
  private readonly fileChecks: ProjectFileCheckCache = new WeakMap();
  private readonly labelCache = new WeakMap<Script, { name: string; line: number }[]>();
  private readonly defineCache = new WeakMap<Script, DefineInfo[]>();
  private readonly lineCache = new Map<string, { text: string; lines: string[]; block: (line: number) => Block }>();
  private readonly parsed = new Map<string, { text: string; speakers: string; script: Script }>();

  constructor(input: ProjectInput) {
    this.input = input;
  }

  update(input: ProjectInput): void {
    this.input = input;
    for (const name of this.parsed.keys()) if (!input.files.has(name)) this.parsed.delete(name);
    for (const [name, cached] of this.lineCache) if (input.files.get(name)?.text !== cached.text) this.lineCache.delete(name);
  }

  get registry(): Registry {
    return this.input.registry;
  }

  /** パース済み AST を返す（テキスト内容が変化していなければキャッシュを再利用する）。 */
  script(name: string): Script | null {
    const file = this.input.files.get(name);
    if (!file) return null;
    const speakers = this.input.speakers.join("\n");
    const cached = this.parsed.get(name);
    if (cached && cached.text === file.text && cached.speakers === speakers) return cached.script;
    const script = parse(file.text, name, { speakers: this.input.speakers });
    this.parsed.set(name, { text: file.text, speakers, script });
    return script;
  }

  scripts(): Map<string, Script> {
    const out = new Map<string, Script>();
    for (const name of [...this.input.files.keys()].sort()) out.set(name, this.script(name)!);
    return out;
  }

  /** 連続するホバーや診断範囲の取得で本文全体を分割し直さない。全ファイル分は保持しない。 */
  private source(name: string) {
    const text = this.input.files.get(name)?.text ?? "";
    const cached = this.lineCache.get(name);
    if (cached?.text === text) return cached;
    const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
    const source = { text, lines, block: blockLookup(lines) };
    this.lineCache.set(name, source);
    if (this.lineCache.size > 8) this.lineCache.delete(this.lineCache.keys().next().value!);
    return source;
  }

  lines(name: string): readonly string[] {
    return this.source(name).lines;
  }

  blockAt(name: string, line: number): Block {
    return this.source(name).block(line);
  }

  /** スキーマエラーのない有効なキャスト定義のみを返す。 */
  castEntries(): Record<string, CastEntry> {
    const broken = new Set(castProblems(this.input.cast).map((p) => p.who));
    return Object.fromEntries(Object.entries(this.input.cast as Cast).filter(([who]) => !broken.has(who)));
  }

  /** ファイル内の全ラベル一覧を返す（@if ブロック内のラベルも含む）。 */
  labels(name: string): { name: string; line: number }[] {
    const script = this.script(name);
    if (!script) return [];
    const cached = this.labelCache.get(script);
    if (cached) return cached;
    const out: { name: string; line: number }[] = [];
    walk(script.body, (s) => {
      if (s.kind === "label") out.push({ name: s.name, line: s.line });
    });
    this.labelCache.set(script, out);
    return out;
  }

  /** ファイル内の @define マクロ定義一覧を返す。 */
  defines(name: string): DefineInfo[] {
    const script = this.script(name);
    if (!script) return [];
    const cached = this.defineCache.get(script);
    if (cached) return cached;
    const out: DefineInfo[] = [];
    walk(script.body, (s) => {
      if (s.kind !== "define" || s.name === "") return;
      const spec = defineSpec(s);
      if (spec) out.push({ name: s.name, file: name, line: s.line, spec, node: s });
    });
    this.defineCache.set(script, out);
    return out;
  }

  /** ファイルのトップレベルにある @use の参照先ファイル名一覧を返す。 */
  uses(name: string): string[] {
    return (this.script(name)?.body ?? []).flatMap((s) => (s.kind === "use" ? [s.file] : []));
  }

  /** 指定ファイルから呼び出し可能な @define マクロ一覧を返す（自ファイルおよび @use 先ファイルの定義）。 */
  visibleDefines(name: string): Map<string, DefineInfo> {
    const out = new Map<string, DefineInfo>();
    for (const used of this.uses(name)) for (const d of this.defines(used)) out.set(d.name, d);
    for (const d of this.defines(name)) out.set(d.name, d);
    return out;
  }

  /** プロジェクト全体から指定名の @define マクロを検索する（@use 漏れヒントの提示用）。 */
  findDefine(defineName: string): DefineInfo | null {
    for (const file of this.input.files.keys()) {
      const d = this.defines(file).find((x) => x.name === defineName);
      if (d) return d;
    }
    return null;
  }

  /**
   * lim check と同等のプロジェクト診断を実行する（@liminalia/plugin-host の projectDiagnostics を使用し、lim check・Studio・MCP と同一の診断結果を返す）。
   * 各診断の file にはシナリオ名、cast.json、liminalia.json、lang/<言語>.json などの識別子が入る。
   */
  diagnostics(): Diagnostic[] {
    const config = this.input.config ?? {};
    const work = this.input.work;
    const files = new Map<string, { script: Script; text: string }>();
    for (const [name, file] of [...this.input.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) files.set(name, { script: this.script(name)!, text: file.text });
    // プロジェクト外の単体ファイルでは、渡された config 項目のみから lim check 互換の設定オブジェクトを組み立てる
    const projectConfig: ProjectCheckConfig = work?.config ?? {
      entry: config.entry,
      afterLoad: config.afterLoad,
      extra: config.extra,
      variables: config.variables,
      commandDefaults: config.commandDefaults,
      chapters: config.chapters,
      ui: config.ui,
      items: config.items,
      languages: config.languages,
      allowScript: config.allowScript,
      check: { punctuation: config.punctuation, severity: config.severity, sound: config.sound },
    };
    const out = projectDiagnostics({
      root: work?.root ?? "",
      files,
      config: projectConfig,
      configText: work?.configText ?? null,
      cast: this.input.cast,
      speakers: this.input.speakers,
      castText: work?.castText ?? null,
      castFile: work?.castFile ?? "cast.json",
      schemas: { liminalia: null, cast: null, lang: work?.langSchema ?? null },
      registry: this.registry,
      baseRegistry: config.baseRegistry ?? this.registry,
      plugins: work?.plugins ?? [],
      data: work?.data ?? (() => undefined),
      ...(work
        ? {
            dataText: work.dataText,
            dataFolder: work.dataFolder,
            voiceLockText: work.voiceLockText,
            ...(work.packs ? { packs: work.packs } : {}),
            ...(work.projectFiles ? { projectFiles: work.projectFiles } : {}),
            readFont: work.readFont,
            ...(work.encodings ? { encodings: work.encodings } : {}),
            ...(work.screenTemplates ? { screenTemplates: work.screenTemplates } : {}),
          }
        : {}),
      translations: this.input.translations ?? [],
      assets: this.input.assetExists ? { exists: this.input.assetExists, ...(this.input.assets ? { files: this.input.assets } : {}), ...(this.input.assetActual ? { actual: this.input.assetActual() } : {}), ...(this.input.assetHead ? { head: this.input.assetHead } : {}), ...(this.input.assetSvgText ? { svgText: this.input.assetSvgText } : {}) } : null,
    }, this.fileChecks);
    const failures = this.input.pluginFailures ?? [];
    if (failures.length === 0) return out;
    // プラグインの読み込みに失敗している場合、未知コマンドが当該プラグイン由来の可能性があるためエラーではなく警告に緩和する
    return out.map((d) =>
      d.code === "unknown-command"
        ? { ...d, severity: "warning", message: `${d.message}（読み込めなかったプラグインのコマンドの可能性があります）`, messageEn: `${englishDiagnostic(d).message} (it may be a command of a plugin that couldn't be loaded)` }
        : d,
    );
  }
}

export function walk(body: readonly Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) walk(b.body, fn);
    if (s.kind === "define") walk(s.body, fn);
  }
}
