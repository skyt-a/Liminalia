import { editDistance, nearestName } from "./distance.ts";
import { checkPunctuation, type PunctuationConfig } from "./punctuation.ts";
import type { Argument, Diagnostic, Expr, Inline, Literal, ProjectFix, Script, Severity, Statement, Target, DiagnosticFix } from "./ast.ts";
import { booleanShorthandConflicts, normalizeBooleanArgs, paramLocalName, parseArgs, parseTargetText, printLiteral, sameLiteral, VARIABLE_PATH } from "./args.ts";
import { sceneChangeCandidates } from "./scene-change.ts";
import { AOZORA_RUBY } from "./proofread.ts";
import { AUTO_POSITION, appearanceKey, positionNames, resolveVariant, type CastEntry } from "./cast.ts";
import { someConditionAlwaysTrue } from "./choice-cover.ts";
import { checkSpriteFlicker } from "./sprite-flicker.ts";
import { htmlPosition, scanHtml } from "./html.ts";
import { FORBIDDEN_PROPERTIES, forbiddenProperties, rootNames } from "./expr.ts";
import { plainText, printInline } from "./inline.ts";
import { isSpeechQuote, SPEECH_CLOSE } from "./speech.ts";
import { arityText, CHOICE_BLOCK, DEFINE_TYPE_NAMES, CHOICE_OPTION, CORE_COMMANDS, createRegistry, FUNCTION_ARITY, functionArity, knownFunctions, paramTypeFromName, type CommandSpec, type ParamSpec, type ParamType, type Registry } from "./registry.ts";
import { RENAMED_COMMANDS, renamedParam } from "./migrate.ts";
import { RUNTIME_QUIET } from "./runtime-codes.ts";

export interface CheckContext {
  registry?: Registry;
  functions?: ReadonlySet<string>;
  /** 登録済みのキャラクター ID 集合。省略時はキャラクター ID の存在チェックを行わない（`castEntries` 指定時はそのキー集合を使用）。 */
  cast?: ReadonlySet<string>;
  /** キャラクター定義（`cast.json` の `cast`）。指定時は立ち絵セット・差分・立ち位置の整合性も検証する。 */
  castEntries?: Readonly<Record<string, CastEntry>>;
  /** `@use` 先のファイルで定義されたマクロ（`@define`）の仕様マップ。 */
  defines?: ReadonlyMap<string, CommandSpec>;
  /** `@use` 先のファイルで定義されたユーザー定義関数（`@function` 名 → 引数の個数）。 */
  userFunctions?: ReadonlyMap<string, number>;
  /** プロジェクト内の全 `@function` の定義元ファイルマップ（`@use` 漏れ時の修正案提示に使用）。 */
  functionFiles?: ReadonlyMap<string, string>;
  /** プロジェクト内の全 `@define` の定義元ファイルマップ（`@use` 漏れ時の修正案提示に使用）。 */
  defineFiles?: ReadonlyMap<string, string>;
  /** 登録済みの話者一覧（`cast.json` の `speakers`）。台詞形式でありながら地の文としてパースされた行の修正案生成に使用する。 */
  speakers?: Iterable<string>;
  /** `@script` の使用を許可するか（`liminalia.json` の `allowScript`）。 */
  allowScript?: boolean;
  /** 約物・組版ルールのチェック設定（`liminalia.json` の `check.punctuation`。省略時は全ルール有効、`false` で無効化。`./punctuation.ts` 参照）。 */
  punctuation?: PunctuationConfig | undefined;
  /** 原文の言語コード（`liminalia.json` の `languages` 先頭要素、省略時は `"ja"`）。日本語以外では日本語固有の組版チェック（三点リーダーの偶数個ルールなど）をスキップする。 */
  sourceLanguage?: string | undefined;
}

/**
 * 構文チェックの診断をランタイム実行時（テストプレイ、全ルートテスト、`lim coverage`、`lim trace`）にも通知すべきか判定する。
 * 実行結果に影響しないスタイル・互換性警告（`runtime-codes.ts` の `RUNTIME_QUIET` に含まれる旧パラメータ名 `fade=` 等）および `info` 診断は、
 * 実行のたびに重複して本来の実行時エラーが埋もれるのを防ぐため除外する。リストにないコード（プラグイン独自の診断など）は通知対象とする。
 */
export function runtimeDiagnostic(d: Pick<Diagnostic, "code" | "severity">): boolean {
  return d.severity !== "info" && !RUNTIME_QUIET.has(d.code);
}

/** パラメータの元表記（`Argument.text`、未保持の場合はシリアライズ文字列）。自動修正案の `find` に使用する。 */
export function writtenArg(a: Argument): string {
  return a.text ?? `${a.key === null ? "" : `${a.key}=`}${printLiteral(a.value)}`;
}

/** 名前付きパラメータの元表記から値部分のみを取り出す（例: `src=x.png` → `x.png`）。 */
function writtenValue(a: Argument): string {
  return a.text !== undefined ? a.text.replace(/^[a-z][a-z0-9-]*[=＝]/, "") : printLiteral(a.value);
}

/** 式内で参照可能な変数名前空間のルート識別子（`save` は `save.version` などの読み取り専用メタデータ）。 */
const VARIABLE_ROOTS = new Set(["game", "system", "temp", "save"]);

/** 言語構文として予約されている制御キーワード（同名のマクロは呼び出し不可）。 */
const FLOW_KEYWORDS: ReadonlySet<string> = new Set(["if", "elif", "else", "end", "while", "for", "with", "content", "choice", "define", "function", "script", "set", "let", "jump", "call", "return", "use"]);

/**
 * 単一シナリオの AST に対して意味解析・構文チェックを行う（コマンドとパラメータの型、未定義のラベル・変数・関数・キャラクターなど）。
 * 別ファイルへのジャンプ先や素材ファイルの存在確認はプロジェクト単位のチェックで行う。
 */
export function check(script: Script, context: CheckContext = {}): Diagnostic[] {
  const registry = context.registry ?? createRegistry(CORE_COMMANDS);
  const castNames = context.cast ?? (context.castEntries ? new Set(Object.keys(context.castEntries)) : undefined);
  const functions = context.functions ?? knownFunctions();
  const out: Diagnostic[] = [];
  const report = (severity: Severity, code: string, line: number, message: string, extra: { column?: number | undefined; hint?: string | undefined; hintEn?: string | undefined; fix?: DiagnosticFix | undefined; fixes?: (DiagnosticFix | ProjectFix)[] | undefined } = {}) => {
    const d: Diagnostic = { severity, code, message, file: script.file, line };
    if (extra.column !== undefined) d.column = extra.column;
    if (extra.hint !== undefined) d.hint = extra.hint;
    // 英語版の使用例（hintEn）がある場合は英語用の修正ヒントとして付与する
    if (extra.hintEn !== undefined) d.hintEn = extra.hintEn;
    if (extra.fix !== undefined) d.fix = extra.fix;
    if (extra.fixes !== undefined && extra.fixes.length > 0) d.fixes = extra.fixes;
    out.push(d);
  };
  /** 原文が日本語かどうか（英語プロジェクトに全角スペースの案内を出さないなど、言語に応じたヒント出し分けに使用）。 */
  const japanese = context.sourceLanguage === undefined || context.sourceLanguage === "" || context.sourceLanguage === "ja";

  // ファイル内のラベルとマクロ（@define）を先行パスで収集する
  const labels = new Map<string, number>();
  const defines = new Map<string, Extract<Statement, { kind: "define" }>>();
  walk(script.body, (s) => {
    if (s.kind === "label") {
      const first = labels.get(s.name);
      if (first !== undefined) report("error", "duplicate-label", s.line, `ラベル #${s.name} は ${first} 行目にもあります`);
      else labels.set(s.name, s.line);
    }
    if (s.kind === "define" && s.name !== "") {
      // 制御構文キーワード（@if、@jump など）はパーサが構文として解釈するためマクロ名に使用できない
      if (FLOW_KEYWORDS.has(s.name)) report("error", "define-shadows-command", s.line, `@${s.name} は予約語なので、マクロの名前にできません`, { hint: "別の名前にします" });
      else if (defines.has(s.name)) report("error", "duplicate-define", s.line, `@define ${s.name} が重複しています`);
      else {
        // 組み込みコマンドと同名の場合はプロジェクト側のマクロが優先される（ランタイムと同じ解決順序。将来のコマンド追加で既存プロジェクトが壊れないよう警告にとどめる）
        if (registry.has(s.name)) report("warning", "define-shadows-command", s.line, `@${s.name} は組み込みのコマンドと同じ名前です（このプロジェクトではマクロを使います）`, { hint: `組み込みの @${s.name} を使うなら、マクロの名前を変えます` });
        defines.set(s.name, s);
      }
    }
  });

  // @define 内のラベルは別スコープの実行単位に属する（シーン見出し用途としては有効）ため、外部から @jump できない。
  // ラベル宣言自体は許容し、ジャンプ元に対してエラーを報告する（ランタイムでもジャンプ不能で停止する）。
  const defineLabels = new Map<string, string>();
  const outerLabels = new Set<string>();
  const collectOuter = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "label") outerLabels.add(s.name);
      else if (s.kind === "if") for (const b of s.branches) collectOuter(b.body);
      else if (s.kind === "define")
        walk(s.body, (inner) => {
          if (inner.kind === "label") defineLabels.set(inner.name, s.name);
        });
    }
  };
  collectOuter(script.body);

  // ユーザー定義関数（@function）を収集する（組み込み関数と同名は定義不可）
  const own = new Map<string, number>();
  for (const s of script.body) {
    if (s.kind !== "function") continue;
    if (functions.has(s.name) || FUNCTION_ARITY[s.name]) report("error", "duplicate-function", s.line, `${s.name}() は組み込みの関数と同じ名前なので、@function の名前にできません`, { hint: "別の名前にします" });
    else if (own.has(s.name)) report("error", "duplicate-function", s.line, `@function ${s.name} が重複しています`);
    else own.set(s.name, s.params.length);
  }
  const userFunctions = new Map<string, number>([...(context.userFunctions ?? []), ...own]);

  const checkTarget = (target: Target, line: number, locals: ReadonlySet<string>) => {
    if (target.expr) return checkExpr(target.expr, line, locals);
    if (target.file === null && target.label !== null && !labels.has(target.label)) {
      // 類似ラベル候補からはジャンプ不可な @define 内ラベルを除外する（提案を適用すると label-in-define エラーになるため）
      const near = nearName(target.label, [...labels.keys()].filter((n) => !defineLabels.has(n) || outerLabels.has(n)), (n) => `#${n}`);
      const create: ProjectFix = { kind: "add-label", file: script.file, label: target.label };
      report("error", "unknown-label", line, `ラベル #${target.label} がこのファイルにありません`, {
        ...(near.hint ? { hint: `${near.hint}（シーンを作るなら、ファイルの終わりに # ${target.label} の行を追加します）` } : { hint: `シーンを作るなら、ファイルの終わりに # ${target.label} の行を追加します` }),
        ...(near.fix ? { fix: near.fix } : {}),
        fixes: [create, ...(near.fix ? [near.fix] : [])],
      });
    } else if (target.file === null && target.label !== null && defineLabels.has(target.label) && !outerLabels.has(target.label)) {
      report("error", "label-in-define", line, `ラベル #${target.label} は @define ${defineLabels.get(target.label)} の中にあるため、ジャンプできません`, {
        hint: "ラベルは @define の外に置きます",
      });
    }
  };

  const reportForbidden = (name: string, line: number) =>
    report("error", "forbidden-property", line, `${name} は変数の名前やキーに使えません`, { hint: "システムで予約されている名前のため、別の名前にします" });

  const checkExpr = (expr: Expr, line: number, locals: ReadonlySet<string>) => {
    const forbidden = forbiddenProperties(expr);
    for (const name of forbidden) reportForbidden(name, line);
    for (const name of rootNames(expr)) {
      if (forbidden.has(name)) continue;
      if (VARIABLE_ROOTS.has(name) || locals.has(name)) continue;
      report("error", "unknown-variable", line, `変数 ${name} は定義されていません`, {
        hint: `ゲーム変数なら game.${name}、一時変数なら temp.${name}、ローカル変数なら先に @let ${name} = … と書きます`,
      });
    }
    visitCalls(expr, (callee, count) => {
      const user = userFunctions.get(callee);
      if (user !== undefined && !functions.has(callee)) {
        if (count !== user) report("error", "bad-arguments", line, `${callee}() の引数は ${user} つです（${count} つ書いてあります）`);
        return;
      }
      if (!functions.has(callee)) {
        const elsewhere = context.functionFiles?.get(callee);
        if (elsewhere !== undefined && elsewhere !== script.file) report("error", "unknown-function", line, `${callee}() は ${elsewhere} の @function なので、このファイルでは使えません`, { hint: `ファイルの先頭に @use ${elsewhere} を書きます` });
        else report("error", "unknown-function", line, `関数 ${callee}() はありません`, hintFrom(callee, [...functions, ...userFunctions.keys()], (n) => `${n}()`, (n) => `${n}(`));
      }
      const arity = functionArity(callee);
      if (arity && (count < arity[0] || count > arity[1])) {
        report("error", "bad-arguments", line, `${callee}() の引数は ${arityText(arity)}です（${count} つ書いてあります）`, callee === "random" ? { hint: "random(n) は 0 以上 n 未満の整数を返します。a 以上 b 以下なら a + random(b - a + 1) と書きます" } : {});
      }
    });
  };

  /**
   * ブロック内の文を検証する。`define` は現在走査中の `@define`（トップレベルなら `null`）、`inWith` は `@with` ブロック内部かどうか（内部では `@content` 使用不可）。
   */
  const checkBlock = (body: Statement[], locals: Set<string>, define: Extract<Statement, { kind: "define" }> | null = null, inWith = false) => {
    // ランタイムのローカル変数はブロックスコープを持たないため、条件修飾 if=(式) 付き @let や @for のループ変数も後続行から参照できる
    // （@for のループ変数はループ終了時に最後の要素値を保持し、0 回実行時は未定義となる）
    for (const s of body) {
      if (s.kind === "let") locals.add(s.name);
      else if (s.kind === "if" && s.guard !== undefined && s.branches[0]?.body[0]?.kind === "let") locals.add(s.branches[0].body[0].name);
      else if (s.kind === "if" && s.each && s.each.name !== "" && !VARIABLE_ROOTS.has(s.each.name) && !FORBIDDEN_PROPERTIES.has(s.each.name)) locals.add(s.each.name);
    }
    for (const s of body) {
      switch (s.kind) {
        case "say":
          if (s.name) checkInline(s.name, s.line, locals);
          checkInline(s.content, s.line, locals);
          checkTextHabits(s.content, s.line);
          break;
        case "prose":
          checkInline(s.content, s.line, locals);
          // パーサ側で既に unknown-speaker（未登録話者の {name …} など）を報告済みの行は重複チェックしない
          if (!parsedSpeech.has(s.line)) checkSpeechShape(s.content, s.line);
          checkTextHabits(s.content, s.line);
          break;
        case "script":
          report("error", "script-not-allowed", s.line, "@script は廃止されました", {
            hint: "シナリオの式かプラグインのコマンドに書き換えてから、このブロックを削除します",
          });
          break;
        case "label":
        case "use":
          break;
        case "function": {
          // @function 内で参照できるのは仮引数と game / system / temp / save のみ（呼び出し元の @let ローカル変数は参照不可）
          for (const p of s.params) if (FORBIDDEN_PROPERTIES.has(p)) reportForbidden(p, s.line);
          checkExpr(s.body, s.line, new Set(s.params));
          break;
        }
        case "return":
          if (inWith) {
            report("error", "bad-return", s.line, "@with の中身の中には @return を書けません（中身はマクロの中で実行するため）");
            break;
          }
          if (!s.value) break;
          checkExpr(s.value, s.line, locals);
          if (!define) report("error", "bad-return", s.line, "値を返す @return (式) は @define の中にだけ書けます", { hint: "@call で呼んだところへ戻るだけなら @return と書きます" });
          else if (!define.params.some((p) => p.type === "variable")) {
            report("error", "bad-return", s.line, `@define ${define.name} に戻り値を入れる変数のパラメータ（型 variable）がありません`, { hint: `@define ${define.name}(…, result: variable)` });
          }
          break;
        case "content":
          if (!define) report("error", "bad-content", s.line, "@content は @define の中にだけ書けます（@with で渡された中身を実行する）");
          else if (inWith) report("error", "bad-content", s.line, "@with の中身の中には @content を書けません");
          break;
        case "let":
          if (FORBIDDEN_PROPERTIES.has(s.name)) reportForbidden(s.name, s.line);
          checkExpr(s.value, s.line, locals);
          break;
        case "set":
          checkExpr(s.target, s.line, locals);
          checkExpr(s.value, s.line, locals);
          break;
        case "if": {
          if (s.with) checkWith(s.with.name, s.with.args, s.line, locals);
          const block = s.each ? "@for" : s.loop ? "@while" : s.with ? "@with" : "@if";
          // @for 名前 in 式: ループ変数をブロック内のローカル変数集合に追加する
          const inner = new Set(locals);
          if (s.each) {
            checkExpr(s.each.list, s.line, locals);
            // プリミティブリテラル（数値・文字列・真偽値・null）は反復不可（実行時にも配列・オブジェクト以外でエラー停止する）
            const list = s.each.list;
            if (list.kind === "literal") report("error", "bad-for", s.line, `@for で回せるのは配列か辞書です（${JSON.stringify(list.value)} は配列でも辞書でもありません）`, { hint: "@for item in game.items" });
            if (s.each.name !== "") {
              if (FORBIDDEN_PROPERTIES.has(s.each.name)) reportForbidden(s.each.name, s.line);
              else if (VARIABLE_ROOTS.has(s.each.name)) report("error", "bad-for", s.line, `${s.each.name} は変数の頭の名前なので、@for の名前にできません`, { hint: "@for item in game.items" });
              inner.add(s.each.name);
            }
          }
          for (const b of s.branches) {
            if (b.condition) checkExpr(b.condition, b.line, locals);
            checkBlock(b.body, new Set(inner), define, inWith || s.with !== undefined);
            // 外部からブロック内のラベルへジャンプすると条件判定を経ずに分岐途中から実行され、分岐末尾で @end の次へ抜けてしまう
            // （入れ子ブロック内のラベルは内側の checkBlock 呼び出し時に報告する）
            for (const inner of b.body) {
              if (inner.kind === "label") {
                report("error", "label-in-if", inner.line, `ラベル #${inner.name} が ${block} の中にあります。ここへジャンプすると、条件を確認せずに分岐の途中から始まります`, {
                  hint: `ラベルは ${block} の外に置き、${block} の中からそこへ @jump します`,
                });
              }
            }
          }
          break;
        }
        case "choice":
          // 全選択肢に条件（if=）が付いている場合、すべて偽になると表示できる選択肢がなくなり実行時エラー（no-choice-shown）で停止する。
          // 条件式の網羅判定で少なくとも 1 つが常に真になると証明できる場合（排他的条件と否定の組み合わせなど）は警告しない。
          if (s.args) checkArgs(CHOICE_BLOCK, s.args, s.line, locals);
          const conditions = s.options.map((o) => o.args.find((a) => a.key === "if")?.value);
          if (
            s.options.length > 0 &&
            conditions.every((c) => c !== undefined) &&
            !(conditions.every((c) => c?.kind === "expr") && someConditionAlwaysTrue(conditions.map((c) => (c as { expr: Expr }).expr)))
          ) {
            report("warning", "all-options-conditional", s.line, "どの選択肢にも条件（if=）があるため、すべて偽のときは選択肢を表示できずに止まります", {
              hint: "条件のない選択肢を一つ置きます（すべて偽になることがなければ、そのままでかまいません。変数を true か false、または値と比べる条件で、どれかが必ず真になる場合はこの警告を出しません）",
            });
          }
          for (const o of s.options) {
            checkTarget(o.target, o.line, locals);
            checkInline(o.content, o.line, locals);
            checkTextHabits(o.content, o.line);
            checkArgs(CHOICE_OPTION, o.args, o.line, locals);
            const has = (key: string) => o.args.some((a) => a.key === key);
            if (plainText(o.content) === "" && !has("image") && !(has("width") && has("height"))) {
              report("error", "empty-option", o.line, "選択肢のテキストが空です。画像のボタンなら image=、クリックできる範囲なら width= と height= を書きます", {
                hint: CHOICE_OPTION.example,
                hintEn: CHOICE_OPTION.exampleEn,
              });
            }
          }
          break;
        case "jump":
        case "call":
          checkTarget(s.target, s.line, locals);
          break;
        case "define": {
          const params = new Set<string>();
          if (s.params.filter((p) => p.type === "variable").length > 1) report("error", "bad-param", s.line, "変数のパラメータ（型 variable。@return (式) の値を入れる）は一つだけ書けます");
          for (const p of s.params) {
            if (!paramTypeFromName(p.type)) report("error", "unknown-type", s.line, `型 ${p.type} はありません（${DEFINE_TYPE_NAMES}）`, hintFrom(p.type, ["string", "number", "int", "bool", "duration", "color", "variable", "cast", "appearance", "variant", "position", "target"], (n) => n));
            if (FORBIDDEN_PROPERTIES.has(paramLocalName(p.name))) reportForbidden(p.name, s.line);
            params.add(paramLocalName(p.name));
          }
          // パラメータ first-name は式内で first_name として参照されるため、同名の @let はパラメータを上書きしてしまう
          walk(s.body, (inner) => {
            if (inner.kind === "let" && params.has(inner.name)) {
              const param = s.params.find((p) => paramLocalName(p.name) === inner.name)!;
              report("error", "shadows-param", inner.line, `@let ${inner.name} はパラメータ ${param.name} と同じ名前です（式の中ではパラメータ名の - を _ として扱うため）`, {
                hint: "別の名前にします",
              });
            }
          });
          checkBlock(s.body, params, s);
          break;
        }
        case "command":
          checkCommand(s.name, s.args, s.line, locals);
          if (s.name === "html") checkHtml(s, locals);
          if (s.name === "staff-roll" && !s.args.some((a) => a.key === "file") && (s.body?.text.trim() ?? "") === "") {
            report("warning", "staff-roll-empty", s.line, "@staff-roll の中身がありません", { hint: "@staff-roll と @end のあいだに名前を書くか、file= で data の JSON を指します" });
          }
          break;
      }
    }
  };

  /** 台詞を意図した記法でありながら地の文になった行を検出する（話者名のタイポ、`speakers` への未登録、名前と括弧の間の余分な空白、`名前：「…」`、`【名前】` など）。 */
  const speakers = [...(context.speakers ?? [])];
  const parsedSpeech = new Set(script.diagnostics.filter((d) => d.code === "unknown-speaker").map((d) => d.line));
  // 半角コロン + 引用符の形式（例: Nora: "…"）が同一名で 2 行以上出現する場合は未登録話者の台詞記法とみなす（単発の Note: "x" 等の地の文と区別する）
  const scriptNames = colonSpeechNames(script.body);
  const checkSpeechShape = (content: Inline[], line: number) => {
    const text = printInline(content);
    // 一般的な脚本風の台詞記法（アカリ：「…」、【アカリ】「…」、アカリ：…）の検出
    const marked = markedSpeech(text, speakers, japanese, scriptNames);
    if (marked) {
      const replace: DiagnosticFix = { kind: "replace", find: marked.find, with: marked.with };
      const registered = speakers.includes(marked.name);
      if (registered) {
        const message = marked.kind === "bracket" ? `【${marked.name}】の形のため、この行は台詞ではなく地の文になります` : `${marked.name} の後の「${marked.mark}」のため、この行は台詞ではなく地の文になります`;
        report("warning", "unknown-speaker", line, message, { hint: `${marked.with}… と書きます`, fix: replace, fixes: [replace] });
      } else {
        report("warning", "unknown-speaker", line, `${marked.name} は話者に登録されていないため、この行は台詞ではなく地の文になります（名前の書き方も台詞の形ではありません）`, {
          hint: `${marked.name} を話者に追加し、${marked.with}… と書きます`,
          fix: replace,
          fixes: [{ kind: "add-speaker", name: marked.name }, replace],
        });
      }
      return;
    }
    const shape = speechShape(text);
    if (!shape) return;
    if (shape.spaced && speakers.includes(shape.name)) {
      const head = /^\S+[ 　]*/.exec(text)![0];
      if (isSpeechQuote(shape.open)) {
        const fix: DiagnosticFix = { kind: "replace", find: `${head}${shape.open}`, with: `${shape.name} ${shape.open}` };
        report("warning", "unknown-speaker", line, `${shape.name} と引用符のあいだの空白が半角の一つではないため、この行は台詞ではなく地の文になります`, { hint: `${shape.name} ${shape.open}… と書きます（空白は半角の一つまで）`, fix, fixes: [fix] });
      } else {
        const fix: DiagnosticFix = { kind: "replace", find: `${head}${shape.open}`, with: `${shape.name}${shape.open}` };
        report("warning", "unknown-speaker", line, `${shape.name} と括弧のあいだに空白があるため、この行は台詞ではなく地の文になります`, { hint: `${shape.name}${shape.open}… と詰めて書きます`, fix, fixes: [fix] });
      }
      return;
    }
    // 類似話者の提案は部分一致（フルネームと名前のみなど）または文字数に応じた編集距離以内に絞る（短い名前の誤マッチ防止）
    const near = speakers.find((n) => n.includes(shape.name) || shape.name.includes(n)) ?? speakers.find((n) => Number.isFinite(editDistance(n, shape.name, Math.max(1, Math.floor(shape.name.length / 3)))));
    const add: ProjectFix = { kind: "add-speaker", name: shape.name };
    const rename: DiagnosticFix | undefined = near ? { kind: "replace", find: shape.name, with: near } : undefined;
    report("warning", "unknown-speaker", line, `${shape.name} は話者に登録されていないため、この行は台詞ではなく地の文になります`, {
      hint: near
        ? `${near} のことですか？（別の人物なら ${shape.name} を話者に追加します）`
        : japanese
          ? `${shape.name} を話者（cast.json の speakers）に追加するか、名前の綴りを修正します。地の文なら行頭を全角スペースで字下げします`
          : `${shape.name} を話者（cast.json の speakers）に追加するか、名前の綴りを修正します`,
      ...(rename ? { fix: rename } : {}),
      fixes: rename ? [rename, add] : [add],
    });
  };

  /** 本文中に残った他形式の記法（`《》` 形式のルビや TyranoScript のインラインタグ）を検出する。 */
  const checkTextHabits = (content: Inline[], line: number) => {
    const visit = (nodes: Inline[]) => {
      for (const n of nodes) {
        if (n.kind === "text") {
          for (const m of n.text.matchAll(AOZORA_RUBY)) {
            const base = m[1] ?? m[3]!;
            const reading = m[2] ?? m[4]!;
            const fix: DiagnosticFix = { kind: "replace", find: m[0], with: `{r ${base}|${reading}}` };
            report("warning", "aozora-ruby", line, `《》のルビ ${m[0]} はルビにならず、そのまま表示されます`, { hint: `{r ${base}|${reading}} と書きます`, fix, fixes: [fix] });
          }
          for (const m of n.text.matchAll(TYRANO_TAG)) {
            const to = TYRANO_REPLACE[m[1]!]!;
            const fix: DiagnosticFix = { kind: "replace", find: m[0], with: to };
            report("warning", "tyrano-tag", line, `TyranoScript のタグ ${m[0]} が本文に残っています（そのまま表示されます）`, { hint: to === "" ? `${m[0]} を削除します（行の終わりでクリックを待ちます）` : `${to} と書きます`, fix, fixes: [fix] });
          }
        } else if ("children" in n) visit(n.children);
      }
    };
    visit(content);
  };

  /** コマンド呼び出しを検証する。`column` はインラインコマンド `{@…}` の `@` の列番号（コマンド行では行頭のため省略）。 */
  const checkCommand = (name: string, args: Argument[], line: number, locals: ReadonlySet<string>, column?: number) => {
    const at = column !== undefined ? { column } : {};
    // ランタイムと同じ優先順（同一ファイル内のマクロ → @use 先のマクロ → 組み込み・プラグインコマンド）で仕様を解決する
    const spec = defineSpec(defines.get(name)) ?? context.defines?.get(name) ?? registry.get(name);
    if (!spec) {
      const elsewhere = context.defineFiles?.get(name);
      if (elsewhere !== undefined && elsewhere !== script.file) {
        report("error", "unknown-command", line, `@${name} は ${elsewhere} で定義したマクロ（@define）なので、このファイルでは使えません`, { ...at, hint: `ファイルの先頭に @use ${elsewhere} を書きます` });
        return;
      }
      // 旧バージョンのコマンド名（@scene → @scene-change など。プロジェクト全体の一括更新は lim migrate で行う）
      const renamed = RENAMED_COMMANDS[name];
      if (renamed && registry.has(renamed.to)) {
        const fix: DiagnosticFix = { kind: "replace", find: `@${name}`, with: `@${renamed.to}` };
        report("error", "renamed-command", line, `@${name} は @${renamed.to} という名前になりました`, { ...at, hint: `@${renamed.to} と書きます（プロジェクト全体は lim migrate で修正できます）`, fix, fixes: [fix] });
        const now = registry.get(renamed.to)!;
        checkArgs(now, args, line, locals);
        return;
      }
      report("error", "unknown-command", line, `コマンド @${name} はありません`, { ...at, ...hintFrom(name, [...registry.keys(), ...defines.keys(), ...(context.defines?.keys() ?? [])], (n) => `@${n}`) });
      return;
    }
    checkArgs(spec, args, line, locals);
  };

  /** `@with` によるブロック付きマクロ呼び出しを検証する。 */
  const checkWith = (name: string, args: Argument[], line: number, locals: ReadonlySet<string>) => {
    if (name === "") return;
    if (registry.has(name) && !defines.has(name) && !context.defines?.has(name)) {
      report("error", "bad-with", line, `@with で呼べるのは @define のマクロだけです（@${name} はコマンドです）`, { hint: `@with を外して @${name} と書き、@end までの行は外に出します` });
      return;
    }
    const spec = defineSpec(defines.get(name)) ?? context.defines?.get(name);
    if (!spec) {
      checkCommand(name, args, line, locals);
      return;
    }
    checkArgs(spec, args, line, locals);
    if (!spec.block) report("warning", "with-without-content", line, `@${name} の中に @content が無いため、@with の中身は実行されません`, { hint: `@define ${name} の中の、中身を実行するところに @content を書きます` });
  };

  /** `@html` ブロックの内容を検証する（許可されたタグ・属性、埋め込み式、同一ファイル内のジャンプ先、`wait` との組み合わせ）。 */
  const checkHtml = (s: Extract<Statement, { kind: "command" }>, locals: ReadonlySet<string>) => {
    const body = s.body;
    if (!body) return;
    const scan = scanHtml(body.text);
    const at = (offset: number) => {
      const p = htmlPosition(body.text, offset);
      return { line: body.line + p.line, column: body.indent + p.column + 1 };
    };
    for (const issue of scan.issues) {
      const p = at(issue.offset);
      report("error", issue.code, p.line, issue.message, { column: p.column, ...(issue.hint !== undefined ? { hint: issue.hint } : {}) });
    }
    for (const v of scan.values) checkExpr(v.expr, at(v.start).line, locals);
    for (const j of scan.jumps) checkTarget(parseTargetText(j.target)!, at(j.offset).line, locals);
    if (body.text.trim() === "") report("warning", "html-empty", s.line, "@html の中身がありません", { hint: "@html と @end のあいだに HTML を書きます" });
    const spec = registry.get(s.name);
    const wait = (spec ? normalizeBooleanArgs(spec, s.args) : s.args).find((a) => a.key === "wait")?.value;
    const waits = wait?.kind === "bool" ? wait.value : wait === undefined ? false : null;
    if (waits === true && scan.jumps.length === 0) {
      report("warning", "html-wait-without-jump", s.line, "wait=true の @html に、押して飛ぶ要素（data-jump）がありません（表示し終わるのを待つだけです）", {
        hint: '<button data-jump="#ラベル">…</button> を書くか、wait=true を削除します',
      });
    }
    if (waits === false && scan.jumps.length > 0) {
      report("warning", "html-jump-without-wait", at(scan.jumps[0]!.offset).line, "data-jump の要素は、wait=true の @html でしか押せません（このままでは表示するだけです）", {
        hint: "押して飛ばすなら @html の行に wait=true を書きます",
      });
    }
  };

  const checkInline = (content: Inline[], line: number, locals: ReadonlySet<string>) => {
    for (const node of content) {
      if (node.kind === "command" && node.name === "html") {
        report("error", "html-inline", line, "@html は本文の中には書けません", { hint: "@html の行と @end の行のあいだに HTML を書きます" });
      } else if (node.kind === "command") {
        // after= はすべてのインラインコマンドに指定可能な共通予約パラメータ（行表示開始からの遅延実行時間）のため、コマンド固有パラメータとは分離して検証する
        const afters = node.args.filter((a) => a.key === "after");
        for (const a of afters) {
          if (a.value.kind === "expr") checkExpr(a.value.expr, line, locals);
          else if (a.value.kind !== "duration" && a.value.kind !== "number") {
            report("error", "bad-value", line, `after: 時間は 300ms・1.5s のように書きます`, { column: a.column });
          } else if (a.value.kind === "duration" && a.value.ms < 0) {
            report("error", "bad-value", line, `after: 負の時間は指定できません`, { column: a.column });
          }
        }
        if (afters.length > 1) report("error", "duplicate-param", line, `after が二回指定されています`, { column: afters[1]!.column });
        const args = afters.length === 0 ? node.args : node.args.filter((a) => a.key !== "after");
        checkCommand(node.name, args, line, locals, node.column);
      }
      else if (node.kind === "value") checkExpr(node.expr, line, locals);
      else if (node.kind === "style" || node.kind === "color" || node.kind === "speed" || node.kind === "size" || node.kind === "mark" || node.kind === "fx" || node.kind === "emphasis" || node.kind === "variants") checkInline(node.children, line, locals);
    }
  };

  // 条件のある項目だけを仕様の登録順で検査する。キャッシュは今回の検査限り。
  const constraints = new WeakMap<CommandSpec, [string, ParamSpec][]>();
  const constrainedParams = (spec: CommandSpec) => {
    if (spec.macro) return Object.entries(spec.params);
    let entries = constraints.get(spec);
    if (!entries) {
      entries = Object.entries(spec.params).filter(([, p]) => p.required || p.requiredUnless || p.redundantWith);
      constraints.set(spec, entries);
    }
    return entries;
  };
  const checkArgs = (spec: CommandSpec, rawArgs: Argument[], line: number, locals: ReadonlySet<string>) => {
    for (const conflict of booleanShorthandConflicts(spec, rawArgs, context.castEntries)) {
      report("error", "ambiguous-bool-shorthand", line, `${conflict.name} は真偽値の名前と ${conflict.positional} の値の両方に使えます`, {
        column: conflict.column,
        hint: `真偽値には ${conflict.name}=true と書き、${conflict.positional} の名前と区別します`,
        hintEn: `Write ${conflict.name}=true for the boolean to distinguish it from ${conflict.positional}`,
      });
    }
    // 旧バージョンのパラメータ名（fade= → time= など）。互換動作するため警告とし、プロジェクト全体の一括更新には lim migrate を案内する
    for (const a of rawArgs) {
      const to = a.key === null ? null : renamedParam(spec, a.key);
      if (to === null) continue;
      const value = printLiteral(a.value);
      // キー名のみを置換する（値のリテラル表記は維持し、診断の column 指定により対象パラメータのみに適用させる）
      const fix: DiagnosticFix = { kind: "replace", find: `${a.key}=`, with: `${to}=` };
      report("warning", "renamed-param", line, `@${spec.name} の ${a.key}= は ${to}= という名前になりました`, {
        column: a.column,
        hint: `${to}=${value} と書きます（プロジェクト全体は lim migrate で修正できます）`,
        hintEn: `Write ${to}=${value} (lim migrate rewrites the whole project)`,
        fix,
        fixes: [fix],
      });
    }
    const args = normalizeBooleanArgs(spec, rawArgs);
    const bare = new Set(args.filter((a, i) => a !== rawArgs[i]).map((a) => a.column));
    const fixedLine = (items: readonly FixedArg[]) => fixedCommandLine(spec, items);
    const asItems = (list: readonly Argument[]): FixedArg[] => {
      let at = 0;
      return list.map((x) => ({ name: x.key ?? spec.positional[at++] ?? "", text: `${x.key === null ? "" : `${x.key}=`}${printLiteral(x.value)}` }));
    };
    const given = new Map<string, Argument>();
    /** プロジェクトの既定値（`commandDefaults`）と同じ値が明示されているパラメータ一覧。 */
    const sameAsDefault: { a: Argument; name: string }[] = [];
    let position = 0;
    for (const [index, a] of args.entries()) {
      /** 正規化前のパラメータ（旧名の `fade=` やキーなし表記などを保持。修正案の `find` や診断メッセージの表記に使用）。 */
      const raw = rawArgs[index] ?? a;
      let name: string;
      if (a.key === null) {
        const p = spec.positional[position++];
        if (p === undefined) {
          // 余分な名前なしパラメータを除いた修正例を生成する（名前付きパラメータのキー書き忘れにも対応できるよう案内する）
          const extra = printLiteral(a.value);
          const without = fixedLine(asItems(args.filter((x) => x !== a)));
          const fix: DiagnosticFix = { kind: "replace", find: ` ${writtenArg(a)}`, with: "" };
          report("error", "too-many-positional", line, `@${spec.name} の名前なしのパラメータは ${spec.positional.length} 個までです`, {
            column: a.column,
            hint: `${extra} を外すか、名前を付けて書きます（${without}）`,
            hintEn: `Remove ${extra} or write it with a parameter name (${without})`,
            fix,
            fixes: [fix],
          });
          continue;
        }
        name = p;
      } else {
        name = a.key;
        if (spec.positional.includes(name)) {
          // 名前なしパラメータに `name=` を付けた記法の修正案（正しい位置にある場合は `name=` を除去し、順序が異なる場合は並べ替えた行全体を例示する）
          const value = printLiteral(a.value);
          const fix: DiagnosticFix = { kind: "replace", find: writtenArg(a), with: writtenValue(a) };
          const inOrder = spec.positional.indexOf(name) === position;
          report("error", "positional-by-name", line, `${name} は名前なしのパラメータとして書きます（${name}= は付けません）`, {
            column: a.column,
            ...(inOrder ? { hint: `${name}= を外して ${value} と書きます`, fix, fixes: [fix] } : { hint: `名前なしのパラメータを前に並べて書きます: ${fixedLine(asItems(args))}`, hintEn: `Put the unnamed parameters first: ${fixedLine(asItems(args))}` }),
          });
          // 位置順序が一致していれば該当パラメータとして後続の型チェックも継続する（二次エラーの連鎖を防ぎつつ値の誤りも検出するため）
          if (!inOrder) continue;
          position++;
        }
        if (!(name in spec.params) && name === "if") {
          // コマンド行の if=(式) はパーサが Statement.guard として分離済みのため、ここに到達するのはインラインコマンド {@…} または @with 行のみ
          report("error", "bad-guard", line, "if= はコマンドの行にだけ書けます（本文の中の {@…} と @with には書けません）", { column: a.column, hint: "@if 〜 @end で囲みます" });
          continue;
        }
        if (!(name in spec.params) && name === "after") {
          // インラインコマンドの after= は checkInline で分離済みのため、ここに到達するのはコマンド行または @with 行のみ
          report("error", "bad-inline-after", line, "after= は本文の中の命令（{@…}）にだけ書けます", { column: a.column, hint: "行の命令を時間で遅らせることはできません" });
          continue;
        }
        if (!(name in spec.params)) {
          report("error", "unknown-param", line, `@${spec.name} に ${name} というパラメータはありません`, {
            column: a.column,
            ...hintFrom(name, Object.keys(spec.params), (n) => `${n}=`),
          });
          continue;
        }
      }
      if (given.has(name)) {
        report("error", "duplicate-param", line, `${name} が二回指定されています`, { column: a.column });
        continue;
      }
      given.set(name, a);
      if (a.value.kind === "expr") {
        // 式の評価結果の型は実行時に検証されるため、ここでは式内の変数参照と関数呼び出しのみを検証する
        checkExpr(a.value.expr, line, locals);
        continue;
      }
      const type = spec.params[name]!.type;
      if (type.kind === "variable" && a.value.kind === "string" && a.value.value.split(".").some((p) => FORBIDDEN_PROPERTIES.has(p))) {
        report("error", "forbidden-property", line, `${name}: ${a.value.value} はシステムで予約されている名前のため、変数名やキーには使えません`, { column: a.column });
        continue;
      }
      // 終了系コマンドの ending=true は真偽値リテラルではなくエンディング種別名 "true" として扱う（種別名の検証は endings.ts の checkEndings が担当）
      const endingTrue = spec.ends === true && name === "ending" && a.value.kind === "bool" && a.value.value;
      const problem = endingTrue ? null : typeProblem(type, a.value, castNames);
      if (problem) {
        // 値のみを修正した置換案（例: fade=300 → fade=300ms、300 → 300ms）を生成する。キー表記は旧パラメータ名も含め元の記述を維持する
        const fixed = problem.value !== undefined ? { kind: "replace" as const, find: writtenArg(raw), with: `${raw.key === null ? "" : `${raw.key}=`}${problem.value}` } : problem.fix;
        report("error", "bad-value", line, `${raw.key ?? name}: ${problem.message}`, { column: a.column, ...(problem.hint ? { hint: problem.hint } : {}), ...(fixed ? { fix: fixed, fixes: [fixed] } : {}) });
      }
      else if (type.kind === "target" && a.value.kind === "string") checkTarget(parseTargetText(a.value.value)!, line, locals);
      if (!problem && !bare.has(a.column) && spec.params[name]!.projectDefault && sameLiteral(a.value, spec.params[name]!.default)) sameAsDefault.push({ a, name });
    }
    for (const { a, name } of sameAsDefault) {
      // 名前なしパラメータは、後続に別の名前なしパラメータがない場合のみ省略可能とする（削除すると後続の位置がずれるため）
      if (a.key === null && args.some((b) => b.key === null && b.column > a.column)) continue;
      // significantIf 対象のパラメータ（@layer-text の overwrite 有効時など）は既定値と同値の明示にも意味があるため警告しない
      const sig = spec.params[name]!.significantIf;
      if (sig !== undefined) {
        const value = given.get(sig)?.value;
        if (value ? value.kind !== "bool" || value.value : spec.params[sig]?.default === "true") continue;
      }
      const text = writtenArg(a);
      const fix: DiagnosticFix = { kind: "replace", find: ` ${text}`, with: "" };
      report("info", "same-as-default", line, `@${spec.name} の ${name} はプロジェクトの既定値（commandDefaults）と同じ ${spec.params[name]!.default} です`, {
        column: a.column,
        hint: `${text} を外します（既定値を替えたときに、この行も一緒に替わります）`,
        fix,
        fixes: [fix],
      });
    }
    if (spec.name === "chara" && given.has("replace")) {
      for (const key of ["at", "x", "y", "clear", "solo"]) {
        if (given.has(key)) report("error", "chara-replace-conflict", line, `replace と ${key} は同時に指定できません`, { column: given.get(key)!.column });
      }
      const target = given.get("replace")!;
      // 立ち位置名（left / center / right および各差分の frame.positions に定義された名前）はキャラクター ID ではなく位置指定として扱う
      const framed = Object.values(context.castEntries ?? {}).some((entry) =>
        Object.values(entry.appearances ?? {}).some((a) => Object.values(a.variants ?? {}).some((v) => Object.hasOwn(v.frame?.positions ?? {}, target.value.kind === "string" ? target.value.value : ""))));
      if (target.value.kind === "string" && !["left", "center", "right"].includes(target.value.value) && !framed && castNames && !castNames.has(target.value.value)) {
        report("error", "chara-replace-unknown", line, `入れ替え先 ${target.value.value} はキャラクターに登録されていません`, { column: target.column });
      }
    }
    if (context.castEntries) checkSprite(spec, given, line, context.castEntries);
    for (const [name, p] of constrainedParams(spec)) {
      if (p.required && !given.has(name)) {
        // 不足している必須パラメータを追加した行の記述例を生成する（値は spec.example から抽出し、無ければ "…"）
        const added = fixedLine([...asItems(args), { name, text: `${name}=${exampleValue(spec.example, spec, name)}` }]);
        const addedEn = fixedLine([...asItems(args), { name, text: `${name}=${exampleValue(spec.exampleEn ?? spec.example, spec, name)}` }]);
        report("error", "missing-param", line, `@${spec.name} には ${name} が必要です`, { hint: `${name} を追加します: ${added}`, hintEn: `Add ${name}: ${addedEn}` });
      }
      if (p.requiredUnless && !given.has(name) && !p.requiredUnless.some((other) => given.has(other))) {
        const added = fixedLine([...asItems(args), { name, text: `${name}=${exampleValue(spec.example, spec, name)}` }]);
        const addedEn = fixedLine([...asItems(args), { name, text: `${name}=${exampleValue(spec.exampleEn ?? spec.example, spec, name)}` }]);
        const others = p.requiredUnless.join("、");
        report("error", "missing-param", line, `@${spec.name} には ${name} か ${others} が必要です`, { hint: `${name} か ${others} を追加します: ${added}`, hintEn: `Add ${name} or ${p.requiredUnless.join(", ")}: ${addedEn}` });
      }
      if (p.redundantWith && given.has(name) && p.redundantWith.every((other) => given.has(other))) {
        report("error", "redundant-param", line, `${p.redundantWith.join(" と ")} を書いたときは ${name} は使われません`, {
          column: given.get(name)!.column,
          hint: `${name}= を削除します`,
        });
      }
    }
  };

  /**
   * 立ち絵関連パラメータ（`appearance` / `variant` / `position` 型）を、同一コマンドで指定されたキャラクターの `cast.json` 定義と照合する。
   * 値が式で指定されている項目や、対象キャラクターが特定できない場合はスキップする。
   */
  const checkSprite = (spec: CommandSpec, given: ReadonlyMap<string, Argument>, line: number, entries: Readonly<Record<string, CastEntry>>) => {
    const byKind = (kind: ParamType["kind"]) => {
      const name = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === kind);
      const arg = name === undefined ? undefined : given.get(name);
      if (arg) return arg.value.kind === "string" ? { value: arg.value.value, column: arg.column as number | undefined } : null;
      // 省略されたパラメータはプロジェクトの既定値（liminalia.json の commandDefaults 適用後の default）で検証する（列番号はなし）
      const def = name === undefined ? undefined : spec.params[name]!.default;
      return def !== undefined ? { value: def, column: undefined } : null;
    };
    const who = byKind("cast");
    const entry = who ? entries[who.value] : undefined;
    if (!entry || !entry.appearances) return;
    const keys = Object.keys(entry.appearances);
    if (keys.length === 0) {
      report("error", "unknown-appearance", line, `キャラクター ${who!.value} に立ち絵セットがありません`);
      return;
    }
    const appearance = byKind("appearance");
    if (appearance && !entry.appearances[appearance.value]) {
      report("error", "unknown-appearance", line, `${who!.value} に立ち絵セット ${appearance.value} はありません`, {
        column: appearance.column,
        ...hintFrom(appearance.value, keys, (n) => n),
      });
      return;
    }
    const variant = byKind("variant");
    if (!variant) return;
    const key = appearanceKey(entry, appearance?.value);
    const resolved = resolveVariant(entry, key, variant.value).variant;
    if (!resolved) {
      // 別の立ち絵セットに同名の差分が存在する場合は、その立ち絵セット指定をヒントとして案内する
      const elsewhere = keys.filter((k) => entry.appearances[k]?.variants?.[variant.value]);
      report("error", "unknown-variant", line, `${who!.value} の ${key} に差分 ${variant.value} はありません`, {
        column: variant.column,
        ...(elsewhere.length > 0
          ? { hint: elsewhere.map((k) => `appearance=${k}`).join(" / ") + " を書きます" }
          : hintFrom(variant.value, Object.keys(entry.appearances[key]?.variants ?? {}), (n) => n)),
      });
      return;
    }
    const at = byKind("position");
    if (at && at.value !== AUTO_POSITION && !positionNames(resolved).includes(at.value)) {
      const names = positionNames(resolved);
      report("error", "unknown-position", line, `${who!.value} の ${key} / ${variant.value} に立ち位置 ${at.value} はありません（${[...names, AUTO_POSITION].join(" / ")}）`, {
        column: at.column,
        ...hintFrom(at.value, [...names, AUTO_POSITION], (n) => n),
      });
    }
  };

  checkBlock(script.body, new Set());
  // 未初期化のローカル変数に対する複合代入（@let x += 1 など）や自己参照を検出する（実行時に未定義値の演算エラーになるため）。
  // 記述順に走査し、先行する行（@if の分岐内を含む）で @let された変数、マクロのパラメータ、@for のループ変数を初期化済みとみなす。
  const known = (body: readonly Statement[], has: Set<string>) => {
    for (const s of body) {
      if (s.kind === "let") {
        const v = s.value;
        if (!has.has(s.name) && v.kind === "binary" && ["+", "-", "*", "/"].includes(v.op) && v.left.kind === "name" && v.left.name === s.name) {
          report("warning", "uninitialized-variable", s.line, `ローカル変数 ${s.name} に値を入れる前に、前の値から計算しています（実行すると、値の無いまま計算するエラーになります）`, { hint: `前の行に @let ${s.name} = 0 を書きます` });
        }
        has.add(s.name);
      } else if (s.kind === "if") {
        if (s.each && s.each.name !== "") has.add(s.each.name);
        for (const b of s.branches) known(b.body, has);
      } else if (s.kind === "define") known(s.body, new Set(s.params.map((p) => paramLocalName(p.name))));
    }
  };
  known(script.body, new Set());
  out.push(...checkPunctuation(script, context.punctuation, context.sourceLanguage));
  // 立ち絵のちらつきパターン（消去直後の再表示や台詞ごとの全消去）を検出
  out.push(...checkSpriteFlicker(script, registry));
  // @mask 〜 @mask-off の一連のコマンドのうち、単一の @scene-change に簡略化できる箇所を検出
  out.push(...sceneChangeCandidates(script, registry));
  return out;
}

function walk(body: Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) walk(b.body, fn);
    if (s.kind === "define") walk(s.body, fn);
  }
}

/** `@define` 本体内に `@content` が含まれるか判定する（ネストした `@with` ブロック内のものは除外）。 */
function usesContent(body: readonly Statement[]): boolean {
  return body.some((s) => s.kind === "content" || (s.kind === "if" && !s.with && s.branches.some((b) => usesContent(b.body))));
}

function visitCalls(e: Expr, fn: (callee: string, count: number) => void): void {
  switch (e.kind) {
    case "call":
      fn(e.callee, e.args.length);
      for (const a of e.args) visitCalls(a, fn);
      break;
    case "member":
      visitCalls(e.object, fn);
      break;
    case "index":
      visitCalls(e.object, fn);
      visitCalls(e.index, fn);
      break;
    case "array":
      for (const a of e.items) visitCalls(a, fn);
      break;
    case "object":
      for (const x of e.entries) visitCalls(x.value, fn);
      break;
    case "unary":
      visitCalls(e.operand, fn);
      break;
    case "binary":
      visitCalls(e.left, fn);
      visitCalls(e.right, fn);
      break;
    case "conditional":
      visitCalls(e.test, fn);
      visitCalls(e.then, fn);
      visitCalls(e.otherwise, fn);
      break;
    case "literal":
    case "name":
      break;
  }
}

export function defineSpec(d: Extract<Statement, { kind: "define" }> | undefined): CommandSpec | undefined {
  if (!d) return undefined;
  const params: Record<string, CommandSpec["params"][string]> = {};
  for (const p of d.params) {
    const spec: CommandSpec["params"][string] = { type: paramTypeFromName(p.type) ?? { kind: "string" }, doc: "" };
    if (p.defaultValue === null) spec.required = true;
    else spec.default = printLiteral(p.defaultValue);
    params[p.name] = spec;
  }
  const block = usesContent(d.body);
  return { name: d.name, summary: d.doc ?? "", macro: true, ...(block ? { block: true } : {}), positional: [], params, example: `${block ? "@with " : "@"}${d.name} ${d.params.map((p) => `${p.name}=…`).join(" ")}` };
}

/**
 * パラメータ値の型エラーを判定する。`value` は値全体の修正文字列（特定できる場合のみ。呼び出し側で `名前=値` の置換案に変換）、
 * `fix` は部分置換の自動修正案（タイポの近いキャラクター ID など）。型に適合していれば `null` を返す。
 */
export function typeProblem(type: ParamType, v: Exclude<Literal, { kind: "expr" }>, cast: ReadonlySet<string> | undefined): { message: string; hint?: string; fix?: DiagnosticFix; value?: string } | null {
  switch (type.kind) {
    case "string":
    case "asset":
    case "appearance":
    case "variant":
    case "position":
      return v.kind === "string" ? null : { message: "文字列が必要です", hint: `"${literalSource(v)}"`, value: `"${literalSource(v)}"` };
    case "cast":
      if (v.kind !== "string") return { message: "キャラクター ID が必要です" };
      if (cast && !cast.has(v.value)) return { message: `キャラクター ${v.value} は登録されていません`, ...hintFrom(v.value, cast, (n) => n) };
      return null;
    case "enum": {
      if (v.kind === "string" && type.values.includes(v.value)) return null;
      const near = hintFrom(literalSource(v), type.values, (n) => n);
      return { message: `${type.values.join(" / ")} のどれかを指定します`, ...(near.hint && near.fix?.kind === "replace" ? { hint: near.hint, value: near.fix.with } : {}) };
    }
    case "target":
      if (v.kind === "string" && parseTargetText(v.value)) return null;
      {
        // "#" を付け忘れたラベル名であれば "#ラベル" への修正案を返す
        const label = literalSource(v).replace(/^#+/, "").trim();
        return /^[\p{L}\p{N}_-]+$/u.test(label) ? { message: "ジャンプ先（#ラベル / ファイル / ファイル#ラベル）が必要です", hint: `#${label} と書きます`, value: `#${label}` } : { message: "ジャンプ先（#ラベル / ファイル / ファイル#ラベル）が必要です", hint: "#ラベル、ファイル、ファイル#ラベル のどれかで書きます" };
      }
    case "variable":
      if (v.kind === "string" && VARIABLE_PATH.test(v.value)) return null;
      {
        // 名前空間（game. など）が欠落した識別子であれば game. を補った修正案を返す
        const bare = literalSource(v).trim();
        return VARIABLE_PATH.test(`game.${bare}`) ? { message: "変数（game.x / system.x / temp.x）が必要です", hint: `game.${bare} と書きます（周回をまたぐなら system.${bare}）`, value: `game.${bare}` } : { message: "変数（game.x / system.x / temp.x）が必要です", hint: "game.名前、system.名前、temp.名前 のどれかで書きます" };
      }
    case "condition":
      return { message: "条件は ( ) で囲んだ式で書きます", hint: `(${literalSource(v)})`, value: `(${literalSource(v)})` };
    case "bool": {
      if (v.kind === "bool") return null;
      // yes / no、on / off、1 / 0、はい / いいえ などは true / false への修正案を返す
      const word = literalSource(v).toLowerCase();
      const value = TRUE_WORDS.has(word) ? "true" : FALSE_WORDS.has(word) ? "false" : undefined;
      return { message: "true か false を指定します", ...(value ? { hint: `${value} と書きます`, value } : {}) };
    }
    case "color": {
      if (v.kind === "color") return null;
      // 先頭の "#" が欠落した 16 進カラーコード（例: ff0000）であれば "#" を補う
      const text = literalSource(v);
      const value = /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(text) ? `#${text.toLowerCase()}` : undefined;
      return { message: "色を #rgb / #rrggbb / #rrggbbaa で指定します", ...(value ? { hint: `${value} と書きます`, value } : {}) };
    }
    case "duration": {
      if (v.kind === "duration") return v.ms < 0 ? { message: "負の時間は指定できません" } : null;
      // 単位なしの数値は、10 未満なら秒（s）、10 以上ならミリ秒（ms）を意図したものとして単位を補う
      if (v.kind === "number") {
        const value = v.value < 10 ? `${v.value}s` : `${v.value}ms`;
        return { message: "時間には単位が必要です", hint: `${value} と書きます`, value };
      }
      return { message: "時間（例: 300ms、1.5s）が必要です" };
    }
    case "number":
    case "int": {
      if (v.kind !== "number") return { message: "数値が必要です" };
      if (type.kind === "int" && !Number.isInteger(v.value)) return { message: "整数が必要です" };
      if (type.min !== undefined && v.value < type.min) return { message: `${type.min} 以上を指定します` };
      if (type.max !== undefined && v.value > type.max) return { message: `${type.max} 以下を指定します` };
      return null;
    }
  }
}

const TRUE_WORDS: ReadonlySet<string> = new Set(["yes", "on", "1", "はい", "オン"]);
const FALSE_WORDS: ReadonlySet<string> = new Set(["no", "off", "0", "いいえ", "オフ"]);

/** 本文中に残った TyranoScript のインラインタグと、対応する Liminalia 記法への置換マップ。 */
const TYRANO_TAG = /\[(p|l|r|cm|er)\]/g;
const TYRANO_REPLACE: Readonly<Record<string, string>> = { p: "", l: "{click}", r: "{br}", cm: "", er: "" };

/**
 * 脚本風の記法（`アカリ：「…」`、`【アカリ】「…」`、`アカリ：…` など）により台詞として認識されない行を検出し、
 * 正しい台詞記法への置換対象（`find`）と置換後文字列（`with`）を返す。
 * コロン後に括弧がない形式は、「注意：…」のような地の文を誤検知しないよう登録済み話者のみを対象とする。
 * 半角 `:` は登録済み話者、直後に和文括弧が続くケース、または `scriptNames`（同一ファイル内で複数回出現する英語脚本風話者名）のみを対象とする。
 */
export function markedSpeech(
  text: string,
  speakers: readonly string[],
  japanese = true,
  scriptNames: ReadonlySet<string> = new Set(),
): { kind: "bracket" | "colon"; name: string; mark: string; find: string; with: string } | null {
  const bracket = /^【([^【】\s]{1,20})】[ 　]*/.exec(text);
  if (bracket && speechShape(`${bracket[1]}${text.slice(bracket[0].length)}`)) {
    const rest = text.slice(bracket[0].length);
    const join = isSpeechQuote(rest[0] ?? "") ? " " : "";
    return { kind: "bracket", name: bracket[1]!, mark: "【】", find: bracket[0], with: `${bracket[1]}${join}` };
  }
  const colon = /^([^\s【】「」『』（）()：:]{1,20})([：:])[ 　]*/.exec(text);
  if (!colon || !/[\p{L}\p{N}]/u.test(colon[1]!)) return null;
  const rest = text.slice(colon[0].length);
  // 英文の地の文（Note: "x" など）を除外するため、半角 ":" は登録済み話者・和文括弧続き・複数回出現する脚本風話者名に限定する
  if (colon[2] === ":" && !speakers.includes(colon[1]!) && !/^[「『（]/.test(rest) && !scriptNames.has(colon[1]!)) return null;
  if (speechShape(`${colon[1]}${rest}`)) {
    const join = isSpeechQuote(rest[0] ?? "") ? " " : "";
    return { kind: "colon", name: colon[1]!, mark: colon[2]!, find: colon[0], with: `${colon[1]}${join}` };
  }
  if (speakers.includes(colon[1]!) && rest.trim() !== "") {
    const quoted = japanese ? `「${rest.trim()}」` : ` "${rest.trim()}"`;
    return { kind: "colon", name: colon[1]!, mark: colon[2]!, find: text, with: `${colon[1]}${quoted}` };
  }
  return null;
}

/** 英大文字始まりの名前 + 半角 `:` + 引用符または `(` で始まる英文脚本風の台詞パターン（例: `Nora: "Hello."`）。 */
const COLON_SPEECH = /^([A-Z][\p{L}\p{N}_'-]{0,19}):[ 　]*(?=["“(])/u;

/**
 * 地の文のうち、英大文字始まりの名前 + 半角 `:` + 引用符の形式（例: `Nora: "Hello."`）が同一名で 2 行以上出現する名前を抽出する。
 * `speakers` 未登録のまま脚本形式で書かれた話者名とみなす（1 行のみの場合は `Note: "x"` などの地の文の可能性があるため除外）。
 */
export function colonSpeechNames(body: readonly Statement[]): Set<string> {
  const counts = new Map<string, number>();
  const visit = (list: readonly Statement[]) => {
    for (const s of list) {
      if (s.kind === "prose") {
        const text = printInline(s.content);
        const m = COLON_SPEECH.exec(text);
        if (m && speechShape(`${m[1]}${text.slice(m[0].length)}`)) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
      } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(body);
  return new Set([...counts].filter(([, n]) => n >= 2).map(([name]) => name));
}

function literalSource(v: Literal): string {
  switch (v.kind) {
    case "string":
      return v.value;
    case "expr":
      return `(${v.source})`;
    case "duration":
      return v.source;
    case "number":
    case "bool":
    case "color":
      return String(v.value);
  }
}

/** 行頭の話者名候補（記号・空白を含まない 20 文字以内）、後続の空白、および開き括弧または引用符に一致する正規表現。 */
const SPEECH_HEAD = /^([^\s「」『』（）()【】[\]：:、。，．,.!?！？…・"“”]{1,20})([ 　]*)([「『（("“])/u;

/**
 * 行テキストが台詞形式（名前の直後に括弧または引用符が開き、対応する閉じ記号で行末が終わる形）か判定する。
 * `それは「愛」だった。` のように行末で閉じない文や、全角空白で字下げされた地の文には一致しない。
 * `spaced` は台詞として認識されない不正な空白（和文括弧前の空白、または引用符前の半角スペース 1 つ以外の空白）がある場合に `true` となる。
 */
export function speechShape(text: string): { name: string; spaced: boolean; open: string } | null {
  const m = SPEECH_HEAD.exec(text);
  // 名前部分は文字または数字を少なくとも 1 文字含む必要がある（`――『…』` のような地の文を除外）
  if (!m || !/[\p{L}\p{N}]/u.test(m[1]!)) return null;
  const open = m[3]!;
  const close = SPEECH_CLOSE[open]!;
  const body = text.slice(m[0].length - open.length).trimEnd();
  if (body.length < 2 || !body.endsWith(close)) return null;
  const spaced = isSpeechQuote(open) ? m[2] !== "" && m[2] !== " " : m[2] !== "";
  // `"` は開始と終了が同一文字で入れ子にならないため、次の `"` が行末にあるかを確認する
  if (open === close) return body.indexOf(close, 1) === body.length - 1 ? { name: m[1]!, spaced, open } : null;
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === open) depth++;
    else if (body[i] === close && --depth === 0 && i !== body.length - 1) return null;
  }
  return depth === 0 ? { name: m[1]!, spaced, open } : null;
}

/**
 * 編集距離の近い候補から修正ヒント（`hint`）と行内置換用の自動修正案（`fix`）を生成する（候補がないか距離が閾値を超える場合は空オブジェクト）。
 * `fixFormat` はソース行上の置換文字列の整形関数（省略時は `format` と同じ。関数呼び出しの `"名前("` のように表示用と置換対象が異なる場合に指定）。
 */
export function hintFrom(word: string, candidates: Iterable<string>, format: (s: string) => string, fixFormat: (s: string) => string = format): { hint?: string; fix?: DiagnosticFix } {
  const best = nearestName(word, candidates, Math.max(2, Math.floor(word.length / 3)));
  if (best === null) return {};
  return { hint: `${format(best)} のことですか？`, fix: { kind: "replace", find: fixFormat(word), with: fixFormat(best) } };
}

/**
 * ラベル名やファイル名に対する厳しめの類似候補検索。`hintFrom` より閾値を狭め、編集距離が文字数の 1/4（短い名前は 1 文字）以内の候補のみを返す
 * （`#stay` に対して `#start` を誤提案しないようにするため）。
 */
export function nearName(word: string, candidates: Iterable<string>, format: (s: string) => string): { hint?: string; fix?: DiagnosticFix } {
  const best = nearestName(word, candidates, Math.max(1, Math.floor(word.length / 4)), true);
  if (best === null) return {};
  return { hint: `${format(best)} のことですか？`, fix: { kind: "replace", find: format(word), with: format(best) } };
}

/** タイポ判定用の編集距離（Damerau-Levenshtein 距離。隣接 2 文字の入れ替え `strat` → `start` も距離 1 として数える）。 */
export function typoDistance(a: string, b: string): number {
  return editDistance(a, b, Infinity, true);
}

/** 修正例のコマンド行を再構成するためのパラメータ要素（`name` はパラメータ名、`text` は `name=値` または値の表記）。 */
interface FixedArg {
  name: string;
  text: string;
}

/**
 * ヒント表示用に整形されたコマンド行文字列を生成する。名前なしパラメータは先頭から連続して指定されている範囲のみキーなしで前に並べ、
 * 途中に未指定の位置がある場合は位置ずれを防ぐため以降を名前付き（`key=value`）のまま後ろに並べる。
 */
function fixedCommandLine(spec: CommandSpec, items: readonly FixedArg[]): string {
  const used = new Set<FixedArg>();
  const front: string[] = [];
  for (const p of spec.positional) {
    const item = items.find((i) => i.name === p);
    if (!item) break;
    used.add(item);
    front.push(item.text.startsWith(`${p}=`) ? item.text.slice(p.length + 1) : item.text);
  }
  const rest = items.filter((i) => !used.has(i)).map((i) => (i.text.includes("=") || !i.name ? i.text : `${i.name}=${i.text}`));
  return [`@${spec.name}`, ...front, ...rest].join(" ");
}

/** コマンド仕様の使用例（`spec.example`）から指定パラメータのサンプル値を抽出する（見つからなければ `"…"`）。必須パラメータ追加ヒントの例示に使用する。 */
function exampleValue(example: string | undefined, spec: CommandSpec, name: string): string {
  const m = /^@[a-z0-9-]+\s+(.*)$/.exec(example ?? "");
  if (!m) return "…";
  let at = 0;
  for (const a of parseArgs(m[1]!, 1).args) {
    const key = a.key ?? spec.positional[at++];
    if (key === name) return printLiteral(a.value);
  }
  return "…";
}
