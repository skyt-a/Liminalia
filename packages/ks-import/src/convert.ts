import { AUTO_POSITION, DEFAULT_APPEARANCE, NAME_PATTERN, VARIABLE_PATH, appearanceKey, positionNames, resolveVariant, scanHtml, speechLine, speechOpenAt, type Cast, type Registry } from "@liminalia/lang";
import { applyCharaConfig, spriteConfigArgs, collectCharas, DEFAULT_CHARA_CONFIG, speakerName, type CharaConfig, type CharaDefs } from "./chara.ts";
import { convertJsAssignments, convertJsExpression } from "./js-expr.ts";
import { compile } from "./compile.ts";
import { inlineRubyPlain, splitInlineRuby } from "./inline-ruby.ts";
import { entity, markEntities, localMacros, unmark, UNSUPPORTED, type MacroBody, type MacroSignature } from "./macros.ts";
import type { Diagnostic, Params, RawCommand, ScenarioIR } from "./types.ts";

/**
 * .ks シナリオを .lim 形式に変換するコアモジュール。
 *
 * TyranoScript の実効値（属性省略時は TyranoScript の標準既定値）を解決し、Liminalia 側の既定値と異なるパラメータのみを出力する。
 * 動作の差異が生じる箇所は診断メッセージとして記録する。対応ルールがないタグも破棄せず汎用コマンド形式（`@タグ名 パラメータ…`）で出力し、
 * 未対応タグ（`generic`）として集計する。
 */

export type Outcome = "mapped" | "dropped" | "generic" | "manual";

export interface ConvertStats {
  /** タグ名ごとの変換結果（Outcome）別件数。地の文は `"text"` として集計する。 */
  byTag: Record<string, Partial<Record<Outcome, number>>>;
}

/** プロジェクト固有タグのカスタム変換結果。変換関数が null を返した場合は汎用コマンド形式で出力する。 */
export interface TagConversion {
  name: string;
  positional: string[];
  /** `[パラメータ名, .lim の出力値, .lim の既定値]` のタプル配列。出力値が既定値と一致する場合は出力を省略する。 */
  named: [string, string, string | null][];
  /** 変換自体は成功したが挙動に差異が生じる点の注記一覧（警告診断として記録される）。 */
  notes?: string[];
  /**
   * 直後の `[s]` タグの出力を抑制するかどうか。UI を表示して結果に応じて分岐ジャンプするコマンドは、
   * TyranoScript では直後に `[s]` を置いて停止させ UI 側から `[jump]` していたが、Liminalia ではコマンド内部で遷移を完結させるため `[s]` が不要になる。
   * ただしタグに `cond` 属性がある場合（条件不一致時に `[s]` までフォールスルーして停止し得る場合）は抑制しない。
   */
  swallowStop?: boolean;
  /**
   * このタグ単体では何も出力しないフラグ（`name` は無視される）。複数タグを1行のコマンドに集約する変換において、
   * 終端タグに到達するまでの先行タグ（`[keyframe]` / `[frame]` を `[endkeyframe]` で `@keyframe` 1行にまとめる場合など）で使用する。`notes` は診断として記録される。
   */
  drop?: boolean;
  /** Liminalia でサポートしない理由。指定時は汎用形式で出力せず、`TODO` コメントと理由付きのエラー診断を出力する（`name` は無視される）。 */
  unsupported?: string;
}

export type TagProfile = Record<string, (pm: Params, ctx?: { file: string }) => TagConversion | null>;

export interface ConvertOptions {
  /** プロジェクト全体で話者として登録される表示名の集合。地の文の行頭がこれらと衝突する場合にエスケープするため使用する。 */
  speakers?: ReadonlySet<string>;
  /** カスタムタグ変換関数のマップ（タグ名 → 変換関数）。組み込みのタグ変換より優先される。 */
  profile?: TagProfile;
  /**
   * `[iscript]` / `[eval]` 内の JS コードをプロジェクト固有コマンド行へ置換するフック。
   * 置換後の .lim 行配列を返し、null を返した場合は `@script` ブロックに出力して手動移行対象（`manual`）とする。
   */
  scriptProfile?: (code: string) => string[] | null;
  /**
   * プロジェクト全体の `[chara_new]` / `[chara_face]` 定義。話者名（`jname`）の解決、未定義キャラクター・表情の検証、`storage` 直指定時の差分名生成に使用する。
   * 省略時は単一ファイル内の定義のみを使用し、定義が1件もない場合は未定義チェックを行わない。
   */
  charas?: CharaDefs;
  /** このファイルの実行開始時点における `[chara_config]` 設定。省略時は TyranoScript の標準既定値を使用する。 */
  charaConfig?: CharaConfig;
  /**
   * 出力予定のキャスト定義（`[chara_new]` 由来定義と `tatie` 設定をマージしたもの）。
   * `[tatie]` タグの整合性検証と、`[chara_*]` 使用時に立ち絵セット `"default"` を明示すべきかの判定に使用する。省略時は検証しない。
   */
  cast?: Cast;
  /**
   * 呼び出し可能なマクロのシグネチャ一覧（`[macro]` から変換した `@define`）。
   * 省略時は同一ファイル内の `[macro]` をそのファイル内の `@define` に変換する。プロジェクト一括インポート（`importTyrano`）では
   * 全マクロを1つのライブラリファイルへ集約してここに渡し、呼び出し側ファイルの先頭に `@use <ライブラリ名>` を出力する。
   */
  macros?: ReadonlyMap<string, MacroSignature>;
  /** シナリオ変換の対象外とする .ks の集合（`system/` 配下やプラグインの `init.ks` など、`data/scenario` からの相対パス）。これらへの `[call]` は出力しない。 */
  skipCalls?: ReadonlySet<string>;
  /** コマンド仕様のレジストリ。マクロ定義内のパラメータがどのコマンドに渡されているかを追跡してパラメータ型を推論するために使用する。 */
  registry?: Registry;
}

/** `ScenarioIR` 内の変換対象インデックス範囲（`[macro]` 本体を `@define` として部分変換する際に使用）。 */
export interface ConvertRange {
  ir: ScenarioIR;
  from: number;
  to: number;
  macro?: MacroBody;
}

export interface ConvertResult {
  text: string;
  diagnostics: Diagnostic[];
  stats: ConvertStats;
  /** このファイル内の台詞行で使用された話者名の集合。 */
  speakers: Set<string>;
  /** このファイル内の立ち絵操作で参照されたキャラクター ID の集合。 */
  cast: Set<string>;
  /** マクロ呼び出しのために `@use` が必要なライブラリファイル名の集合。 */
  uses: Set<string>;
  /** `storage` 属性で直接指定された画像に対して自動採番した差分名マップ（キャラクター ID → 差分名 → 画像パス）。`cast.json` への追記に使用する。 */
  variants: Map<string, Map<string, string>>;
  /**
   * 行単位のソースマップ。出力された `text` の各行（インデックス = 行番号 - 1）が元の .ks のどこに由来するかを示す。
   * 空行や `@use` など元の .ks に対応箇所がない行は null。`lim backport` による書き戻しで使用する。
   */
  map: (LineOrigin | null)[];
}

/** .lim の行種別（ソースマップ記録用）。 */
export type LineKind =
  | "text"
  | "command"
  | "label"
  | "if"
  | "elif"
  | "else"
  | "end"
  | "choice"
  | "option"
  | "choice-end"
  | "script"
  | "define"
  | "comment";

/** 出力された .lim の1行と元の .ks 上の位置との対応情報。 */
export interface LineOrigin {
  kind: LineKind;
  /** 生成元となった .ks の行番号範囲（1始まり、両端を含む）。 */
  from: number;
  to: number;
  /** この行を生成した .ks タグのインデックス配列（`ScenarioIR.commands` 上の位置）。本文行では省略される。 */
  tags?: number[];
}

/**
 * 静的解析で追跡可能な範囲の立ち絵表示状態。`shown` が null の場合は表示状態が不明であることを示す
 * （ラベル、条件分岐、サブルーチン呼び出し、未対応タグの直後は実行経路によって状態が確定しないためリセットする）。
 */
interface CharaTrack {
  shown: boolean | null;
  /** 現在表示中の立ち位置（.lim の `at` / `x` / `y`）。不明な場合は null。 */
  position: SpritePosition | null;
  /** 現在表示中の立ち絵セットと差分（`tatie: true` は `[tatie]` タグによる表示）。不明な場合は null。 */
  current: { appearance: string; variant: string; tatie?: true } | null;
  /** 次回 `face` 指定なしの `[chara_show]` で表示される表情名（TyranoScript が保持する `storage` 状態）。 */
  storage: string;
  /** 左右反転状態（TyranoScript では非表示にした後も記憶される）。 */
  reflect: boolean;
}

/** .lim の `@chara` における位置指定（`at` / `x` / `y`）。`x` と `y` の両方がある場合は `at` を出力しない。 */
interface SpritePosition {
  at: string;
  x?: string;
  y?: string;
}

/** 台詞の開始クォート文字（日本語鉤括弧・丸括弧および英語引用符 `"` / `“`。英語引用符で始まる場合は `話者 "…"` のように半角スペースを挟んで出力する）。 */
const SPEECH_OPENERS = /^[「『（("“]/;

/** コマンドの名前付きパラメータ指定: `[パラメータ名, .lim の出力値, .lim の既定値]`。出力値が既定値と一致する場合は省略する。 */
type Named = [key: string, value: string, defaultValue: string | null];

/** `[glink]` 等から `[s]` までの選択肢構成ブロック内に配置され得るタグ集合。 */
const CHOICE_PARTS = new Set(["glink", "button", "clickable", "locate", "edit", "s"]);
/** `@choice` 内の選択肢行になるタグ集合。これらの `cond` 属性は `@if` で囲まず選択肢行の `if=(式)` パラメータに変換する（`[link]` は `[endlink]` 側で選択肢行になる）。 */
const OPTION_TAGS = new Set(["glink", "button", "clickable"]);

export function convert(source: string, file: string, options: ConvertOptions = {}, range?: ConvertRange): ConvertResult {
  return convertCompiled(range?.ir ?? compile(source, file), source, file, options, range);
}

/** 一括取り込みではマクロ解決済みの入力を本文変換にも使う。 */
export function convertCompiled(ir: ScenarioIR, source: string, file: string, options: ConvertOptions, range?: ConvertRange): ConvertResult {
  const commands = ir.commands;
  const charas = options.charas ?? collectCharas([{ file, source, ...(range ? {} : { commands }) }]).defs;
  const diagnostics: Diagnostic[] = range ? [] : ir.diagnostics.filter((d) => d.severity === "error");
  // 外部からマクロ表が渡されていない場合は、同一ファイル内の [macro] をインラインの @define として変換する
  const inlineDefines = new Map<number, string[]>();
  let localStats: ConvertStats | null = null;
  if (!range && options.macros === undefined) {
    // マクロ本体の変換にも同一ファイル内の立ち絵定義を適用する
    const local = localMacros(ir, file, charas.charas.size > 0 ? { ...options, charas } : options);
    options = { ...options, macros: local.macros };
    for (const [index, lines] of local.defines) inlineDefines.set(index, lines);
    diagnostics.push(...local.diagnostics);
    localStats = local.stats;
  }
  const macro = range?.macro;
  const stats: ConvertStats = localStats ?? { byTag: {} };
  const speakers = new Set<string>();
  const cast = new Set<string>();
  const knownSpeakers = [...(options.speakers ?? [])];
  /** 未定義のキャラクターや表情をエラーとして検証するかどうか（キャラクター定義が1件以上判明している場合のみ有効）。 */
  const validateCharas = options.charas !== undefined || charas.charas.size > 0;
  let charaConfig: CharaConfig = { ...(options.charaConfig ?? DEFAULT_CHARA_CONFIG) };
  const tracks = new Map<string, CharaTrack>();
  const variants = new Map<string, Map<string, string>>();

  const out: string[] = [];
  /** `out` の各出力行に対応するソースマップエントリ配列。 */
  const origins: (LineOrigin | null)[] = [];
  /** 現在変換中のコマンドに対するソースマップ位置情報。 */
  let here: LineOrigin = { kind: "command", from: 0, to: 0 };
  /** 複数タグ集約の途中で出力を保留したタグ（`TagConversion.drop`）のインデックス配列。直後に出力される行の `tags` に合流させる。 */
  let pendingDrops: number[] = [];
  let depth = 0;
  let speaker = "";
  let lineBuf = "";
  let lineStart = 0;
  /** 本文バッファに最後に出力を追加した .ks 行番号、および直前イテレーション時点の `lineBuf` スナップショット（本文行のソースマップ終端行の算出用）。 */
  let lineEnd = 0;
  let bufMark = "";
  let ruby: { reading: string; base: string } | null = null;
  let choice: { line: string; text: string; args?: string; origin: LineOrigin }[] = [];
  let currentLine = 0;
  let currentTag = "";
  /** インラインの `{speed …}` ブロックを開いているかどうか。 */
  let speedOpen = false;
  /** 直前に変換したカスタムコマンドが後続の `[s]` タグを吸収するかどうか。 */
  let swallowStop = false;
  /** カスタムタグ変換関数にプレースホルダ化前の生属性値を渡したかどうか（true の場合は変換後のプレースホルダ残留チェックをスキップする）。 */
  let rawEntities = false;
  /** マクロ呼び出しのためにファイル先頭で `@use` するライブラリ名の集合。 */
  const uses = new Set<string>();
  /** `[ruby]` タグで指定されたルビ文字列。直後の1文字に対して適用される。 */
  let rubyNext: string | null = null;
  /** `[font]` による文字装飾状態（`[resetfont]` まで改ページをまたいで維持されるため、.lim では行ごとに開き直す）および `[mark]` のマーカー色。 */
  let font: { bold?: true; italic?: true; color?: string; size?: string } = {};
  let markColor: string | null = null;
  /** 現在本文バッファ内で開いているインライン装飾ブロックの数（閉じ `}` の必要数）。 */
  let decoOpen = 0;
  /** `[delay]` で設定された行またぎの文字表示速度（`[endnowait]` 時に復帰する速度）。 */
  let textSpeed: string | null = null;
  /** 現在の `{speed …}` が `[nowait]` によって開かれたものかどうか。 */
  let nowaitOpen = false;
  /** `[link]` のテキスト開始時点における `lineBuf` のオフセット。 */
  let linkStart: number | null = null;
  /** 最初の `[link]` より前にある本文（選択肢の問いかけ文）の末尾オフセット。選択肢間の改行 `[r]` と区別するために使用する。 */
  let questionEnd: number | null = null;
  /** 現在開いている `[if]` / `[ignore]` ブロックのスタック（対応する開始タグのない孤立した分岐・終端タグを検出するため）。 */
  const openBlocks: ("if" | "ignore")[] = [];
  /**
   * 対応する開始タグのない孤立した分岐タグ・終端タグを処理する。インデント階層を壊さないようコメント化して手動修正対象とする。
   * `[if]` 系（`[elsif]` / `[else]` / `[endif]`）のエラー診断は `compile.ts` の構文チェック（`orphan-branch` / `orphan-endif`）で既に報告済み。
   */
  const orphan = (tag: string, opener: string) => {
    flushLine();
    if (tag === "endignore") report("error", "orphan-branch", `[${tag}] に対応する [${opener}] がありません（書き出さずにコメントにしました）`);
    emit(`// TODO ks: [${tag}]`);
    return "manual" as const;
  };
  let linkPm: Params = {};
  let linkLine = 0;
  let linkIndex = 0;
  /** `[link]` タグの `cond` 属性を変換した条件式（未指定なら null）。 */
  let linkCond: string | null = null;
  /** 現在変換中の選択肢タグの `cond` 属性を変換した条件式（未指定なら null）。選択肢行の `if=` パラメータになる。 */
  let optionCond: string | null = null;
  /** `[locate]` で指定された直近の配置座標（座標未指定の `[button]` 等に引き継がれる）。 */
  let locate: { x?: string; y?: string } = {};
  /** 選択肢の直前に配置された未確定の `[edit]`（`@text-input`）の個数。 */
  let editPending = 0;

  const count = (tag: string, outcome: Outcome) => {
    const s = (stats.byTag[tag] ??= {});
    s[outcome] = (s[outcome] ?? 0) + 1;
  };
  const report = (severity: Diagnostic["severity"], code: string, message: string, line = currentLine) => {
    diagnostics.push({ severity, code, message, file, line });
  };
  const emit = (text: string, origin: LineOrigin = here) => {
    out.push("  ".repeat(depth) + text);
    origins.push({ ...origin, kind: origin.kind === "command" ? lineKind(text) : origin.kind });
  };
  const blank = () => {
    if (out.length > 0 && out.at(-1) !== "") {
      out.push("");
      origins.push(null);
    }
  };

  // ---- 本文バッファの組み立てと出力 ----

  /**
   * 蓄積した本文バッファを1行のシナリオ本文として出力する。`byPage` は `[p]` による改ページかどうかを示す。
   * `noclick` が true の場合（`[p]` なしで選択肢や `[s]` に続く問いかけ文など）は行末に `{noclick}` を付与し、
   * TyranoScript と同様にテキストを表示したままクリック待ちなしで次のコマンドへ進める。`[p]` でも `noclick` でもない場合はクリック待ちが1回増える旨を警告する。
   */
  const flushLine = (byPage = false, endLine?: number, noclick = false) => {
    if (lineBuf === "") return;
    closeDeco();
    if (speedOpen) {
      lineBuf += "}";
      speedOpen = false;
    }
    // 行末の半角空白やタブは .lim の構文上保持されないため除去する（表示上の差異はない）
    lineBuf = lineBuf.replace(/[ \t]+$/, "");
    if (noclick) lineBuf += "{noclick}";
    else if (!byPage) report("warning", "text-without-p", "[p] で終わらない本文を一行として書き出しました（クリック待ちが一つ増えます）", lineStart);
    if (ruby) {
      report("warning", "unclosed-ruby", "[srb] が [erb] で閉じられないままページが終わりました");
      lineBuf += escapeText(ruby.base);
      ruby = null;
    }
    let line = lineBuf;
    const origin: LineOrigin = { kind: "text", from: lineStart, to: Math.max(lineStart, endLine ?? (byPage || lineBuf !== bufMark ? currentLine : lineEnd)) };
    if (speaker !== "" && SPEECH_OPENERS.test(line)) {
      speakers.add(speaker);
      emit(speechLine(speaker, line), origin);
    } else {
      if (speaker !== "") report("warning", "speaker-without-bracket", `話者 ${speaker} の行が括弧か引用符で始まらないため、地の文として書き出しました`, lineStart);
      if (needsLeadingEscape(line, knownSpeakers)) line = `\\${line}`;
      emit(line, origin);
    }
    lineBuf = "";
    nowaitOpen = false;
  };

  const appendText = (text: string) => {
    if (lineBuf === "") lineStart = currentLine;
    if (ruby) {
      ruby.base += inlineRubyPlain(text);
      return;
    }
    // インライン装飾は台詞の開始括弧の内側から開く（括弧の前に `{` があると台詞行としてパースされないため）
    if (lineBuf === "" && speaker !== "" && decoPrefix() !== "" && SPEECH_OPENERS.test(text)) {
      lineBuf += escapeText(text[0]!);
      text = text.slice(1);
    }
    if (text === "") return;
    openDeco();
    // [ruby] のルビは次の1コードポイントのみに掛かる
    if (rubyNext !== null) {
      const first = String.fromCodePoint(text.codePointAt(0)!);
      lineBuf += rubyInline(first, rubyNext);
      rubyNext = null;
      text = text.slice(first.length);
    }
    // auto_ruby プラグインのインライン記法 `｜対象《ルビ》` を `{r 対象|ルビ}` に変換する
    for (const part of splitInlineRuby(text)) {
      if ("text" in part) lineBuf += escapeText(part.text);
      else lineBuf += rubyInline(part.base, part.reading);
    }
  };

  const rubyInline = (base: string, reading: string) => `{r ${escapeText(base).replace(/\|/g, "\\|")}|${escapeText(reading)}}`;

  const appendInline = (inline: string) => {
    if (lineBuf === "") lineStart = currentLine;
    lineBuf += inline;
  };

  // ---- 本文のインライン装飾（[font] / [mark]） ----

  /** 現在の装飾状態を開くインライン記法プレフィックス（`{b {c #fff ` など）を返す。 */
  const decoPrefix = () => {
    let p = "";
    if (font.bold) p += "{b ";
    if (font.italic) p += "{i ";
    if (font.color) p += `{c ${font.color} `;
    if (font.size) p += `{size ${font.size} `;
    if (markColor) p += `{mark ${markColor} `;
    return p;
  };
  const openDeco = () => {
    if (decoOpen > 0) return;
    const p = decoPrefix();
    if (p === "") return;
    if (lineBuf === "") lineStart = currentLine;
    lineBuf += p;
    decoOpen = (p.match(/\{/g) ?? []).length;
  };
  /** 開いているインライン装飾を閉じる。後続のテキスト追加時にはその時点の装飾状態で再度開かれる。 */
  const closeDeco = () => {
    if (decoOpen === 0) return;
    // 中身が空の装飾ブロックは出力せず取り消す
    const p = decoPrefix();
    if (p !== "" && lineBuf.endsWith(p)) lineBuf = lineBuf.slice(0, -p.length);
    else lineBuf += "}".repeat(decoOpen);
    decoOpen = 0;
  };
  const resetFont = () => {
    closeDeco();
    font = {};
  };

  // ---- コマンドの出力 ----

  /**
   * コマンドを出力する。`named` のうち出力値が既定値と一致するパラメータは省略する。
   * 本文行の途中で呼ばれた場合は、その文字位置で実行されるようインラインコマンド `{@…}` として本文バッファに埋め込む。
   */
  const command = (name: string, positional: string[], named: [key: string, value: string, defaultValue: string | null][] = []) => {
    const parts = [`@${name}`, ...positional];
    for (const [key, value, def] of named) if (value !== def) parts.push(`${key}=${value}`);
    if (lineBuf !== "") appendInline(`{${parts.join(" ")}}`);
    else emit(parts.join(" "));
  };

  const flushChoice = () => {
    if (choice.length === 0) return;
    blank();
    emit("@choice", { ...here, kind: "choice" });
    for (const o of choice) emit(`  - ${o.text === "" ? "" : `${o.text} `}-> ${o.line}${o.args ? ` ${o.args}` : ""}`, o.origin);
    emit("@end", { ...here, kind: "choice-end" });
    choice = [];
  };

  /** ジャンプ先を解決する。マクロ本体内で `storage` が省略されたラベル指定は、マクロ定義元ファイルのラベルとして解決する（TyranoScript の挙動に合わせる）。 */
  const targetOf = (storage: string, label: string) => {
    if (storage === "" && label !== "" && macro && macro.file !== null) return macro.file === "" ? null : jumpTarget(macro.file, label);
    return jumpTarget(storage, label);
  };
  /** ブロック内部（`@if` の中など）で定義されていたためその場に出力できなかった `@define`。ファイル末尾にまとめて出力する。 */
  const deferredDefines: { text: string; origin: LineOrigin | null }[] = [];

  for (let index = range?.from ?? 0; index < (range?.to ?? commands.length); index++) {
    const c = commands[index]!;
    // 直前のタグ処理で本文バッファに追記があった場合、そのタグの行番号を本文の終端行として記録する
    if (lineBuf !== "" && lineBuf !== bufMark) lineEnd = currentLine;
    bufMark = lineBuf;
    currentLine = c.line;
    currentTag = c.name;
    here = { kind: "command", from: pendingDrops.length > 0 ? commands[pendingDrops[0]!]!.line : c.line, to: c.line, tags: [...pendingDrops, index] };
    const pm = c.pm;

    // 本文テキストやインライン装飾を構成するタグは cond 属性を持たない前提で先に処理する
    switch (c.name) {
      case "text":
        appendText(c.val);
        count("text", "mapped");
        continue;
      case "p":
        if (lineBuf === "") command("wait-click", []);
        else flushLine(true);
        count("p", "mapped");
        continue;
      case "l":
        // 本文途中ならインラインの {click}、本文外なら単独の @wait-click コマンドにする
        if (lineBuf === "") command("wait-click", []);
        else appendInline("{click}");
        count("l", "mapped");
        continue;
      case "r":
        appendInline("{br}");
        count("r", "mapped");
        continue;
      case "chara_ptext": {
        flushLine();
        const name = (pm.name ?? "").trim();
        speaker = speakerName(name, charas);
        // `#名前:表情` の表情指定は `[chara_mod name=… face=…]` と同等（talk_anim 有効時は待機なしで即時変更）
        let outcome: Outcome = "mapped";
        if (pm.face) {
          const mod: Params = { name: charas.jnames.get(name) ?? name, face: pm.face };
          if (charaConfig.talkAnim !== "none") Object.assign(mod, { time: "0", wait: "false" });
          outcome = convertCommand({ name: "chara_mod", pm: mod, val: "", line: c.line }, index);
        }
        count("chara_ptext", outcome);
        continue;
      }
      case "srb":
        if (lineBuf === "") lineStart = currentLine;
        ruby = { reading: pm.text ?? "", base: "" };
        count("srb", "mapped");
        continue;
      case "erb":
        if (ruby) {
          appendInline(rubyInline(ruby.base, ruby.reading));
          ruby = null;
        }
        count("erb", "mapped");
        continue;
      case "ruby":
        rubyNext = pm.text ?? "";
        count("ruby", "mapped");
        continue;
      case "emb": {
        const expr = convertJsExpression(pm.exp ?? "", macro?.names);
        if (expr === null) {
          report("error", "manual-expression", `[emb] の式を変換できません: ${pm.exp}`);
          count("emb", "manual");
          continue;
        }
        openDeco();
        appendInline(`{= ${expr}}`);
        count("emb", "mapped");
        continue;
      }
      case "lr":
        // TyranoBuilder の組み込みマクロ [lr] は [l][r] と同等
        if (lineBuf === "") command("wait-click", []);
        else appendInline("{click}");
        appendInline("{br}");
        count("lr", "mapped");
        continue;
      case "font":
        count("font", fontTag(pm));
        continue;
      case "resetfont":
        resetFont();
        count("resetfont", "mapped");
        continue;
      case "mark":
        closeDeco();
        markColor = color(pm.color || "0xFFFF00");
        if (!markColor.startsWith("#")) {
          report("warning", "lossy-param", `[mark] の color=${pm.color} は色として読めないため、黄色にしました`);
          markColor = "#ffff00";
        }
        if (pm.font_color || pm.size) report("warning", "lossy-param", "[mark] の font_color・size は変換していません");
        count("mark", "mapped");
        continue;
      case "endmark":
        closeDeco();
        markColor = null;
        count("endmark", "mapped");
        continue;
      case "nowait": {
        // 同一行の [p] より手前で [endnowait] される場合は、その区間だけのインライン {speed 0ms …} にまとめる
        if (closesOnLine(index, "endnowait") && !speedOpen) {
          closeDeco();
          appendInline("{speed 0ms ");
          speedOpen = true;
          nowaitOpen = true;
        } else {
          command("text-speed", ["0ms"]);
        }
        count("nowait", "mapped");
        continue;
      }
      case "endnowait":
        if (nowaitOpen && speedOpen) {
          closeDeco();
          appendInline("}");
          speedOpen = false;
          nowaitOpen = false;
        } else if (textSpeed !== null) {
          command("text-speed", [textSpeed]);
        } else {
          command("text-speed-reset", []);
        }
        count("endnowait", "mapped");
        continue;
      case "link":
        closeDeco();
        if (lineBuf === "") lineStart = currentLine;
        linkStart = lineBuf.length;
        linkLine = c.line;
        linkIndex = index;
        linkPm = markEntities(pm, macro, report);
        linkCond = optionCondition(pm.cond, "link");
        count("link", "mapped");
        continue;
      case "endlink": {
        if (linkStart === null) {
          count("endlink", "dropped");
          continue;
        }
        closeDeco();
        const text = lineBuf.slice(linkStart);
        lineBuf = lineBuf.slice(0, linkStart);
        linkStart = null;
        const target = targetOf(linkPm.storage ?? "", linkPm.target ?? "");
        if (target === null) {
          report("error", "manual-target", `[link] の飛び先を変換できません: storage=${unmark(linkPm.storage ?? "")} target=${unmark(linkPm.target ?? "")}`);
          count("endlink", "manual");
          continue;
        }
        if (choice.length === 0) questionEnd = lineBuf.length;
        choice.push({ text, line: target, args: withCondition(linkCond, ""), origin: { kind: "option", from: linkLine, to: c.line, tags: [linkIndex, index] } });
        count("endlink", "mapped");
        continue;
      }
    }

    // [macro] 〜 [endmacro] は事前パスで @define に変換済みのため本体を読み飛ばす
    if (c.name === "macro" && c.next !== undefined) {
      flushLine();
      const lines = inlineDefines.get(index);
      const origin: LineOrigin = { kind: "define", from: c.line, to: commands[c.next]!.line, tags: [index, c.next] };
      if (lines && depth === 0) {
        blank();
        for (const l of lines) emit(l, origin);
        blank();
      } else if (lines) {
        deferredDefines.push({ text: "", origin: null }, ...lines.map((text) => ({ text, origin })));
      }
      count("macro", options.macros?.has(pm.name ?? "") ? "mapped" : "dropped");
      count("endmacro", "dropped");
      index = c.next;
      continue;
    }
    // [html] 〜 [endhtml] 内の生 HTML は本文ではない。スクリプトを含まない純粋な HTML のみ @html に変換し、それ以外は手動移行対象とする
    if (c.name === "html") {
      flushLine();
      let end = index + 1;
      while (end < commands.length && commands[end]!.name !== "endhtml") end++;
      const lines = end < commands.length ? htmlLines(commands.slice(index + 1, end)) : null;
      if (lines === null) count("html", unsupported(c.name));
      else {
        const args = [pm.name ? str(pm.name) : null, pm.left ? `x=${numberValue(pm.left)}` : null, pm.top ? `y=${numberValue(pm.top)}` : null].filter((a) => a !== null);
        const origin: LineOrigin = { kind: "command", from: c.line, to: commands[end]!.line, tags: [index, end] };
        emit(["@html", ...args].join(" "), origin);
        // ブロック内部の HTML 行は @script と同様に生テキスト行として出力する
        for (const l of lines) emit(l, { ...origin, kind: "script" });
        emit("@end", { ...origin, kind: "end" });
        count("html", "mapped");
      }
      if (end < commands.length) count("endhtml", "dropped");
      index = end;
      continue;
    }

    // 以降は通常のコマンドタグとして処理する
    if (choice.length > 0 && !CHOICE_PARTS.has(c.name)) {
      report("warning", "choice-interrupted", `[glink] と [s] の間に [${c.name}] があるため、選択肢をその前で閉じました`);
      flushChoice();
    }

    const cond = pm.cond;
    let condOpened = false;
    optionCond = null;
    if (cond && OPTION_TAGS.has(c.name)) {
      optionCond = optionCondition(cond, c.name);
    } else if (cond) {
      const expr = convertJsExpression(cond, macro?.names);
      if (expr === null) {
        report("error", "manual-cond", `cond の式を変換できません: ${cond}`);
      } else {
        flushLine();
        emit(`@if ${expr}`);
        depth++;
        condOpened = true;
      }
    }

    swallowStop = false;
    // &式 や %マクロ引数 のエンティティ指定は、変換後に (式) として展開できるよう一旦プレースホルダ文字に置換しておく
    const resolved: RawCommand = { ...c, pm: markEntities(c.pm, macro, report) };
    const before = out.length;
    const bufBefore = lineBuf;
    rawEntities = false;
    const outcome = convertCommand(resolved, index, c.pm);
    // 複数タグ集約のために保留していた drop タグ群は、今回の出力行のソースマップに統合されたためクリアする
    if (out.length > before) pendingDrops = [];
    count(c.name, outcome);
    if (!rawEntities) checkEntities(resolved.pm, before, bufBefore);
    // 条件付き実行タグの直後は立ち絵の表示状態が確定しないため追跡状態をリセットする
    if (cond) forgetShown();
    if (swallowStop && !cond && commands[index + 1]?.name === "s" && !commands[index + 1]!.pm.cond) {
      index++;
      count("s", "dropped");
    }
    // [iscript] の中身は @script ブロックとして出力済みのため [endscript] まで読み飛ばす
    if (c.name === "iscript" && commands[index]!.next !== undefined) index = commands[index]!.next!;

    if (condOpened) {
      depth--;
      emit("@end");
    }
  }
  if (lineBuf !== "" && lineBuf !== bufMark) lineEnd = currentLine;
  bufMark = lineBuf;
  flushLine();
  flushChoice();
  for (const d of deferredDefines) {
    out.push(d.text);
    origins.push(d.origin);
  }

  // マクロ本体の部分変換時（range 指定時）は @define の内部になるため @use ヘッダを出力しない（マクロ集約ファイル側で解決される）
  const header = range ? [] : [...uses].sort().map((u) => `@use ${u}`);
  const text = [...header, "", ...out].join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  const map = finalMap([...header, "", ...out], [...header.map(() => null), null, ...origins], text);
  if (map === null) report("warning", "sourcemap-mismatch", "対応表を作れませんでした（書き戻しはこのファイルを扱えません）", 0);
  return { text, diagnostics, stats, speakers, cast, variants, uses, map: map ?? [] };

  // ---- エンティティプレースホルダの検証とインライン補助 ----

  /**
   * コマンド変換後の出力に `&式` / `%引数` のプレースホルダが未展開のまま残っていないか（文字列の一部への埋め込み等で式化できなかったケース）、
   * あるいは変換処理内で参照されずに消失していないか（条件分岐の比較にのみ使われ出力されなかったケース等）を検証する。
   */
  function checkEntities(pm: Params, before: number, bufBefore: string): void {
    const exprs = Object.entries(pm).flatMap(([k, v]) => {
      const e = entity(v);
      return e === null ? [] : [[k, e] as const];
    });
    if (exprs.length === 0) return;
    const produced = out.slice(before).join("\n") + (lineBuf.startsWith(bufBefore) ? lineBuf.slice(bufBefore.length) : lineBuf);
    if (/[\uE000\uE001]/.test(produced)) {
      report("error", "manual-entity", `[${currentTag}] の &式・%引数 を、式として書き出せない位置で使っています`);
      for (let i = before; i < out.length; i++) out[i] = unmark(out[i]!);
      lineBuf = unmark(lineBuf);
      return;
    }
    for (const [key, e] of exprs) {
      if (!produced.includes(`(${e})`) && !produced.includes(`{= ${e}}`)) {
        report("warning", "entity-dropped", `${key} の値（${e}）は変換で使われなかったため、効きません`);
      }
    }
  }

  /** `[font]` タグを処理し、文字サイズ、色、太字、斜体を本文のインライン装飾状態に反映する。 */
  function fontTag(pm: Params): Outcome {
    closeDeco();
    if (pm.size) font.size = String(Number(pm.size));
    if (pm.color) {
      const c = color(pm.color);
      if (c.startsWith("#")) font.color = c;
      else report("warning", "lossy-param", `[font] の color=${pm.color} は色として読めないため変換していません`);
    }
    if (pm.bold) {
      if (pm.bold === "true") font.bold = true;
      else delete font.bold;
    }
    if (pm.italic) {
      if (pm.italic === "true") font.italic = true;
      else delete font.italic;
    }
    const lossy = ["face", "edge", "shadow", "gradient", "effect", "effect_speed", "edge_method"].filter((k) => pm[k]);
    if (lossy.length > 0) report("warning", "lossy-param", `[font] の ${lossy.join("・")} は変換していません（書体・縁取り・影は本文の見た目（TextTheme）か CSS で決めます）`);
    return "mapped";
  }

  /** 同一行かつ次の `[p]` より手前に指定の閉じタグ `closing` が存在するかどうかを判定する。 */
  function closesOnLine(index: number, closing: string): boolean {
    const line = commands[index]!.line;
    for (let j = index + 1; j < commands.length; j++) {
      const n = commands[j]!;
      if (n.line !== line || n.name === "p") return false;
      if (n.name === closing) return true;
    }
    return false;
  }

  /**
   * `[html]` 〜 `[endhtml]` 間のノード列を `@html` ブロックの内部行配列に変換する。
   * テキストノードのみで構成され、かつ JS（`<script>`、`on*` イベント属性、`javascript:` URL）を含まない場合のみ変換し、
   * 他のタグや JS を含む場合は null を返して手動移行対象とする（非対応の HTML タグ・属性は後段の `lim check` で検出される）。
   */
  function htmlLines(inner: RawCommand[]): string[] | null {
    if (inner.some((n) => n.name !== "text")) return null;
    const rows = new Map<number, string>();
    for (const n of inner) rows.set(n.line, (rows.get(n.line) ?? "") + n.val);
    const lines = [...rows.values()].filter((l) => l.trim() !== "");
    const body = lines.join("\n");
    if (/<\s*script|javascript\s*:|\{=/i.test(body)) return null;
    if (scanHtml(body).issues.some((i) => i.code === "html-event-attribute")) return null;
    return lines;
  }

  /** Liminalia でサポートしない標準タグを処理し、非対応の理由と代替手段を診断に記録する。 */
  function unsupported(tag: string): Outcome {
    const u = UNSUPPORTED[tag]!;
    report(u.manual ? "error" : "warning", "unsupported-tag", `[${tag}] は取り込みません: ${u.reason}`);
    return u.manual ? "manual" : "dropped";
  }

  // ---- タグ別の変換処理 ----

  function convertCommand(c: RawCommand, index: number, raw?: Params): Outcome {
    const pm = c.pm;
    const custom = options.profile?.[c.name];
    if (custom) {
      // マクロ外ではカスタム変換関数が生の属性値（&式 などを自前で解釈できる形）を受け取る。
      // マクロ内では %引数 を (式) に展開する必要があるため、プレースホルダ化済みの属性値を渡す
      rawEntities = raw !== undefined && !macro;
      const converted = custom(rawEntities ? raw! : pm, { file });
      if (converted) {
        // カスタム変換コマンドが立ち絵の表示状態を変更したか不明なため追跡状態をリセットする
        forgetShown();
        for (const note of converted.notes ?? []) report("warning", "lossy-param", `[${c.name}] ${note}`);
        if (converted.unsupported !== undefined) {
          flushLine();
          const args = Object.entries(pm).map(([k, value]) => ` ${k}=${JSON.stringify(unmark(value))}`);
          emit(`// TODO ks: [${c.name}${args.join("")}]`);
          report("error", "unsupported-tag", `[${c.name}] ${converted.unsupported}`);
          return "manual";
        }
        if (converted.drop) {
          pendingDrops.push(index);
          return "dropped";
        }
        command(converted.name, converted.positional, converted.named);
        swallowStop = converted.swallowStop === true;
        return "mapped";
      }
      rawEntities = false;
    }
    const v = (key: string, def: string) => (pm[key] === undefined || pm[key] === "" ? def : pm[key]!);

    switch (c.name) {
      // Liminalia では不要になるタグ
      case "tb_start_text":
      case "_tb_end_text":
        flushLine();
        if (c.name === "tb_start_text") blank();
        return "dropped";
      case "tb_start_tyrano_code":
      case "_tb_end_tyrano_code":
      case "_tb_system_call":
      case "preload":
        return "dropped";

      case "label": {
        flushLine();
        forgetShown();
        const name = pm.label_name ?? "";
        blank();
        if (macro) {
          report("error", "macro-label", `マクロの中のラベル *${name} へは飛べません（@define の中にはラベルを置けない）。マクロの外に出してください`);
          emit(`// TODO ks: *${name}`);
          return "manual";
        }
        if (!NAME_PATTERN.test(name)) {
          report("error", "bad-label-name", `ラベル名 *${name} は .lim のラベルにできません`);
          emit(`// TODO ks: *${name}`);
          return "manual";
        }
        emit(`# ${name}`);
        return "mapped";
      }

      case "cm":
      case "er":
      case "ct":
        // いずれもメッセージウィンドウのテキストを消去し、[font] の装飾状態をリセットする
        resetFont();
        command("clear", []);
        return "mapped";

      case "bg":
        command("bg", [str(v("storage", ""))], [
          ["time", ms(v("time", "3000")), "0ms"],
          ["method", v("method", "crossfade"), "crossfade"],
          ["cross", bool(v("cross", "false")), "false"],
          ["wait", bool(v("wait", "true")), "true"],
        ]);
        return "mapped";

      case "chara_new":
      case "chara_face":
        // キャラクター・表情の定義は事前パスで全ファイルから収集して cast.json に出力するため、シナリオ上では破棄する
        return "dropped";

      case "chara_config": {
        const applied = applyCharaConfig(charaConfig, pm);
        charaConfig = applied.config;
        if (applied.lossy.length > 0) report("warning", "lossy-param", `[chara_config] の ${applied.lossy.join(" ")} は変換していません`);
        const sprite = spriteConfigArgs(pm);
        if (sprite.length === 0) return "dropped";
        command("chara-config", sprite);
        return "mapped";
      }

      case "fuki_start":
      case "tb_fuki_start":
        command("balloon", ["on"]);
        return "mapped";

      case "fuki_stop":
      case "tb_fuki_stop":
        command("balloon", ["off"]);
        return "mapped";

      case "chara_show": {
        const name = v("name", "");
        const face = pm.face ?? "";
        if (!charaDefined(c.name, name, face)) return "manual";
        const t = track(name);
        let variant = t.storage;
        if (face !== "") variant = face;
        else if (pm.storage) variant = variantFor(name, pm.storage);
        lossy(c.name, pm, [
          ["layer", "0"],
          ["page", "fore"],
          ["depth", "front"],
          ["width", String(charas.charas.get(name)?.width ?? "")],
          ["height", String(charas.charas.get(name)?.height ?? "")],
        ]);
        // pos_mode 有効時は left 未指定なら自動配置（top 指定時は Y 座標のみ固定）、それ以外は left / top の座標指定（省略時は 0）とする
        const auto = charaConfig.posMode && !pm.left;
        const position: SpritePosition = auto
          ? pm.top
            ? { at: AUTO_POSITION, y: coordinate(pm.top) }
            : { at: AUTO_POSITION }
          : { at: "", x: coordinate(pm.left || "0"), y: coordinate(pm.top || "0") };
        // TyranoScript の [chara_show] は既に表示中なら何もしないため if-hidden=true を付与する（非表示状態と確定している場合は省略）
        const wasShown = t.shown;
        const reflect = pm.reflect ? pm.reflect === "true" : t.reflect;
        if (wasShown !== true) {
          if (auto) warnMixedPositions(name);
          if (face === "" && pm.storage) t.storage = variant;
          t.reflect = reflect;
          t.shown = true;
          t.position = position;
          t.current = { appearance: DEFAULT_APPEARANCE, variant };
        }
        cast.add(name);
        command("chara", [str(name), str(variant)], [
          ...charaAppearance(name),
          ...positionArgs(position),
          ...charaZ(pm.zindex ?? ""),
          ["flip", reflect ? "true" : "false", "false"],
          ["time", ms(v("time", "1000")), "0ms"],
          ["wait", pm.wait === "false" ? "false" : "true", "false"],
          ["if-hidden", wasShown === false ? "false" : "true", "false"],
        ]);
        return "mapped";
      }

      case "chara_mod": {
        const name = v("name", "");
        const face = pm.face ?? "";
        if (!charaDefined(c.name, name, face)) return "manual";
        const t = track(name);
        // @chara は表示中キャラクターの既存プロパティを維持するため、表示中かつ同値と確定しているパラメータは出力を省略する
        const known = t.shown === true;
        const before = { appearance: t.current?.appearance, position: t.position, reflect: t.reflect };
        const variant = face !== "" ? face : pm.storage ? variantFor(name, pm.storage) : null;
        if (variant !== null) t.storage = variant;
        if (pm.reflect) t.reflect = pm.reflect === "true";
        if (t.shown === false) {
          report("warning", "chara-mod-hidden", `${name} は表示されていないため、[chara_mod] は次に出すときの表情・反転を変えるだけです（命令は書き出していません）`);
          return "dropped";
        }
        if (variant === null && !pm.reflect) return "dropped";
        if (variant !== null && t.current?.tatie) {
          report("warning", "chara-mod-on-tatie", `TyranoScript では [tatie] で出した ${name} の枠（位置・大きさ）のまま画像だけが替わりますが、.lim では差分 ${variant} の枠で出します`);
        }
        // TyranoScript 側の記憶している表情（storage）と .lim の状態を一致させるため、差分名は常に明示する
        const shown = variant !== null ? { appearance: DEFAULT_APPEARANCE, variant } : (t.current ?? { appearance: DEFAULT_APPEARANCE, variant: t.storage });
        const position = t.position ?? unknownPosition(name);
        t.shown = true;
        t.position = position;
        t.current = shown;
        cast.add(name);
        command("chara", [str(name), str(shown.variant)], [
          ...(known && before.appearance === shown.appearance ? [] : [["appearance", str(shown.appearance), null] as Named]),
          ...(known && before.position === position ? [] : positionArgs(position, true)),
          ["flip", t.reflect ? "true" : "false", known && before.reflect === t.reflect ? (t.reflect ? "true" : "false") : null],
          ["cross", pm.cross === "false" ? "false" : "true", "true"],
          ["time", ms(pm.time || charaConfig.time), "0ms"],
          ["wait", pm.wait === "false" ? "false" : "true", "false"],
        ]);
        return "mapped";
      }

      case "tatie":
        return tatie(c);

      case "chara_hide": {
        const name = v("name", "");
        const t = track(name);
        if (t.shown !== false && !charaConfig.memory) t.storage = "default";
        lossy(c.name, pm, [
          ["layer", "0"],
          ["page", "fore"],
        ]);
        // .lim の自動配置は at=auto の立ち絵のみを再整列するため、ファイル内に自動配置の立ち絵が存在しない場合は挙動差が生じない
        const anyAuto = [...tracks.values()].some((other) => other.position?.at === AUTO_POSITION);
        if (charaConfig.posMode && pm.pos_mode === "false" && anyAuto) {
          report("warning", "lossy-param", "[chara_hide] の pos_mode=false（残りの立ち絵を並べ直さない）は変換していません");
        }
        t.shown = false;
        t.position = null;
        t.current = null;
        if (charaConfig.posMode && pm.pos_mode !== "false") warnMixedPositions(name);
        cast.add(name);
        command("chara-hide", [str(name)], [
          ["time", ms(v("time", "1000")), "0ms"],
          ["wait", bool(v("wait", "true")), "false"],
        ]);
        return "mapped";
      }

      case "chara_hide_all":
        lossy(c.name, pm, [
          ["layer", "0"],
          ["page", "fore"],
        ]);
        // 全キャラクターが非表示になるため、定義済みキャラクターすべてを追跡対象に登録して状態を更新する
        for (const name of charas.charas.keys()) track(name);
        for (const t of tracks.values()) {
          if (t.shown !== false && !charaConfig.memory) t.storage = "default";
          t.shown = false;
          t.position = null;
          t.current = null;
        }
        command("chara-hide-all", [], [
          ["time", ms(v("time", "1000")), "0ms"],
          ["wait", bool(v("wait", "true")), "false"],
        ]);
        return "mapped";

      case "mask": {
        const method = maskMethod(v("effect", "fadeIn"), "In");
        if (method === null) report("warning", "lossy-param", `mask の effect=${pm.effect} は変換していません（${MASK_METHODS_NOTE}）`);
        if (pm.graphic) report("warning", "lossy-param", `mask の graphic=${pm.graphic} は変換していません（色で覆います）`);
        command("mask", [], [
          ["color", color(v("color", "0x000000")), "#000000"],
          ["time", ms(v("time", "1000")), "0ms"],
          ["method", method ?? "crossfade", "crossfade"],
        ]);
        return "mapped";
      }

      case "mask_off": {
        const method = maskMethod(v("effect", "fadeOut"), "Out");
        if (method === null) report("warning", "lossy-param", `mask_off の effect=${pm.effect} は変換していません（${MASK_METHODS_NOTE}）`);
        command("mask-off", [], [
          ["time", ms(v("time", "1000")), "0ms"],
          ["method", method ?? "crossfade", "crossfade"],
        ]);
        return "mapped";
      }

      case "tb_show_message_window":
        command("window", ["show"]);
        return "mapped";
      case "tb_hide_message_window":
        command("window", ["hide"]);
        return "mapped";

      case "tb_eval":
      case "eval": {
        const sets = convertJsAssignments(pm.exp ?? "", macro?.names);
        if (sets === null) return script(pm.exp ?? "", c);
        if (lineBuf !== "") report("warning", "mid-line-command", "行の途中にあった代入を、その行の前に移しました");
        for (const line of sets) emit(line);
        return "mapped";
      }

      // ボイスの自動連番再生。TyranoScript は [voconfig] で命名規則を設定し、[vostart] で開始、[vostop] で停止（連番カウンタは維持）する。
      // 対象キャラクターは [chara_new] の name で指定されるため表示名（jname）へ解決し、音声ファイルは効果音ディレクトリ（sound）を基準に参照する
      case "voconfig": {
        const name = v("name", "");
        const pattern = v("vostorage", "");
        if (name === "" || pattern === "") {
          report("error", "manual-voice", "name か vostorage のない [voconfig] は変換していません");
          return "manual";
        }
        const who = speakerName(name, charas);
        if (pm.sebuf !== undefined) report("warning", "lossy-param", `[voconfig] の sebuf=${pm.sebuf} は変換していません（ボイスは専用の一本で鳴らします）`);
        command("voice-auto", [/^[^\s"=]+$/.test(who) ? who : str(who)], [
          ["pattern", str(pattern.replace(/\{number\}/g, "{n}")), null],
          ["next", v("number", "0"), null],
          ["folder", "se", "voice"],
          ["start", "false", "true"],
        ]);
        return "mapped";
      }
      case "vostart":
        command("voice-auto", []);
        return "mapped";
      case "vostop":
        command("voice-auto-off", []);
        return "mapped";

      case "tb_cg":
        if (!pm.storage) {
          report("error", "manual-cg", "storage のない tb_cg（id だけ）は変換していません");
          return "manual";
        }
        command("cg-unlock", [str(pm.storage)]);
        return "mapped";

      case "jump":
      case "call": {
        flushLine();
        if (c.name === "call" && options.skipCalls?.has(normalizeStorage(pm.storage ?? ""))) {
          // system/ 配下やプラグインの .ks はシナリオ本文としてインポートしない（内部のマクロ定義は @define に集約済み）
          report("info", "skipped-call", `[call storage=${pm.storage}] は取り込まないファイルなので書き出しません（中のマクロは @define にしてあります）`);
          return "dropped";
        }
        if (c.name === "call") forgetShown();
        const target = targetOf(pm.storage ?? "", pm.target ?? "");
        if (target === null) {
          emit(`// TODO ks: [${c.name} storage=${pm.storage ?? ""} target=${pm.target ?? ""}]`);
          report("error", "manual-target", `[${c.name}] の飛び先を変換できません: storage=${pm.storage} target=${pm.target}`);
          return "manual";
        }
        command(c.name, [target]);
        return "mapped";
      }

      case "return":
        command("return", []);
        return "mapped";

      case "wait":
        command("wait", [ms(v("time", "0"))]);
        return "mapped";

      case "stopbgm":
        command("stop-bgm", [], [["time", v("fadeout", "false") === "true" ? ms(v("time", "2000")) : "0ms", "0ms"]]);
        return "mapped";

      case "playbgm":
      case "fadeinbgm": {
        const fadein = c.name === "fadeinbgm" || v("fadein", "false") === "true";
        if (v("buf", "0") !== "0") report("warning", "lossy-param", `playbgm の buf=${pm.buf} は変換していません`);
        command("bgm", [str(v("storage", ""))], [
          ["volume", v("volume", "100"), "100"],
          ["time", fadein ? ms(v("time", "2000")) : "0ms", "0ms"],
          ["loop", bool(v("loop", "true")), "true"],
        ]);
        return "mapped";
      }

      case "playse":
        command("se", [str(v("storage", ""))], [
          ["channel", v("buf", "0"), "0"],
          ["volume", v("volume", "100"), "100"],
          ["time", v("fadein", "false") === "true" ? ms(v("time", "2000")) : "0ms", "0ms"],
          ["loop", bool(v("loop", "false")), "false"],
        ]);
        return "mapped";

      case "stopse":
      case "fadeoutse": {
        const fadeout = c.name === "fadeoutse" || v("fadeout", "false") === "true";
        command("stop-se", [], [
          ["channel", v("buf", "0"), "0"],
          ["time", fadeout ? ms(v("time", "2000")) : "0ms", "0ms"],
        ]);
        return "mapped";
      }

      case "quake":
        command("quake", [], [
          ["time", ms(v("time", "300")), "300ms"],
          ["count", v("count", "5"), "5"],
          ["horizontal", v("hmax", "0"), "0"],
          ["vertical", v("vmax", "10"), "10"],
          ["wait", bool(v("wait", "true")), "true"],
        ]);
        return "mapped";

      case "camera":
      case "reset_camera": {
        if (v("layer", "layer_camera") !== "layer_camera") report("warning", "lossy-param", `${c.name} の layer=${pm.layer} は変換していません`);
        // TyranoScript のカメラは x のみ符号反転してレイヤー側を動かす仕様だが、Liminalia は x / y ともにカメラ自身の座標を表すため y の符号を反転する
        const negate = (value: string) => String(-Number(value));
        const optional = (key: string, as: string, flip = false): [string, string, string | null] => [as, pm[key] ? (flip ? negate(pm[key]!) : pm[key]!) : "", ""];
        // TyranoScript は from_* 属性を1つでも指定すると、未指定の開始値を現在値ではなく初期値（位置・回転は 0、ズーム倍率は 1）にリセットする
        const hasFrom = ["from_x", "from_y", "from_zoom", "from_rotate"].some((k) => pm[k]);
        const from = (key: string, as: string, def: string, flip = false): [string, string, string | null] => [
          as,
          pm[key] ? (flip ? negate(pm[key]!) : pm[key]!) : hasFrom ? def : "",
          "",
        ];
        command(c.name === "camera" ? "camera" : "reset-camera", [], [
          ...(c.name === "camera"
            ? [
                optional("zoom", "zoom"),
                optional("x", "x"),
                optional("y", "y", true),
                optional("rotate", "rotate"),
                from("from_zoom", "from-zoom", "1"),
                from("from_x", "from-x", "0"),
                from("from_y", "from-y", "0", true),
                from("from_rotate", "from-rotate", "0"),
              ]
            : []),
          ["time", ms(v("time", "1000")), "1s"],
          ["ease", v("ease_type", "ease"), "ease"],
          ["wait", bool(v("wait", "true")), "true"],
        ]);
        return "mapped";
      }

      case "delay": {
        if (!pm.speed) {
          command("text-speed-reset", []);
          return "mapped";
        }
        // 同一行の [p] より手前で [resetdelay] される場合は、その区間だけのインライン {speed …} にまとめる
        let closesOnLine = false;
        for (let j = index + 1; j < commands.length; j++) {
          const n = commands[j]!;
          if (n.line !== c.line || n.name === "p") break;
          if (n.name === "resetdelay") {
            closesOnLine = true;
            break;
          }
        }
        if (closesOnLine && !speedOpen) {
          closeDeco();
          appendInline(`{speed ${ms(pm.speed)} `);
          speedOpen = true;
          return "mapped";
        }
        textSpeed = ms(pm.speed);
        command("text-speed", [textSpeed]);
        return "mapped";
      }
      case "resetdelay":
        if (speedOpen) {
          closeDeco();
          appendInline("}");
          speedOpen = false;
          return "mapped";
        }
        textSpeed = null;
        command("text-speed-reset", []);
        return "mapped";

      case "glink": {
        const target = targetOf(pm.storage ?? "", pm.target ?? "");
        if (pm.exp) report("error", "manual-glink-exp", `[glink] の exp は変換していません: ${pm.exp}`);
        if (target === null) {
          report("error", "manual-target", `[glink] の飛び先を変換できません: storage=${pm.storage} target=${pm.target}`);
          return "manual";
        }
        // [p] で閉じられていない直前の本文（選択肢の問いかけ文）は、クリック待ちなしで表示したまま選択肢へ進む
        flushLine(false, undefined, true);
        choice.push({ text: escapeText(pm.text ?? ""), line: target, args: withCondition(optionCond, ""), origin: { ...here, kind: "option" } });
        return pm.exp ? "manual" : "mapped";
      }

      case "s":
        if (choice.length > 0 && lineBuf !== "") {
          // [link] 直前の本文（問いかけ文）を1行として確定する。末尾の [r] は書き戻し時に元の .ks を復元できるよう {br} のまま残す
          // （.lim では選択肢がメッセージ枠外に表示されるため末尾の {br} は見た目に影響しない）。改行のみの空本文は出力しない
          closeDeco();
          // 選択肢同士の間にある改行（[endlink][r]）は選択肢レイアウト用の改行なので除去する
          const q = Math.min(questionEnd ?? lineBuf.length, lineBuf.length);
          lineBuf = lineBuf.slice(0, q) + lineBuf.slice(q).replace(/(\{br\})+$/, "");
          questionEnd = null;
          if (lineBuf.replace(/(\{br\})+$/, "").replace(/[ \t]/g, "") !== "") {
            // 問いかけ文は末尾に {noclick} を付与し、TyranoScript と同様にクリック待ちなしで選択肢を表示する。
            // ソースマップ上の本文行範囲は最初の選択肢の直前行までとする（選択肢の行自体は選択肢側のソースマップに属させる）
            flushLine(true, Math.min(currentLine, choice[0]!.origin.from - 1), true);
          } else {
            lineBuf = "";
          }
        }
        questionEnd = null;
        // [p] で閉じられていない本文の直後に [s] が来た場合も、本文を表示したままクリック待ちなしで停止させる
        flushLine(false, undefined, true);
        if (choice.length === 1 && editPending > 0) {
          // [edit] 入力欄と単一の決定ボタンの組み合わせは、@text-input（入力確定まで待機）と遷移先への @jump に変換する
          emit(`@jump ${choice[0]!.line}`);
          choice = [];
        } else if (choice.length > 0) {
          if (editPending > 0) report("warning", "edit-before-choice", "[edit] の入力は選択肢を出す前に決定させます");
          flushChoice();
        } else {
          command("stop", []);
        }
        editPending = 0;
        return "mapped";

      case "if":
      case "elsif": {
        if (c.name === "elsif" && openBlocks.at(-1) !== "if") return orphan("elsif", "if");
        if (c.name === "if") openBlocks.push("if");
        flushLine();
        forgetShown();
        const expr = convertJsExpression(pm.exp ?? "", macro?.names);
        if (c.name === "elsif") depth--;
        if (expr === null) {
          report("error", "manual-expression", `[${c.name}] の式を変換できません: ${pm.exp}`);
          // ブロック構造を壊さないよう条件式を一旦 false として出力し、元の式を TODO コメントとして残す
          emit(`@${c.name === "if" ? "if" : "elif"} false`);
          emit(`  // TODO ks: [${c.name} exp=${pm.exp}]`);
        } else {
          emit(`@${c.name === "if" ? "if" : "elif"} ${expr}`);
        }
        depth++;
        return expr === null ? "manual" : "mapped";
      }
      case "else":
        if (openBlocks.at(-1) !== "if") return orphan("else", "if");
        flushLine();
        forgetShown();
        depth--;
        emit("@else");
        depth++;
        return "mapped";
      case "endif":
        if (openBlocks.at(-1) !== "if") return orphan("endif", "if");
        openBlocks.pop();
        flushLine();
        forgetShown();
        depth--;
        emit("@end");
        return "mapped";

      case "iscript":
        return script(commands[index]!.body ?? "", c);
      case "endscript":
        return "dropped";

      // ---- 選択肢の構成要素（[s] 到達時に @choice として出力） ----
      case "button": {
        if (pm.role) return unsupportedButton(pm);
        if (v("fix", "false") !== "false") return fixButton(pm);
        const target = targetOf(pm.storage ?? "", pm.target ?? "");
        if (pm.exp) report("error", "manual-glink-exp", `[button] の exp は変換していません: ${pm.exp}`);
        if (target === null) {
          report("error", "manual-target", `[button] の飛び先を変換できません: storage=${unmark(pm.storage ?? "")} target=${unmark(pm.target ?? "")}`);
          return "manual";
        }
        if (v("folder", "image") !== "image") report("warning", "lossy-param", `[button] の folder=${pm.folder} は変換していません（画像は image/ から探します）`);
        const lossy = ["activeimg", "clickimg", "clickse", "enterse", "leavese", "autoimg", "skipimg", "preexp", "savesnap"].filter((k) => pm[k]);
        if (lossy.length > 0) report("warning", "lossy-param", `[button] の ${lossy.join("・")} は変換していません`);
        const args = optionArgs([
          ["image", pm.graphic],
          ["hover", pm.enterimg],
          ["x", pm.x || locate.x],
          ["y", pm.y || locate.y],
          ["width", pm.width],
          ["height", pm.height],
        ]);
        flushLine(false, undefined, true);
        choice.push({ text: escapeText(pm.hint ?? ""), line: target, args: withCondition(optionCond, args), origin: { ...here, kind: "option" } });
        return pm.exp ? "manual" : "mapped";
      }
      case "clickable": {
        const target = targetOf(pm.storage ?? "", pm.target ?? "");
        if (target === null) {
          report("error", "manual-target", `[clickable] の飛び先を変換できません: storage=${unmark(pm.storage ?? "")} target=${unmark(pm.target ?? "")}`);
          return "manual";
        }
        const lossy = ["color", "opacity", "mouseopacity", "border"].filter((k) => pm[k]);
        if (lossy.length > 0) report("warning", "lossy-param", `[clickable] の ${lossy.join("・")} は変換していません（押せる範囲は見えない四角になります）`);
        flushLine(false, undefined, true);
        choice.push({
          text: "",
          line: target,
          origin: { ...here, kind: "option" },
          args: withCondition(
            optionCond,
            optionArgs([
              ["x", pm.x || locate.x],
              ["y", pm.y || locate.y],
              ["width", pm.width],
              ["height", pm.height],
            ]),
          ),
        });
        return "mapped";
      }
      case "locate":
        if (pm.x !== undefined) locate.x = pm.x;
        if (pm.y !== undefined) locate.y = pm.y;
        return "dropped";
      case "edit": {
        const variable = convertJsExpression(pm.name ?? "", macro?.names);
        if (variable === null || !VARIABLE_PATH.test(variable)) {
          report("error", "manual-variable", `[edit] の name を変数にできません: ${pm.name}`);
          return "manual";
        }
        const lossy = ["left", "top", "width", "height", "size", "color", "face", "length", "autocomplete"].filter((k) => pm[k]);
        if (lossy.length > 0) report("warning", "lossy-param", `[edit] の ${lossy.join("・")} は変換していません（入力欄は既定の枠で出ます）`);
        flushLine();
        command("text-input", [variable], [
          ["initial", pm.initial ? str(pm.initial) : '""', '""'],
          ["placeholder", pm.placeholder ? str(pm.placeholder) : '""', '""'],
          ["max", v("maxchars", "1000"), "1000"],
        ]);
        editPending++;
        return "mapped";
      }
      case "commit":
        // 入力値は @text-input の確定時点で既に変数へ格納されるため、[commit] 単体は出力不要
        return "dropped";

      // ---- ダイアログとテキスト入力 ----
      case "dialog": {
        const type = v("type", "alert");
        const ok = pm.storage || pm.target ? targetOf(pm.storage ?? "", pm.target ?? "") : "";
        const cancel = pm.storage_cancel || pm.target_cancel ? targetOf(pm.storage_cancel ?? "", pm.target_cancel ?? "") : "";
        if (ok === null || cancel === null) {
          report("error", "manual-target", "[dialog] の飛び先を変換できません");
          return "manual";
        }
        let variable = "";
        if (type === "input") {
          variable = convertJsExpression(v("name", "tf.dialog_value"), macro?.names) ?? "";
          if (!VARIABLE_PATH.test(variable)) {
            report("error", "manual-variable", `[dialog] の name を変数にできません: ${pm.name}`);
            return "manual";
          }
        }
        flushLine();
        command("dialog", [str(v("text", ""))], [
          ["type", type, "alert"],
          ["ok-label", str(v("label_ok", "OK")), "OK"],
          ["cancel-label", str(v("label_cancel", "Cancel")), "Cancel"],
          ["target", ok, ""],
          ["cancel-target", cancel, ""],
          ["variable", variable, ""],
        ]);
        return "mapped";
      }
      case "hidemessage":
        command("peek", []);
        return "mapped";

      // ---- システム状態・UI 制御 ----
      case "skipstart":
      case "skipstop":
      case "cancelskip":
        command("skip", [c.name === "skipstart" ? "start" : "stop"]);
        return "mapped";
      case "autostart":
      case "autostop":
        command("auto", [c.name === "autostart" ? "start" : "stop"]);
        return "mapped";
      case "showsave":
      case "showload":
      case "showlog":
      case "showmenu":
        flushLine();
        command("open-screen", [{ showsave: "save", showload: "load", showlog: "log", showmenu: "menu" }[c.name]!]);
        return "mapped";
      case "position": {
        // 縦書き切り替え（vertical）のみ @vertical に変換する。メッセージ枠の座標・サイズ・外観は liminalia.json の ui.message で管理するため取り込まない
        if (pm.vertical !== "true" && pm.vertical !== "false") return unsupported("position");
        command("vertical", [pm.vertical === "true" ? "on" : "off"]);
        const rest = Object.keys(pm).filter((k) => !["vertical", "layer", "page"].includes(k));
        if (rest.length > 0) report("warning", "unsupported-tag", `[position] の ${rest.join("・")} は取り込みません: ${UNSUPPORTED.position!.reason}`);
        return "mapped";
      }
      case "showmenubutton":
      case "hidemenubutton":
        command("menu-button", [c.name === "showmenubutton" ? "show" : "hide"]);
        return "mapped";
      case "start_keyconfig":
      case "stop_keyconfig":
        command("shortcuts", [c.name === "start_keyconfig" ? "on" : "off"]);
        return "mapped";
      case "tb_keyconfig":
        command("shortcuts", [pm.flag === "1" ? "on" : "off"]);
        return "mapped";
      case "autosave":
        flushLine();
        if (pm.title) report("warning", "lossy-param", `[autosave] の title=${pm.title} は変換していません（題名はシステム画面が付けます）`);
        command("autosave", []);
        return "mapped";
      case "autoload":
        flushLine();
        command("autoload", []);
        return "mapped";
      case "nolog":
      case "endnolog":
        command("backlog", [c.name === "nolog" ? "off" : "on"]);
        return "mapped";
      case "pushlog":
        command("backlog-add", [str(v("text", ""))], [["join", bool(v("join", "false")), "false"]]);
        return "mapped";
      case "screen_full":
        command("fullscreen", []);
        return "mapped";
      case "close":
        flushLine();
        command("quit", [], [["ask", bool(v("ask", "true")), "true"]]);
        return "mapped";
      case "title":
        command("window-title", [str(v("name", ""))]);
        return "mapped";
      case "web":
        command("open-url", [str(v("url", ""))]);
        return "mapped";
      case "configdelay":
        if (!pm.speed) return "dropped";
        command("config", [], [["text-speed", ms(pm.speed), null]]);
        return "mapped";
      case "autoconfig":
        if (!pm.speed && !pm.clickstop) return "dropped";
        command("config", [], [
          ["auto-wait", pm.speed ? ms(pm.speed) : "", ""],
          ["auto-click-stop", pm.clickstop ? bool(pm.clickstop) : "", ""],
        ]);
        return "mapped";

      // ---- 音声（BGM / 効果音） ----
      case "fadeoutbgm":
        command("stop-bgm", [], [["time", ms(String(Math.max(100, Number(v("time", "2000"))))), "0ms"]]);
        return "mapped";
      case "fadeinse":
        command("se", [str(v("storage", ""))], [
          ["channel", v("buf", "0"), "0"],
          ["volume", v("volume", "100"), "100"],
          ["time", ms(String(Math.max(100, Number(v("time", "2000"))))), "0ms"],
          ["loop", bool(v("loop", "false")), "false"],
        ]);
        return "mapped";
      case "xchgbgm":
        // 再生中の BGM をクロスフェードで次の BGM へ切り替える。@bgm の time は直前の BGM のフェードアウト時間としても機能する
        command("bgm", [str(v("storage", ""))], [
          ["volume", v("volume", "100"), "100"],
          ["time", Number(v("time", "2000")) === 0 ? "0ms" : ms(String(Math.max(100, Number(v("time", "2000"))))), "0ms"],
          ["loop", bool(v("loop", "true")), "true"],
        ]);
        return "mapped";
      case "pausebgm":
      case "resumebgm":
        command(c.name === "pausebgm" ? "pause-bgm" : "resume-bgm", []);
        return "mapped";
      case "pausese":
      case "resumese":
        command(c.name === "pausese" ? "pause-se" : "resume-se", [], [["channel", pm.buf ?? "", ""]]);
        return "mapped";
      case "changevol": {
        if (!pm.volume) return "dropped";
        const se = v("target", "bgm") !== "bgm";
        command(se ? "se-volume" : "bgm-volume", [pm.volume], [
          ...(se ? [["channel", pm.buf ?? "", ""] as [string, string, string]] : []),
          ["time", pm.time ? ms(pm.time) : "0ms", "0ms"],
        ]);
        return "mapped";
      }
      case "bgmopt":
      case "seopt": {
        const se = c.name === "seopt";
        if (pm.volume) command("config", [], [[se ? "se-volume" : "bgm-volume", pm.volume, null]]);
        if (pm.tag_volume) {
          command(se ? "se-volume" : "bgm-volume", [pm.tag_volume], [
            ...(se ? [["channel", pm.buf ?? "", ""] as [string, string, string]] : []),
            ["time", pm.time ? ms(pm.time) : "0ms", "0ms"],
          ]);
        }
        const lossy = ["effect", "samebgm_restart", ...(se ? [] : ["buf"])].filter((k) => pm[k]);
        if (lossy.length > 0) report("warning", "lossy-param", `[${c.name}] の ${lossy.join("・")} は変換していません`);
        return pm.volume || pm.tag_volume ? "mapped" : "dropped";
      }
      case "wbgm":
        command("wait-bgm", []);
        return "mapped";
      case "wse":
        command("wait-se", []);
        return "mapped";

      // ---- 変数操作と進行制御 ----
      case "clearvar": {
        if (!pm.exp) {
          command("clear-vars", ["all"]);
          return "mapped";
        }
        const target = convertJsExpression(pm.exp, macro?.names);
        if (target === null || !VARIABLE_PATH.test(target)) {
          report("error", "manual-variable", `[clearvar] の exp を変数にできません: ${pm.exp}`);
          return "manual";
        }
        emit(`@set ${target} = null`);
        return "mapped";
      }
      case "clearsysvar":
        command("clear-vars", ["system"]);
        return "mapped";
      case "clearstack": {
        const stack = v("stack", "");
        if (stack === "" || stack === "call" || stack === "macro") {
          command("clear-stack", []);
          return "mapped";
        }
        return "dropped";
      }
      case "sleepgame": {
        flushLine();
        const target = targetOf(pm.storage ?? "", pm.target ?? "");
        if (target === null) {
          report("error", "manual-target", `[sleepgame] の行き先を変換できません: storage=${unmark(pm.storage ?? "")} target=${unmark(pm.target ?? "")}`);
          return "manual";
        }
        command("sleep-game", [target]);
        return "mapped";
      }
      case "awakegame":
        flushLine();
        if (v("sound_opt_over", "true") !== "true") report("warning", "lossy-param", "[awakegame] の sound_opt_over は変換していません");
        command("awake-game", [], [
          ["keep-variables", bool(v("variable_over", "true")), "true"],
          ["keep-bgm", bool(v("bgm_over", "true")), "true"],
        ]);
        return "mapped";
      case "breakgame":
        command("break-game", []);
        return "mapped";
      case "checkpoint":
        command("checkpoint", [str(v("name", ""))]);
        return "mapped";
      case "rollback":
        flushLine();
        command("rollback", [str(v("checkpoint", ""))], [
          ["keep-variables", bool(v("variable_over", "true")), "true"],
          ["keep-bgm", bool(v("bgm_over", "false")), "false"],
        ]);
        return "mapped";
      case "clear_checkpoint":
        command("clear-checkpoint", [], [["name", pm.name ? str(pm.name) : "", ""]]);
        return "mapped";

      // ---- マクロと条件分岐 ----
      case "ignore": {
        flushLine();
        const expr = convertJsExpression(pm.exp ?? "", macro?.names);
        if (expr === null) {
          report("error", "manual-expression", `[ignore] の式を変換できません: ${pm.exp}`);
          emit("@if false");
          emit(`  // TODO ks: [ignore exp=${pm.exp}]`);
        } else {
          emit(`@if !(${expr})`);
        }
        openBlocks.push("ignore");
        depth++;
        return expr === null ? "manual" : "mapped";
      }
      case "endignore":
        if (openBlocks.at(-1) !== "ignore") return orphan("endignore", "ignore");
        openBlocks.pop();
        flushLine();
        depth--;
        emit("@end");
        return "mapped";
      case "plugin":
        // プラグインの init.ks 内のマクロは事前パスで @define に集約済み。プラグイン付属の JS はインポートレポート側で報告する
        return "dropped";
      case "endmacro":
      case "endhtml":
        return "dropped";

      // ---- TyranoBuilder 専用タグ ----
      case "tb_ptext_show": {
        // anim=true なら [mtext]、それ以外は [ptext] を layer=2 に表示する TyranoBuilder マクロ
        const anim = pm.anim === "true";
        const keys = ["text", "x", "y", "size", "face", "color", "name", "bold", "time", "edge", "shadow", ...(anim ? ["fadeout", "wait", "in_effect", "out_effect"] : [])];
        const expanded: Params = { layer: "2" };
        for (const k of keys) if (pm[k] !== undefined) expanded[k] = pm[k]!;
        return convertCommand({ ...c, name: anim ? "mtext" : "ptext", pm: expanded }, index);
      }
      case "clearfix":
        // [button fix=true] で配置した常駐ボタンを消去する（name 指定時は該当ボタンのみ）
        flushLine();
        command("hud-button-off", pm.name ? [str(unmark(pm.name))] : []);
        return "mapped";
      case "tb_ptext_hide":
        return convertCommand({ ...c, name: "freeimage", pm: { layer: "2", ...(pm.time !== undefined ? { time: pm.time } : {}) } }, index);
      case "tb_replay":
        // 回想項目を解放し、回想モード中（@sleep-game で呼び出し中）であれば元の画面へ復帰する
        flushLine();
        command("replay-unlock", [str(v("id", ""))]);
        command("awake-game", []);
        return "mapped";

      default: {
        if (c.name in UNSUPPORTED) return unsupported(c.name);
        const signature = options.macros?.get(c.name);
        if (signature) return macroCall(c, signature);
        return generic(c);
      }
    }
  }

  /** `role` 属性付きのシステム機能 `[button]` を非対応エラーとして報告する。 */
  function unsupportedButton(pm: Params): Outcome {
    report("error", "unsupported-tag", `[button] の role=${pm.role} のボタンは取り込みません: システムの機能のボタンはシステム画面（ui.menuBar かプラグインの system）で作ります`);
    return "manual";
  }

  /** `fix=true` の常駐 `[button]`（クリック時に `[call]` する HUD ボタン）を `@hud-button` に変換する（消去の `[clearfix]` は `@hud-button-off`）。 */
  function fixButton(pm: Params): Outcome {
    const target = targetOf(pm.storage ?? "", pm.target ?? "");
    if (target === null) {
      report("error", "manual-target", `[button fix=true] の飛び先を変換できません: storage=${unmark(pm.storage ?? "")} target=${unmark(pm.target ?? "")}`);
      return "manual";
    }
    // name 未指定時は画像ファイル名から識別名を作る（[clearfix name=…] との対応を保つため name 指定時はそのまま使用）
    const name = pm.name ? unmark(pm.name) : (pm.graphic ? unmark(pm.graphic) : "button").replace(/^.*\//, "").replace(/\.[a-z0-9]+$/i, "") || "button";
    const lossy = ["activeimg", "clickimg", "clickse", "enterse", "leavese", "autoimg", "skipimg", "exp", "preexp", "savesnap", "folder", "auto_next"].filter((k) => pm[k]);
    if (lossy.length > 0) report("warning", "lossy-param", `[button fix=true] の ${lossy.join("・")} は変換していません`);
    flushLine();
    // cond 属性は TyranoScript と同様にボタン配置時に1回だけ評価し、偽なら配置しない
    if (optionCond !== null) {
      emit(`@if ${optionCond}`);
      depth++;
    }
    command("hud-button", [str(name)], [
      ["image", pm.graphic ? str(pm.graphic) : "", ""],
      ["hover", pm.enterimg ? str(pm.enterimg) : "", ""],
      ["label", pm.hint ? str(pm.hint) : "", ""],
      ["x", pm.x || locate.x ? numberValue(pm.x || locate.x!) : "0", "0"],
      ["y", pm.y || locate.y ? numberValue(pm.y || locate.y!) : "0", "0"],
      ["width", pm.width ? numberValue(pm.width) : "", ""],
      ["height", pm.height ? numberValue(pm.height) : "", ""],
      ["call", target, null],
    ]);
    if (optionCond !== null) {
      depth--;
      emit("@end");
    }
    return "mapped";
  }

  /** 選択肢タグの `cond` 属性を選択肢行の `if=` 用条件式に変換する。変換できない場合はエラーを報告して null を返す（条件なしで出力）。 */
  function optionCondition(cond: string | undefined, tag: string): string | null {
    if (!cond) return null;
    const expr = convertJsExpression(cond, macro?.names);
    if (expr === null) report("error", "manual-cond", `[${tag}] の cond の式を変換できません: ${cond}`);
    return expr;
  }

  /** 選択肢行の見た目パラメータ文字列の先頭に、表示条件 `if=(式)` を連結する。 */
  function withCondition(expr: string | null, args: string): string {
    return [...(expr === null ? [] : [`if=(${expr})`]), ...(args === "" ? [] : [args])].join(" ");
  }

  /** 選択肢行の見た目系パラメータを整形する（空または未定義の項目は省略）。 */
  function optionArgs(pairs: [string, string | undefined][]): string {
    return pairs
      .filter(([, value]) => value !== undefined && value !== "")
      .map(([key, value]) => `${key}=${key === "image" || key === "hover" ? str(value!) : numberValue(value!)}`)
      .join(" ");
  }

  /** マクロ（`@define`）の呼び出しコマンドを出力する。各パラメータ値は `@define` 側の推論された型に合わせて整形する。 */
  function macroCall(c: RawCommand, signature: MacroSignature): Outcome {
    if (signature.library !== undefined && signature.library !== file.replace(/\.ks$/, "")) uses.add(signature.library);
    const named: [string, string, string | null][] = [];
    const spread = c.pm["*"] !== undefined;
    for (const [key, raw] of Object.entries(c.pm)) {
      if (key === "cond" || key === "*" || key.startsWith("_")) continue;
      const param = signature.params.get(key);
      if (!param) {
        if (!spread) report("warning", "lossy-param", `[${c.name}] の ${key}=${unmark(raw)} はマクロの中で使われていないため書き出しません`);
        continue;
      }
      named.push([param.name, typedValue(param.type, raw), param.default]);
    }
    command(signature.name, [], named);
    return "mapped";
  }

  /** JS コードを `@script` ブロックへ出力する。Liminalia のランタイム API へ手動で書き換える必要があるため `manual` として記録する。 */
  function script(code: string, c: RawCommand): Outcome {
    flushLine();
    forgetShown();
    const replaced = options.scriptProfile?.(code);
    // [iscript] の場合は対応する [endscript] までの行範囲全体をソースマップに記録する
    const next = c.name === "iscript" ? commands[here.tags?.at(-1) ?? -1]?.next : undefined;
    const origin: LineOrigin = next !== undefined ? { ...here, kind: "script", to: commands[next]!.line, tags: [...(here.tags ?? []), next] } : { ...here, kind: "script" };
    if (replaced) {
      for (const line of replaced) emit(line, { ...origin, kind: "command" });
      return "mapped";
    }
    const uses = [/\$\(|jQuery/.test(code) && "jQuery", /TYRANO|TG\./.test(code) && "TYRANO", /\bdocument\b|\bwindow\b/.test(code) && "DOM", /\bmp\./.test(code) && "mp"]
      .filter(Boolean)
      .join("・");
    report("error", "manual-script", `[${c.name}] の JS は書き直しが必要です${uses ? `（${uses} を使用）` : ""}`);
    blank();
    emit("@script", origin);
    for (const line of code.replace(/\n$/, "").split("\n")) emit(line.trim() === "" ? "" : `  ${line}`, origin);
    emit("@end", origin);
    blank();
    return "manual";
  }

  function generic(c: RawCommand): Outcome {
    forgetShown();
    const name = toKebab(c.name);
    const args = Object.entries(c.pm)
      .filter(([k]) => k !== "cond" && k !== "_clickable_img")
      .map(([k, value]) => `${toKebab(k)}=${genericValue(value)}`);
    command(name || "unknown", args);
    report("warning", "unmapped-tag", `[${c.name}] には対応する命令がまだないため、汎用の形で書き出しました`);
    return "generic";
  }

  // ---- 立ち絵の状態追跡と変換ヘルパー ----

  function track(name: string): CharaTrack {
    let t = tracks.get(name);
    if (!t) tracks.set(name, (t = { shown: null, position: null, current: null, storage: "default", reflect: charas.charas.get(name)?.reflect ?? false }));
    return t;
  }

  /** 全キャラクターの表示有無と表示位置・差分の追跡状態を未確定（null）にリセットする（記憶している表情 `storage` と左右反転 `reflect` は維持）。 */
  function forgetShown(): void {
    for (const t of tracks.values()) {
      t.shown = null;
      t.position = null;
      t.current = null;
    }
  }

  /**
   * 立ち絵プラグイン Tyrano Tatie の `[tatie]` タグを変換する（既定値: `time=500`, `wait=false`, `cross=true`, `reflect=false`, `position=center`）。
   * `mode=show`（または `show_only=true`）は既に表示中なら何もしない。非表示状態で `mode=mod` が呼ばれた場合は新規表示として振る舞う。
   */
  function tatie(c: RawCommand): Outcome {
    const pm = c.pm;
    const name = pm.name ?? "";
    const variant = pm.variant ?? "";
    let appearance = pm.appearance ?? "";
    let position = pm.position || "center";
    const entry = options.cast?.[name];
    if (options.cast) {
      const resolved = entry ? resolveVariant(entry, appearance, variant) : null;
      if (!entry || !resolved?.variant) {
        report("error", "undefined-tatie", entry ? `tatie の ${name} の ${resolved!.appearance} に差分 ${variant} はありません` : `tatie の設定にキャラクター ${name} がありません`);
        if (lineBuf === "") emit(`// TODO ks: [tatie name=${name} appearance=${appearance} variant=${variant}]`);
        return "manual";
      }
      // tatie は未定義の立ち絵セットや立ち位置が指定されると暗黙に既定値へフォールバックするが、.lim ではエラーになるため既定値に置換して警告を出す
      if (appearance !== "" && !entry.appearances[appearance]) {
        report("warning", "tatie-fallback", `${name} に立ち絵セット ${appearance} が無いため、tatie と同じく ${resolved.appearance} にしました`);
        appearance = "";
      }
      if (position !== AUTO_POSITION && !positionNames(resolved.variant).includes(position)) {
        report("warning", "tatie-fallback", `${name} の ${resolved.appearance} / ${variant} に立ち位置 ${position} が無いため、tatie と同じく center にしました`);
        position = "center";
      }
    }
    if (validateCharas && !charas.charas.has(name)) {
      report("error", "undefined-chara", `キャラクター ${name} は [chara_new] で定義されていません（[tatie] も [chara_new] の定義が要ります）`);
      if (lineBuf === "") emit(`// TODO ks: [tatie name=${name} variant=${variant}]`);
      return "manual";
    }
    lossy(c.name, pm, [
      ["layer", "0"],
      ["page", "fore"],
    ]);
    const ifHidden = pm.mode === "show" || pm.show_only === "true";
    const flip = pm.reflect === "true";
    const t = track(name);
    const resolvedAppearance = entry ? appearanceKey(entry, appearance) : appearance;
    // tatie は立ち絵セット・立ち位置・反転を省略すると既定値へ戻すが、@chara は表示中キャラクターの現在値を維持する。
    // そのため非表示と確定しているか、表示中で既に同じ値と確定している場合のみパラメータを省略し、それ以外は明示的に出力する
    const before = { shown: t.shown, appearance: t.current?.appearance, at: t.position?.x === undefined ? t.position?.at : undefined, reflect: t.reflect };
    // if-hidden=true の行は表示中であれば実行されないため、非表示状態に対する新規表示と同じ条件で省略可否を判定する
    const same = <T>(now: T | undefined, value: T, fallback: T) => (before.shown === false || ifHidden ? value === fallback : before.shown === true && now === value);
    if (!(ifHidden && t.shown === true)) {
      t.shown = true;
      t.position = { at: position };
      t.current = { appearance: resolvedAppearance, variant, tatie: true };
      t.reflect = flip;
    }
    cast.add(name);
    const defaultAppearance = entry ? appearanceKey(entry) : "";
    command("chara", [str(name), str(variant)], [
      ["appearance", str(resolvedAppearance), same(before.appearance, resolvedAppearance, defaultAppearance) ? str(resolvedAppearance) : null],
      ["at", str(position), same(before.at, position, "center") ? str(position) : null],
      ["flip", flip ? "true" : "false", same(before.reflect, flip, false) ? (flip ? "true" : "false") : null],
      ["cross", pm.cross === "false" ? "false" : "true", "true"],
      ["time", ms(pm.time === undefined || pm.time === "" ? "500" : pm.time), "0ms"],
      ["wait", pm.wait && pm.wait !== "false" ? "true" : "false", "false"],
      ["if-hidden", ifHidden ? "true" : "false", "false"],
    ]);
    return "mapped";
  }

  /** `SpritePosition` から `@chara` の位置指定パラメータ配列を生成する。 */
  function positionArgs(p: SpritePosition, explicit = false): Named[] {
    if (p.x !== undefined && p.y !== undefined) return [["x", p.x, null], ["y", p.y, null]];
    return [["at", p.at === "" ? "center" : p.at, explicit ? null : "center"], ["x", p.x ?? "", ""], ["y", p.y ?? "", ""]];
  }

  /** 表示中キャラクターの現在位置が不明な場合のフォールバック位置を返す（`pos_mode` 有効時は自動配置とみなす）。 */
  function unknownPosition(name: string): SpritePosition {
    if (charaConfig.posMode) return { at: AUTO_POSITION };
    report("warning", "chara-position-unknown", `${name} をどこに出したか分からないため、左上（0, 0）に置きました`);
    return { at: "", x: "0", y: "0" };
  }

  /** `[chara_new]` 由来の表情は立ち絵セット `"default"` に格納されるため、キャストの既定立ち絵セットが `"default"` 以外の場合は `appearance=default` を明示する。 */
  function charaAppearance(name: string): Named[] {
    const entry = options.cast?.[name];
    return entry && appearanceKey(entry) !== DEFAULT_APPEARANCE ? [["appearance", DEFAULT_APPEARANCE, null]] : [];
  }

  /** キャラクターおよび表情が定義済みか検証する。TyranoScript では未定義参照は実行時エラーになるため、`manual` として報告し本文外なら元タグをコメントで残す。 */
  function charaDefined(tag: string, name: string, face: string): boolean {
    if (!validateCharas) return true;
    const def = charas.charas.get(name);
    if (def && (face === "" || def.faces[face] !== undefined)) return true;
    if (!def) report("error", "undefined-chara", `キャラクター ${name} は [chara_new] で定義されていません`);
    else report("error", "undefined-face", `${name} の表情 ${face} は [chara_new] / [chara_face] で定義されていません`);
    if (lineBuf === "") emit(`// TODO ks: [${tag} name=${name}${face ? ` face=${face}` : ""}]`);
    return false;
  }

  /**
   * `storage` 属性で直接指定された画像パスに対応する差分名を返す。
   * 定義済みの表情と同じ画像パスならその表情名を再利用し、未登録ならファイル名（衝突時は拡張子を除いた相対パス）を差分名として `cast.json` 追加用に記録する。
   */
  function variantFor(name: string, storage: string): string {
    const faces = charas.charas.get(name)?.faces ?? {};
    for (const [face, image] of Object.entries(faces)) if (image === storage) return face;
    const own = variants.get(name) ?? new Map<string, string>();
    variants.set(name, own);
    const taken = (n: string) => (faces[n] ?? own.get(n) ?? storage) !== storage;
    const base = storage.replace(/^.*\//, "").replace(/\.[^.]*$/, "");
    const variant = base !== "" && !taken(base) ? base : storage.replace(/\.[^.]*$/, "");
    own.set(variant, storage);
    return variant;
  }

  /** 既定値以外の値が指定されている未対応属性を検出し、警告診断として報告する。 */
  function lossy(tag: string, pm: Params, defaults: [key: string, defaultValue: string][]): void {
    const given = defaults.filter(([k, def]) => (pm[k] ?? "") !== "" && pm[k] !== def).map(([k]) => `${k}=${pm[k]}`);
    if (given.length > 0) report("warning", "lossy-param", `[${tag}] の ${given.join(" ")} は変換していません`);
  }

  /**
   * `[chara_show]` の `zindex` を `@chara` の `z=` パラメータに変換する。TyranoScript 既定値の `1` は省略する（他の立ち絵と同階層で後出しが手前）。
   * .lim の `z` 既定値は `0` のため、`zindex=0`（標準の立ち絵より背面）は .lim では標準の立ち絵と同階層になる旨を警告する。
   */
  function charaZ(value: string): Named[] {
    const v = value.trim();
    if (v === "" || v === "1") return [];
    const e = entity(v);
    if (e !== null) return [["z", `(${e})`, null]];
    if (!/^-?\d+$/.test(v)) {
      report("warning", "lossy-param", `[chara_show] の zindex=${v} は整数ではないので変換していません`);
      return [];
    }
    if (Number(v) === 0) report("warning", "chara-zindex", "zindex=0 は TyranoScript では既定（1）の立ち絵より奥ですが、.lim の z=0 は既定と同じ重なり（後から出したものが手前）です");
    return [["z", String(Number(v)), null]];
  }

  /** 座標値を数値文字列に正規化する。有効な数値でない場合は `"0"` にフォールバックして警告を報告する。 */
  function coordinate(value: string): string {
    const n = Number(value);
    if (Number.isFinite(n)) return String(n);
    report("warning", "lossy-param", `位置 ${value} は数ではないため 0 にしました`);
    return "0";
  }

  /** TyranoScript の自動配置は `left` / `top` 指定の立ち絵も含めて再整列するが、.lim の `at=auto` は `auto` 同士のみを整列するため混在時に警告を出す。 */
  function warnMixedPositions(except: string): void {
    const manual = [...tracks].filter(([n, t]) => n !== except && t.shown === true && t.position !== null && t.position.at !== AUTO_POSITION).map(([n]) => n);
    if (manual.length > 0) {
      report("warning", "chara-position-mixed", `TyranoScript ではここで自動配置の外に置いた ${manual.join("・")} も並べ直されますが、.lim では元の位置のままです`);
    }
  }
}

// ---- ソースマップ生成 ----

/** 出力行の文字列先頭からソースマップ用の行種別（`LineKind`）を判定する。 */
function lineKind(text: string): LineKind {
  const t = text.trimStart();
  if (t.startsWith("//")) return "comment";
  if (t.startsWith("# ")) return "label";
  const name = /^@([a-z][a-z0-9-]*)/.exec(t)?.[1];
  if (name === "if" || name === "elif" || name === "else" || name === "end" || name === "choice" || name === "script" || name === "define") return name;
  return t.startsWith("@") ? "command" : "text";
}

/**
 * 結合前の出力行配列と対応する `origins` から、最終整形後の `text` 各行に対応するソースマップ配列を構築する。
 * 最終整形（3連続以上の改行を空行1行に圧縮し、先頭・末尾の空白を除去）と同じ手順で行対応を追跡し、`text` と行数が一致しなければ null を返す。
 */
function finalMap(rows: readonly string[], origins: readonly (LineOrigin | null)[], text: string): (LineOrigin | null)[] | null {
  const lines: string[] = [];
  const map: (LineOrigin | null)[] = [];
  rows.forEach((row, i) => {
    for (const part of row.split("\n")) {
      // 連続する空行は1行に圧縮する
      if (part === "" && lines.length > 0 && lines.at(-1) === "") continue;
      lines.push(part);
      map.push(part === "" ? null : (origins[i] ?? null));
    }
  });
  // 先頭と末尾の空白のみの行を除去し、残った先頭行・末尾行の前後空白をトリム結果に合わせる
  while (lines.length > 0 && lines[0]!.trim() === "") {
    lines.shift();
    map.shift();
  }
  while (lines.length > 0 && lines.at(-1)!.trim() === "") {
    lines.pop();
    map.pop();
  }
  if (lines.length > 0) {
    lines[0] = lines[0]!.trimStart();
    lines[lines.length - 1] = lines.at(-1)!.trimEnd();
  }
  return lines.join("\n") + "\n" === text ? map : null;
}

// ---- パラメータ値・パスのフォーマット ----

/** 本文テキストをエスケープし、`&式` / `%引数` のプレースホルダをインライン式 `{= 式}` に展開する（`[glink text=%label]` 等にも対応）。 */
function escapeText(text: string): string {
  return text.replace(/[\\{}]/g, (c) => `\\${c}`).replace(/\uE000([^\uE001]*)\uE001/g, (_, e: string) => `{= ${e}}`);
}

/** `@mask` / `@mask-off` の `method` に変換可能な `animate.css` エフェクト名一覧（`In` 側の名前で保持。`fadeIn` は `crossfade` に対応）。 */
const MASK_METHODS = ["fadeInLeft", "fadeInRight", "fadeInUp", "fadeInDown", "slideInLeft", "slideInRight", "slideInUp", "slideInDown", "puffIn", "vanishIn"];
const MASK_METHODS_NOTE = "fade / slide / puff / vanish の In と Out だけを変換します";

/**
 * `[mask]` の `effect`（`In` 系）および `[mask_off]` の `effect`（`Out` 系）を Liminalia の `method` 名に変換する。
 * `fadeIn` / `fadeOut` は既定の `"crossfade"` とし、未対応のエフェクト名は null を返す。
 */
function maskMethod(effect: string, kind: "In" | "Out"): string | null {
  if (effect === `fade${kind}`) return "crossfade";
  const name = kind === "Out" ? effect.replace("Out", "In") : effect;
  if (kind === "Out" && !effect.includes("Out")) return null;
  return MASK_METHODS.includes(name) ? name : null;
}

function needsLeadingEscape(line: string, speakers: readonly string[]): boolean {
  if (/^[@#\t ]|^\/\//.test(line)) return true;
  return speakers.some((s) => line.startsWith(s) && speechOpenAt(line, s.length) >= 0);
}

/** ミリ秒文字列を .lim の時間リテラルに変換する（1000 の倍数は `s` 単位で表記）。 */
export function ms(value: string): string {
  const e = entity(value);
  if (e !== null) return `(${e})`;
  const n = Number(value);
  if (!Number.isFinite(n)) return `${value}ms`;
  return n !== 0 && n % 1000 === 0 ? `${n / 1000}s` : `${n}ms`;
}

export function bool(value: string): string {
  const e = entity(value);
  if (e !== null) return `(${e})`;
  return value === "true" ? "true" : "false";
}

const NAMED_COLORS: Record<string, string> = { black: "#000000", white: "#ffffff", red: "#ff0000" };

export function color(value: string): string {
  const e = entity(value);
  if (e !== null) return `(${e})`;
  const v = value.trim().toLowerCase();
  if (/^0x[0-9a-f]{6}$/.test(v)) return `#${v.slice(2)}`;
  if (/^#[0-9a-f]{3,8}$/.test(v)) return v;
  return NAMED_COLORS[v] ?? `"${value}"`;
}

/** 文字列値を .lim のリテラルまたは式 `(…)` に整形する（空白や他のリテラル型と紛らわしい文字を含む場合のみクォートで囲む）。 */
export function str(value: string): string {
  const e = entity(value);
  if (e !== null) return `(${e})`;
  const plain = /^[^\s"()=]+$/.test(value) && !/^(-?\d+(\.\d+)?(ms|s)?|true|false|#[0-9a-fA-F]{3,8})$/.test(value);
  return plain ? value : JSON.stringify(value);
}

/** 数値パラメータを整形する。数値として解釈できない文字列はクォート付き文字列として出力し、後段の型チェックで検出させる。 */
function numberValue(value: string): string {
  if (entity(value) !== null) return `(${entity(value)})`;
  return /^-?\d+(\.\d+)?$/.test(value.trim()) ? String(Number(value)) : str(value);
}

/** マクロの推論されたパラメータ型（`duration` / `number` / `boolean` 等）に合わせて値を整形する。 */
export function typedValue(type: string, value: string): string {
  switch (type) {
    case "duration":
      return ms(value);
    case "bool":
      return bool(value);
    case "color":
      return color(value);
    case "number":
      return numberValue(value);
    default:
      return str(value);
  }
}

/** `storage` 属性のパスを `data/scenario` からの正規化相対パス（`.ks` 付き）に揃える（先頭の `./` や `.ks` 拡張子の有無を吸収）。 */
export function normalizeStorage(storage: string): string {
  const parts: string[] = [];
  for (const part of storage.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  const path = parts.join("/");
  return path.endsWith(".ks") ? path : `${path}.ks`;
}

function genericValue(value: string): string {
  if (entity(value) !== null) return `(${entity(value)})`;
  if (/^-?\d+(\.\d+)?$/.test(value) || value === "true" || value === "false") return value;
  return str(value);
}

function toKebab(name: string): string {
  return name.toLowerCase().replace(/_/g, "-").replace(/^-+|-+$/g, "").replace(/[^a-z0-9-]/g, "");
}

/** TyranoScript の `storage` / `target` 属性組を .lim のジャンプ先文字列（`ファイル#ラベル`）に変換する。 */
function jumpTarget(storage: string, target: string): string | null {
  const file = storage.replace(/\.ks$/, "");
  const label = target.replace(/^\*/, "");
  if (file !== "" && !/^[\w./-]+$/.test(file)) return null;
  if (label !== "" && !NAME_PATTERN.test(label)) return null;
  if (file === "" && label === "") return null;
  return `${file}${label ? `#${label}` : ""}`;
}

export type { Params };
