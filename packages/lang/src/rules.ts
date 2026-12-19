import { normalizeBooleanArgs, parseLiteral } from "./args.ts";
import type { Argument, Diagnostic, Script, Statement } from "./ast.ts";
import type { Cast } from "./cast.ts";
import { cgMatcher, cgShown } from "./cg.ts";
import type { ExtraConfig } from "./extra.ts";
import type { Registry } from "./registry.ts";

/**
 * プロジェクト固有の演出ルール（liminalia.json の check.rules）とシーン情報（liminalia.json の scenes）の検証。
 * ルールは宣言的に記述し、シナリオを先頭から順に走査して立ち絵や暗転の状態を追跡しながらチェックする
 * （@if の各分岐は個別に追跡して合流時にマージし、直前の行からフォールスルーしないラベルは状態不明として初期状態から開始する）。
 *
 * scenes は `ファイル` または `ファイル#ラベル` をキーとし、`{ pov, date, place, ...任意のカスタム項目 }` を保持する。
 * ラベル単位の設定がない場合はファイル単位の設定にフォールバックする。
 */

export type RuleSeverity = "error" | "warning" | "info";

export type ProjectRule = { severity?: RuleSeverity; message?: string } & (
  /** CG（extra.cg の画像）を表示する際に立ち絵が画面に残っているかを検出するルール。 */
  | { rule: "cg-without-sprites" }
  /** ファイルをまたぐ @jump の直前に暗転していない箇所を検出するルール。commands は暗転とみなすコマンド名一覧（デフォルトは mask, scene-change）。 */
  | { rule: "fade-before-file-jump"; commands?: string[] }
  /** シーンの視点人物（scenes の pov）の立ち絵を表示した箇所を検出するルール。allow には例外的に表示を許可する立ち絵セット名（衣装披露など）を指定できる。 */
  | { rule: "no-pov-sprite"; allow?: string[] }
  /**
   * シーンの時代設定（scenes の指定フィールド、デフォルトは era）と異なる立ち絵セットの混在を検出するルール。
   * eras は「時代名 → 立ち絵セット名パターン（`*` ワイルドカード可）」のマップ。
   * 時代が指定されたシーンでは対応する立ち絵セットの使用を強制し、時代未指定のシーンでは同一ラベル内で複数時代の立ち絵セットが混在しないよう検証する。
   */
  | { rule: "appearance-era"; field?: string; eras: Record<string, string[]> }
  /** 表示中のキャラクターの立ち絵セットを一度退場させずに直接切り替えた箇所を検出するルール（衣装変更時は再登場させる運用向け）。 */
  | { rule: "appearance-change-while-shown" }
);

export const PROJECT_RULES = ["cg-without-sprites", "fade-before-file-jump", "no-pov-sprite", "appearance-era", "appearance-change-while-shown"] as const;

/** シーンのメタデータ（視点人物、作中日付、場所、および任意のカスタム属性）。 */
export type SceneInfo = { pov?: string; date?: string; place?: string } & Record<string, unknown>;

export interface RulesInput {
  rules: unknown;
  scenes: unknown;
  scripts: ReadonlyMap<string, Script>;
  registry: Registry;
  cast?: Cast;
  extra?: ExtraConfig;
}

const FILE = "liminalia.json";
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);

/** コマンドの指定パラメータの文字列値を取得する（位置指定パラメータは positional の定義順で解決）。 */
function argOf(registry: Registry, name: string, args: readonly Argument[], key: string): string | null {
  const spec = registry.get(name);
  let pos = 0;
  for (const a of spec ? normalizeBooleanArgs(spec, args) : args) {
    const k = a.key ?? spec?.positional[pos++];
    if (k === key) return a.value.kind === "string" ? a.value.value : a.value.kind === "number" || a.value.kind === "bool" ? String(a.value.value) : null;
  }
  return null;
}

/** シナリオ走査中の立ち絵（キャラクター名 → 立ち絵セット名）および暗転の追跡状態。 */
interface Stage {
  sprites: Map<string, string>;
  masked: boolean;
  /** 直近の本文表示以降に暗転コマンドが実行されたかどうか。 */
  fadedSinceText: boolean;
  /** 現在のラベル内で使用された時代設定の集合。 */
  eras: Set<string>;
}
const copy = (s: Stage): Stage => ({ sprites: new Map(s.sprites), masked: s.masked, fadedSinceText: s.fadedSinceText, eras: new Set(s.eras) });
const fresh = (): Stage => ({ sprites: new Map(), masked: false, fadedSinceText: false, eras: new Set() });

/** check.rules の設定形式を検証する（形式不正時は bad-rules を出力）。 */
function readRules(raw: unknown, out: Diagnostic[]): ProjectRule[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    out.push({ severity: "error", code: "bad-rules", message: "check.rules は決まりの並びで書きます", messageEn: "Write check.rules as a list of rules", file: FILE, line: 1 });
    return [];
  }
  const rules: ProjectRule[] = [];
  for (const r of raw) {
    if (!isRecord(r) || !(PROJECT_RULES as readonly string[]).includes(String(r.rule))) {
      out.push({ severity: "error", code: "bad-rules", message: `check.rules の ${JSON.stringify(isRecord(r) ? r.rule : r)} は使える決まりではありません（${PROJECT_RULES.join("、")}）`, messageEn: `${JSON.stringify(isRecord(r) ? r.rule : r)} in check.rules isn't a known rule (${PROJECT_RULES.join(", ")})`, file: FILE, line: 1 });
      continue;
    }
    if (r.rule === "appearance-era" && !isRecord(r.eras)) {
      out.push({ severity: "error", code: "bad-rules", message: "appearance-era には eras（時代 → 立ち絵セットの名前の並び）を書きます", messageEn: "appearance-era needs eras (era → list of appearance names)", file: FILE, line: 1 });
      continue;
    }
    rules.push(r as ProjectRule);
  }
  return rules;
}

/** scenes の設定形式と、参照先ファイルおよびラベルの存在を検証する。 */
function readScenes(raw: unknown, scripts: ReadonlyMap<string, Script>, labels: ReadonlyMap<string, ReadonlySet<string>>, out: Diagnostic[]): Map<string, SceneInfo> {
  const map = new Map<string, SceneInfo>();
  if (raw === undefined) return map;
  if (!isRecord(raw)) {
    out.push({ severity: "error", code: "bad-scenes", message: "scenes は `ファイル` か `ファイル#ラベル` → シーンの情報 で書きます", messageEn: "Write scenes as `file` or `file#label` → scene info", file: FILE, line: 1 });
    return map;
  }
  for (const [key, info] of Object.entries(raw)) {
    const [file = "", label] = key.split("#");
    if (!isRecord(info)) {
      out.push({ severity: "error", code: "bad-scenes", message: `scenes の ${key} は { pov, date, place } のように書きます`, messageEn: `Write ${key} in scenes like { pov, date, place }`, file: FILE, line: 1 });
      continue;
    }
    if (!scripts.has(file) || (label !== undefined && !labels.get(file)?.has(label))) {
      out.push({ severity: "warning", code: "bad-scenes", message: `scenes の ${key} のシーンがシナリオにありません`, messageEn: `The scene ${key} in scenes isn't in the scripts`, file: FILE, line: 1 });
      continue;
    }
    map.set(key, info as SceneInfo);
  }
  return map;
}

/** プロジェクト設定の演出ルールとシーン情報に基づいて全シナリオを検証する。 */
export function checkProjectRules(input: RulesInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const rules = readRules(input.rules, out);
  const labels = new Map<string, Set<string>>();
  for (const [file, script] of input.scripts) {
    const names = new Set<string>();
    const visit = (body: readonly Statement[]) => {
      for (const s of body) {
        if (s.kind === "label") names.add(s.name);
        if (s.kind === "if") for (const b of s.branches) visit(b.body);
      }
    };
    visit(script.body);
    labels.set(file, names);
  }
  const scenes = readScenes(input.scenes, input.scripts, labels, out);
  if (rules.length === 0) return out;
  const isCg = cgMatcher(input.extra);
  const cast = input.cast ?? {};
  const registry = input.registry;
  const castName = (who: string) => [who, cast[who]?.speaker].filter((x): x is string => !!x);
  const push = (rule: ProjectRule, code: string, file: string, line: number, message: string, messageEn: string, hint?: string, hintEn?: string) =>
    out.push({ severity: rule.severity ?? "warning", code, message: rule.message ?? message, ...(rule.message ? {} : { messageEn }), file, line, ...(hint ? { hint } : {}), ...(hintEn ? { hintEn } : {}) });
  const eraRule = rules.find((r): r is Extract<ProjectRule, { rule: "appearance-era" }> => r.rule === "appearance-era");
  const eraOf = (appearance: string): string | null => {
    if (!eraRule) return null;
    for (const [era, names] of Object.entries(eraRule.eras)) if (names.some((n) => glob(n).test(appearance))) return era;
    return null;
  };

  for (const [file, script] of input.scripts) {
    let scene: SceneInfo = scenes.get(file) ?? {};
    let sceneName = file;
    const walk = (body: readonly Statement[], st: Stage): Stage => {
      let falls = true;
      for (const s of body) {
        if (s.kind === "label") {
          scene = { ...(scenes.get(file) ?? {}), ...(scenes.get(`${file}#${s.name}`) ?? {}) };
          sceneName = `${file}#${s.name}`;
          // 直前の行からフォールスルーしないラベルは到達経路の状態が不明なため初期状態にリセットする
          if (!falls) st = fresh();
          st.eras = new Set();
          falls = true;
          continue;
        }
        if (s.kind === "say" || s.kind === "prose") {
          st.fadedSinceText = false;
          falls = true;
          continue;
        }
        if (s.kind === "if") {
          const ends = s.branches.map((b) => walk(b.body, copy(st)));
          if (!s.branches.some((b) => b.condition === null)) ends.push(st);
          const merged = fresh();
          for (const e of ends) {
            for (const [k, v] of e.sprites) merged.sprites.set(k, v);
            merged.masked ||= e.masked;
            merged.fadedSinceText ||= e.fadedSinceText;
            for (const x of e.eras) merged.eras.add(x);
          }
          st = merged;
          continue;
        }
        if (s.kind === "jump") {
          const target = s.target;
          for (const rule of rules) {
            if (rule.rule !== "fade-before-file-jump" || !target.file || target.file === file || target.expr) continue;
            if (!st.masked && !st.fadedSinceText)
              push(rule, "rule-fade-before-jump", file, s.line, `別のファイル（${target.file}）へ飛ぶ前に暗転していません`, `Not faded out before jumping to another file (${target.file})`, `直前に @${(rule.commands ?? ["mask"])[0]} を置きます`, `Put @${(rule.commands ?? ["mask"])[0]} right before it`);
          }
          falls = false;
          continue;
        }
        if (s.kind !== "command") {
          if (s.kind === "choice" || s.kind === "return") falls = false;
          continue;
        }
        falls = !(s.name === "stop" || s.name === "title-screen" || !!registry.get(s.name)?.ends);
        const fadeCommands = (rules.find((r) => r.rule === "fade-before-file-jump") as { commands?: string[] } | undefined)?.commands ?? ["mask", "scene-change"];
        if (fadeCommands.includes(s.name)) st.fadedSinceText = true;
        if (s.name === "mask") st.masked = true;
        if (s.name === "mask-off") st.masked = false;
        if (s.name === "scene-change") st.masked = (argOf(registry, s.name, s.args, "keep-mask") ?? registry.get(s.name)?.params["keep-mask"]?.default) === "true";
        const sceneOrder: Readonly<Record<string, number>> = { start: 0, covered: 1, "fade-in": 2, end: 3 };
        const hideSceneSprites = () => {
          const def = registry.get(s.name)?.params["hide-who"]?.default;
          const fallback = def === undefined ? null : parseLiteral(def);
          const who = argOf(registry, s.name, s.args, "hide-who") ?? (!s.args.some((a) => a.key === "hide-who") && fallback?.kind === "string" ? fallback.value : null);
          if (who === null) st.sprites.clear();
          else st.sprites.delete(who);
        };
        const sceneHides = s.name === "scene-change" && (argOf(registry, s.name, s.args, "hide-chara") ?? registry.get(s.name)?.params["hide-chara"]?.default) !== "false";
        const sceneHidesBeforeBg =
          sceneHides &&
          (() => {
            const params = registry.get(s.name)?.params;
            const charaAt = argOf(registry, s.name, s.args, "hide-chara-at") ?? argOf(registry, s.name, s.args, "hide-at") ?? params?.["hide-at"]?.default ?? params?.["hide-chara-at"]?.default ?? "covered";
            const bgAt = argOf(registry, s.name, s.args, "bg-at") ?? params?.["bg-at"]?.default ?? "covered";
            return (sceneOrder[charaAt] ?? 1) <= (sceneOrder[bgAt] ?? 1);
          })();
        if (sceneHidesBeforeBg) hideSceneSprites();
        // CG（extra.cg 対象画像）の表示チェック
        const shown = cgShown(registry.get(s.name), s.args).shown.filter((c) => isCg?.(c.folder, c.image));
        if (shown.length > 0 && st.sprites.size > 0) {
          for (const rule of rules)
            if (rule.rule === "cg-without-sprites")
              push(rule, "rule-cg-with-sprites", file, s.line, `CG ${shown[0]!.image} を出すときに立ち絵（${[...st.sprites.keys()].join("、")}）が残っています`, `Sprites (${[...st.sprites.keys()].join(", ")}) are still shown when the CG ${shown[0]!.image} appears`, "CG の前に @chara-hide-all で立ち絵を消します", "Hide the sprites with @chara-hide-all before the CG");
        }
        if (s.name === "chara-hide-all") st.sprites.clear();
        if (sceneHides && !sceneHidesBeforeBg) hideSceneSprites();
        if (s.name === "chara-hide") {
          const who = argOf(registry, s.name, s.args, "who");
          if (who === null) st.sprites.clear();
          else st.sprites.delete(who);
        }
        if (s.name !== "chara") continue;
        const who = argOf(registry, s.name, s.args, "who");
        if (who === null) continue;
        const written = argOf(registry, s.name, s.args, "appearance");
        const before = st.sprites.get(who);
        const appearance = written ?? before ?? cast[who]?.defaultAppearance ?? "default";
        for (const rule of rules) {
          if (rule.rule === "appearance-change-while-shown" && before !== undefined && written !== null && written !== before)
            push(rule, "rule-appearance-change", file, s.line, `${who} を出したまま立ち絵セットを ${before} から ${written} に替えています`, `${who}'s appearance changes from ${before} to ${written} while shown`, "衣装替えは @chara-hide で消してから出し直します", "Hide the character with @chara-hide, then show it again");
          if (rule.rule === "no-pov-sprite" && typeof scene.pov === "string" && castName(who).includes(scene.pov) && !(rule.allow ?? []).includes(appearance))
            push(rule, "rule-pov-sprite", file, s.line, `シーン ${sceneName} の視点の人物（${scene.pov}）の立ち絵を出しています`, `The point-of-view character (${scene.pov}) of ${sceneName} is shown as a sprite`, "視点の人物の立ち絵は出しません（出すなら scenes の pov か決まりの allow を見直します）", "Don't show the narrator's sprite (or revise pov in scenes or the rule's allow)");
          if (rule.rule === "appearance-era") {
            const field = rule.field ?? "era";
            const want = typeof scene[field] === "string" ? (scene[field] as string) : null;
            const era = eraOf(appearance);
            const has = (e: string) => Object.keys(cast[who]?.appearances ?? {}).some((a) => eraOf(a) === e);
            if (want !== null && era !== want && has(want))
              push(rule, "rule-appearance-era", file, s.line, `シーン ${sceneName} は ${want} なのに、${who} を ${era ?? "時代の無い"} の立ち絵セット ${appearance} で出しています`, `${sceneName} is ${want}, but ${who} uses ${appearance} (${era ?? "no era"})`, `${who} の ${want} の立ち絵セットにします`, `Use ${who}'s ${want} appearance`);
            if (want === null && era !== null) {
              if (st.eras.size > 0 && !st.eras.has(era))
                push(rule, "rule-appearance-era", file, s.line, `一つのシーンに ${[...st.eras].join("、")} と ${era} の立ち絵セットを混ぜています（${who} の ${appearance}）`, `${[...st.eras].join(", ")} and ${era} appearances are mixed in one scene (${who}: ${appearance})`, "シーンを分けるか、scenes に時代を書きます", "Split the scene, or set the era in scenes");
              st.eras.add(era);
            }
          }
        }
        if (argOf(registry, s.name, s.args, "solo") === "true") st.sprites.clear();
        st.sprites.set(who, appearance);
      }
      return st;
    };
    walk(script.body, fresh());
  }
  return out;
}
