// .lim シナリオの抽象構文木（AST）と診断型。ランタイム、構文チェック、フォーマッタ、インポータで共通利用する。

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  /** 機械可読な識別子（例: "unknown-command"）。 */
  code: string;
  message: string;
  /** 英語の診断メッセージ（プラグインが独自の英語文言を提供する場合に使用。エンジン組み込みの診断は `diagnostics-en.ts` で翻訳する）。 */
  messageEn?: string;
  file: string;
  /** 行番号（1 始まり）。 */
  line: number;
  /** 列番号（1 始まり）。行全体に対する指摘では省略。 */
  column?: number;
  /** 修正方法の案内文。AI や開発者がそのまま適用できる具体的な記述にする。 */
  hint?: string;
  /** `hint` の英語文言（用途は `messageEn` と同様）。 */
  hintEn?: string;
  /** プラグインの `check` フックが返した診断の場合、そのプラグイン名（チェック画面の「プラグイン」カテゴリに分類される）。 */
  plugin?: string;
  /** `cast.json` のキャラクター定義に対する指摘対象（Studio で該当キャラクターの設定画面を開くために使用）。 */
  cast?: CastSubject;
  /** 自動適用可能な単一の修正案（Studio の一括修正などで使用）。 */
  fix?: DiagnosticFix;
  /**
   * 推奨順に並んだ修正案の配列（先頭が第一候補）。別ファイルを編集する `ProjectFix`（話者の追加、ラベルの作成など）も含む。
   * `fix` が設定されている場合はこの配列にも含まれるため、`fix` のみを参照する処理とも互換性を保つ。
   */
  fixes?: (DiagnosticFix | ProjectFix)[];
}

/**
 * 行単位で自動適用できる修正案（Studio のエディタやチェック画面の「修正」操作、および `./fix.ts` の `applyFix` で適用）。
 * - `delete-line`: 対象行を削除する（`text` は連続空白を 1 つに正規化した行テキスト。診断時点から行内容が変化していれば適用しない）。
 * - `replace`: 対象行内の `find` を `with` に置換する。診断に `column` がある場合はその列を含むかその列から始まるトークン内の出現箇所のみを対象とし、
 *   `column` がない場合は行内の最初の出現箇所を対象とする（`./fix.ts` の `findAt`）。`column` を持たない修正案は、同一行内のどの同一文字列に当たっても結果が変わらないものに限定する（`test/fix-targets.test.ts`）。
 * - `replace-lines`: 連続する複数行を 1 行に置換する（`ReplaceLinesFix`）。
 */
export type DiagnosticFix = { kind: "delete-line"; text: string } | { kind: "replace"; find: string; with: string } | ReplaceLinesFix;

/**
 * 対象行から連続する `lines.length` 行を `with` の 1 行（インデントは先頭行を維持）に置換する（連続する `@mask` 系コマンドを `@scene-change` にまとめる場合など）。
 * `lines` は各行のコマンド正規化文字列（`./fix.ts` の `commandShape` で空白やクォート差を吸収した形式）で、診断時点から行が変わっていれば適用しない。
 */
export interface ReplaceLinesFix {
  kind: "replace-lines";
  lines: string[];
  with: string;
}

/**
 * 対象行以外のプロジェクトファイルを変更する修正案（`Diagnostic.fixes` に格納され、Studio が適用する）。
 * - `add-speaker`: `cast.json` の `speakers` に `name` を追加する（該当行が台詞として認識されるようになる）
 * - `add-label`: シナリオ `file`（拡張子なしの名前）の末尾に `# label` 行を追加してシーンを作成する
 */
export type ProjectFix = { kind: "add-speaker"; name: string } | { kind: "add-label"; file: string; label: string };

/** キャラクター定義（`cast.json`）に対する指摘箇所。`kind` は設定すべき項目種別（`default-appearance`: 既定の立ち絵セット、`default-variant`: 標準の差分）。 */
export interface CastSubject {
  who: string;
  appearance?: string;
  kind?: "default-appearance" | "default-variant";
}

// ---- 式 ----

export type Expr =
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "array"; items: Expr[] }
  /** オブジェクトリテラル（`{"a": 1, b: 2}`）。キーは記述順を保持する。 */
  | { kind: "object"; entries: { key: string; value: Expr }[] }
  | { kind: "name"; name: string }
  | { kind: "member"; object: Expr; property: string }
  | { kind: "index"; object: Expr; index: Expr }
  | { kind: "call"; callee: string; args: Expr[] }
  | { kind: "unary"; op: "!" | "-"; operand: Expr }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr }
  | { kind: "conditional"; test: Expr; then: Expr; otherwise: Expr };

export type BinaryOp = "*" | "/" | "%" | "+" | "-" | "<" | "<=" | ">" | ">=" | "==" | "!=" | "&&" | "||";

// ---- インライン要素（本文） ----

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "ruby"; base: string; reading: string }
  | { kind: "value"; expr: Expr; source: string }
  | { kind: "click" }
  /** 行末でクリック待ちをせず次の行へ進む（行末にのみ記述可能。Ren'Py の `{nw}` に相当）。 */
  | { kind: "noclick" }
  | { kind: "br" }
  /** 囲んだ範囲のテキスト速度を変更する（1 文字あたり `perChar` ミリ秒）。 */
  | { kind: "speed"; perChar: number; source: string; children: Inline[] }
  /** 本文がこの位置まで表示された時点でコマンドを実行する。`column` は `@` の行頭からの列番号（1 始まり、診断の位置表示に使用）。 */
  | { kind: "command"; name: string; args: Argument[]; column?: number }
  | { kind: "style"; style: "bold" | "italic"; children: Inline[] }
  | { kind: "color"; color: string; children: Inline[] }
  /** 囲んだ範囲の文字サイズ（px）。 */
  | { kind: "size"; size: number; children: Inline[] }
  /** 囲んだ範囲にマーカー風のハイライト背景色を付ける。 */
  | { kind: "mark"; color: string; children: Inline[] }
  /** テキストエフェクト。`strength` は振れ幅などの強さ、`speed` は速度倍率（1 が標準、省略時は未指定）。 */
  | { kind: "fx"; effect: TextEffect; strength?: number; speed?: number; children: Inline[] }
  /** 囲んだ部分に傍点（圏点）を打つ。 */
  | { kind: "emphasis"; children: Inline[] }
  /** 本文内のインライン画像（`images` フォルダのアイコンや外字など）。`height` は高さ（px、省略時は文字サイズに合わせる）。`column` はパス先頭の列番号（1 始まり）。 */
  | { kind: "image"; path: string; height?: number; column?: number }
  /**
   * 通過回数に応じたテキストの出し分け（`{seq a|b|c}`）。同じ箇所を通るたびに `mode`（`TEXT_VARIANTS`）に従って `items` のいずれかを表示する。
   * 通過回数はランタイムのセーブデータ（`state.variants`）に「ファイル・行番号・行内の出現順」をキーとして記録される。
   */
  | { kind: "variants"; mode: TextVariantMode; items: Inline[][]; /** `items` を先頭から平坦に連結した配列（AST 走査処理が内部のコマンド・式・画像を漏れなく検査できるようにするため）。 */ children: Inline[] };

/**
 * テキスト出し分けのモード（Ink と同じ並び）。
 * - `seq`: 順番に表示し、到達後は最後の要素を表示し続ける
 * - `cycle`: 順番に表示し、末尾の次は先頭に戻る
 * - `once`: 順番に 1 度ずつ表示し、すべて表示し終えたら空にする
 * - `shuffle`: ランダムに表示する（直前と同じ要素は連続させない）
 */
export const TEXT_VARIANTS = ["seq", "cycle", "once", "shuffle"] as const;
export type TextVariantMode = (typeof TEXT_VARIANTS)[number];

/** インラインテキストエフェクト（`{fx …}`）の種類（`shake`: 振動、`wave`: 波打ち、`pop`: ポップ表示、`fade`: フェード表示、`glow`: 発光）。 */
export const TEXT_EFFECTS = ["shake", "wave", "pop", "fade", "glow"] as const;
export type TextEffect = (typeof TEXT_EFFECTS)[number];

// ---- コマンドのパラメータ ----

export type Literal =
  | { kind: "string"; value: string; quoted: boolean }
  | { kind: "number"; value: number }
  | { kind: "duration"; ms: number; source: string }
  | { kind: "bool"; value: boolean }
  | { kind: "color"; value: string }
  /** `(式)` と書いた値。実行時に評価する。 */
  | { kind: "expr"; expr: Expr; source: string };

export interface Argument {
  /** 名前なしのパラメータ（位置指定）の場合は null。 */
  key: string | null;
  value: Literal;
  column: number;
  /** ソース上の元の表記（`fade=300`、`"a b"`、`( temp.t )` など）。正規化後の文字列と元表記が異なる場合があるため、自動修正案の `find` に使用する。 */
  text?: string;
}

/** ジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）。 */
export interface Target {
  file: string | null;
  label: string | null;
  /**
   * ジャンプ先を実行時に決定する式（例: `@jump (game.next)`。評価結果は `#ラベル`、`ファイル`、`ファイル#ラベル` 形式の文字列）。
   * 指定時は `file` と `label` はともに `null`。構文チェックとフローチャート生成では、式内の文字列リテラルや変数への代入値から遷移先候補を推論する
   * （推論できない場合は `to=` による候補指定が必要）。
   */
  expr?: Expr;
  /** 動的ジャンプ先の許容候補リスト（例: `to=#a,#b,ch2#start`）。指定時は、実行時の評価結果がこの候補のいずれかに一致しなければならない。 */
  candidates?: string[];
}

export interface Param {
  name: string;
  type: string;
  defaultValue: Literal | null;
}

// ---- 文 ----

interface At {
  line: number;
}

export type Statement =
  /** 地の文。`id` は行末の `#line:ID` で付与される固定行 ID（翻訳キーやボイス紐付けの固定キーとして使用。`line-ids.ts` 参照）。 */
  | ({ kind: "prose"; content: Inline[]; id?: string } & At)
  /**
   * 台詞行。`name` はこの行に限り名前欄へ表示する一時的な表示名（`話者{name 表示名}「…」` 記法。テキストと `{= 式}` のみ使用可）。
   * 口パク、ボイス、名前色などのキャラクター判定は `speaker` を基準に行う。`id` は行末の `#line:ID`（固定行 ID）。
   */
  | ({ kind: "say"; speaker: string; name?: Inline[]; content: Inline[]; id?: string } & At)
  | ({ kind: "label"; name: string } & At)
  /** `body` は `@end` までの生テキストブロックを持つコマンド（`@html`、`@staff-roll` など）の本体。 */
  | ({ kind: "command"; name: string; args: Argument[]; body?: CommandBody } & At)
  /**
   * 条件分岐（`@if`）およびブロック構造を持つ制御構文。AST 走査処理が `@if` の分岐と同じ手順で内部の文を辿れるよう、以下の構文も同一ノード型で表現する。
   * - `loop`: `@while 条件` 〜 `@end`。分岐は 1 つで、条件が真の間ブロック内を繰り返す。
   * - `with`: `@with マクロ パラメータ…` 〜 `@end`。条件なしの単一分岐で、ブロック本体をマクロへ渡す（マクロ内の `@content` で展開実行される）。
   * - `each`: `@for 名前 in 式` 〜 `@end`。`loop: true` を伴う条件なしの単一分岐で、配列要素を順にローカル変数 `name` に束縛して繰り返す。
   * - `guard`: コマンド行の条件修飾 `if=(式)`（例: `@bg x if=(game.night)`）。単一分岐で本体はそのコマンド 1 文のみとなり、`guard` には式のソース文字列が入る。
   */
  | ({ kind: "if"; branches: IfBranch[]; loop?: true; with?: { name: string; args: Argument[] }; each?: { name: string; list: Expr }; guard?: string } & At)
  /** `args` は `@choice` 行自体のパラメータ（`timeout`、`default` など。`CHOICE_BLOCK` 参照）。 */
  | ({ kind: "choice"; options: ChoiceOption[]; args?: Argument[] } & At)
  /** `doc` は `@define` 直前に連続する `//` コメント行から抽出したマクロの説明文（入力補完やホバー説明に表示）。 */
  | ({ kind: "define"; name: string; params: Param[]; body: Statement[]; doc?: string } & At)
  | ({ kind: "script"; code: string } & At)
  | ({ kind: "set"; target: Expr; op: "=" | "+=" | "-=" | "*=" | "/="; value: Expr } & At)
  | ({ kind: "let"; name: string; value: Expr } & At)
  | ({ kind: "jump" | "call"; target: Target } & At)
  /** `value` は `@define` 内の `@return (式)` で返すマクロの戻り値（呼び出し側の `variable` 型パラメータへ代入される）。 */
  | ({ kind: "return"; value?: Expr } & At)
  /** `@define` 内で、`@with` 呼び出し側から渡されたブロック本体を展開実行する。 */
  | ({ kind: "content" } & At)
  /** 別ファイルの `@define` / `@function` をこのファイルから利用可能にする宣言。ファイルのトップレベルにのみ記述できる。 */
  | ({ kind: "use"; file: string } & At)
  /**
   * 式内から呼び出せるユーザー定義の純粋関数（例: `@function rank(score) = score >= 80 ? "A" : "B"`）。本体は単一の式で副作用を持たない。
   * ファイルのトップレベルにのみ記述でき、定義ファイル自身とそれを `@use` したファイルから呼び出せる。
   */
  | ({ kind: "function"; name: string; params: string[]; body: Expr } & At);

/** `@end` までの生テキストブロックを持つコマンド（`@html`、`@staff-roll` など）の本体データ。 */
export interface CommandBody {
  /** 共通インデントを除去したブロック本文（改行は `\n`）。 */
  text: string;
  /** ブロック本文の開始行番号（1 始まり）。 */
  line: number;
  /** 除去された共通インデントの文字数（ブロック内の列位置から元ファイルの列番号を算出するために使用）。 */
  indent: number;
}

export interface IfBranch {
  /** `@else` 分岐の場合は null。 */
  condition: Expr | null;
  body: Statement[];
  line: number;
}

export interface ChoiceOption {
  content: Inline[];
  target: Target;
  /** 表示条件（`if=`）および画像選択肢の配置・見た目パラメータ（`image=`、`hover=`、`x=`、`y=`、`width=`、`height=`）。通常のテキスト選択肢で条件もない場合は空配列。 */
  args: Argument[];
  line: number;
  /** 行末の `#line:ID` で付与される固定行 ID（翻訳キーとして使用）。 */
  id?: string;
}

export interface Script {
  file: string;
  body: Statement[];
  diagnostics: Diagnostic[];
  /**
   * 診断を抑制するディレクティブコメント（`// lim-ignore コード…` は次行、`// lim-ignore-file コード…` はファイル全体に適用）。
   * 記述がある場合のみ保持する。抑制対象は警告と情報のみで、エラーは抑制されない（`./suppress.ts` 参照）。
   */
  ignores?: IgnoreDirective[];
  /** ファイル先頭コメントの `// lim: draft` 指定（下書き扱いとし、書き出し、全ルートテスト、網羅率集計、未到達行チェックの対象から除外する）。 */
  draft?: true;
}

/** 診断抑制ディレクティブ。`line` はコメント自体の行番号、`target` は適用対象行（ファイル全体なら `"file"`）。`codes` が空の場合はエラー以外の全診断を抑制する。`text` は連続空白を 1 つに正規化したコメント行テキスト。 */
export interface IgnoreDirective {
  line: number;
  target: number | "file";
  codes: string[];
  text: string;
}
