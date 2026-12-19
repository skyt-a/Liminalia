import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Expr, Inline, Script, Statement, Target } from "./ast.ts";
import { paramLocalName, parseTargetText } from "./args.ts";
import { check, defineSpec, nearName, type CheckContext } from "./check.ts";
import { htmlPosition, scanHtml } from "./html.ts";
import { checkStoryCalls } from "./story.ts";
import { checkVariableNames } from "./variables.ts";
import { checkFlow, checkSceneStarts } from "./flow-check.ts";
import { checkCommandLints } from "./command-lint.ts";
import { checkChapterUse } from "./chapters.ts";
import { CORE_COMMANDS, createRegistry, type CommandSpec, type Registry } from "./registry.ts";

/** 同一の AST（Script）と検証条件に対するファイル単位の診断キャッシュ。不要になった Script エントリは GC で自動解放される。 */
export type ProjectFileCheckCache = WeakMap<Script, { registry: Registry; project: string; imports: string; diagnostics: Diagnostic[] }>;

/**
 * プロジェクト全体のシナリオ群を一括で静的チェックする。
 * 単一ファイル単位のチェックに加え、ファイル間のジャンプ先（ファイルおよびラベルの実在）や `@use` で読み込んだ別ファイルの `@define` / `@function` 呼び出しを検証する
 * （別ファイルの `@define` や `@function` は、呼び出し側ファイルで `@use <ファイル名>` を宣言している場合のみ参照可能）。
 */
export function checkProject(
  scripts: ReadonlyMap<string, Script>,
  context: Omit<CheckContext, "defines" | "defineFiles" | "userFunctions" | "functionFiles"> & {
    variables?: Readonly<Record<string, unknown>>;
    /** シナリオの `@set` 以外で値が書き込まれる変数名一覧（プラグイン宣言やデータファイルの set フラグ。変数名のタイポ・未設定チェックで使用）。 */
    writtenVariables?: Iterable<string>;
    /** liminalia.json の `check.variables` 設定（`"declared"` の場合は `variables` に宣言された変数のみ使用を許可する）。 */
    variableCheck?: "declared";
    /**
     * シナリオ外部から参照される開始・ジャンプ先ターゲット一覧（liminalia.json の entry 等の configTargets やプラグインデータ内の scene 参照）。
     * 未使用ラベルの検出および章未登録シナリオの到達性チェックで使用する。
     */
    references?: Iterable<string>;
    /** シナリオ外部から参照されるマクロ名一覧（liminalia.json の `commandDefaults` など。未使用マクロ警告の抑制用）。 */
    usedMacros?: Iterable<string>;
    /** liminalia.json の `chapters` 設定（章タイトル画面の表示内容および章未登録シナリオの検証用。chapters.ts の checkChapterUse 参照）。 */
    chapters?: unknown;
    /** 未使用でも警告を出さない話者名一覧（liminalia.json の `check.unusedSpeakers`）。 */
    unusedSpeakers?: Iterable<string>;
  } = {},
  cache?: ProjectFileCheckCache,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const registry = context.registry ?? createRegistry(CORE_COMMANDS);
  const labels = new Map<string, Set<string>>();
  /** ファイル名 → `@define` 内部で定義されたラベル名 → `@define` 名（マクロ本体は独立した実行スコープのため外部からの `@jump` 先には指定できない）。 */
  const defineLabels = new Map<string, Map<string, string>>();
  const outerLabels = new Map<string, Set<string>>();
  const definesByFile = new Map<string, Map<string, CommandSpec>>();
  const definedIn = new Map<string, string>();
  /** ファイル名 → そのファイル内の `@function` 定義（関数名 → パラメータ数）。functionIn は関数名 → 定義元ファイル名。 */
  const functionsByFile = new Map<string, Map<string, number>>();
  const functionIn = new Map<string, string>();
  /** ドラフト指定（`// lim: draft`）されたシナリオファイル名の集合。 */
  const drafts = new Set([...scripts].filter(([, s]) => s.draft).map(([f]) => f));

  for (const [file, script] of scripts) {
    const names = new Set<string>();
    const inner = new Map<string, string>();
    const outer = new Set<string>();
    const defines = new Map<string, CommandSpec>();
    walk(script.body, (s) => {
      if (s.kind === "label") names.add(s.name);
      if (s.kind === "define" && s.name !== "") {
        const other = definedIn.get(s.name);
        if (other !== undefined && other !== file) {
          out.push({ severity: "error", code: "duplicate-define", message: `@define ${s.name} は ${other} にもあります`, file, line: s.line });
        }
        definedIn.set(s.name, file);
        const spec = defineSpec(s);
        if (spec) defines.set(s.name, spec);
      }
    });
    const collectOuter = (body: readonly Statement[]) => {
      for (const s of body) {
        if (s.kind === "label") outer.add(s.name);
        else if (s.kind === "if") for (const b of s.branches) collectOuter(b.body);
        else if (s.kind === "define")
          walk(s.body, (t) => {
            if (t.kind === "label") inner.set(t.name, s.name);
          });
      }
    };
    collectOuter(script.body);
    labels.set(file, names);
    defineLabels.set(file, inner);
    outerLabels.set(file, outer);
    definesByFile.set(file, defines);
    const fns = new Map<string, number>();
    for (const s of script.body) {
      if (s.kind !== "function") continue;
      const other = functionIn.get(s.name);
      if (other !== undefined && other !== file) out.push({ severity: "error", code: "duplicate-function", message: `@function ${s.name} は ${other} にもあります`, file, line: s.line });
      functionIn.set(s.name, file);
      fns.set(s.name, s.params.length);
    }
    functionsByFile.set(file, fns);
  }

  const projectKey = cache ? JSON.stringify([
    context.cast && [...context.cast],
    context.castEntries,
    context.functions && [...context.functions],
    context.speakers && [...context.speakers],
    context.allowScript,
    context.punctuation,
    context.sourceLanguage,
    [...definedIn],
    [...functionIn],
  ]) : "";
  const candidatesOf = targetCandidates(scripts, { registry, ...(context.variables ? { variables: context.variables } : {}) });
  /** params は現在走査中の `@define` が持つパラメータ名の集合（式内での識別子形式、ハイフンはアンダースコアに変換済み）。 */
  const checkTarget = (target: Target, file: string, line: number, params?: ReadonlySet<string>, candidate = false) => {
    if (target.expr) {
      // マクロ内の @jump (to) のように自身のパラメータをそのままジャンプ先にしている場合、実引数は呼び出し側で（target 型なら呼び出し時に検証されて）渡されるためここでは検証しない
      if (params && !target.candidates && target.expr.kind === "name" && params.has(target.expr.name)) return;
      // 式による動的ジャンプ先は、静的に推論できた候補（または to= で明示された候補）がすべて実在することを検証する
      const candidates = candidatesOf(target, file);
      if (candidates === null) {
        // 静的に候補を特定できない場合は警告とする（実行時に初めて行き先が決まる正当な記述の可能性があるためエラーにはしない）
        out.push({
          severity: "warning",
          code: "unknown-targets",
          message: "ジャンプ先の式から行き先を判断できません（チェックとフローチャートに行き先が反映されません）",
          file,
          line,
          hint: "式の後ろに候補を to=#a,#b のように書きます。式が文字列そのものか、変数に文字列を入れているだけなら書かなくてかまいません",
        });
        return;
      }
      for (const c of candidates) {
        const t = parseTargetText(c);
        if (!t) out.push({ severity: "error", code: "bad-target", message: `ジャンプ先の候補 ${JSON.stringify(c)} は \`#ラベル\`、\`ファイル\`、\`ファイル#ラベル\` のどの形でもありません`, file, line });
        else if (t.file === null && t.label !== null && !labels.get(file)?.has(t.label)) {
          // 通常の未定義ラベルと同様にラベル新規作成の Quick Fix と類似ラベル候補のヒントを提示する（to= リスト自体の自動置換は行わず、ジャンプ不可な @define 内ラベルも候補から除外する）
          const near = nearName(t.label, [...(labels.get(file) ?? [])].filter((n) => !defineLabels.get(file)?.has(n) || outerLabels.get(file)?.has(n)), (n) => `#${n}`);
          out.push({
            severity: "error",
            code: "unknown-label",
            message: `ジャンプ先の候補のラベル #${t.label} がこのファイルにありません`,
            file,
            line,
            hint: near.hint ? `${near.hint}（シーンを作るなら、ファイルの終わりに # ${t.label} の行を追加します）` : `シーンを作るなら、ファイルの終わりに # ${t.label} の行を追加します`,
            fixes: [{ kind: "add-label", file, label: t.label }],
          });
        } else checkTarget(t, file, line, undefined, true);
      }
      return;
    }
    if (target.file === null) {
      // 同一ファイル内の @define 内部にのみ存在するラベルへはジャンプできない（実行スコープが別のため）。
      // リテラル指定のジャンプ先は単一ファイル検査（check.ts）で報告済みのため、ここでは単一ファイル検査が踏み込まない式候補（candidate=true）のみ報告する
      const inner = !candidate || target.label === null ? undefined : defineLabels.get(file)?.get(target.label);
      if (inner !== undefined && !outerLabels.get(file)?.has(target.label!)) {
        out.push({
          severity: "error",
          code: "label-in-define",
          message: `ラベル #${target.label} は @define ${inner} の中にあるため、ジャンプできません`,
          file,
          line,
          hint: "ラベルは @define の外に置きます",
        });
      }
      return;
    }
    const targetLabels = labels.get(target.file);
    if (!targetLabels) {
      // 編集距離が近い既存ファイル名を候補として提示する（ラベル指定があればそのまま維持）
      const near = nearName(target.file, labels.keys(), (n) => n);
      const fix = near.fix?.kind === "replace" ? { kind: "replace" as const, find: `${target.file}${target.label !== null ? `#${target.label}` : ""}`, with: `${near.fix.with}${target.label !== null ? `#${target.label}` : ""}` } : undefined;
      out.push({ severity: "error", code: "unknown-file", message: `ファイル ${target.file} がありません`, file, line, ...(near.hint ? { hint: near.hint } : {}), ...(fix ? { fix, fixes: [fix] } : {}) });
      return;
    }
    // ドラフト（// lim: draft）は本番ビルドに含まれないため、非ドラフトのシナリオからジャンプするとビルド後のゲームで行き先不在になる
    if (drafts.has(target.file) && !drafts.has(file)) {
      out.push({
        severity: "warning",
        code: "draft-target",
        message: `下書きのファイル ${target.file} へ移ります（下書きは書き出しに入らないので、書き出したゲームでは行き先がありません）`,
        file,
        line,
        hint: `仕上がったら ${target.file} の先頭の // lim: draft を削除します`,
      });
    }
    if (target.label !== null && !targetLabels.has(target.label)) {
      // ラベル新規作成の Quick Fix を先頭に、類似ラベルへの置換候補を次に提示する（ジャンプ不可な @define 内ラベルは候補から除外）
      const near = nearName(target.label, [...targetLabels].filter((n) => !defineLabels.get(target.file!)?.has(n) || outerLabels.get(target.file!)?.has(n)), (n) => n);
      const fix = near.fix?.kind === "replace" ? { kind: "replace" as const, find: `${target.file}#${target.label}`, with: `${target.file}#${near.fix.with}` } : undefined;
      const create = { kind: "add-label" as const, file: target.file, label: target.label };
      out.push({
        severity: "error",
        code: "unknown-label",
        message: `ラベル #${target.label} が ${target.file} にありません`,
        file,
        line,
        hint: fix ? `${target.file}#${near.fix!.kind === "replace" ? near.fix!.with : ""} のことですか？（シーンを作るなら、${target.file} の終わりに # ${target.label} の行を追加します）` : `シーンを作るなら、${target.file} の終わりに # ${target.label} の行を追加します`,
        ...(fix ? { fix } : {}),
        fixes: [create, ...(fix ? [fix] : [])],
      });
    } else if (target.label !== null) {
      // ジャンプ先ファイルの @define 内部にのみ存在するラベルへは外部からジャンプできない
      const inner = defineLabels.get(target.file)?.get(target.label);
      if (inner !== undefined && !outerLabels.get(target.file)?.has(target.label)) {
        out.push({
          severity: "error",
          code: "label-in-define",
          message: `ラベル #${target.label} は ${target.file} の @define ${inner} の中にあるため、ジャンプできません`,
          file,
          line,
          hint: "ラベルは @define の外に置きます",
        });
      }
    }
  };

  /** target 型のコマンドパラメータ（`@sleep-game` やマクロの `target` 型パラメータなど）に渡されたジャンプ先を検証する。 */
  const checkTargetArgs = (name: string, args: Argument[], file: string, line: number) => {
    const macroFile = definedIn.get(name);
    const spec = (macroFile !== undefined ? definesByFile.get(macroFile)?.get(name) : undefined) ?? registry.get(name);
    if (!spec) return;
    let position = 0;
    for (const a of normalizeBooleanArgs(spec, args)) {
      const key = a.key ?? spec.positional[position++];
      if (key === undefined || spec.params[key]?.type.kind !== "target" || a.value.kind !== "string") continue;
      const target = parseTargetText(a.value.value);
      if (target) checkTarget(target, file, line);
    }
  };
  const visitInline = (content: Inline[], file: string, line: number) => {
    for (const n of content) {
      if (n.kind === "command") checkTargetArgs(n.name, n.args, file, line);
      else if ("children" in n) visitInline(n.children, file, line);
    }
  };

  for (const [file, script] of scripts) {
    out.push(...script.diagnostics);
    const external = new Map<string, CommandSpec>();
    const externalFunctions = new Map<string, number>();
    walk(script.body, (s) => {
      if (s.kind !== "use") return;
      const used = definesByFile.get(s.file);
      if (!used) {
        out.push({ severity: "error", code: "unknown-file", message: `@use したファイル ${s.file} がありません`, file, line: s.line });
        return;
      }
      // ドラフトファイルは本番ビルドから除外されるため、非ドラフトファイルから @use するとビルド後のゲームでマクロや関数が未定義になり停止する
      if (drafts.has(s.file) && !drafts.has(file)) {
        out.push({
          severity: "error",
          code: "draft-use",
          message: `下書きのファイル ${s.file} を @use しています（下書きは書き出しに入らないので、書き出したゲームではこのファイルのマクロを使えません）`,
          file,
          line: s.line,
          hint: `仕上がったら ${s.file} の先頭の // lim: draft を削除します`,
        });
      }
      for (const [name, spec] of used) external.set(name, spec);
      for (const [name, n] of functionsByFile.get(s.file) ?? []) externalFunctions.set(name, n);
    });
    const input = { ...context, registry, defines: external, defineFiles: definedIn, userFunctions: externalFunctions, functionFiles: functionIn };
    if (cache) {
      const imports = JSON.stringify([[...external], [...externalFunctions]]);
      const hit = cache.get(script);
      if (hit?.registry === registry && hit.project === projectKey && hit.imports === imports) out.push(...hit.diagnostics);
      else {
        const diagnostics = check(script, input);
        cache.set(script, { registry, project: projectKey, imports, diagnostics });
        out.push(...diagnostics);
      }
    } else out.push(...check(script, input));
    walkWithDefine(script.body, (s, params) => {
      if (s.kind === "jump" || s.kind === "call") checkTarget(s.target, file, s.line, params);
      if (s.kind === "if" && s.with) checkTargetArgs(s.with.name, s.with.args, file, s.line);
      if (s.kind === "choice") for (const o of s.options) checkTarget(o.target, file, o.line);
      if (s.kind === "command") checkTargetArgs(s.name, s.args, file, s.line);
      // @html ブロック内の data-jump 属性を検証する（同一ファイル内ラベルは単一ファイル検査側でチェック済み）
      if (s.kind === "command" && s.name === "html" && s.body) {
        const body = s.body;
        for (const j of scanHtml(body.text).jumps) checkTarget(parseTargetText(j.target)!, file, body.line + htmlPosition(body.text, j.offset).line);
      }
      if (s.kind === "say" || s.kind === "prose") visitInline(s.content, file, s.line);
    });
  }
  // 進行状態を参照する組み込み関数（visits("#ラベル"), chosen("選択肢") など）の引数を検証する
  out.push(...checkStoryCalls(scripts, labels));
  // game.* / system.* 変数の未設定・タイポ検証（マクロの variable 型パラメータも書き込み先として集計に含める）
  const withMacros = new Map<string, CommandSpec>(registry);
  for (const defines of definesByFile.values()) for (const [name, spec] of defines) if (!withMacros.has(name)) withMacros.set(name, spec);
  out.push(...checkVariableNames(scripts, { registry: withMacros, variables: context.variables, written: context.writtenVariables, mode: context.variableCheck }));
  // 制御フローの静的チェック（@call 先の @return 漏れ、未到達コード、未使用のラベル・マクロ・話者）
  const macros = new Map<string, CommandSpec>();
  for (const defines of definesByFile.values()) for (const [name, spec] of defines) if (!macros.has(name)) macros.set(name, spec);
  out.push(
    ...checkFlow({
      scripts,
      registry,
      macros,
      candidates: candidatesOf,
      ...(context.references ? { references: context.references } : {}),
      ...(context.speakers ? { speakers: [...context.speakers] } : {}),
      ...(context.unusedSpeakers ? { unusedSpeakers: context.unusedSpeakers } : {}),
      ...(context.usedMacros ? { usedMacros: context.usedMacros } : {}),
    }),
  );
  // 標準コマンドの意味的な lint（存在しない対象名の消去、範囲指定不可エフェクトへの mask= 指定、高速点滅など）
  out.push(...checkCommandLints(scripts, registry, new Set(definedIn.keys())));
  // 別ファイルからジャンプしてくるシーン冒頭での背景未設定チェック
  out.push(...checkSceneStarts(scripts, registry, macros));
  // 章タイトル画面の引数不足および章未登録シナリオのチェック
  out.push(...checkChapterUse({ scripts, chapters: context.chapters, registry, macros, starts: context.references ?? [], candidates: candidatesOf }));
  return out;
}

function walk(body: Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) walk(b.body, fn);
    if (s.kind === "define") walk(s.body, fn);
  }
}

/** AST を再帰走査し、`@define` 本体内のステートメントではそのマクロのパラメータ名集合（式内識別子形式、`-` は `_`）もコールバックに渡す。 */
function walkWithDefine(body: Statement[], fn: (s: Statement, params: ReadonlySet<string> | undefined) => void, params?: ReadonlySet<string>): void {
  for (const s of body) {
    fn(s, params);
    if (s.kind === "if") for (const b of s.branches) walkWithDefine(b.body, fn, params);
    if (s.kind === "define") walkWithDefine(s.body, fn, new Set(s.params.map((p) => paramLocalName(p.name))));
  }
}

/**
 * 動的ジャンプ先（式指定の Target）が取り得る行き先候補のリストを静的に推論する関数を返す（静的チェックおよびフローチャート生成で使用）。
 * `to=` で候補が明示されていればそれを返し、なければ式から以下のように推論する（推論不能な場合は null）:
 * - 文字列リテラル（`("#north")`）および三項演算子の両分岐（`(game.ok ? "#a" : "#b")`）
 * - グローバル変数（`(game.next)`）: プロジェクト内の全 `@set` で代入される文字列リテラルと liminalia.json の `variables` 初期値の集合。
 *   非文字列や動的な式の代入、またはコマンド結果の格納先（`@text-input` など）に使われている変数は推論不能とする。
 * - ローカル変数（`@let`）: 同一ファイル内で代入される文字列リテラルの集合。
 */
export function targetCandidates(
  scripts: ReadonlyMap<string, Script>,
  o: { registry?: Registry; variables?: Readonly<Record<string, unknown>> } = {},
): (target: Target, file: string) => string[] | null {
  /** 変数パス → 代入され得る文字列リテラルの集合（null は動的代入を含むため推論不能であることを表す）。 */
  const globals = new Map<string, Set<string> | null>();
  const locals = new Map<string, Map<string, Set<string> | null>>();
  const put = (table: Map<string, Set<string> | null>, key: string, value: Expr | string | null) => {
    if (table.get(key) === null) return;
    const text = typeof value === "string" ? value : value && value.kind === "literal" && typeof value.value === "string" ? value.value : null;
    if (text === null) table.set(key, null);
    else (table.get(key) ?? table.set(key, new Set()).get(key)!).add(text);
  };
  for (const [key, value] of Object.entries(o.variables ?? {})) {
    // 空文字列の初期値は「未設定のプレースホルダ」とみなしてジャンプ先候補には含めない
    if (value === "") continue;
    put(globals, key, typeof value === "string" ? value : null);
  }
  for (const [file, script] of scripts) {
    const own = new Map<string, Set<string> | null>();
    locals.set(file, own);
    walk(script.body, (s) => {
      if (s.kind === "set") {
        const path = exprPath(s.target);
        if (path) put(globals, path, s.op === "=" ? s.value : null);
      }
      if (s.kind === "let") put(own, s.name, s.value);
      if (s.kind === "command") {
        // コマンドの実行結果を受け取る variable 型パラメータ（@text-input game.name など）は実行時まで値が決まらないため推論不能（null）とする
        const spec = o.registry?.get(s.name);
        let position = 0;
        for (const a of spec ? normalizeBooleanArgs(spec, s.args) : s.args) {
          const key = a.key ?? spec?.positional[position++];
          if (key && spec?.params[key]?.type.kind === "variable" && a.value.kind === "string") globals.set(a.value.value, null);
        }
      }
    });
  }
  const fromExpr = (e: Expr, file: string): string[] | null => {
    switch (e.kind) {
      case "literal":
        return typeof e.value === "string" ? [e.value] : null;
      case "conditional": {
        const a = fromExpr(e.then, file);
        const b = fromExpr(e.otherwise, file);
        return a && b ? [...new Set([...a, ...b])] : null;
      }
      case "name":
      case "member": {
        const path = exprPath(e);
        if (!path) return null;
        const values = path.includes(".") ? globals.get(path) : locals.get(file)?.get(path);
        return values && values.size > 0 ? [...values] : null;
      }
      default:
        return null;
    }
  };
  return (target, file) => (target.candidates ?? (target.expr ? fromExpr(target.expr, file) : null));
}

/** 変数参照式（`game.next` や `x`）をドット区切りパス文字列に変換する。ブラケット添字や関数呼び出しを含む式は null を返す。 */
function exprPath(e: Expr): string | null {
  if (e.kind === "name") return e.name;
  if (e.kind === "member") {
    const object = exprPath(e.object);
    return object === null ? null : `${object}.${e.property}`;
  }
  return null;
}
