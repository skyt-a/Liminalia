import type { Diagnostic, Script } from "./ast.ts";
import { ExprError, parseExpr } from "./expr.ts";
import type { Registry } from "./registry.ts";
import { variablePaths, variableUses } from "./variables.ts";

/**
 * プロジェクトのデータファイル（paths.data 配下の .json）のスキーマ宣言と検証・リファクタリング処理。
 * プラグイン（@liminalia/sdk の CommandPlugin.data）がこの宣言を提供することで、静的チェック（lim check / Studio）、Studio の自動編集フォーム、
 * リネーム時の参照一括更新、シナリオ変数との整合性チェック、および解放対象 CG の集計を単一のスキーマから駆動する。
 * スキーマ宣言は Studio へそのまま IPC / JSON 転送できるようプレーンな JSON 互換オブジェクトのみで記述する。
 */

/** 各フィールド型に共通の表示メタデータと必須フラグ。 */
interface FieldCommon {
  /** フィールドの表示ラベル（日本語）。 */
  label?: string;
  labelEn?: string;
  /** 補足説明テキスト（Studio の入力フォーム下部に表示される）。 */
  doc?: string;
  docEn?: string;
  /** 必須フィールドかどうか（record 内のプロパティで未指定・null の場合にエラーとする）。 */
  required?: boolean;
}

export type DataField = FieldCommon &
  (
    /** translate: true の場合はプレイヤー向け表示テキストとして扱い、lim i18n で翻訳対象に抽出する（dataTranslatables）。 */
    | { kind: "string"; multiline?: boolean; suggest?: readonly string[]; translate?: boolean }
    | { kind: "number"; min?: number; max?: number }
    | { kind: "int"; min?: number; max?: number }
    | { kind: "bool" }
    | { kind: "enum"; values: readonly string[] }
    /**
     * アセットファイルのパス（folder サブディレクトリ基準）。cg: true の場合、プラグインがこの画像をイベント CG として解放するものとして未到達 CG チェックの母集団に含める。
     * also には folder に存在しない場合のフォールバック検索先ディレクトリを指定する（旧配置との互換用。ランタイム描画側も同じ順序で解決する）。
     */
    | { kind: "asset"; folder: string; cg?: boolean; also?: readonly string[] }
    /**
     * フラグ（変数名）。`game.x`、またはスコープを省略した `x`（`game.x` として扱う）を指定する。
     * use: "set" はプラグインがこのデータを通じて値を書き込む変数（シナリオの @set と同等に集計）、"read" は参照する変数（条件式と同等に集計）を表し、未設定・未使用フラグの照合に用いる。
     */
    | { kind: "flag"; use: "set" | "read" }
    /** 条件式（例: `game.met && game.trust >= 2`）。式中で参照される変数は読み取りフラグ（flagsRead）として集計される。 */
    | { kind: "expr" }
    /** cast.json に登録されたキャラクター ID。 */
    | { kind: "cast" }
    /**
     * シーン参照（ジャンプ先。`#ラベル`, `ファイル`, `ファイル#ラベル`）。base を指定すると、ファイル省略時の `#ラベル` は親レコードの base フィールド（ファイル名）を基準に解決される。
     * ジャンプ先の実在検証およびファイル・ラベルのリネーム追従の対象となる。bare: true の場合は `#` なしの文字列も base ファイル内のラベル名として扱う（例: `kei_window`）。
     */
    | { kind: "scene"; base?: string; bare?: boolean }
    /** シナリオファイル名（拡張子なし）。 */
    | { kind: "file" }
    /** 同一データファイル内の別エントリへの参照（to は参照先コレクションへの JSON Pointer 風パス。例: `/entries` の要素 id や `/categories` のキー）。 */
    | { kind: "ref"; to: string }
    /** 背景画像上の矩形領域（x, y, width, height、ゲーム画面の論理ピクセル単位）。image には同一または親レコード内の背景アセットフィールド名を指定する（Studio で画像上に矩形を描画・編集するため）。 */
    | { kind: "rect"; image?: string }
    /**
     * 画像上の座標点（x, y）。unit が "percent"（デフォルト）なら画像左上からの百分率（0〜100）、"px" ならゲーム画面の論理ピクセル単位。
     * image には背景アセットのフィールド名（同一または親レコード内、Studio のビジュアル座標エディタ用）を指定する。`refフィールド>アセットフィールド` 形式（例: `category>map`）の場合は同一レコードの ref が指す先のアセットを参照する。
     * keys（例: `["x", "y"]`）を指定すると、値を `{ x, y }` オブジェクトにまとめず同一レコード上の 2 つの数値フィールドへ展開する（既存のデータ構造を壊さずビジュアル座標ピッカーを追加したい場合に使用し、この仮想フィールド自体は値を持たない）。
     */
    | { kind: "point"; image?: string; unit?: "percent" | "px"; keys?: readonly [string, string] }
    /** 配列。sortable: true なら Studio 上で並び替え可能になる。key には要素の識別子フィールド名を指定する（3-way マージ時の要素照合に使用）。 */
    | { kind: "list"; of: DataField; sortable?: boolean; key?: string }
    /** 固定フィールド群を持つオブジェクト（レコード）。 */
    | { kind: "record"; fields: Readonly<Record<string, DataField>>; title?: string }
    /** キー文字列から値へのマップ（キー自体が各エントリの ID となる辞書オブジェクト）。 */
    | { kind: "map"; of: DataField }
    /** スキーマを固定しない任意の JSON 値（バリデーションおよびリネーム追従の対象外）。 */
    | { kind: "json" }
  );

export type DataFieldKind = DataField["kind"];

/** データファイル 1 つ分のスキーマ宣言。 */
export interface DataDeclaration {
  /** paths.data ディレクトリからの相対ファイル名（例: `archive.json`）。 */
  file: string;
  /** Studio 上での表示タイトル（日本語）。 */
  title: string;
  titleEn?: string;
  /** ルート要素のフィールド定義（通常は record）。 */
  root: DataField;
  /** ファイルが存在しなくても許容するか（デフォルト true。ファイル未作成時は検証をスキップする）。 */
  optional?: boolean;
}

/** データ内の位置を表すパス（オブジェクトキーと配列インデックスの列）。 */
export type DataPath = readonly (string | number)[];

/** DataPath を RFC 6901 JSON Pointer 文字列（例: `/exams/a/spots/0`）に変換する。 */
export function dataPointer(path: DataPath): string {
  return path.map((p) => `/${String(p).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

/**
 * JSON テキストを走査し、各値の JSON Pointer から開始行番号（1 始まり）へのマップを返す（診断結果から該当行へジャンプするために使用）。
 * パース不能な不正 JSON の場合は空の Map を返す。
 */
export function jsonLines(text: string): Map<string, number> {
  const out = new Map<string, number>();
  let i = 0;
  let line = 1;
  const ws = () => {
    while (i < text.length) {
      const c = text[i]!;
      if (c === "\n") line++;
      else if (c !== " " && c !== "\t" && c !== "\r") break;
      i++;
    }
  };
  // 値の文字列は行番号を数えるだけなので組み立てない。キーもエスケープがある場合だけ復号する。
  const str = (key: boolean): string => {
    const start = ++i;
    let escaped = false;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") {
        escaped = true;
        i += 2;
      } else i++;
    }
    const end = i++;
    if (!key) return "";
    const raw = text.slice(start, end);
    if (!escaped) return raw;
    try {
      return JSON.parse(`"${raw}"`) as string;
    } catch {
      return raw;
    }
  };
  const value = (path: string): void => {
    ws();
    out.set(path, line);
    const c = text[i];
    if (c === "{") {
      i++;
      ws();
      if (text[i] === "}") return void i++;
      while (i < text.length) {
        ws();
        const key = str(true);
        ws();
        i++; // :
        value(`${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "}") return void i++;
        else return;
      }
    } else if (c === "[") {
      i++;
      ws();
      if (text[i] === "]") return void i++;
      let n = 0;
      while (i < text.length) {
        value(`${path}/${n++}`);
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "]") return void i++;
        else return;
      }
    } else if (c === '"') str(false);
    else while (i < text.length && !/[,\]}\s]/.test(text[i]!)) i++;
  };
  try {
    value("");
  } catch {
    return new Map();
  }
  return out;
}

/** walkData の各訪問ノードに渡されるコンテキスト。records は内側（直近の親）から順に並んだ祖先レコード配列。 */
export interface DataVisit {
  field: DataField;
  value: unknown;
  path: DataPath;
  records: readonly Record<string, unknown>[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** スキーマ宣言に沿ってデータ値を再帰的に走査し、各ノードで visit を呼び出す（期待するコンテナ型と一致しない値の内部へは降りない）。 */
export function walkData(field: DataField, value: unknown, visit: (v: DataVisit) => void, path: DataPath = [], records: readonly Record<string, unknown>[] = []): void {
  visit({ field, value, path, records });
  if (value === undefined || value === null) return;
  switch (field.kind) {
    case "list":
      if (Array.isArray(value)) value.forEach((item, i) => walkData(field.of, item, visit, [...path, i], records));
      return;
    case "map":
      if (isRecord(value)) for (const [k, item] of Object.entries(value)) walkData(field.of, item, visit, [...path, k], records);
      return;
    case "record":
      if (isRecord(value)) {
        const inner = [value, ...records];
        for (const [k, f] of Object.entries(field.fields)) walkData(f, value[k], visit, [...path, k], inner);
      }
      return;
    default:
      return;
  }
}

/** フラグ名を完全修飾名（例: `game.x`、スコープ省略時は `game` を補完）に正規化する。有効な識別子でない場合は null を返す。 */
export function flagPath(name: string): string | null {
  const full = /^(game|system|temp)\./.test(name) ? name : `game.${name}`;
  return /^(game|system|temp)\.[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(full) ? full : null;
}

/** シーン指定文字列をファイル名とラベル名に分解する（`#ラベル` 形式の場合は base をファイル名とする）。 */
export function sceneOf(text: string, base: string | null): { file: string | null; label: string | null } {
  const hash = text.indexOf("#");
  const file = hash < 0 ? text : text.slice(0, hash);
  const label = hash < 0 ? null : text.slice(hash + 1);
  return { file: file === "" ? base : file, label: label === "" ? null : label };
}

/** scene フィールドの値を解決してファイル名とラベル名に分解する（bare: true の場合は `#` を含まない値をラベル名として扱う）。 */
function fieldScene(field: Extract<DataField, { kind: "scene" }>, v: string, records: readonly Record<string, unknown>[]): { file: string | null; label: string | null } {
  const base = baseFile(field, records);
  return field.bare && !v.includes("#") ? { file: base, label: v } : sceneOf(v, base);
}

/** 祖先レコードを内側から順に探し、scene フィールドの base プロパティが指す基準ファイル名を取得する。 */
function baseFile(field: Extract<DataField, { kind: "scene" }>, records: readonly Record<string, unknown>[]): string | null {
  if (!field.base) return null;
  for (const r of records) if (typeof r[field.base] === "string") return r[field.base] as string;
  return null;
}

/** データファイル内から抽出された外部参照（アセット、設定・参照フラグ、シーン、キャスト）の一覧。 */
export interface DataReferences {
  assets: { folder: string; path: string; cg: boolean; at: DataPath }[];
  /** このデータを通じてプラグインが値を書き込むフラグ一覧（`game.x` 形式）。 */
  flagsSet: { path: string; at: DataPath }[];
  /** 条件式や read フラグフィールドで参照される変数一覧（`game.x` 形式）。 */
  flagsRead: { path: string; at: DataPath }[];
  scenes: { file: string | null; label: string | null; text: string; at: DataPath }[];
  cast: { who: string; at: DataPath }[];
}

/** スキーマ宣言に基づいてデータ値からすべての外部参照（アセット、フラグ、シーン、キャスト）を収集する。 */
export function dataReferences(decl: DataDeclaration, value: unknown): DataReferences {
  const out: DataReferences = { assets: [], flagsSet: [], flagsRead: [], scenes: [], cast: [] };
  walkData(decl.root, value, ({ field, value: v, path, records }) => {
    if (typeof v !== "string" || v === "") return;
    switch (field.kind) {
      case "asset":
        out.assets.push({ folder: field.folder, path: v, cg: field.cg === true, at: path });
        return;
      case "flag": {
        const p = flagPath(v);
        if (p) (field.use === "set" ? out.flagsSet : out.flagsRead).push({ path: p, at: path });
        return;
      }
      case "expr":
        try {
          for (const p of variablePaths(parseExpr(v))) out.flagsRead.push({ path: p, at: path });
        } catch {
          // 構文エラーの式は checkData 側で診断報告するためここでは無視する
        }
        return;
      case "scene":
        out.scenes.push({ ...fieldScene(field, v, records), text: v, at: path });
        return;
      case "cast":
        out.cast.push({ who: v, at: path });
        return;
      default:
        return;
    }
  });
  return out;
}

/** checkData に渡すプロジェクト側の検証コンテキスト。 */
export interface DataCheckEnv {
  /** 診断オブジェクトの file フィールドに記録する表示用パス（例: `data/archive.json`）。 */
  fileName: string;
  /** 行番号解決用の元 JSON テキスト（省略時はすべて 1 行目として報告する）。 */
  text?: string;
  /** シナリオファイル名から定義済みラベル集合へのマップ。 */
  labels?: ReadonlyMap<string, ReadonlySet<string>>;
  /** 指定されたアセットサブディレクトリ内にファイルが存在するか判定するコールバック。 */
  assetExists?: (folder: string, path: string) => boolean;
  /** cast.json に登録済みのキャラクター名集合。 */
  cast?: ReadonlySet<string>;
}

/** 診断表示用のフィールド名を返す（label があれば label、なければ末尾のキー名）。 */
function fieldName(path: DataPath, field: DataField): string {
  return field.label ?? String(path.at(-1) ?? "");
}

/** ref フィールドの参照先パス to（例: `/entries`）から有効な ID の集合を取得する（map のキー集合または list 要素の id 集合）。 */
function refNames(root: unknown, to: string): Set<string> | null {
  let v: unknown = root;
  for (const part of to.split("/").filter((p) => p !== "")) v = isRecord(v) ? v[part] : undefined;
  if (Array.isArray(v)) return new Set(v.flatMap((x) => (isRecord(x) && typeof x.id === "string" ? [x.id] : typeof x === "string" ? [x] : [])));
  if (isRecord(v)) return new Set(Object.keys(v));
  return null;
}

/** スキーマ宣言とプロジェクト環境に基づいてデータ値を検証し、診断一覧を返す。 */
export function checkData(decl: DataDeclaration, value: unknown, env: DataCheckEnv): Diagnostic[] {
  let lines: Map<string, number> | undefined;
  // ルートがレコードの一覧の場合、参照先はレコードごとに異なる。
  // 深さ優先の走査中、現在のルートに属する各参照先だけを一度ずつ引く。
  let root: unknown;
  const references = new Map<string, Set<string> | null>();
  const lineOf = (path: DataPath) => {
    if (!env.text) return 1;
    lines ??= jsonLines(env.text);
    for (let p = [...path]; ; p = p.slice(0, -1)) {
      const l = lines.get(dataPointer(p));
      if (l !== undefined || p.length === 0) return l ?? 1;
    }
  };
  const out: Diagnostic[] = [];
  const at = (path: DataPath) => (path.length > 0 ? dataPointer(path) : "/");
  const push = (severity: Diagnostic["severity"], code: string, path: DataPath, message: string, messageEn: string, hint?: string, hintEn?: string) =>
    out.push({ severity, code, message, messageEn, file: env.fileName, line: lineOf(path), ...(hint ? { hint } : {}), ...(hintEn ? { hintEn } : {}) });
  walkData(decl.root, value, ({ field, value: v, path, records }) => {
    const name = fieldName(path, field);
    const where = () => at(path);
    // keys 指定の point フィールドは同一レコードの 2 つの数値フィールドへ展開される仮想フィールドのため、それ自体の値検証は行わない（各数値フィールド側で検証される）
    if (field.kind === "point" && field.keys) return;
    if (v === undefined || v === null) {
      if (field.required) push("error", "data-missing", path, `${env.fileName} の ${where()}（${name}）がありません`, `${where()} (${field.labelEn ?? name}) is missing in ${env.fileName}`, "宣言で必須の欄です。値を書きます", "This field is required. Add a value");
      return;
    }
    const wrong = (expected: string, expectedEn: string) =>
      push("error", "data-type", path, `${env.fileName} の ${where()}（${name}）は${expected}で書きます`, `${where()} (${field.labelEn ?? name}) in ${env.fileName} must be ${expectedEn}`);
    switch (field.kind) {
      case "string":
      case "cast":
      case "file":
        if (typeof v !== "string") return wrong("文字", "a string");
        if (field.kind === "cast" && env.cast && v !== "" && !env.cast.has(v))
          push("warning", "data-unknown-cast", path, `${env.fileName} の ${where()} のキャラクター ${v} は cast.json にありません`, `The character ${v} at ${where()} in ${env.fileName} isn't in cast.json`);
        if (field.kind === "file" && env.labels && v !== "" && !env.labels.has(v))
          push("error", "data-unknown-scene", path, `${env.fileName} の ${where()} のファイル ${v} はシナリオにありません`, `The file ${v} at ${where()} in ${env.fileName} isn't in the scripts`);
        return;
      case "number":
      case "int":
        if (typeof v !== "number" || !Number.isFinite(v) || (field.kind === "int" && !Number.isInteger(v))) return wrong(field.kind === "int" ? "整数" : "数", field.kind === "int" ? "an integer" : "a number");
        if ((field.min !== undefined && v < field.min) || (field.max !== undefined && v > field.max)) return wrong(`${field.min ?? ""}〜${field.max ?? ""} の数`, `a number in ${field.min ?? ""}..${field.max ?? ""}`);
        return;
      case "bool":
        if (typeof v !== "boolean") wrong("true か false", "true or false");
        return;
      case "enum":
        if (typeof v !== "string" || !field.values.includes(v)) wrong(`${field.values.join("、")} のどれか`, `one of ${field.values.join(", ")}`);
        return;
      case "asset":
        if (typeof v !== "string") return wrong("素材のパス", "an asset path");
        if (v !== "" && env.assetExists && ![field.folder, ...(field.also ?? [])].some((folder) => env.assetExists!(folder, v)))
          push("error", "data-missing-asset", path, `${env.fileName} の ${where()} の素材 ${field.folder}/${v} がありません`, `The asset ${field.folder}/${v} at ${where()} in ${env.fileName} doesn't exist`);
        return;
      case "flag":
        if (typeof v !== "string") return wrong("フラグの名前", "a flag name");
        if (v !== "" && !flagPath(v)) wrong("変数の名前（game.x か x）", "a variable name (game.x or x)");
        return;
      case "expr":
        if (typeof v !== "string") return wrong("式の文字", "an expression string");
        try {
          parseExpr(v);
        } catch (e) {
          const m = e instanceof ExprError || e instanceof Error ? e.message : String(e);
          push("error", "data-bad-expr", path, `${env.fileName} の ${where()} の式を読めません: ${m}`, `Can't read the expression at ${where()} in ${env.fileName}: ${m}`);
        }
        return;
      case "scene": {
        if (typeof v !== "string") return wrong("ジャンプ先（ファイル#ラベル）", "a target (file#label)");
        if (v === "" || !env.labels) return;
        const s = fieldScene(field, v, records);
        if (!s.file) return push("error", "data-unknown-scene", path, `${env.fileName} の ${where()} のジャンプ先 ${v} のファイルが分かりません`, `Can't tell the file of the target ${v} at ${where()} in ${env.fileName}`, "ファイル#ラベル の形で書きます", "Write it as file#label");
        const labels = env.labels.get(s.file);
        if (!labels) push("error", "data-unknown-scene", path, `${env.fileName} の ${where()} のジャンプ先のファイル ${s.file} はシナリオにありません`, `The file ${s.file} of the target at ${where()} in ${env.fileName} isn't in the scripts`);
        else if (s.label && !labels.has(s.label)) push("error", "data-unknown-scene", path, `${env.fileName} の ${where()} のジャンプ先のシーン ${s.file}#${s.label} がありません`, `The scene ${s.file}#${s.label} at ${where()} in ${env.fileName} doesn't exist`);
        return;
      }
      case "ref": {
        if (typeof v !== "string") return wrong("名前", "a name");
        const current = rootOf(decl, records);
        if (root !== current) {
          references.clear();
          root = current;
        }
        let names = references.get(field.to);
        if (names === undefined) references.set(field.to, names = refNames(root, field.to));
        if (names && v !== "" && !names.has(v)) push("error", "data-unknown-ref", path, `${env.fileName} の ${where()} の ${v} は ${field.to} にありません`, `${v} at ${where()} in ${env.fileName} isn't in ${field.to}`);
        return;
      }
      case "rect":
        if (!isRecord(v) || !["x", "y", "width", "height"].every((k) => typeof v[k] === "number")) wrong("{ x, y, width, height } の数", "{ x, y, width, height } numbers");
        return;
      case "point":
        if (!isRecord(v) || !["x", "y"].every((k) => typeof v[k] === "number" && Number.isFinite(v[k]))) return wrong("{ x, y } の数", "{ x, y } numbers");
        if (field.unit !== "px" && [v.x, v.y].some((n) => (n as number) < 0 || (n as number) > 100)) wrong("0〜100 の { x, y }", "{ x, y } in 0..100");
        return;
      case "list":
        if (!Array.isArray(v)) return wrong("並び（[…]）", "a list ([…])");
        if (field.key) {
          const seen = new Set<string>();
          v.forEach((item, i) => {
            const k = isRecord(item) ? item[field.key!] : undefined;
            if (typeof k !== "string") return;
            if (seen.has(k)) push("error", "data-duplicate", [...path, i], `${env.fileName} の ${where()} に ${field.key} が ${k} のものが二つあります`, `${where()} in ${env.fileName} has two items whose ${field.key} is ${k}`);
            seen.add(k);
          });
        }
        return;
      case "record":
        if (!isRecord(v)) return wrong("記録（{…}）", "an object ({…})");
        return;
      case "map":
        if (!isRecord(v)) wrong("辞書（{…}）", "an object ({…})");
        return;
      case "json":
        return;
    }
  });
  return out;
}

/** 最上位のルートレコード（records の末尾要素、存在しなければ null）を返す。ref の参照先パス to はこのルートを起点に解決する。 */
function rootOf(_decl: DataDeclaration, records: readonly Record<string, unknown>[]): unknown {
  return records.at(-1) ?? null;
}

/** 全シナリオの AST から「ファイル名 → ラベル名集合」（@if 等のネスト内を含む）を構築する。データ内の scene 参照の検証に使用する。 */
export function scriptLabels(scripts: Iterable<readonly [string, Script]>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const visit = (body: Script["body"], names: Set<string>) => {
    for (const s of body) {
      if (s.kind === "label") names.add(s.name);
      else if (s.kind === "if") for (const b of s.branches) visit(b.body, names);
    }
  };
  for (const [file, script] of scripts) {
    const names = new Set<string>();
    visit(script.body, names);
    out.set(file, names);
  }
  return out;
}

/** プロジェクト内に存在するスキーマ宣言付きデータファイルの読み込み済みエントリ。 */
export interface DeclaredData {
  decl: DataDeclaration;
  value: unknown;
  text?: string;
}

/** データファイルから抽出された翻訳対象テキスト（file は paths.data からの相対名、note は JSON Pointer。en は同一レコード内の `<key>En` フィールドに書かれた既存英訳）。 */
export interface DataText {
  file: string;
  source: string;
  note: string;
  en?: string;
}

/** スキーマで translate: true が指定された非空文字列フィールドをすべて抽出する（lim i18n で翻訳カタログに含めるため）。 */
export function dataTranslatables(data: readonly Pick<DeclaredData, "decl" | "value">[]): DataText[] {
  const out: DataText[] = [];
  for (const x of data) {
    walkData(x.decl.root, x.value, ({ field, value, path, records }) => {
      if (field.kind !== "string" || !field.translate || typeof value !== "string" || value.trim() === "") return;
      const key = path.at(-1);
      const en = typeof key === "string" ? records[0]?.[`${key}En`] : undefined;
      out.push({ file: x.decl.file, source: value, note: dataPointer(path), ...(typeof en === "string" && en.trim() !== "" ? { en } : {}) });
    });
  }
  return out;
}

/**
 * データファイル内のフラグとシナリオ全体の変数使用状況を照合する。
 * - データ側で参照（expr または use: "read"）されているが、どのシナリオの @set（および結果格納変数）でもどのデータでも値が設定されない変数を警告する（data-flag-unset。liminalia.json の variables に初期値がある変数は除外）。
 * - データ側で設定（use: "set"）されているが、どのシナリオでもデータでも一度も参照されない変数を情報診断として報告する（data-flag-unread）。
 */
export function checkDataFlags(data: readonly DeclaredData[], scripts: Iterable<readonly [string, Script]>, registry: Registry, o: { variables?: Readonly<Record<string, unknown>>; fileName: (decl: DataDeclaration) => string } = { fileName: (d) => `data/${d.file}` }): Diagnostic[] {
  const refs = data.map((d) => ({ d, r: dataReferences(d.decl, d.value) }));
  if (!refs.some(({ r }) => r.flagsRead.length || r.flagsSet.length)) return [];
  const scriptSet = new Set<string>();
  const scriptRead = new Set<string>();
  for (const [, script] of scripts) {
    for (const u of variableUses(script, registry)) (u.write ? scriptSet : scriptRead).add(u.path);
  }
  const initial = new Set(Object.keys(o.variables ?? {}).map((k) => flagPath(k) ?? k));
  const dataSet = new Set(refs.flatMap(({ r }) => r.flagsSet.map((f) => f.path)));
  const dataRead = new Set(refs.flatMap(({ r }) => r.flagsRead.map((f) => f.path)));
  const out: Diagnostic[] = [];
  const reported = new Set<string>();
  for (const { d, r } of refs) {
    const fileName = o.fileName(d.decl);
    let lines: Map<string, number> | undefined;
    const lineOf = (at: DataPath) => {
      if (!d.text) return 1;
      lines ??= jsonLines(d.text);
      return lines.get(dataPointer(at)) ?? 1;
    };
    for (const f of r.flagsRead) {
      if (!f.path.startsWith("game.") || scriptSet.has(f.path) || dataSet.has(f.path) || initial.has(f.path) || reported.has(`r:${f.path}`)) continue;
      reported.add(`r:${f.path}`);
      out.push({
        severity: "warning",
        code: "data-flag-unset",
        message: `${fileName} が読むフラグ ${f.path} を、どのシナリオの @set もデータも立てません`,
        messageEn: `No @set in the scripts or data sets the flag ${f.path} that ${fileName} reads`,
        file: fileName,
        line: lineOf(f.at),
        hint: `シナリオで @set ${f.path} = true と立てるか、名前の綴りを修正します`,
        hintEn: `Set it in a script with @set ${f.path} = true, or fix the spelling`,
      });
    }
    for (const f of r.flagsSet) {
      if (scriptRead.has(f.path) || dataRead.has(f.path) || reported.has(`s:${f.path}`)) continue;
      reported.add(`s:${f.path}`);
      out.push({
        severity: "info",
        code: "data-flag-unread",
        message: `${fileName} で立てるフラグ ${f.path} を、どのシナリオもデータも読みません`,
        messageEn: `No script or data reads the flag ${f.path} that ${fileName} sets`,
        file: fileName,
        line: lineOf(f.at),
      });
    }
  }
  return out;
}

/** データファイル群を通じて値が設定されるフラグ変数名（`game.x` 形式）の集合を返す。変数名のタイポ検出で書き込み済み変数に含めるために使用する。 */
export function dataFlagsSet(data: readonly DeclaredData[]): Set<string> {
  return new Set(data.flatMap((d) => dataReferences(d.decl, d.value).flagsSet.map((f) => f.path)));
}

/** データファイル内でイベント CG として解放対象（asset の cg: true）になっている画像の `<folder>/<path>` 集合を返す（未到達 CG 検査用）。 */
export function dataCgImages(data: readonly DeclaredData[]): Set<string> {
  const out = new Set<string>();
  for (const d of data) for (const a of dataReferences(d.decl, d.value).assets) if (a.cg) out.add(`${a.folder}/${a.path}`);
  return out;
}

/** リネーム操作の対象種別と変更前後の識別子。 */
export type DataRename =
  /** シーン（ラベル）のリネーム（指定 file 内のラベル from を to へ変更）。 */
  | { kind: "label"; file: string; from: string; to: string }
  /** シナリオファイル名のリネーム。 */
  | { kind: "file"; from: string; to: string }
  /** アセットパスのリネーム（指定 folder 内の相対パス from を to へ変更）。 */
  | { kind: "asset"; folder: string; from: string; to: string }
  /** 変数名（`game.x` 形式）のリネーム。 */
  | { kind: "variable"; from: string; to: string }
  /** キャスト名（キャラクター ID）のリネーム。 */
  | { kind: "cast"; from: string; to: string };

/** クローン済みデータオブジェクトの指定パス（path）の値を value で書き換える。 */
function setAt(root: unknown, path: DataPath, value: unknown): void {
  let o = root as Record<string | number, unknown>;
  for (const p of path.slice(0, -1)) o = o[p] as Record<string | number, unknown>;
  o[path.at(-1)!] = value;
}

/** リネーム操作に応じてデータ内の参照を一括更新する。更新後のクローン値と書き換え箇所数を返す（変更が 0 件なら元の value をそのまま返す）。 */
export function renameInData(decl: DataDeclaration, value: unknown, change: DataRename): { value: unknown; count: number } {
  const edits: { path: DataPath; value: string }[] = [];
  walkData(decl.root, value, ({ field, value: v, path, records }) => {
    if (typeof v !== "string" || v === "") return;
    const put = (next: string) => next !== v && edits.push({ path, value: next });
    switch (field.kind) {
      case "scene": {
        const s = fieldScene(field, v, records);
        if (field.bare && !v.includes("#")) {
          if (change.kind === "label" && s.file === change.file && s.label === change.from) put(change.to);
          return;
        }
        const hash = v.indexOf("#");
        const writtenFile = hash < 0 ? v : v.slice(0, hash);
        if (change.kind === "label" && s.file === change.file && s.label === change.from) put(`${writtenFile}#${change.to}`);
        if (change.kind === "file" && writtenFile === change.from) put(`${change.to}${hash < 0 ? "" : v.slice(hash)}`);
        return;
      }
      case "file":
        if (change.kind === "file" && v === change.from) put(change.to);
        return;
      case "asset":
        if (change.kind === "asset" && (field.folder === change.folder || field.also?.includes(change.folder)) && v === change.from) put(change.to);
        return;
      case "cast":
        if (change.kind === "cast" && v === change.from) put(change.to);
        return;
      case "flag": {
        if (change.kind !== "variable" || flagPath(v) !== change.from) return;
        const short = !/^(game|system|temp)\./.test(v);
        put(short && change.to.startsWith("game.") ? change.to.slice(5) : change.to);
        return;
      }
      case "expr":
        if (change.kind === "variable") put(renameInExpr(v, change.from, change.to));
        return;
      default:
        return;
    }
  });
  if (edits.length === 0) return { value, count: 0 };
  const copy = structuredClone(value);
  for (const e of edits) setAt(copy, e.path, e.value);
  return { value: copy, count: edits.length };
}

/** 式文字列内の変数名 from を to に置換する（部分一致の `game.xy` やプロパティアクセスの `a.game.x` は置換しない）。 */
function renameInExpr(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?<![\\p{ID_Continue}_.$"'])${escaped}(?![\\p{ID_Continue}_])`, "gu"), to);
}

/**
 * JSON データの構造化 3-way マージ（共通祖先 base に対する ours と theirs の変更を統合する）。
 * オブジェクトはキー単位、識別子フィールド（"id" または "key"）を持つオブジェクト配列は要素単位でマージし、
 * 片方のみが変更した箇所はその変更を採用する。双方が同じ箇所を異なる値へ変更していた場合は ours を優先し、該当パスを conflicts に記録する。
 */
export function mergeJson(base: unknown, ours: unknown, theirs: unknown, path: DataPath = [], conflicts: DataPath[] = []): { value: unknown; conflicts: DataPath[] } {
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
  if (same(ours, theirs)) return { value: ours, conflicts };
  if (same(base, ours)) return { value: theirs, conflicts };
  if (same(base, theirs)) return { value: ours, conflicts };
  if (isRecord(base) && isRecord(ours) && isRecord(theirs)) {
    const out: Record<string, unknown> = {};
    const keys = [...new Set([...Object.keys(ours), ...Object.keys(theirs)])];
    for (const k of keys) {
      const merged = mergeJson(base[k], ours[k], theirs[k], [...path, k], conflicts).value;
      if (merged !== undefined) out[k] = merged;
    }
    return { value: out, conflicts };
  }
  if (Array.isArray(base) && Array.isArray(ours) && Array.isArray(theirs)) {
    const key = itemKey(base) ?? itemKey(ours) ?? itemKey(theirs);
    if (key) return { value: mergeKeyed(base, ours, theirs, key, path, conflicts), conflicts };
  }
  conflicts.push(path);
  return { value: ours, conflicts };
}

/** 配列要素を同一性照合するためのキー名を返す（全要素が文字列の "id" または "key" プロパティを持つ場合のみそのプロパティ名、なければ null）。 */
function itemKey(list: readonly unknown[]): string | null {
  if (list.length === 0) return null;
  for (const k of ["id", "key"]) if (list.every((x) => isRecord(x) && typeof x[k] === "string")) return k;
  return null;
}

/** キー付きオブジェクト配列を要素単位で 3-way マージする。並び順は ours を基準とし、theirs で新規追加された要素はその直前要素の後ろへ挿入する。 */
function mergeKeyed(base: readonly unknown[], ours: readonly unknown[], theirs: readonly unknown[], key: string, path: DataPath, conflicts: DataPath[]): unknown[] {
  const id = (x: unknown) => (isRecord(x) ? String(x[key]) : "");
  const byBase = new Map(base.map((x) => [id(x), x]));
  const byOurs = new Map(ours.map((x) => [id(x), x]));
  const byTheirs = new Map(theirs.map((x) => [id(x), x]));
  const order: string[] = [];
  if (byTheirs.size === theirs.length && byOurs.size === ours.length) {
    // 連続して追加された項目を挿入位置ごとに束ねる。直前の項目をこちらで削除していれば末尾へ送る。
    const after = new Map<string, string[]>();
    const tail: string[] = [];
    let anchor: string | undefined;
    let target = order;
    for (const k of byTheirs.keys()) {
      if (byOurs.has(k)) anchor = k;
      else if (byBase.has(k)) {
        anchor = undefined;
        target = tail;
      } else {
        if (anchor !== undefined) {
          after.set(anchor, target = []);
          anchor = undefined;
        }
        target.push(k);
      }
    }
    for (const k of byOurs.keys()) {
      order.push(k);
      const added = after.get(k);
      if (added) for (const key of added) order.push(key);
    }
    for (const key of tail) order.push(key);
  } else {
    // 重複キーを含む入力では最初に見つかった位置へ差し込む従来の順序を保つ。
    for (const x of ours) order.push(id(x));
    theirs.forEach((x, i) => {
      const k = id(x);
      if (byOurs.has(k) || byBase.has(k)) return;
      const before = i > 0 ? id(theirs[i - 1]) : null;
      const at = before === null ? 0 : order.indexOf(before) + 1;
      order.splice(at > 0 ? at : before === null ? 0 : order.length, 0, k);
    });
  }
  const out: unknown[] = [];
  for (const k of order) {
    const b = byBase.get(k);
    const o = byOurs.get(k);
    const t = byTheirs.get(k);
    if (b !== undefined && t === undefined) {
      // theirs 側で削除された要素: ours 側で未変更なら削除を採用し、変更されていればコンフリクトとして残す
      if (o !== undefined && JSON.stringify(o) !== JSON.stringify(b)) {
        conflicts.push([...path, k]);
        out.push(o);
      }
      continue;
    }
    if (b !== undefined && o === undefined) continue;
    const merged = mergeJson(b, o ?? t, t ?? o, [...path, k], conflicts).value;
    if (merged !== undefined) out.push(merged);
  }
  // ours 側で削除された要素（order には含まれないため別途走査）: theirs 側で変更されていればコンフリクトとして残す
  for (const [k, b] of byBase) {
    if (byOurs.has(k)) continue;
    const t = byTheirs.get(k);
    if (t !== undefined && JSON.stringify(t) !== JSON.stringify(b)) {
      conflicts.push([...path, k]);
      out.push(t);
    }
  }
  return out;
}
