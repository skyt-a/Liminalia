import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { translateDiagnosticText, type DataDeclaration, type Registry } from "@liminalia/lang";
import type { CommandImpl } from "@liminalia/runtime";
import type { CommandPlugin } from "@liminalia/plugin-host";
import { TextDocument } from "vscode-languageserver-textdocument";
import { createConnection, DidChangeConfigurationNotification, ErrorCodes, ProposedFeatures, ResponseError, TextDocuments, TextDocumentSyncKind, type Diagnostic } from "vscode-languageserver/node";
import { URI } from "vscode-uri";
import { formatEdits, playTarget, quickFixes, type Lang } from "./actions.ts";
import { diagnosticFilePath } from "./diagnostic-files.ts";
import { completions, definition, documentSymbols, foldingRanges, hover, toLspDiagnostic } from "./features.ts";
import { assetLeftMessage, prepareRename, references, renameEdit, workspaceSymbols } from "./rename.ts";
import { renameFiles } from "./rename-files.ts";
import { LimProject, type ProjectInput } from "./model.ts";
import { buildPlayFrom, localSweeps, readVoiceLockFile, remoteSweeps } from "./play-from.ts";
import type { PlaySweeps } from "@liminalia/editor/play-from";
import { baseRegistry, buildInput, findProjectRoot, insideWorkspace, listAssets, loadCommands, readCastFile, readProjectInfo, scenarioName, type ProjectInfo } from "./project.ts";

/**
 * Liminalia 言語サーバー。開いている .lim ファイルが属するプロジェクト（liminalia.json のあるディレクトリ）を読み込み、
 * lim check と同等の診断結果を通知するとともに、補完・ホバー説明・定義へ移動・アウトライン・リネームなどの LSP リクエストに応答する。
 * エディタで開いているファイルは未保存バッファの内容を優先し、それ以外のファイルはディスク上の内容を参照する。
 */

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

let trusted = true;
/** VS Code で開いているワークスペースフォルダのパス一覧。この配下にあるプロジェクトのみプラグインを読み込む。 */
let workspaceFolders: string[] = [];
/** 別プロセスでプラグインを読み込む際に使用する Node.js パス。既定値はこの言語サーバーを実行しているプロセス（VS Code 内蔵 Node.js）。 */
let nodePath = process.execPath;
let hasConfiguration = false;
let hasWorkspaceFolders = false;
/** リネームや Quick Fix などのメッセージ表示言語（VS Code のロケール設定に追従）。 */
let lang: Lang = "ja";

/** ワークスペースフォルダの URI 配列からファイルシステムパスを抽出する（file: スキーム以外は除外）。 */
function folderPaths(folders: readonly { uri: string }[]): string[] {
  return folders.map((f) => URI.parse(f.uri)).filter((u) => u.scheme === "file").map((u) => u.fsPath);
}

const log = (message: string) => connection.console.log(message);

/** 単一プロジェクトの読み込み状態とキャッシュ。 */
class ProjectState {
  root: string;
  /** liminalia.json を持たない単体ファイルモードかどうか（true の場合 root はそのファイル自身のパス）。 */
  standalone: boolean;
  info: ProjectInfo | null = null;
  /** 設定ファイルの読み込み失敗などのエラーメッセージ。 */
  error: string | null = null;
  registry: Registry = baseRegistry();
  failures: string[] = [];
  data: DataDeclaration[] = [];
  implementations: CommandImpl[] = [];
  plugins: CommandPlugin[] = [];
  speakers: string[] = [];
  cast: Record<string, unknown> = {};
  /** ディスクから読み込んだシナリオテキストのキャッシュ（ファイルパス → テキスト内容、不在時は null）。 */
  disk = new Map<string, string | null>();
  assets = new Map<string, readonly string[]>();
  model: LimProject;
  /** シナリオディレクトリ外で開かれた .lim ファイルを個別のプロジェクトモデルとして保持するマップ。 */
  loose = new Map<string, LimProject>();
  published = new Set<string>();
  ready: Promise<void>;
  private cachedInput: ProjectInput | null = null;
  private watched = false;

  invalidateInput(): void {
    this.cachedInput = null;
  }

  constructor(root: string, standalone: boolean) {
    this.root = root;
    this.standalone = standalone;
    this.model = new LimProject({ registry: this.registry, speakers: [], cast: {}, files: new Map() });
    this.ready = this.reload();
  }

  async reload(): Promise<void> {
    this.invalidateInput();
    this.watched = insideWorkspace(this.root, workspaceFolders);
    this.disk.clear();
    this.assets.clear();
    if (this.standalone) return;
    try {
      this.info = readProjectInfo(this.root);
      this.error = null;
    } catch (e) {
      this.info = null;
      this.error = e instanceof Error ? e.message : String(e);
      log(`${this.root}: ${this.error}`);
      return;
    }
    try {
      const cast = readCastFile(this.info.paths.cast);
      this.speakers = cast.speakers;
      this.cast = cast.cast;
    } catch (e) {
      this.speakers = [];
      this.cast = {};
      log(`${this.info.paths.cast}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const loaded = await loadCommands(this.info, { trusted, workspaceFolders, node: nodePath, log });
    this.invalidateInput();
    this.registry = loaded.registry;
    this.failures = loaded.failures;
    this.data = loaded.data;
    this.implementations = loaded.implementations;
    this.plugins = loaded.plugins;
    for (const f of loaded.failures) log(f);
  }

  /** ディスク上のファイルを読み込んでキャッシュする（ファイル変更イベントを受け取ったらキャッシュを破棄する）。存在しない場合は null を返す。 */
  readDisk(path: string): string | null {
    if (!this.disk.has(path)) {
      let text: string | null = null;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        // ファイルが存在しないか読み込めない場合は null をキャッシュする
      }
      this.disk.set(path, text);
    }
    return this.disk.get(path) ?? null;
  }

  assetsOf(folder: string): readonly string[] {
    if (!this.info) return [];
    let list = this.assets.get(folder);
    if (!list) {
      list = listAssets(join(this.info.paths.assets, folder));
      this.assets.set(folder, list);
    }
    return list;
  }

  /** 開いているファイルは未保存バッファを優先して ProjectInput を構築する。 */
  input(reuse = false): ProjectInput {
    if (!this.info) return { registry: this.registry, speakers: [], cast: {}, files: new Map() };
    // VS Code の監視内で、編集や外部変更がない間だけ読み取り専用の要求に再利用する。
    // 診断、書き換え、テストプレイ用の入力は改めて作る。
    if (reuse && this.watched && this.cachedInput) return this.cachedInput;
    const commands = { registry: this.registry, data: this.data, implementations: this.implementations, failures: this.failures, plugins: this.plugins };
    const input = buildInput(this.info, { commands, speakers: this.speakers, cast: this.cast }, (path) => openText(path) ?? this.readDisk(path), (folder) => this.assetsOf(folder), (path) => this.readDisk(path));
    if (this.watched) this.cachedInput = input;
    return input;
  }

  /** 指定パスがシナリオディレクトリ配下（サブディレクトリを含む）の実在ファイルかどうかを判定する（lim check の対象範囲と同等）。 */
  inScenario(path: string): boolean {
    return this.info !== null && scenarioName(this.info.paths.scenario, path) !== null && existsSync(path);
  }

  /** 指定パスの解析に使用する LimProject モデルとシナリオ名（シナリオディレクトリ内なら "part1/chapter2" 形式）を返す。 */
  modelFor(path: string, reuse = false): { model: LimProject; name: string } {
    const name = (this.info ? scenarioName(this.info.paths.scenario, path) : null) ?? basename(path, ".lim");
    const base = this.input(reuse);
    if (this.inScenario(path) && base.files.has(name)) {
      this.model.update(base);
      return { model: this.model, name };
    }
    // 未保存の新規ファイルやシナリオディレクトリ外のファイルでも、プロジェクト内の他シナリオをジャンプ先として参照できるよう合成し、
    // 同名のファイルが存在する場合はこのファイルを優先する
    const files = new Map(base.files);
    files.set(name, { uri: URI.file(path).toString(), text: openText(path) ?? this.readDisk(path) ?? "" });
    const input: ProjectInput = { ...base, files };
    let model = this.loose.get(path);
    if (model) model.update(input);
    else this.loose.set(path, (model = new LimProject(input)));
    return { model, name };
  }
}

/** プロジェクトルート（liminalia.json がない単体ファイルはそのファイルパス）→ ProjectState のマップ。 */
const projects = new Map<string, ProjectState>();

/** 開いているドキュメントのファイルシステムパス → VS Code 側の URI の対応表（URI エンコード表記の差異を吸収するためパスで逆引きする）。 */
const openPaths = new Map<string, string>();

function openText(path: string): string | undefined {
  return documents.get(openPaths.get(path) ?? URI.file(path).toString())?.getText();
}

function stateFor(path: string): ProjectState {
  const found = findProjectRoot(path);
  const root = found ?? path;
  let state = projects.get(root);
  if (!state) projects.set(root, (state = new ProjectState(root, found === null)));
  return state;
}

async function modelForUri(uri: string, reuse = false): Promise<{ model: LimProject; name: string } | null> {
  const parsed = URI.parse(uri);
  if (parsed.scheme !== "file") return null;
  const state = stateFor(parsed.fsPath);
  await state.ready;
  return state.modelFor(parsed.fsPath, reuse);
}

// ---- 診断の集計と送信 ----

const timers = new Map<ProjectState, ReturnType<typeof setTimeout>>();

function scheduleValidate(state: ProjectState, delay = 250): void {
  state.invalidateInput();
  clearTimeout(timers.get(state));
  timers.set(
    state,
    setTimeout(() => {
      timers.delete(state);
      void validate(state);
    }, delay),
  );
}

async function validate(state: ProjectState): Promise<void> {
  await state.ready;
  if (projects.get(state.root) !== state) return;
  const byUri = new Map<string, Diagnostic[]>();
  const add = (uri: string, d: Diagnostic) => {
    const list = byUri.get(uri);
    if (list) list.push(d);
    else byUri.set(uri, [d]);
  };
  const auxiliary = new Map<string, string[]>();
  const linesOf = (path: string) => {
    let lines = auxiliary.get(path);
    if (!lines) {
      lines = (openText(path) ?? (existsSync(path) ? readFileSync(path, "utf8") : "")).split("\n").map((l) => l.replace(/\r$/, ""));
      auxiliary.set(path, lines);
    }
    return lines;
  };

  if (state.error !== null) {
    add(URI.file(join(state.root, "liminalia.json")).toString(), { severity: 1, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, message: lang === "en" ? (translateDiagnosticText(state.error) ?? state.error) : state.error, source: "lim" });
  } else if (state.info) {
    const info = state.info;
    state.model.update(state.input());
    const files = state.model.input.files;
    for (const d of state.model.diagnostics()) {
      const scenario = files.get(d.file);
      if (scenario) {
        add(scenario.uri, toLspDiagnostic(d, state.model.lines(d.file), lang));
        continue;
      }
      // 設定ファイル、翻訳ファイル、voice-lock.json、プロジェクトデータ（プラグイン検証）、カスタム CSS、画面テンプレートと JS の診断
      const path = diagnosticFilePath(d.file, info, state.model.input.work ?? {});
      if (path) add(URI.file(path).toString(), toLspDiagnostic(d, linesOf(path), lang));
    }
  }

  // シナリオディレクトリ外で開いている単体 .lim ファイルの診断
  for (const doc of documents.all()) {
    const path = URI.parse(doc.uri).fsPath;
    if (!doc.uri.startsWith("file:") || !path.endsWith(".lim") || stateFor(path) !== state) continue;
    if (state.inScenario(path)) continue;
    const { model, name } = state.modelFor(path);
    const own = model.diagnostics().filter((d) => d.file === name);
    for (const d of own) add(doc.uri, toLspDiagnostic(d, model.lines(name), lang));
    if (own.length === 0) byUri.set(doc.uri, byUri.get(doc.uri) ?? []);
  }

  for (const uri of state.published) if (!byUri.has(uri)) byUri.set(uri, []);
  state.published = new Set([...byUri].filter(([, list]) => list.length > 0).map(([uri]) => uri));
  for (const [uri, diagnostics] of byUri) void connection.sendDiagnostics({ uri, diagnostics });
}

// ---- LSP 接続・イベントハンドラ ----

connection.onInitialize((params) => {
  const options = (params.initializationOptions ?? {}) as { trusted?: boolean };
  trusted = options.trusted ?? true;
  hasConfiguration = params.capabilities.workspace?.configuration === true;
  hasWorkspaceFolders = params.capabilities.workspace?.workspaceFolders === true;
  // フォルダを開いていないウィンドウ（null）では、どのプロジェクトのプラグインも読み込まない
  const folders = params.workspaceFolders !== undefined ? params.workspaceFolders : params.rootUri ? [{ uri: params.rootUri, name: "" }] : null;
  workspaceFolders = folderPaths(folders ?? []);
  lang = (params.locale ?? "ja").startsWith("ja") ? "ja" : "en";
  return {
    capabilities: {
      workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: ["@", "#", "=", " ", "{", "/"] },
      hoverProvider: true,
      definitionProvider: true,
      documentSymbolProvider: true,
      documentFormattingProvider: true,
      codeActionProvider: { codeActionKinds: ["quickfix"] },
      renameProvider: { prepareProvider: true },
      referencesProvider: true,
      workspaceSymbolProvider: true,
      foldingRangeProvider: true,
    },
  };
});

connection.onInitialized(async () => {
  if (hasWorkspaceFolders) {
    connection.workspace.onDidChangeWorkspaceFolders((e) => {
      const removed = new Set(folderPaths(e.removed));
      workspaceFolders = [...workspaceFolders.filter((f) => !removed.has(f)), ...folderPaths(e.added).filter((f) => !workspaceFolders.includes(f))];
      reloadAll();
    });
  }
  if (hasConfiguration) {
    void connection.client.register(DidChangeConfigurationNotification.type, { section: "liminalia" });
    await readSettings();
  }
});

async function readSettings(): Promise<void> {
  if (!hasConfiguration) return;
  const settings = (await connection.workspace.getConfiguration("liminalia")) as { node?: string } | null;
  const next = typeof settings?.node === "string" && settings.node !== "" ? settings.node : process.execPath;
  if (next !== nodePath) {
    nodePath = next;
    reloadAll();
  }
}

function reloadAll(): void {
  for (const state of projects.values()) {
    state.ready = state.reload();
    scheduleValidate(state, 0);
  }
}

connection.onDidChangeConfiguration(() => void readSettings());

/** 未信頼だったワークスペースが信頼された際に全プロジェクトのプラグインを再読み込みする。 */
connection.onNotification("liminalia/trusted", () => {
  trusted = true;
  reloadAll();
});

documents.onDidOpen((e) => {
  if (!e.document.uri.startsWith("file:")) return;
  const path = URI.parse(e.document.uri).fsPath;
  openPaths.set(path, e.document.uri);
  scheduleValidate(stateFor(path), 0);
});
documents.onDidChangeContent((e) => {
  if (e.document.uri.startsWith("file:")) scheduleValidate(stateFor(URI.parse(e.document.uri).fsPath));
});
documents.onDidClose((e) => {
  if (!e.document.uri.startsWith("file:")) return;
  const path = URI.parse(e.document.uri).fsPath;
  openPaths.delete(path);
  const state = stateFor(path);
  state.disk.delete(path);
  state.loose.delete(path);
  // シナリオディレクトリ外の単体ファイルは閉じた時点で診断をクリアする
  if (!state.inScenario(path)) void connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
  if (state.standalone) {
    clearTimeout(timers.get(state));
    timers.delete(state);
    projects.delete(state.root);
  } else scheduleValidate(state);
});

connection.onDidChangeWatchedFiles((params) => {
  const touched = new Set<ProjectState>();
  for (const change of params.changes) {
    const path = URI.parse(change.uri).fsPath;
    for (const state of projects.values()) {
      if (path !== state.root && !path.startsWith(state.root + "/") && !path.startsWith(state.root + "\\")) continue;
      const info = state.info;
      const name = basename(path);
      if (name === "liminalia.json" || (info && (path === info.paths.cast || info.plugins.some((p) => path.startsWith(p))))) {
        state.ready = state.reload();
      } else if (info && path.startsWith(info.paths.assets)) {
        state.assets.clear();
      } else {
        state.disk.delete(path);
      }
      touched.add(state);
    }
  }
  for (const state of touched) scheduleValidate(state);
});

connection.onCompletion(async (params) => {
  const m = await modelForUri(params.textDocument.uri, true);
  return m ? completions(m.model, m.name, params.position, lang) : [];
});

connection.onHover(async (params) => {
  const m = await modelForUri(params.textDocument.uri, true);
  return m ? hover(m.model, m.name, params.position, lang) : null;
});

connection.onDefinition(async (params) => {
  const m = await modelForUri(params.textDocument.uri, true);
  return m ? definition(m.model, m.name, params.position) : null;
});

connection.onDocumentSymbol(async (params) => {
  const m = await modelForUri(params.textDocument.uri, true);
  return m ? documentSymbols(m.model, m.name) : [];
});

// ドキュメント整形（lim fmt と共通）。構文エラーがある場合は整形せずエラー通知を出す
connection.onDocumentFormatting(async (params) => {
  const m = await modelForUri(params.textDocument.uri);
  const doc = documents.get(params.textDocument.uri);
  if (!m || !doc) return [];
  const r = formatEdits(m.model, m.name, doc.getText());
  if ("error" in r) {
    void connection.window.showWarningMessage(r.error);
    return [];
  }
  return r.edits;
});

// Quick Fix（診断に紐づく自動修正の提案）
connection.onCodeAction(async (params) => {
  const m = await modelForUri(params.textDocument.uri);
  return m ? quickFixes(m.model, m.name, params.textDocument.uri, params.context.diagnostics, lang) : [];
});

// リネーム事前確認（シーン、ファイル、マクロ、変数、キャラクター、話者、アセットの定義または参照位置）
connection.onPrepareRename(async (params) => {
  const m = await modelForUri(params.textDocument.uri);
  return m ? prepareRename(m.model, m.name, params.position) : null;
});

connection.onRenameRequest(async (params) => {
  const m = await modelForUri(params.textDocument.uri);
  if (!m) return null;
  const state = stateFor(URI.parse(params.textDocument.uri).fsPath);
  const r = renameEdit(m.model, m.name, params.position, params.newName, lang, state.info ? renameFiles(state.info, state.data, openText) : {});
  if ("error" in r) throw new ResponseError(ErrorCodes.InvalidRequest, r.error);
  // アセットのリネームで自動更新できなかった箇所（手動修正対象）がある場合、通知には先頭10件、ログ出力には全件を表示する
  if (r.left && r.left.length > 0) {
    void connection.window.showWarningMessage(assetLeftMessage(r.left, lang));
    log(assetLeftMessage(r.left, lang, Infinity));
  }
  return r.edit;
});

// 参照検索（シーン、ファイル、マクロ、変数、キャラクター、話者、アセット）
connection.onReferences(async (params) => {
  const m = await modelForUri(params.textDocument.uri, true);
  return m ? references(m.model, m.name, params.position, params.context.includeDeclaration) : [];
});

// ワークスペースシンボル検索（全プロジェクトのシーンと @define）
connection.onWorkspaceSymbol(async (params) => {
  // ワークスペースフォルダ直下のプロジェクトは .lim をまだ開いていなくても読み込んで検索対象に含める
  for (const folder of workspaceFolders) if (existsSync(join(folder, "liminalia.json"))) stateFor(join(folder, "liminalia.json"));
  const out = [];
  for (const state of projects.values()) {
    await state.ready;
    if (!state.info) continue;
    state.model.update(state.input());
    out.push(...workspaceSymbols(state.model, params.query));
  }
  return out;
});

// コード折りたたみ範囲の計算（AST ベース）
connection.onFoldingRanges(async (params) => {
  const m = await modelForUri(params.textDocument.uri, true);
  return m ? foldingRanges(m.model, m.name) : [];
});

// ここからテストプレイ（extension.ts の liminalia.playFromHere）: プロジェクトルート・開始シーン・スキップするページ数を返す
connection.onRequest("liminalia/playTarget", async (params: { uri: string; line: number }) => {
  const m = await modelForUri(params.uri);
  const state = stateFor(URI.parse(params.uri).fsPath);
  if (!m || !state.info) return null;
  const at = playTarget(m.model, m.name, params.line);
  return at ? { root: state.root, file: m.name, ...at } : null;
});

// ここからテストプレイ: カーソル行（0始まり）を実行する直前の状態から再開するセーブデータを構築する。studio（開発サーバー URL）があればそのスイープ結果を利用する。
// シナリオディレクトリ外のファイルや開始不可の行では null を返す
connection.onRequest("liminalia/playFrom", async (params: { uri: string; line: number; studio?: string }) => {
  const path = URI.parse(params.uri).fsPath;
  const m = await modelForUri(params.uri);
  const state = stateFor(path);
  const info = state.info;
  if (!m || !info || !state.inScenario(path)) return null;
  const project = m.model;
  const text = project.input.files.get(m.name)?.text;
  if (text === undefined) return null;
  const local = (): PlaySweeps => {
    const scripts = new Map([...project.scripts()].map(([name, script]) => [name, { script, text: project.input.files.get(name)!.text }] as const));
    return localSweeps({ scripts, registry: project.registry, speakers: project.input.speakers, cast: project.input.cast, implementations: state.implementations, config: info.config, data: (name) => readData(info, name), voiceLock: readVoiceLockFile(info.paths.voiceLock) });
  };
  return buildPlayFrom({ file: m.name, text, speakers: project.input.speakers, line: params.line + 1, ...(params.studio ? { studio: remoteSweeps(params.studio) } : {}), local, log });
});

/** プロジェクトデータ（paths.data 配下の .json、拡張子省略可）を読み込む。不在・パース失敗・ディレクトリ外参照の場合は undefined を返す。 */
function readData(info: ProjectInfo, name: string): unknown {
  const path = resolve(info.paths.data, ...(name.endsWith(".json") ? name : `${name}.json`).split("/"));
  if (!path.startsWith(info.paths.data + sep)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

documents.listen(connection);
connection.listen();
