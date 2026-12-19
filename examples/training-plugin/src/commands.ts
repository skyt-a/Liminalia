import { d, defineCommandPlugin, PLUGIN_API_VERSION, t, withEnglish, type CommandDefinition } from "@liminalia/sdk";
import { buildOutcomes, evaluatePlanOutcome, MAX_STAMINA, type MenuData, type RouteTargets } from "./shared.ts";

const DATA_FILE = "training.json";
const STAMINA_VAR = "game.training_stamina";
const SCORE_VAR = "game.training_score";
const SKILL_VAR = "game.training_skill";

function readRoutes(args: Record<string, unknown>): RouteTargets {
  return {
    ...(args.great ? { great: String(args.great) } : {}),
    ...(args.exhausted ? { exhausted: String(args.exhausted) } : {}),
    ...(args.next ? { next: String(args.next) } : {}),
  };
}

const playCommand: CommandDefinition = {
  name: "training-play",
  summary: "複数枠の育成スケジュール画面を開き、確定した結果で体力と成長値を一括更新して分岐する",
  category: "screen",
  keywords: ["ミニゲーム", "育成", "スケジュール", "ゲージ"],
  positional: ["menu"],
  params: {
    menu: t.required(t.dataKey(DATA_FILE, "menus", "開くメニューの ID")),
    great: t.target("大成功（目標スコア達成かつ余力あり）のときのジャンプ先"),
    exhausted: t.target("疲労困憊（終了時の体力が 15 以下）のときのジャンプ先"),
    next: t.target("通常完了時（または個別指定を省略したとき）のジャンプ先"),
  },
  example: "@training-play default",
  waits: true,
  targets(args, data) {
    const raw = data(DATA_FILE) as MenuData | undefined;
    const list = buildOutcomes(raw, String(args.menu ?? ""), readRoutes(args), MAX_STAMINA)
      .map((o) => o.target)
      .filter((x): x is string => Boolean(x));
    return { targets: [...new Set(list)] };
  },
  autoplay: () => undefined,
  async run(args, ctx) {
    const raw = (await ctx.data(DATA_FILE)) as MenuData | undefined;
    const menuId = String(args.menu);
    const routes = readRoutes(args);
    const currentStamina = Number(ctx.state.game["training_stamina"] ?? MAX_STAMINA);
    const currentScore = Number(ctx.state.game["training_score"] ?? 0);
    const currentSkill = Number(ctx.state.game["training_skill"] ?? 0);
    const outcomes = buildOutcomes(raw, menuId, routes, currentStamina);
    if (outcomes.length === 0) return;

    ctx.resumeHere();
    const answer = await ctx.present({ ...args, currentStamina, currentScore, currentSkill }, true);
    const matched = Array.isArray(answer)
      ? evaluatePlanOutcome(raw, menuId, answer.map(String), currentStamina, routes)
      : typeof answer === "string"
        ? (outcomes.find((o) => o.id === answer) ?? null)
        : null;
    const chosen = await ctx.pick(
      outcomes.map((o) => ({ label: o.label, target: o.target, value: o })),
      matched,
    );
    if (!chosen) return;

    ctx.runtime.setVariable(STAMINA_VAR, chosen.endStamina);
    ctx.runtime.setVariable(SCORE_VAR, currentScore + chosen.scoreGain);
    ctx.runtime.setVariable(SKILL_VAR, currentSkill + chosen.skillGain);
    if (chosen.target) await ctx.runtime.jump(chosen.target);
  },
};

export default defineCommandPlugin({
  name: "training",
  apiVersion: PLUGIN_API_VERSION,
  commands: withEnglish([playCommand], {
    "training-play": {
      summary: "Open a multi-slot training schedule planner, commit stamina and stat gains atomically, and branch",
      params: {
        menu: "Menu ID to open",
        great: "Jump target on great success (goal score reached with stamina to spare)",
        exhausted: "Jump target when exhausted (ending stamina 15 or less)",
        next: "Jump target on normal completion (or fallback when great or exhausted is omitted)",
      },
      keywords: ["minigame", "training", "schedule", "gauge"],
    },
  }),
  variables: [STAMINA_VAR, SCORE_VAR, SKILL_VAR],
  data: [
    {
      file: DATA_FILE,
      title: "training スケジュール設定",
      titleEn: "training schedule menus",
      root: d.record({
        menus: d.map(
          d.record({
            title: d.string("見出し", { translate: true }),
            greatScore: d.int("大成功の目標スコア", { min: 1 }),
            slots: d.list(d.string("時間帯名", { translate: true }), "スケジュール枠"),
            actions: d.list(
              d.record(
                {
                  id: d.required(d.string("行動 ID")),
                  title: d.required(d.string("表示名", { translate: true })),
                  note: d.string("補足説明", { translate: true }),
                  staminaDelta: d.int("体力増減（負で消費、正で回復）"),
                  scoreGain: d.int("獲得成果"),
                  skillGain: d.int("獲得熟練"),
                  icon: d.asset("images", "アイコン画像"),
                  eventTarget: d.scene("個別イベント先"),
                },
                "行動",
                { title: "title" },
              ),
              "行動一覧",
              { key: "id", sortable: true },
            ),
          }),
        ),
      }),
    },
  ],
});
