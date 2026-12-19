import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Expr, Inline, Script, Statement, Target } from "./ast.ts";
import { parseTargetText } from "./args.ts";
import { scanHtml } from "./html.ts";
import type { CommandSpec, Registry } from "./registry.ts";
import { expressionsIn } from "./story.ts";

/**
 * シナリオ制御フローの静的チェック（構文チェックの一部として checkProject から呼ばれる）。
 * - call-without-return（警告）: @call のジャンプ先から @return に到達せずファイル末尾で終了してしまう
 * - unreachable-line（警告 / 情報）: @jump、@return、@stop、終了コマンドの直後にラベルなしで続く未到達の行（本文を含む場合は警告、コマンドのみの場合は情報）
 * - unused-label（情報）: どこからもジャンプされず、直前の行からのフォールスルーでも到達しないラベル
 * - unused-define（情報）: どこからも呼び出されないマクロ（@define）
 * - unused-speaker（情報）: どの台詞でも使用されていない話者（cast.json の speakers。liminalia.json の check.unusedSpeakers 登録分は除外）
 * シーン冒頭の背景未設定（scene-start-no-bg）は checkSceneStarts で検査する。
 */
export interface FlowCheckInput {
  scripts: ReadonlyMap<string, Script>;
  /** 組み込みおよびプラグインのコマンド定義（target 型パラメータや終了コマンドの判定に使用）。 */
  registry: Registry;
  /** プロジェクト内のマクロ定義マップ（マクロ名 → 仕様。target 型パラメータもジャンプ先として収集する）。 */
  macros?: ReadonlyMap<string, CommandSpec>;
  /** シナリオ外から参照されるジャンプ先（"ファイル" または "ファイル#ラベル"。liminalia.json の entry、afterLoad、おまけの回想、プラグインデータの遷移先など）。 */
  references?: Iterable<string>;
  /** 式で指定されたジャンプ先の候補解決関数（project.ts の targetCandidates）。 */
  candidates?: (target: Target, file: string) => string[] | null;
  /** cast.json の speakers 一覧（未指定時は未使用話者のチェックをスキップする）。 */
  speakers?: readonly string[];
  /** 未使用でも通知しない話者一覧（liminalia.json の check.unusedSpeakers。今後の章で登場予定のキャラクターなど）。 */
  unusedSpeakers?: Iterable<string>;
  /** シナリオ外で使用されているマクロ名一覧（liminalia.json の commandDefaults など）。 */
  usedMacros?: Iterable<string>;
}

export function checkFlow(input: FlowCheckInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const { scripts, registry } = input;
  const specOf = (name: string) => input.macros?.get(name) ?? registry.get(name);

  // ---- ジャンプ先と使用状況を収集する ----
  const targeted = new Set<string>();
  const addTarget = (text: string, file: string) => {
    const t = parseTargetText(text.trim());
    if (!t) return;
    const f = t.file ?? file;
    targeted.add(t.label === null ? f : `${f}#${t.label}`);
  };
  for (const r of input.references ?? []) addTarget(r, "");
  const usedMacros = new Set<string>(input.usedMacros ?? []);
  const usedSpeakers = new Set<string>();
  /** サブルーチン呼び出し（@call および call=true の選択肢）の呼び出し元とジャンプ先一覧。 */
  const calls: { file: string; line: number; target: string; label: string | null; to: string }[] = [];

  for (const [file, script] of scripts) {
    const targetOf = (target: Target, line: number, call: boolean) => {
      const list = target.expr ? (target.candidates ?? input.candidates?.(target, file) ?? []) : [target.file === null ? `#${target.label}` : target.label === null ? target.file : `${target.file}#${target.label}`];
      for (const c of list) {
        addTarget(c, file);
        if (call && !target.expr) {
          const t = parseTargetText(c)!;
          calls.push({ file, line, target: c, label: t.label, to: t.file ?? file });
        }
      }
    };
    const commandArgs = (name: string, args: readonly Argument[]) => {
      usedMacros.add(name);
      const spec = specOf(name);
      if (!spec) return;
      let position = 0;
      for (const a of normalizeBooleanArgs(spec, args)) {
        const key = a.key ?? spec.positional[position++];
        if (key && spec.params[key]?.type.kind === "target" && a.value.kind === "string" && typeof a.value.value === "string") addTarget(a.value.value, file);
      }
    };
    const inline = (content: readonly Inline[]) => {
      for (const n of content) {
        if (n.kind === "command") commandArgs(n.name, n.args);
        else if ("children" in n) inline(n.children);
      }
    };
    const visit = (body: readonly Statement[]) => {
      for (const s of body) {
        switch (s.kind) {
          case "jump":
          case "call":
            targetOf(s.target, s.line, s.kind === "call");
            break;
          case "choice":
            for (const o of s.options) {
              const call = o.args.some((a) => a.key === "call" && a.value.kind === "bool" && a.value.value);
              targetOf(o.target, o.line, call);
              inline(o.content);
            }
            break;
          case "command":
            commandArgs(s.name, s.args);
            if (s.name === "html" && s.body) for (const j of scanHtml(s.body.text).jumps) addTarget(j.target, file);
            break;
          case "say":
            usedSpeakers.add(s.speaker);
            inline(s.content);
            break;
          case "prose":
            inline(s.content);
            break;
          case "if":
            if (s.with) usedMacros.add(s.with.name), commandArgs(s.with.name, s.with.args);
            for (const b of s.branches) visit(b.body);
            break;
          case "define":
            visit(s.body);
            break;
          default:
            break;
        }
      }
    };
    visit(script.body);
    // 式内のラベル参照文字列（visits("#x") や @set game.next = "#a" など）もジャンプ先として登録する
    for (const { expr } of expressionsIn(script.body)) for (const text of stringsIn(expr)) if (/^[\w./-]*#[\p{L}\p{N}_-]+$/u.test(text)) addTarget(text, file);
  }

  // ---- 未到達の行と未使用ラベルのチェック ----
  // timeout= のない @choice はいずれかの選択肢へ必ずジャンプするため後続行へ進まない。timeout= がある場合は時間切れで @end の次行へ進む可能性がある
  const leaves = (s: Statement): boolean =>
    s.kind === "jump" || s.kind === "return" || (s.kind === "command" && (s.name === "stop" || registry.get(s.name)?.ends === true) && !input.macros?.has(s.name)) || (s.kind === "choice" && s.options.length > 0 && !s.args?.some((a) => a.key === "timeout"));
  for (const [file, script] of scripts) {
    // 下書きファイル（// lim: draft）はプレイヤーが到達しないため、未到達行と未使用ラベルのチェック対象外とする
    if (script.draft) continue;
    const walkTop = (body: readonly Statement[]) => {
      let dead = false;
      let reported = false;
      for (const [index, s] of body.entries()) {
        if (s.kind === "label") {
          if (dead && !targeted.has(`${file}#${s.name}`)) {
            out.push({ severity: "info", code: "unused-label", message: `ラベル #${s.name} へはどこからも飛ばず、前の行からも続かないため、このシーンには到達しません`, file, line: s.line, hint: `どこかから @jump #${s.name} で飛ぶか、不要であればラベルとシーンを削除します` });
          }
          dead = false;
          reported = false;
          continue;
        }
        if (s.kind === "define") {
          walkBlock(s.body);
          continue;
        }
        // @use と @function は宣言であり、実行フロー上の文ではないためスキップする
        if (s.kind === "use" || s.kind === "function") continue;
        if (dead) {
          if (!reported) {
            // 未到達範囲に本文（台詞、地の文、選択肢）が含まれれば警告、コマンドのみ（インポートしたシナリオ末尾の余分な @return など）なら情報とする
            let hasText = false;
            for (let i = index; i < body.length && body[i]!.kind !== "label"; i++) {
              if (showsText(body[i]!)) {
                hasText = true;
                break;
              }
            }
            out.push({ severity: hasText ? "warning" : "info", code: "unreachable-line", message: "この行には到達しません（前の行で別の場所へ移り、間にラベルがありません）", file, line: s.line, hint: "前の行の @jump などの前に移すか、この行の前にラベルを置いてそこへ飛びます" });
          }
          reported = true;
          continue;
        }
        if (s.kind === "if") for (const b of s.branches) walkBlock(b.body);
        if (leaves(s)) dead = true;
      }
    };
    /** @if や @define ブロック内の走査（内部にラベルは置けないため、ジャンプ後の行はブロック末尾まで未到達になる）。 */
    const walkBlock = (body: readonly Statement[]) => {
      let dead = false;
      for (const s of body) {
        if (s.kind === "label") {
          dead = false;
          continue;
        }
        if (dead) {
          const run = body.slice(body.indexOf(s));
          out.push({ severity: run.some(showsText) ? "warning" : "info", code: "unreachable-line", message: "この行には到達しません（前の行で別の場所へ移り、間にラベルがありません）", file, line: s.line, hint: "前の行の @jump などの前に移すか、この行の前にラベルを置いてそこへ飛びます" });
          return;
        }
        if (s.kind === "if") for (const b of s.branches) walkBlock(b.body);
        if (leaves(s)) dead = true;
      }
    };
    walkTop(script.body);
  }

  // ---- @call のジャンプ先から @return に到達できるかチェックする ----
  const returns = new Map<Script, Map<string | null, boolean>>();
  const seen = new Set<string>();
  for (const c of calls) {
    const key = `${c.file}:${c.line}:${c.to}#${c.label ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const script = scripts.get(c.to);
    if (!script) continue;
    let targets = returns.get(script);
    if (!targets) {
      targets = new Map();
      let reaches = false;
      for (let i = script.body.length - 1; i >= 0; i--) {
        const s = script.body[i]!;
        if (s.kind === "label") targets.set(s.name, reaches);
        else if (!reaches && mayReturnOrLeave(s, leaves)) reaches = true;
      }
      targets.set(null, reaches);
      returns.set(script, targets);
    }
    if (targets.get(c.label) === false) {
      out.push({
        severity: "warning",
        code: "call-without-return",
        message: `@call の先 ${c.target} から @return まで到達しません（ファイルの終わりで止まり、呼んだ所へ戻りません）`,
        file: c.file,
        line: c.line,
        hint: `${c.target} のシーンの終わりに @return を書くか、戻らないなら @jump にします`,
      });
    }
  }

  // ---- 未使用のマクロと話者のチェック ----
  for (const [file, script] of scripts) {
    for (const s of script.body) {
      if (s.kind === "define" && s.name !== "" && !usedMacros.has(s.name)) {
        out.push({ severity: "info", code: "unused-define", message: `マクロ @${s.name} はどこからも呼ばれていません`, file, line: s.line, hint: "不要であれば @define から @end までを削除します" });
      }
    }
  }
  const quiet = new Set(input.unusedSpeakers ?? []);
  for (const speaker of input.speakers ?? []) {
    // 行番号は後段の placeConfigLines が cast.json 内の該当話者の行へ補正する
    if (!usedSpeakers.has(speaker) && !quiet.has(speaker)) out.push({ severity: "info", code: "unused-speaker", message: `話者 ${speaker} はどの台詞にも使われていません`, file: "cast.json", line: 1, hint: "不要であれば cast.json の speakers から削除します。先の話で使うなら、liminalia.json の check.unusedSpeakers にこの話者を追加します" });
  }
  return out;
}

/** @return に到達するか、別箇所へジャンプしてから戻る可能性がある文か判定する（宣言ブロック内は呼び出し時まで実行されない）。 */
function mayReturnOrLeave(s: Statement, leaves: (s: Statement) => boolean): boolean {
  if (s.kind === "if") return s.branches.some((b) => b.body.some((x) => mayReturnOrLeave(x, leaves)));
  return leaves(s) || (s.kind === "choice" && s.options.length > 0);
}

/** プレイヤーに表示されるテキスト（台詞、地の文、選択肢）を含む文か判定する。 */
function showsText(s: Statement): boolean {
  return s.kind === "say" || s.kind === "prose" || s.kind === "choice" || (s.kind === "if" && s.branches.some((b) => b.body.some(showsText)));
}

/** 式に含まれるすべての文字列リテラルを収集する。 */
function stringsIn(e: Expr, out: string[] = []): string[] {
  switch (e.kind) {
    case "literal":
      if (typeof e.value === "string") out.push(e.value);
      break;
    case "array":
      for (const x of e.items) stringsIn(x, out);
      break;
    case "object":
      for (const x of e.entries) stringsIn(x.value, out);
      break;
    case "member":
      stringsIn(e.object, out);
      break;
    case "index":
      stringsIn(e.object, out);
      stringsIn(e.index, out);
      break;
    case "call":
      for (const x of e.args) stringsIn(x, out);
      break;
    case "unary":
      stringsIn(e.operand, out);
      break;
    case "binary":
      stringsIn(e.left, out);
      stringsIn(e.right, out);
      break;
    case "conditional":
      stringsIn(e.test, out);
      stringsIn(e.then, out);
      stringsIn(e.otherwise, out);
      break;
    case "name":
      break;
  }
  return out;
}

/** liminalia.json の check.unusedSpeakers から有効な話者名配列を取り出す。 */
export function unusedSpeakersConfig(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [];
}

/**
 * liminalia.json の check.unusedSpeakers の設定値を検証する（bad-config: 文字列配列でない場合や cast.json の speakers に存在しない名前を報告）。
 * 行番号は後段の placeConfigLines が check.unusedSpeakers の行へ補正する。
 */
export function checkUnusedSpeakersConfig(raw: unknown, speakers: readonly string[]): Diagnostic[] {
  if (raw === undefined) return [];
  const at = { file: "liminalia.json", line: 1 };
  if (!Array.isArray(raw) || raw.some((s) => typeof s !== "string")) {
    return [{ severity: "error", code: "bad-config", message: "check.unusedSpeakers は話者の名前の並びで書きます", hint: '"unusedSpeakers": ["カイ"]', ...at }];
  }
  return (raw as string[]).filter((s) => !speakers.includes(s)).map((s): Diagnostic => ({ severity: "warning", code: "bad-config", message: `check.unusedSpeakers の ${s} は cast.json の speakers にありません`, ...at }));
}

/** liminalia.json から参照されるジャンプ先（entry、afterLoad、おまけの回想や章の target）を抽出し、未使用ラベルチェックの参照元として返す。 */
export function configTargets(config: { entry?: unknown; afterLoad?: unknown; extra?: unknown }): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === "string" && v !== "") out.push(v);
  };
  add(config.entry);
  add(config.afterLoad);
  const extra = config.extra as { replay?: unknown; chapters?: unknown } | undefined;
  for (const list of [extra?.replay, extra?.chapters]) if (Array.isArray(list)) for (const r of list) add((r as { target?: unknown } | null)?.target);
  return out;
}

/**
 * liminalia.json の開始位置設定（entry、afterLoad、おまけの回想や章の target）が下書きファイル（// lim: draft）を指していないか検証する（draft-entry エラー）。
 * 下書きファイルはゲームの書き出し結果に含まれないため、参照していると実行時に停止する。
 */
export function checkDraftStarts(config: { entry?: unknown; afterLoad?: unknown; extra?: unknown }, scripts: ReadonlyMap<string, Pick<Script, "draft">>): Diagnostic[] {
  const out: Diagnostic[] = [];
  const draftOf = (target: unknown): string | null => {
    if (typeof target !== "string" || target === "") return null;
    const file = target.split("#")[0]!;
    return scripts.get(file)?.draft ? file : null;
  };
  const hint = (file: string) => `仕上がったら ${file} の先頭の // lim: draft を削除します`;
  const push = (file: string, message: string) => out.push({ severity: "error", code: "draft-entry", message, file: "liminalia.json", line: 1, hint: hint(file) });
  const entry = draftOf(config.entry);
  if (entry !== null) push(entry, `「はじめから」の位置（entry）のファイル ${entry} が下書きです（下書きは書き出しに入らないので、書き出したゲームは「はじめから」で止まります）`);
  const afterLoad = draftOf(config.afterLoad);
  if (afterLoad !== null) push(afterLoad, `ロードの直後に呼び出す位置（afterLoad）のファイル ${afterLoad} が下書きです（下書きは書き出しに入らないので、書き出したゲームはロードのあとで止まります）`);
  const extra = config.extra as { replay?: unknown; chapters?: unknown } | undefined;
  const list = (v: unknown) => (Array.isArray(v) ? (v as ({ id?: unknown; target?: unknown } | null)[]) : []);
  for (const r of list(extra?.replay)) {
    const file = draftOf(r?.target);
    if (file !== null) push(file, `extra.replay ${String(r?.id ?? "")} の target のファイル ${file} が下書きです（下書きは書き出しに入らないので、書き出したゲームではこの回想を再生できません）`);
  }
  for (const c of list(extra?.chapters)) {
    const file = draftOf(c?.target);
    if (file !== null) push(file, `extra.chapters ${String(c?.id ?? "")} の target のファイル ${file} が下書きです（下書きは書き出しに入らないので、書き出したゲームではこの章から始められません）`);
  }
  return out;
}

/**
 * scene-start-no-bg（情報）: 別ファイルから @jump または選択肢で遷移してくるシーン（ラベルまたはファイル先頭）において、
 * 最初の本文までに背景を設定するコマンドが無い箇所を検出する（遷移前の背景が残ってしまい、途中再生時と表示が食い違うため）。
 * 背景設定コマンドとして扱うのは、backgrounds 素材を指定するコマンドおよび単色背景（@bg color=、@scene-change bg-color=）のみ。
 * 画像指定のない @scene-change（暗転して立ち絵を消去するだけの Studio のシーンテンプレート等）は背景設定に含めない。
 * 誤検出を防ぐため、以下のケースは対象外とする:
 * - @call や call=true の選択肢（サブルーチン呼び出しでシーン自体は切り替わらない）、式によるジャンプ先、同一ファイル内のジャンプ
 * - すべての遷移元がジャンプ直前（直前の本文以降。@if 内からのジャンプは @if の手前も含む）に背景を設定済みである場合
 * - シーン冒頭に @if、@call、マクロやプラグインのコマンド、別箇所へのジャンプ、終了コマンドがある場合
 * - プロジェクト全体で背景設定コマンドを一切使っていない場合（テキストのみの作品）、または遷移先が下書き（// lim: draft）の場合
 */
export function checkSceneStarts(scripts: ReadonlyMap<string, Script>, registry: Registry, macros?: ReadonlyMap<string, CommandSpec>): Diagnostic[] {
  const specOf = (name: string) => (macros?.has(name) ? undefined : registry.get(name));
  const setsScreen = (s: Statement) => {
    if (s.kind !== "command") return false;
    const spec = specOf(s.name);
    if (!spec) return false;
    let position = 0;
    for (const a of normalizeBooleanArgs(spec, s.args)) {
      const key = a.key ?? spec.positional[position++];
      const type = key === undefined ? undefined : spec.params[key]?.type;
      if (type?.kind === "asset" && type.folder === "backgrounds") return true;
      if ((s.name === "bg" && key === "color") || (s.name === "scene-change" && key === "bg-color")) return true;
    }
    return false;
  };
  let uses = false;
  const look = (body: readonly Statement[]) => {
    for (const s of body) {
      if (setsScreen(s)) uses = true;
      if (s.kind === "if") for (const b of s.branches) look(b.body);
      if (s.kind === "define") look(s.body);
    }
  };
  for (const script of scripts.values()) look(script.body);
  if (!uses) return [];
  /** ジャンプ文の手前を直前の本文まで遡り、背景が設定済みか判定する（@if ブロック内の場合は外側へも遡る）。 */
  type Place = { body: readonly Statement[]; at: number };
  const decided = (path: readonly Place[]) => {
    for (let k = path.length - 1; k >= 0; k--) {
      const { body, at } = path[k]!;
      for (let i = at - 1; i >= 0; i--) {
        const s = body[i]!;
        if (s.kind === "prose" || s.kind === "say" || s.kind === "choice" || s.kind === "label") return false;
        if (setsScreen(s)) return true;
      }
    }
    return false;
  };
  /** ジャンプ先キー → 背景未設定のまま遷移してくる元ファイル集合（すべての遷移元で設定済みなら空集合）。 */
  const entries = new Map<string, Set<string>>();
  for (const [file, script] of scripts) {
    const add = (target: Target, path: readonly Place[]) => {
      if (target.expr || target.file === null || target.file === file) return;
      // ファイル先頭がラベルの場合はそのラベルへのジャンプと同一シーンになるため、キーを統一して重複報告を防ぐ
      const first = scripts.get(target.file)?.body[0];
      const label = target.label ?? (first?.kind === "label" ? first.name : null);
      const key = label === null ? target.file : `${target.file}#${label}`;
      const from = entries.get(key) ?? entries.set(key, new Set()).get(key)!;
      if (!decided(path)) from.add(file);
    };
    const visit = (body: readonly Statement[], outer: readonly Place[]) => {
      body.forEach((s, i) => {
        const path = [...outer, { body, at: i }];
        if (s.kind === "jump") add(s.target, path);
        if (s.kind === "choice") for (const o of s.options) if (!o.args.some((a) => a.key === "call" && a.value.kind === "bool" && a.value.value)) add(o.target, path);
        if (s.kind === "if") for (const b of s.branches) visit(b.body, path);
      });
    };
    visit(script.body, []);
  }
  const out: Diagnostic[] = [];
  for (const [key, from] of entries) {
    if (from.size === 0) continue;
    const t = parseTargetText(key);
    const script = t?.file ? scripts.get(t.file) : undefined;
    if (!t || !script || script.draft) continue;
    let i = 0;
    if (t.label !== null) {
      i = script.body.findIndex((s) => s.kind === "label" && s.name === t.label) + 1;
      if (i === 0) continue;
    }
    const head = t.label !== null ? script.body[i - 1]! : undefined;
    let missing = false;
    for (; i < script.body.length; i++) {
      const s = script.body[i]!;
      if (s.kind === "prose" || s.kind === "say" || s.kind === "choice") { missing = true; break; }
      if (s.kind === "label" || s.kind === "set" || s.kind === "let" || s.kind === "use" || s.kind === "define" || s.kind === "function") continue;
      if (s.kind !== "command" || setsScreen(s)) break;
      const spec = specOf(s.name);
      if (!spec || spec.ends || s.name === "stop" || s.name === "title-screen") break;
    }
    if (!missing) continue;
    const files = [...from].sort().join("、");
    out.push({
      severity: "info",
      code: "scene-start-no-bg",
      message:
        t.label === null
          ? `ファイル ${t.file} の初めに背景を決めるコマンドがありません（ほかのファイル ${files} から飛んできます）。前のファイルの画面のまま始まり、途中から再生したときと画面が変わります`
          : `シーン ${t.label} の初めに背景を決めるコマンドがありません（ほかのファイル ${files} から飛んできます）。前のファイルの画面のまま始まり、途中から再生したときと画面が変わります`,
      file: t.file!,
      line: head?.line ?? script.body[0]?.line ?? 1,
      hint: "最初の本文の前で背景を決めます（@scene-change 背景の画像、または @bg）",
    });
  }
  return out;
}
