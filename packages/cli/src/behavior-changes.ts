/**
 * デフォルトの見た目や挙動の変更一覧（CHANGELOG の「要対応」のうち、従来の挙動を維持できる項目）。
 * lim migrate --keep-behavior がプロジェクトのフォーマットバージョン（liminalia.json の format）以降の変更を抽出し、
 * 従来の挙動を維持するための設定を liminalia.json に書き込む。
 *
 * - before: この format バージョン未満（または format 未指定）のプロジェクトが対象になる。format 2 は 0.1.18、3 は 0.2.0、4 は 0.6.0 で導入された。
 *   0.1.19〜0.1.21 の変更は format 2 の期間中に入ったため、format 2 のプロジェクトが変更前に作成されたかは判別できないことから before: 3 とする。
 *   同様に 0.2.1〜0.5.x の変更も before: 4 として扱う。
 * - keep: 従来の挙動を維持するための設定（liminalia.json に書き込むキーパスと値）を返す関数。既に明示設定済みの場合やプロジェクトに該当しない場合は null を返す。
 *   設定だけで戻せない変更は keep を持たず、manual に手動対応の手順を記述する。
 * 項目を追加した際は、CHANGELOG の「要対応」および docs/design/format.md の「lim migrate」の表（日本語・英語）にも追記すること。
 */

/** パース済みの liminalia.json とプロジェクト内の全シナリオテキスト。 */
export interface BehaviorContext {
  config: Record<string, unknown>;
  /** シナリオファイル名から本文テキストへのマップ。 */
  scripts: ReadonlyMap<string, string>;
}

export interface BehaviorChange {
  id: string;
  /** 挙動が変更されたエンジンのバージョン。 */
  version: string;
  /** この format バージョン未満のプロジェクトに影響する。 */
  before: number;
  ja: string;
  en: string;
  keep?: (c: BehaviorContext) => { path: string[]; value: unknown } | null;
  /** 設定だけでは戻せない項目について、従来の挙動に近づけるための手動手順。 */
  manual?: { ja: string; en: string };
}

/** ネストしたオブジェクトからキーパスに対応する値を取得する（存在しない場合は undefined）。 */
export function valueAt(json: unknown, path: readonly string[]): unknown {
  let v: unknown = json;
  for (const k of path) {
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

/** ネストしたオブジェクトのキーパスに値を設定する（途中のオブジェクトは自動生成し、非オブジェクト値が既にある場合は上書きせず false を返す）。 */
export function setAt(json: Record<string, unknown>, path: readonly string[], value: unknown): boolean {
  let at = json;
  for (const k of path.slice(0, -1)) {
    const next = at[k];
    if (next === undefined) at = at[k] = {} as Record<string, unknown>;
    else if (next && typeof next === "object" && !Array.isArray(next)) at = next as Record<string, unknown>;
    else return false;
  }
  at[path.at(-1)!] = value;
  return true;
}

/** 指定したキーパスが未設定の場合のみ、その設定値を提案するヘルパー。 */
const unless = (path: string[], value: unknown) => (c: BehaviorContext) => (valueAt(c.config, path) === undefined ? { path, value } : null);

/** シナリオ内にエンディング指定（ending= または title= パラメータ付きの @title-screen コマンド）が含まれるか簡易判定する。 */
const hasEnding = (c: BehaviorContext) => [...c.scripts.values()].some((t) => /^\s*@title-screen\b.*\b(?:ending|title)=/m.test(t));

/** 0.2.0 より前のエンディング画面タイトルのデフォルトフォント。 */
const OLD_ENDING_FONT = '"Hiragino Mincho ProN", "Yu Mincho", serif';

export const BEHAVIOR_CHANGES: readonly BehaviorChange[] = [
  {
    id: "line-break",
    version: "0.1.18",
    before: 2,
    ja: "日本語と中国語の本文は、ui.text.lineBreak を書かなければ strict で折り返す（行頭に小さい「ッ」や「ー」を置かない）",
    en: "Japanese and Chinese text wraps with strict line breaking when ui.text.lineBreak isn't set (no small kana or long vowel marks at the start of a line)",
    keep: (c) => {
      const langs = Array.isArray(c.config.languages) && c.config.languages.length > 0 ? c.config.languages : ["ja"];
      if (!langs.some((l) => typeof l === "string" && /^(?:ja|zh)\b/.test(l))) return null;
      return unless(["ui", "text", "lineBreak"], "auto")(c);
    },
  },
  {
    id: "chara-swap",
    version: "0.1.18",
    before: 2,
    ja: "同じ立ち位置に別の人物を出すときは、前の人物が消えてから出す（@chara swap=after が既定）",
    en: "When another character appears in the same position, the previous one leaves first (@chara swap=after is the default)",
    keep: unless(["commandDefaults", "chara", "swap"], "cross"),
  },
  {
    id: "chara-keep-text",
    version: "0.1.18",
    before: 2,
    ja: "wait=true の @chara で次の人物の出を待つ間、前の話者の名前欄と本文を消す（0.4.1 からは、ページを送ったあとの最初の命令でも消すので、残すには page-keep-text も要る）",
    en: "While @chara with wait=true waits for the next character to appear, the previous speaker's name box and text are cleared (since 0.4.1 they're also cleared at the first command after a page, so keeping them also needs page-keep-text)",
    keep: unless(["ui", "chara", "keepText"], true),
  },
  {
    id: "movie-skip",
    version: "0.1.18",
    before: 2,
    ja: "スキップ中に来た、skip を書いていない初めての @movie は流す",
    en: "During skip, a first-time @movie without skip is played",
    manual: { ja: "飛ばしてよい @movie に skip=true を書きます", en: "Write skip=true on each @movie that may be skipped" },
  },
  {
    id: "voice-overlap",
    version: "0.1.18",
    before: 2,
    ja: "同じ台詞の前に話者かチャンネルの違う @voice を二つ書くと、二つを同時に鳴らす",
    en: "Two @voice lines with different speakers or channels before the same line play at the same time",
    manual: { ja: "後の @voice だけを鳴らすなら、前の @voice を消します", en: "To play only the later @voice, remove the earlier one" },
  },
  {
    id: "bgm-filter",
    version: "0.1.18",
    before: 2,
    ja: "鳴っている同じ曲への @bgm は、フィルターを掛け直す（書かなければ外す）",
    en: "@bgm for the same track that's already playing sets the filter again (removes it if none is written)",
    manual: { ja: "フィルターを残すなら、その @bgm にも同じ filter を書きます", en: "To keep the filter, write the same filter on that @bgm too" },
  },
  {
    id: "choice-position",
    version: "0.1.21",
    before: 3,
    ja: "選択肢は、立ち絵の顔に重なるときだけ、重ならない高さへずらす（ui.choice.position が avoid-faces）",
    en: "Choices move to a height that doesn't cover the sprites' faces only when they would (ui.choice.position is avoid-faces)",
    keep: (c) => (valueAt(c.config, ["ui", "choice", "y"]) !== undefined ? null : unless(["ui", "choice", "position"], "center")(c)),
  },
  {
    id: "ending-card",
    version: "0.1.21",
    before: 3,
    ja: "@title-screen ending= で終えると、結末の名前と終わりの表記を出し、押すのを待ってからタイトルへ戻る",
    en: "Ending with @title-screen ending= shows the ending's name and an end mark, and waits for a press before going back to the title",
    keep: (c) => (hasEnding(c) ? unless(["commandDefaults", "title-screen", "card"], "false")(c) : null),
  },
  {
    id: "ending-font",
    version: "0.2.0",
    before: 3,
    ja: "結末の名前の画面の書体は、ui.ending.font を書かなければ本文の書体（ui.text.font）に合う",
    en: "The font of the ending name screen follows the text font (ui.text.font) when ui.ending.font isn't set",
    keep: (c) => (hasEnding(c) && valueAt(c.config, ["ui", "text", "font"]) !== undefined ? unless(["ui", "ending", "font"], OLD_ENDING_FONT)(c) : null),
  },
  {
    id: "system-colors",
    version: "0.2.0",
    before: 3,
    ja: "ui.system に色を書いた作品では、確かめと入力の枠、通知、短い知らせの色が ui.system の色に合う",
    en: "In projects that set colors in ui.system, the dialog and input boxes, notifications and short notices follow those colors",
    manual: {
      ja: "前の暗い色に戻すなら、作品の CSS で .lm-notice、.lm-panel-buttons button、.lm-sys > .lm-toast の背景と文字の色を決めます（CHANGELOG 0.2.0）",
      en: "To go back to the old dark colors, set the background and text colors of .lm-notice, .lm-panel-buttons button and .lm-sys > .lm-toast in the project's CSS (CHANGELOG 0.2.0)",
    },
  },
  {
    id: "page-keep-text",
    version: "0.4.1",
    before: 4,
    ja: "クリックでページを送ったあと、最初の命令（背景、立ち絵、待つなど）で前のページの名前と本文を消す（枠は残す）",
    en: "After a click turns the page, the first command (a background, a sprite, a wait, and so on) clears the previous page's name and text (the box stays)",
    keep: unless(["ui", "message", "keepText"], true),
  },
  {
    id: "reduce-motion",
    version: "0.5.0",
    before: 4,
    ja: "コンフィグの「画面効果」（標準／控えめ）をなくした。文字の動き、@effect、揺れる立ち絵、パーティクルなどはいつも動く。「画面の揺れ」と「光の点滅」は残る",
    en: "The \"Screen effects\" (standard / reduced) setting was removed. Text effects, @effect, swaying sprites, particles and so on always move. \"Screen shake\" and \"Flashing\" remain",
    manual: {
      ja: "ctx.reduceMotion を見ていたプラグインと、lm-reduce-motion を見ていた作品の CSS は、その分岐を消します（揺れは ctx.reduceShake、点滅は ctx.reduceFlash）",
      en: "Remove the branches in plugins that read ctx.reduceMotion and in project CSS that used lm-reduce-motion (shake is ctx.reduceShake, flashing is ctx.reduceFlash)",
    },
  },
];

/** 対象プロジェクトに該当する挙動変更（プロジェクトの format バージョン以降の変更で、かつ影響があるもの）。 */
export interface BehaviorCandidate {
  id: string;
  version: string;
  text: { ja: string; en: string };
  /** 従来の挙動を維持するための設定（未定義の場合は設定による維持不可）。 */
  setting?: { path: string[]; value: unknown };
  manual?: { ja: string; en: string };
  /** 設定が既に適用済み（または今回書き込まれた）かどうか。 */
  kept: boolean;
}

/** プロジェクトの format バージョン（未指定・非数値は 1 扱い）以降の変更から、そのプロジェクトに影響する候補一覧を返す。 */
export function behaviorCandidates(format: number | null, c: BehaviorContext): BehaviorCandidate[] {
  const from = format ?? 1;
  const out: BehaviorCandidate[] = [];
  for (const b of BEHAVIOR_CHANGES) {
    if (from >= b.before) continue;
    if (b.keep) {
      const setting = b.keep(c);
      if (!setting) continue;
      out.push({ id: b.id, version: b.version, text: { ja: b.ja, en: b.en }, setting, kept: false });
    } else out.push({ id: b.id, version: b.version, text: { ja: b.ja, en: b.en }, ...(b.manual ? { manual: b.manual } : {}), kept: false });
  }
  return out;
}
