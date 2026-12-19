import type { Args, CommandContext } from "./runtime.ts";
import { filterArg, voiceFilterFor, type StageState, type VoiceCue } from "./state.ts";
import { EvalError, type Scope } from "./value.ts";

/**
 * プレイヤー操作・システム連携・音声制御に関わる組み込みコマンドの実装（コマンド仕様は @liminalia/lang の registry-play.ts）。
 * システム画面の操作要求はランタイム状態を更新して Host 側へイベントを通知するのみで、実際の UI 制御は Host 側に委ねる。
 */

const s = (v: unknown) => String(v ?? "");
const n = (v: unknown) => Number(v ?? 0);
const b = (v: unknown) => v === true;

const ui = (stage: StageState) => (stage.ui ??= { menuButton: true, shortcuts: true, backlog: true });

/** channel 未指定時は現在ループ再生中の全 SE チャンネルを対象にする。 */
const channels = (stage: StageState, channel: unknown) => (channel === undefined ? Object.keys(stage.loopingSe) : [s(channel)]);

const clear = (scope: Scope) => {
  for (const key of Object.keys(scope)) delete scope[key];
};

/** 所持アイテム数を保持する内部マップを取得する（シナリオの式からは直接参照できない予約キー `@items`、@liminalia/lang の ITEMS_KEY）。 */
const items = (game: Scope): Scope => {
  const v = game["@items"];
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Scope;
  return (game["@items"] = {});
};

export const PLAY_HANDLERS: Record<string, (args: Args, ctx: CommandContext) => unknown> = {
  // ---- アイテム管理 ----
  "item-add": (a, ctx) => {
    const bag = items(ctx.state.game);
    const key = s(a.item);
    bag[key] = (typeof bag[key] === "number" ? (bag[key] as number) : 0) + Math.max(1, n(a.count ?? 1));
    ctx.runtime.variablesChanged("game.@items");
    return ctx.present(a, false);
  },
  "item-remove": (a, ctx) => {
    const bag = items(ctx.state.game);
    const key = s(a.item);
    const left = a.count === undefined ? 0 : (typeof bag[key] === "number" ? (bag[key] as number) : 0) - n(a.count);
    if (left > 0) bag[key] = left;
    else delete bag[key];
    ctx.runtime.variablesChanged("game.@items");
    return ctx.present(a, false);
  },
  "item-select": async (a, ctx) => {
    ctx.resumeHere();
    // Host 側は選択されたアイテム ID（キャンセル時は null）を返す。ヘッドレス実行時は未選択（空文字列）とする
    const value = await ctx.present(a, true);
    if (ctx.signal.aborted) return;
    ctx.runtime.setVariable(s(a.variable), typeof value === "string" ? value : "");
  },
  // ---- システム画面・進行制御 ----
  auto: (a, ctx) => ctx.present(a, false),
  skip: (a, ctx) => ctx.present(a, false),
  // 開いたセーブ画面で保存された場合、ロード時は画面を再表示せず次のコマンドから再開させる
  "open-screen": (a, ctx) => ctx.present(a, true),
  "menu-button": (a, ctx) => {
    ui(ctx.state.stage).menuButton = a.mode === "show";
    return ctx.present(a, false);
  },
  shortcuts: (a, ctx) => {
    ui(ctx.state.stage).shortcuts = a.mode === "on";
    return ctx.present(a, false);
  },
  config: (a, ctx) => ctx.present(a, false),
  fullscreen: (a, ctx) => ctx.present(a, false),
  quit: (a, ctx) => ctx.present(a, true),
  // Host 側へタイトル遷移を通知したあとランタイム実行を停止する
  "title-screen": async (a, ctx) => {
    await ctx.present(a, false);
    ctx.runtime.stop();
  },
  "window-title": (a, ctx) => ctx.present(a, false),
  presence: (a, ctx) => ctx.present(a, false),
  "open-url": (a, ctx) => ctx.present(a, false),
  autosave: (a, ctx) => ctx.present(a, true),
  autoload: (a, ctx) => ctx.present(a, true),
  backlog: (a, ctx) => {
    ui(ctx.state.stage).backlog = a.mode === "on";
    return ctx.present(a, false);
  },
  "backlog-add": (a, ctx) => ctx.present(a, false),
  // アクセシビリティ用の情景説明（Host 側でスクリーンリーダーや TTS 読み上げに渡す）
  describe: (a, ctx) => ctx.present(a, false),

  // ---- BGM・SE 制御 ----
  "pause-bgm": async (a, ctx) => {
    const bgm = ctx.state.stage.bgm;
    if (bgm) {
      bgm.paused = true;
      if (bgm.position !== undefined) {
        bgm.pausedAt = bgm.position;
        delete bgm.position;
      }
    }
    const position = await ctx.present(a, false);
    if (bgm && typeof position === "number" && Number.isFinite(position) && position >= 0) bgm.pausedAt = position;
  },
  "resume-bgm": async (a, ctx) => {
    const bgm = ctx.state.stage.bgm;
    if (bgm) delete bgm.paused;
    await ctx.present(a, false);
    if (bgm) delete bgm.pausedAt;
  },
  "pause-se": (a, ctx) => {
    for (const c of channels(ctx.state.stage, a.channel)) {
      const se = ctx.state.stage.loopingSe[c];
      if (se) se.paused = true;
    }
    return ctx.present(a, false);
  },
  "resume-se": (a, ctx) => {
    for (const c of channels(ctx.state.stage, a.channel)) delete ctx.state.stage.loopingSe[c]?.paused;
    return ctx.present(a, false);
  },
  "bgm-volume": (a, ctx) => {
    if (ctx.state.stage.bgm) ctx.state.stage.bgm.volume = n(a.volume);
    return ctx.present(a, false);
  },
  "se-volume": (a, ctx) => {
    for (const c of channels(ctx.state.stage, a.channel)) {
      const se = ctx.state.stage.loopingSe[c];
      if (se) se.volume = n(a.volume);
    }
    return ctx.present(a, false);
  },
  "wait-bgm": (a, ctx) => ctx.present(a, true),
  "wait-se": (a, ctx) => ctx.present(a, true),

  // ---- ボイス制御 ----
  voice: (a, ctx) => {
    const cue: VoiceCue = {
      file: s(a.file),
      volume: n(a.volume),
      folder: s(a.folder),
      ...(typeof a.caption === "string" && a.caption !== "" ? { caption: a.caption } : {}),
      ...(typeof a.channel === "number" && a.channel !== 1 ? { channel: a.channel } : {}),
      ...(typeof a.who === "string" && a.who !== "" ? { who: a.who } : {}),
      // filter=none 明示時は `@voice-filter` で継続適用中のフィルターもこのボイスに限り無効化する
      ...(typeof a.filter === "string" ? { filter: filterArg(a) } : {}),
    };
    // 台詞ページの出力中（インライン実行）であれば即時再生する（フィルターは個別指定を優先し、未指定なら @voice-filter の設定を適用）
    if (ctx.runtime.speaking) {
      const who = cue.who ?? ctx.runtime.speakerNow ?? null;
      const filter = cue.filter !== undefined ? cue.filter : voiceFilterFor(ctx.state.stage, who);
      return ctx.present({ ...a, ...(filter ? { filter: filter.type, "filter-strength": filter.strength } : { filter: "none" }) }, false);
    }
    // 台詞行の前に置かれた `@voice` は次の台詞ページで再生する。話者やチャンネルが異なる `@voice` は同時再生キューに積み、
    // 同一話者かつ同一チャンネルの指定があれば上書きする（再生時にチャンネルが競合した場合は空きチャンネルへ振り替える）
    const voice = (ctx.state.stage.voice ??= {});
    const slots = voice.next ? [voice.next, ...(voice.next.also ?? [])] : [];
    // who 省略時は次の台詞の話者枠として扱う（who 省略同士は同一枠で上書きし、who 明示分とは別枠にする）
    const slot = (c: VoiceCue) => `${c.channel ?? 1} ${c.who ?? ""}`;
    const at = slots.findIndex((x) => slot(x) === slot(cue));
    if (at >= 0) slots[at] = cue;
    else slots.push(cue);
    const [main, ...also] = slots;
    voice.next = also.length > 0 ? { ...main!, also } : main!;
  },
  "voice-filter": (a, ctx) => {
    const filters = (ctx.state.stage.voiceFilter ??= {});
    const who = typeof a.who === "string" ? a.who : "";
    const filter = filterArg(a);
    if (filter) filters[who] = filter;
    else delete filters[who];
    if (Object.keys(filters).length === 0) delete ctx.state.stage.voiceFilter;
    // 現在再生中のボイスにも即座にフィルターを反映させるため Host 側へ通知する
    return ctx.present(a, false);
  },
  "voice-auto": (a, ctx) => {
    const auto = ((ctx.state.stage.voice ??= {}).auto ??= {});
    if (a.pattern !== undefined) {
      // 自動ボイス連番のパターンを新規設定する
      if (a.who === undefined) throw new EvalError("@voice-auto で pattern を書くときは話者も書きます");
      auto[s(a.who)] = { pattern: s(a.pattern), next: a.next === undefined ? 1 : n(a.next), volume: n(a.volume), folder: s(a.folder), ...(b(a.start) ? {} : { off: true }) };
      return;
    }
    // 停止中の自動ボイス連番を再開する（カウンタは維持し、next 指定時のみその番号へ更新）
    if (a.who !== undefined && !auto[s(a.who)]) throw new EvalError(`@voice-auto ${s(a.who)} の設定がありません（pattern を書いて設定します）`);
    for (const t of a.who === undefined ? Object.values(auto) : [auto[s(a.who)]!]) {
      delete t.off;
      if (a.next !== undefined) t.next = n(a.next);
    }
  },
  "voice-auto-off": (a, ctx) => {
    const auto = ctx.state.stage.voice?.auto ?? {};
    for (const t of a.who === undefined ? Object.values(auto) : [auto[s(a.who)]]) if (t) t.off = true;
  },
  "stop-voice": (a, ctx) => ctx.present(a, false),
  "wait-voice": (a, ctx) => ctx.present(a, true),

  // ---- 入力ダイアログ・確認画面 ----
  "text-input": async (a, ctx) => {
    ctx.resumeHere();
    const value = await ctx.present(a, true);
    if (ctx.signal.aborted) return;
    ctx.runtime.setVariable(s(a.variable), typeof value === "string" ? value : s(a.initial));
  },
  dialog: async (a, ctx) => {
    ctx.resumeHere();
    // Host 側は confirm なら boolean、input なら入力文字列（キャンセル時は null）を返す。ヘッドレス実行時は OK 扱いとする
    const value = await ctx.present(a, true);
    if (ctx.signal.aborted) return;
    let ok = value !== false && value !== null;
    if (a.type === "input" && ok) {
      if (a.variable !== undefined) ctx.runtime.setVariable(s(a.variable), typeof value === "string" ? value : "");
    }
    if (a.type === "alert") ok = true;
    const target = ok ? a.target : a["cancel-target"];
    if (target !== undefined) await ctx.runtime.jump(s(target));
  },
  peek: (a, ctx) => ctx.present(a, true),

  // ---- 変数操作・進行ロック・実績・ストア連携 ----
  "clear-vars": (a, ctx) => {
    const scope = s(a.scope);
    if (scope === "game" || scope === "all") clear(ctx.state.game);
    if (scope === "system" || scope === "all") clear(ctx.runtime.system);
    if (scope === "temp" || scope === "all") clear(ctx.state.temp);
    ctx.runtime.variablesChanged(...(scope === "all" ? ["game", "system", "temp"] : [scope]));
  },
  "clear-stack": (_a, ctx) => {
    ctx.state.callStack.length = 0;
  },
  "sleep-game": async (a, ctx) => {
    ctx.state.sleep = ctx.runtime.snapshot();
    await ctx.present(a, false);
    await ctx.runtime.jump(s(a.target));
  },
  "awake-game": async (a, ctx) => {
    const sleep = ctx.state.sleep;
    if (!sleep) return;
    ctx.state.sleep = null;
    await ctx.runtime.restoreSnapshot(sleep, { keepVariables: b(a["keep-variables"]), keepBgm: b(a["keep-bgm"]) });
  },
  "break-game": (_a, ctx) => {
    ctx.state.sleep = null;
  },
  checkpoint: (a, ctx) => {
    (ctx.state.checkpoints ??= {})[s(a.name)] = ctx.runtime.snapshot();
  },
  rollback: async (a, ctx) => {
    const snapshot = ctx.state.checkpoints?.[s(a.name)];
    if (!snapshot) throw new EvalError(`@checkpoint ${s(a.name)} はまだ記録されていません`);
    await ctx.runtime.restoreSnapshot(snapshot, { keepVariables: b(a["keep-variables"]), keepBgm: b(a["keep-bgm"]) });
  },
  "clear-checkpoint": (a, ctx) => {
    if (a.name === undefined) ctx.state.checkpoints = {};
    else delete ctx.state.checkpoints?.[s(a.name)];
  },
  "glossary-unlock": (a, ctx) => {
    const unlocked = (ctx.runtime.system.glossary_unlocked ??= {}) as Record<string, true>;
    unlocked[s(a.id)] = true;
  },
  "replay-unlock": (a, ctx) => {
    const unlocked = (ctx.runtime.system.replay_unlocked ??= {}) as Record<string, true>;
    unlocked[s(a.id)] = true;
  },
  "replay-end": (a, ctx) => ctx.present(a, false),
  achieve: (a, ctx) => {
    const unlocked = (ctx.runtime.system.achievements ??= {}) as Record<string, string>;
    // 未解放の実績を初めて達成したときのみ Host 側へ通知する
    if (unlocked[s(a.id)]) return;
    unlocked[s(a.id)] = new Date(ctx.state.clock.ms).toISOString();
    return ctx.present(a, false);
  },
  // 進捗カウント型実績: 累積値をシステム変数 achievement_progress に記録し、目標値（extra.achievements の goal）に達したら実績を解除する。
  // Host 側には id、現在値、目標値、および今回解除されたか（unlocked）を渡す（Steam 等の外部実績進捗 API 連携用）
  "achieve-progress": (a, ctx) => {
    const id = s(a.id);
    const progress = (ctx.runtime.system.achievement_progress ??= {}) as Record<string, number>;
    const now = typeof progress[id] === "number" ? progress[id] : 0;
    const next = Math.max(0, typeof a.set === "number" ? Math.max(now, a.set) : now + (typeof a.add === "number" ? a.add : 1));
    if (next === now) return;
    progress[id] = next;
    const goal = ctx.runtime.achievementGoals[id];
    const unlocked = (ctx.runtime.system.achievements ??= {}) as Record<string, string>;
    let reached = false;
    if (goal !== undefined && next >= goal && !unlocked[id]) {
      unlocked[id] = new Date(ctx.state.clock.ms).toISOString();
      reached = true;
    }
    return ctx.present({ id, value: next, ...(goal !== undefined ? { goal } : {}), unlocked: reached }, false);
  },
  // アプリ更新を確認し、ユーザーへの確認ダイアログが完了するまで待機する（デスクトップ版で build.update 設定時のみ Host 側が実行）
  "check-update": (a, ctx) => ctx.present(a, true),
  // 購入画面が閉じるまで待機する（購入済みアイテムは Host 側が system.purchases に記録する）
  purchase: (a, ctx) => ctx.present(a, true),
  "restore-purchases": (a, ctx) => ctx.present(a, true),
};
