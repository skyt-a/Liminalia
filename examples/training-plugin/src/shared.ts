/** ./commands（Node とブラウザ）と ./web（ブラウザ）が共有するスケジュール試算と結果分岐の純粋ロジック。DOM API は読み込まない。 */
export const MAX_STAMINA = 100;
export const EXHAUSTED_STAMINA = 15;
export const DEFAULT_GREAT_SCORE = 60;
export const DEFAULT_SLOTS = ["朝", "昼", "夜"] as const;

export type PlanRank = "great" | "normal" | "exhausted";

export interface ActionItem {
  id: string;
  title: string;
  note?: string;
  staminaDelta: number;
  scoreGain: number;
  skillGain?: number;
  icon?: string;
  eventTarget?: string;
}

export interface MenuConfig {
  title?: string;
  slots?: string[];
  greatScore?: number;
  actions: ActionItem[];
}

export interface MenuData {
  menus?: Record<string, MenuConfig>;
}

export interface RouteTargets {
  great?: string;
  exhausted?: string;
  next?: string;
}

/** openScreen の key に保存される途中セーブ用の画面状態（編成途中の複数コマと選択枠をそのまま復元できる）。 */
export type ScreenState = {
  plan: (string | null)[];
  activeSlot: number;
};

export interface SlotStep {
  slotLabel: string;
  action: ActionItem | null;
  beforeStamina: number;
  afterStamina: number;
  overdrawn: boolean;
}

export interface PlanSimulation {
  steps: SlotStep[];
  filledCount: number;
  complete: boolean;
  overdrawn: boolean;
  endStamina: number;
  staminaChange: number;
  scoreGain: number;
  skillGain: number;
  greatScore: number;
  rank: PlanRank;
  eventTarget: string | null;
}

export interface Outcome {
  id: string;
  rank: PlanRank;
  label: string;
  target: string | null;
  plan: string[];
  endStamina: number;
  scoreGain: number;
  skillGain: number;
}

export function menuSlots(menu: MenuConfig | undefined): string[] {
  return menu?.slots && menu.slots.length > 0 ? menu.slots : [...DEFAULT_SLOTS];
}

export function normalizePlan(plan: readonly (string | null)[] | undefined, slotCount: number): (string | null)[] {
  return Array.from({ length: slotCount }, (_, i) => plan?.[i] ?? null);
}

export function rankLabel(rank: PlanRank): string {
  if (rank === "great") return "大成功";
  if (rank === "exhausted") return "疲労困憊";
  return "通常達成";
}

export function resolveTarget(rank: PlanRank, eventTarget: string | null, routes: RouteTargets): string | null {
  if (eventTarget) return eventTarget;
  if (rank === "great") return routes.great || routes.next || null;
  if (rank === "exhausted") return routes.exhausted || routes.next || null;
  return routes.next || null;
}

export function simulatePlan(menu: MenuConfig, rawPlan: readonly (string | null)[], startStamina: number): PlanSimulation {
  const slots = menuSlots(menu);
  const plan = normalizePlan(rawPlan, slots.length);
  const byId = new Map(menu.actions.map((a) => [a.id, a]));
  let stamina = Math.max(0, Math.min(MAX_STAMINA, startStamina));
  let scoreGain = 0;
  let skillGain = 0;
  let filledCount = 0;
  let overdrawn = false;
  let eventTarget: string | null = null;
  const steps: SlotStep[] = [];

  for (let i = 0; i < slots.length; i++) {
    const id = plan[i];
    const act = id ? (byId.get(id) ?? null) : null;
    const beforeStamina = stamina;
    let stepOver = false;
    if (act) {
      filledCount++;
      const rawNext = stamina + Number(act.staminaDelta ?? 0);
      if (rawNext < 0) {
        stepOver = true;
        overdrawn = true;
      }
      stamina = Math.max(0, Math.min(MAX_STAMINA, rawNext));
      scoreGain += Number(act.scoreGain ?? 0);
      skillGain += Number(act.skillGain ?? 0);
      if (act.eventTarget && !eventTarget) eventTarget = act.eventTarget;
    }
    steps.push({ slotLabel: slots[i]!, action: act, beforeStamina, afterStamina: stamina, overdrawn: stepOver });
  }

  const greatScore = Number(menu.greatScore ?? DEFAULT_GREAT_SCORE);
  const rank: PlanRank = stamina <= EXHAUSTED_STAMINA ? "exhausted" : scoreGain >= greatScore ? "great" : "normal";
  return {
    steps,
    filledCount,
    complete: filledCount === slots.length && slots.length > 0,
    overdrawn,
    endStamina: stamina,
    staminaChange: stamina - Math.max(0, Math.min(MAX_STAMINA, startStamina)),
    scoreGain,
    skillGain,
    greatScore,
    rank,
    eventTarget,
  };
}

export function isActionAffordable(
  menu: MenuConfig,
  rawPlan: readonly (string | null)[],
  slotIndex: number,
  actionId: string,
  startStamina: number,
): boolean {
  const act = menu.actions.find((a) => a.id === actionId);
  if (!act) return false;
  if (Number(act.staminaDelta ?? 0) >= 0) return true;
  const check = (id: string) => {
    const next = normalizePlan(rawPlan, menuSlots(menu).length);
    next[slotIndex] = id;
    const sim = simulatePlan(menu, next, startStamina);
    return !sim.steps.slice(0, slotIndex + 1).some((s) => s.overdrawn) && !sim.overdrawn;
  };
  if (check(actionId)) return true;
  if (menu.actions.some((a) => Number(a.staminaDelta ?? 0) >= 0 || check(a.id))) return false;
  const bestDelta = Math.max(...menu.actions.map((a) => Number(a.staminaDelta ?? 0)));
  return Number(act.staminaDelta ?? 0) === bestDelta;
}

export function evaluatePlanOutcome(
  data: MenuData | undefined,
  menuId: string,
  planIds: readonly string[],
  startStamina: number,
  routes: RouteTargets,
): Outcome | null {
  const menu = data?.menus?.[menuId];
  if (!menu || menu.actions.length === 0) return null;
  const slots = menuSlots(menu);
  if (planIds.length !== slots.length) return null;
  const byId = new Set(menu.actions.map((a) => a.id));
  if (planIds.some((id) => !byId.has(id))) return null;
  const sim = simulatePlan(menu, planIds, startStamina);
  const eventAct = menu.actions.find((a) => a.eventTarget && a.eventTarget === sim.eventTarget);
  return {
    id: eventAct ? `event:${eventAct.id}` : sim.rank,
    rank: sim.rank,
    label: eventAct ? eventAct.title : rankLabel(sim.rank),
    target: resolveTarget(sim.rank, sim.eventTarget, routes),
    plan: [...planIds],
    endStamina: sim.endStamina,
    scoreGain: sim.scoreGain,
    skillGain: sim.skillGain,
  };
}

/** 多段階のコマ編成を、シナリオ分岐に影響する代表結果（個別イベント、大成功、通常達成、疲労困憊）へ集約して返す。 */
export function buildOutcomes(
  data: MenuData | undefined,
  menuId: string,
  routes: RouteTargets = {},
  startStamina = MAX_STAMINA,
): Outcome[] {
  const menu = data?.menus?.[menuId];
  if (!menu || menu.actions.length === 0) return [];
  const slotCount = menuSlots(menu).length;
  const plans: string[][] = [];
  const MAX_PLANS = 512;
  const walk = (acc: string[]) => {
    if (plans.length >= MAX_PLANS) return;
    if (acc.length === slotCount) {
      plans.push(acc);
      return;
    }
    for (const act of menu.actions) {
      walk([...acc, act.id]);
      if (plans.length >= MAX_PLANS) return;
    }
  };
  walk([]);

  const evaluated = plans.map((plan) => ({ plan, sim: simulatePlan(menu, plan, startStamina) }));
  const valid = evaluated.filter((e) => !e.sim.overdrawn);
  const pool = valid.length > 0 ? valid : evaluated;

  const picked = new Map<string, Outcome>();
  for (const act of menu.actions) {
    if (!act.eventTarget) continue;
    const cand = pool
      .filter((e) => e.sim.eventTarget === act.eventTarget)
      .sort((a, b) => b.sim.scoreGain - a.sim.scoreGain)[0];
    if (cand) {
      picked.set(`event:${act.id}`, {
        id: `event:${act.id}`,
        rank: cand.sim.rank,
        label: act.title,
        target: resolveTarget(cand.sim.rank, cand.sim.eventTarget, routes),
        plan: cand.plan,
        endStamina: cand.sim.endStamina,
        scoreGain: cand.sim.scoreGain,
        skillGain: cand.sim.skillGain,
      });
    }
  }

  for (const rank of ["great", "normal", "exhausted"] as const) {
    const cands = pool
      .filter((e) => !e.sim.eventTarget && e.sim.rank === rank)
      .sort((a, b) => b.sim.scoreGain - a.sim.scoreGain || b.sim.endStamina - a.sim.endStamina);
    const best = cands[0];
    if (best) {
      picked.set(rank, {
        id: rank,
        rank,
        label: rankLabel(rank),
        target: resolveTarget(rank, null, routes),
        plan: best.plan,
        endStamina: best.sim.endStamina,
        scoreGain: best.sim.scoreGain,
        skillGain: best.sim.skillGain,
      });
    }
  }

  return [...picked.values()];
}
