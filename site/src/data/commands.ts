/**
 * コマンドリファレンス用のデータ定義（scripts/prepare.mjs が生成する reference.json）とサイト上の表示カテゴリ。
 * カテゴリ分けはサイト上の整理用であり、エンジン仕様の区分ではない。未分類のコマンドは「その他」にまとめる。
 */
import reference from "./reference.json";
import functions from "./functions.json";

export interface ParamType {
  kind: string;
  values?: string[];
  /** 文字列パラメータの入力補完候補（自由入力も可能）。 */
  suggest?: string[];
  folder?: string;
  min?: number;
  max?: number;
}
export interface Param {
  type: ParamType;
  required?: boolean;
  default?: string;
  doc?: string;
  /** パラメータ説明の英語文（エンジン定義の docEn）。 */
  docEn?: string;
}
export interface Command {
  name: string;
  summary: string;
  /** コマンド概要の英語文（エンジン定義の summaryEn）。 */
  summaryEn?: string;
  /** 使用例の英語コード（エンジン定義の exampleEn。未指定時は example を使用）。 */
  exampleEn?: string;
  /** 英語版リファレンスでの検索キーワード（エンジン定義の keywordsEn）。 */
  keywordsEn?: string[];
  positional: string[];
  params: Record<string, Param>;
  example?: string;
  waits?: boolean;
  ks?: string[];
  /** 提供元（組み込みの "core" または標準プラグインの "std"）。 */
  source: string;
}

export const CATEGORIES: { id: string; title: string; titleEn: string; names: string[] }[] = [
  { id: "message", title: "本文とメッセージウィンドウ", titleEn: "Text and the message window", names: ["window", "nvl", "vertical", "balloon", "clear", "text-speed", "text-speed-reset", "text-sound", "text-sound-off", "wait-click", "layer-text", "motion-text", "chat-open", "chat", "chat-close", "backlog-add"] },
  { id: "background", title: "背景と画像", titleEn: "Backgrounds and images", names: ["bg", "image", "free-image", "layer", "bg-place", "plane", "plane-hide", "bg-movie", "stop-bg-movie", "wait-bg-movie"] },
  { id: "chara", title: "立ち絵と顔", titleEn: "Sprites and faces", names: ["chara", "chara-hide", "chara-hide-all", "chara-config", "chara-move", "chara-shake", "chara-act", "chara-act-off", "face", "tone"] },
  { id: "effect", title: "演出", titleEn: "Effects", names: ["mask", "mask-off", "quake", "quake-decay", "camera", "reset-camera", "layer-camera", "reset-layer-camera", "wait-camera", "transition", "wait-transition", "effect", "effect-off", "filter", "filter-off", "blend", "blend-off", "blend-movie", "dof", "particles", "particles-off", "anim", "stop-anim", "wait-anim", "keyframe", "kanim", "stop-kanim", "freeze", "vibrate", "vibrate-stop", "movie", "peek"] },
  { id: "sound", title: "音とボイス", titleEn: "Sound and voice", names: ["bgm", "stop-bgm", "pause-bgm", "resume-bgm", "bgm-volume", "wait-bgm", "se", "stop-se", "pause-se", "resume-se", "se-volume", "wait-se", "voice", "voice-auto", "voice-auto-off", "stop-voice", "wait-voice"] },
  { id: "flow", title: "進行と時間", titleEn: "Flow and timing", names: ["wait", "stop", "sleep-game", "awake-game", "break-game", "checkpoint", "rollback", "clear-checkpoint", "clear-stack", "clear-vars"] },
  { id: "input", title: "入力とアイテム", titleEn: "Input and items", names: ["text-input", "dialog", "item-add", "item-remove", "item-select"] },
  { id: "system", title: "システム画面", titleEn: "System screens", names: ["auto", "skip", "open-screen", "menu-button", "shortcuts", "config", "fullscreen", "quit", "title-screen", "window-title", "open-url", "autosave", "autoload", "backlog", "presence"] },
  { id: "extra", title: "おまけと実績", titleEn: "Extras and achievements", names: ["cg-unlock", "replay-unlock", "replay-end", "glossary-unlock", "achieve"] },
  { id: "store", title: "配布と購入", titleEn: "Distribution and purchases", names: ["check-update", "purchase", "restore-purchases"] },
];

const groups = reference as unknown as { source: string; title: string; commands: Omit<Command, "source">[]; choiceOption?: Omit<Command, "source"> }[];

/**
 * TyranoScript タグから Liminalia コマンドへの対応表のうち、reference.json（コマンド定義側の ks フィールド）に未記載のもの。
 * インポート変換器（packages/ks-import/src/convert.ts の convertCommand）が実際にそのコマンドへ変換するタグのみを記載する
 * （パラメータ条件で複数コマンドに分岐するタグは双方に記載する。例: [changevol] は target に応じて @bgm-volume または @se-volume）。
 * 自動変換せず手動対応となるタグ（docs/tyrano-import.md の分類 c）は含めない。本体コマンド定義に ks が追加されたらここから削除する。
 */
const KS_FROM_IMPORT: Record<string, string[]> = {
  clear: ["cm", "er", "ct"],
  bg: ["bg"],
  chara: ["chara_show", "chara_mod", "tatie"],
  "chara-config": ["chara_config"],
  "chara-hide": ["chara_hide"],
  "chara-hide-all": ["chara_hide_all"],
  balloon: ["fuki_start", "fuki_stop", "tb_fuki_start", "tb_fuki_stop"],
  mask: ["mask"],
  "mask-off": ["mask_off"],
  window: ["tb_show_message_window", "tb_hide_message_window"],
  quake: ["quake"],
  camera: ["camera"],
  "reset-camera": ["reset_camera"],
  wait: ["wait"],
  "wait-click": ["l", "p"],
  "text-speed": ["delay", "nowait"],
  "text-speed-reset": ["delay", "resetdelay", "endnowait"],
  bgm: ["playbgm", "fadeinbgm", "xchgbgm"],
  "stop-bgm": ["stopbgm", "fadeoutbgm"],
  se: ["playse", "fadeinse"],
  "stop-se": ["stopse", "fadeoutse"],
  "pause-bgm": ["pausebgm"],
  "resume-bgm": ["resumebgm"],
  "pause-se": ["pausese"],
  "resume-se": ["resumese"],
  "bgm-volume": ["changevol", "bgmopt"],
  "se-volume": ["changevol", "seopt"],
  "wait-bgm": ["wbgm"],
  "wait-se": ["wse"],
  "voice-auto": ["voconfig", "vostart"],
  "voice-auto-off": ["vostop"],
  "cg-unlock": ["tb_cg"],
  "replay-unlock": ["tb_replay"],
  "text-input": ["edit"],
  dialog: ["dialog"],
  peek: ["hidemessage"],
  vertical: ["position"],
  auto: ["autostart", "autostop"],
  skip: ["skipstart", "skipstop", "cancelskip"],
  "open-screen": ["showsave", "showload", "showlog", "showmenu"],
  "menu-button": ["showmenubutton", "hidemenubutton"],
  shortcuts: ["start_keyconfig", "stop_keyconfig", "tb_keyconfig"],
  autosave: ["autosave"],
  autoload: ["autoload"],
  backlog: ["nolog", "endnolog"],
  "backlog-add": ["pushlog"],
  config: ["configdelay", "autoconfig", "bgmopt", "seopt"],
  fullscreen: ["screen_full"],
  quit: ["close"],
  "window-title": ["title"],
  "open-url": ["web"],
  "clear-vars": ["clearvar", "clearsysvar"],
  "clear-stack": ["clearstack"],
  "sleep-game": ["sleepgame"],
  "awake-game": ["awakegame"],
  "break-game": ["breakgame"],
  checkpoint: ["checkpoint"],
  rollback: ["rollback"],
  "clear-checkpoint": ["clear_checkpoint"],
  html: ["html"],
};

export const COMMANDS: Command[] = groups.flatMap((g) =>
  g.commands.map((c) => {
    const ks = [...new Set([...(c.ks ?? []), ...(KS_FROM_IMPORT[c.name] ?? [])])];
    return { ...c, ks, source: g.source };
  }),
);
export const CHOICE_OPTION = groups.find((g) => g.choiceOption)?.choiceOption ?? null;
export const FUNCTIONS = functions as { name: string; usage: string[]; doc: string; usageEn: string[]; docEn: string }[];

/** カテゴリ別にグループ化したコマンド一覧を返す（CATEGORIES 未登録のコマンドは「その他」に追加）。 */
export function byCategory(): { id: string; title: string; titleEn: string; commands: Command[] }[] {
  const listed = new Set(CATEGORIES.flatMap((c) => c.names));
  const out = CATEGORIES.map((c) => ({ id: c.id, title: c.title, titleEn: c.titleEn, commands: c.names.map((n) => COMMANDS.find((x) => x.name === n)).filter((x): x is Command => !!x) }));
  const rest = COMMANDS.filter((c) => !listed.has(c.name));
  if (rest.length > 0) out.push({ id: "other", title: "その他", titleEn: "Other", commands: rest });
  return out.filter((c) => c.commands.length > 0);
}

/** パラメータ型の表示文字列を返す（英語表示時は typeTextEn に委譲）。 */
export function typeText(t: ParamType, lang: "ja" | "en" = "ja"): string {
  if (lang === "en") return typeTextEn(t);
  switch (t.kind) {
    case "enum":
      return (t.values ?? []).join(" / ");
    case "asset":
      return `素材（${t.folder ?? ""}）`;
    case "duration":
      return "時間（300ms、1.5s）";
    case "bool":
      return "true / false";
    case "int":
    case "number":
      return `${t.kind === "int" ? "整数" : "数値"}${t.min !== undefined || t.max !== undefined ? `（${t.min ?? ""}〜${t.max ?? ""}）` : ""}`;
    case "cast":
      return "キャラクター";
    case "variant":
      return "差分";
    case "appearance":
      return "立ち絵セット";
    case "position":
      return "立ち位置";
    case "target":
      return "ジャンプ先（ファイル#ラベル）";
    case "variable":
      return "変数（game.x など）";
    case "condition":
      return "条件式";
    case "color":
      return "色（#rrggbb）";
    case "string":
      return t.suggest ? `文字列（${t.suggest.join(" / ")} など）` : "文字列";
    default:
      return t.kind;
  }
}

function typeTextEn(t: ParamType): string {
  switch (t.kind) {
    case "enum":
      return (t.values ?? []).join(" / ");
    case "asset":
      return `Asset (${t.folder ?? ""})`;
    case "duration":
      return "Time (300ms, 1.5s)";
    case "bool":
      return "true / false";
    case "int":
    case "number":
      return `${t.kind === "int" ? "Integer" : "Number"}${t.min !== undefined && t.max !== undefined ? ` (${t.min} to ${t.max})` : t.min !== undefined ? ` (${t.min} or more)` : t.max !== undefined ? ` (up to ${t.max})` : ""}`;
    case "cast":
      return "Character";
    case "variant":
      return "Variant";
    case "appearance":
      return "Sprite set";
    case "position":
      return "Position";
    case "target":
      return "Jump target (file#label)";
    case "variable":
      return "Variable (game.x and so on)";
    case "condition":
      return "Condition expression";
    case "color":
      return "Color (#rrggbb)";
    case "string":
      return t.suggest ? `Text (such as ${t.suggest.join(" / ")})` : "Text";
    default:
      return t.kind;
  }
}
