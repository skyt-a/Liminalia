import { dataText, defineWebPlugin, ui, type ButtonHandle, type RenderContext, type ScreenHandle } from "@liminalia/sdk/web";
import {
  EXHAUSTED_STAMINA,
  isActionAffordable,
  MAX_STAMINA,
  menuSlots,
  normalizePlan,
  resolveTarget,
  simulatePlan,
  type MenuData,
  type PlanRank,
  type RouteTargets,
  type ScreenState,
} from "./shared.ts";

const DATA_FILE = "training.json";
const LABELS = {
  kicker: "SCHEDULE PLANNER",
  goalPrefix: "大成功目標: 合計成果 +",
  goalSuffix: " 以上（残り体力 16 以上）",
  stamina: "体力",
  score: "成果",
  skill: "熟練",
  emptySlot: "行動を選択",
  lowStamina: "体力不足",
  undo: "1コマ戻す",
  clear: "リセット",
  confirm: "スケジュール実行",
  greatBadge: "★ 大成功見込み",
  normalBadge: "● 通常達成見込み",
  exhaustedBadge: "▲ 疲労困憊ルート",
  slotsLeft: (n: number) => `残り ${n} コマ選択`,
};

function signed(n: number): string {
  return n >= 0 ? `+${n}` : String(n);
}

function badgeStyle(rank: PlanRank | null): { text: string; bg: string; border: string; color: string } {
  if (rank === "great") return { text: LABELS.greatBadge, bg: "rgb(245 158 11 / 0.2)", border: "1px solid rgb(251 191 36 / 0.6)", color: "#fde68a" };
  if (rank === "exhausted") return { text: LABELS.exhaustedBadge, bg: "rgb(244 63 94 / 0.2)", border: "1px solid rgb(251 113 133 / 0.6)", color: "#fecdd3" };
  if (rank === "normal") return { text: LABELS.normalBadge, bg: "rgb(59 130 246 / 0.22)", border: "1px solid rgb(96 165 250 / 0.6)", color: "#bfdbfe" };
  return { text: "", bg: "rgb(148 163 184 / 0.14)", border: "1px solid rgb(148 163 184 / 0.3)", color: "#cbd5e1" };
}

export default defineWebPlugin({
  name: "training",
  extensions: {
    renderers: {
      "training-play": async (ctx: RenderContext, args) => {
        const menuId = String(args.menu);
        const currentStamina = Number(args.currentStamina ?? MAX_STAMINA);
        const currentScore = Number(args.currentScore ?? 0);
        const currentSkill = Number(args.currentSkill ?? 0);
        const routes: RouteTargets = {
          ...(args.great ? { great: String(args.great) } : {}),
          ...(args.exhausted ? { exhausted: String(args.exhausted) } : {}),
          ...(args.next ? { next: String(args.next) } : {}),
        };
        const data = (await ctx.loadData(DATA_FILE)) as MenuData | undefined;
        const menu = data?.menus?.[menuId];
        if (!menu || !ctx.system || menu.actions.length === 0) return null;

        const slots = menuSlots(menu);
        let withdrawOffer: (() => void) | undefined;
        const handles: ButtonHandle[] = [];
        const clearHandles = () => {
          while (handles.length > 0) handles.pop()?.dispose();
        };

        const screen = ctx.system.openScreen<string[] | null, ScreenState>(
          (handle: ScreenHandle<string[] | null, ScreenState>) => {
            const root = document.createElement("div");
            root.className = "lm-training-screen";
            Object.assign(root.style, {
              position: "absolute",
              inset: "0",
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              padding: "calc(16px + var(--lm-menu-room-y, 0px)) calc(20px + var(--lm-menu-room-x, 0px)) 16px 20px",
              background: "linear-gradient(180deg, rgb(7 10 18 / 0.52), rgb(7 10 18 / 0.82))",
              color: "#f1f5f9",
              fontSize: "calc(14px * var(--lm-text-scale, 1))",
              boxSizing: "border-box",
            });

            const makeGaugeCard = (
              label: string,
              valueText: string,
              basePct: number,
              deltaPct: number,
              baseColor: string,
              deltaColor: string,
              markerPct?: number,
            ) => {
              const card = document.createElement("div");
              Object.assign(card.style, {
                background: "rgb(255 255 255 / 0.04)",
                border: "1px solid rgb(148 163 184 / 0.18)",
                borderRadius: "10px",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: "7px",
              });
              const row = document.createElement("div");
              Object.assign(row.style, { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "8px" });
              const nameEl = document.createElement("span");
              Object.assign(nameEl.style, { fontSize: "0.85em", color: "#94a3b8", fontWeight: "600" });
              nameEl.textContent = label;
              const valEl = document.createElement("span");
              Object.assign(valEl.style, { fontSize: "0.95em", fontWeight: "700", fontVariantNumeric: "tabular-nums" });
              valEl.textContent = valueText;
              row.append(nameEl, valEl);

              const track = document.createElement("div");
              Object.assign(track.style, {
                position: "relative",
                height: "8px",
                borderRadius: "999px",
                background: "rgb(15 23 42 / 0.85)",
                overflow: "hidden",
              });
              const baseBar = document.createElement("div");
              Object.assign(baseBar.style, {
                position: "absolute",
                left: "0",
                top: "0",
                bottom: "0",
                width: `${Math.max(0, Math.min(100, basePct))}%`,
                background: baseColor,
                borderRadius: "999px",
              });
              const deltaBar = document.createElement("div");
              Object.assign(deltaBar.style, {
                position: "absolute",
                left: `${Math.max(0, Math.min(100, basePct))}%`,
                top: "0",
                bottom: "0",
                width: `${Math.max(0, Math.min(100 - Math.max(0, basePct), deltaPct))}%`,
                background: deltaColor,
              });
              track.append(baseBar, deltaBar);
              if (markerPct !== undefined && markerPct > 0 && markerPct < 100) {
                const tick = document.createElement("div");
                Object.assign(tick.style, {
                  position: "absolute",
                  left: `${markerPct}%`,
                  top: "-1px",
                  bottom: "-1px",
                  width: "2px",
                  background: "#fbbf24",
                });
                track.append(tick);
              }
              card.append(row, track);
              return card;
            };

            const render = () => {
              withdrawOffer?.();
              withdrawOffer = undefined;
              clearHandles();
              root.replaceChildren();

              const plan = normalizePlan(handle.state.plan, slots.length);
              const firstEmpty = plan.findIndex((x) => x === null);
              const rawActive = handle.state.activeSlot;
              const activeSlot = rawActive >= 0 && rawActive < slots.length ? rawActive : firstEmpty >= 0 ? firstEmpty : slots.length - 1;
              const sim = simulatePlan(menu, plan, currentStamina);

              const panel = document.createElement("div");
              panel.className = "lm-training-panel";
              Object.assign(panel.style, {
                width: "min(94%, 860px)",
                background: "rgb(15 21 34 / 0.9)",
                border: "1px solid rgb(148 163 184 / 0.25)",
                borderRadius: "16px",
                padding: "18px 22px",
                boxShadow: "0 22px 60px rgb(0 0 0 / 0.55)",
                backdropFilter: "blur(10px)",
                display: "flex",
                flexDirection: "column",
                gap: "14px",
                boxSizing: "border-box",
              });

              const header = document.createElement("div");
              Object.assign(header.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" });
              const titleBox = document.createElement("div");
              const kicker = document.createElement("div");
              Object.assign(kicker.style, { fontSize: "0.72em", letterSpacing: "0.1em", color: "#60a5fa", fontWeight: "700" });
              kicker.textContent = LABELS.kicker;
              const titleEl = document.createElement("div");
              Object.assign(titleEl.style, { fontSize: "1.22em", fontWeight: "700", marginTop: "2px" });
              titleEl.textContent = menu.title ? dataText(DATA_FILE, menu.title) : menuId;
              const goalEl = document.createElement("div");
              Object.assign(goalEl.style, { fontSize: "0.82em", color: "#94a3b8", marginTop: "2px" });
              goalEl.textContent = `${LABELS.goalPrefix}${sim.greatScore}${LABELS.goalSuffix}`;
              titleBox.append(kicker, titleEl, goalEl);

              const badgeInfo = badgeStyle(sim.complete ? sim.rank : null);
              const badge = document.createElement("div");
              Object.assign(badge.style, {
                padding: "6px 12px",
                borderRadius: "999px",
                background: badgeInfo.bg,
                border: badgeInfo.border,
                color: badgeInfo.color,
                fontSize: "0.85em",
                fontWeight: "700",
              });
              badge.textContent = sim.complete ? badgeInfo.text : LABELS.slotsLeft(slots.length - sim.filledCount);
              header.append(titleBox, badge);

              const gauges = document.createElement("div");
              Object.assign(gauges.style, { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "10px" });
              const stamColor = sim.endStamina <= EXHAUSTED_STAMINA ? "#fb7185" : sim.endStamina <= 35 ? "#fbbf24" : "#34d399";
              const stamBase = Math.min(currentStamina, sim.endStamina);
              const stamDiff = Math.abs(sim.endStamina - currentStamina);
              const stamDeltaColor = sim.endStamina >= currentStamina ? "rgb(52 211 153 / 0.55)" : "rgb(251 113 133 / 0.38)";
              const scoreScale = Math.max(100, currentScore + Math.round(sim.greatScore * 1.5));
              const skillScale = Math.max(80, currentSkill + 60);
              gauges.append(
                makeGaugeCard(
                  LABELS.stamina,
                  sim.filledCount > 0 ? `${currentStamina} -> ${sim.endStamina} (${signed(sim.staminaChange)})` : `${currentStamina} / ${MAX_STAMINA}`,
                  stamBase,
                  stamDiff,
                  stamColor,
                  stamDeltaColor,
                ),
                makeGaugeCard(
                  LABELS.score,
                  sim.scoreGain > 0 ? `${currentScore} -> ${currentScore + sim.scoreGain} (+${sim.scoreGain})` : String(currentScore),
                  (currentScore / scoreScale) * 100,
                  (sim.scoreGain / scoreScale) * 100,
                  "#0284c7",
                  "#38bdf8",
                  ((currentScore + sim.greatScore) / scoreScale) * 100,
                ),
                makeGaugeCard(
                  LABELS.skill,
                  sim.skillGain > 0 ? `${currentSkill} -> ${currentSkill + sim.skillGain} (+${sim.skillGain})` : String(currentSkill),
                  (currentSkill / skillScale) * 100,
                  (sim.skillGain / skillScale) * 100,
                  "#7c3aed",
                  "#a78bfa",
                ),
              );

              const slotRow = document.createElement("div");
              Object.assign(slotRow.style, { display: "grid", gridTemplateColumns: `repeat(${slots.length}, minmax(0, 1fr))`, gap: "10px" });
              sim.steps.forEach((step, idx) => {
                const slotBtn = document.createElement("button");
                slotBtn.type = "button";
                slotBtn.dataset.slotIndex = String(idx);
                const isFocused = idx === activeSlot;
                Object.assign(slotBtn.style, {
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: "10px",
                  border: isFocused ? "1.5px solid #60a5fa" : "1px solid rgb(148 163 184 / 0.22)",
                  background: isFocused ? "rgb(37 99 235 / 0.2)" : step.action ? "rgb(30 41 59 / 0.72)" : "rgb(15 23 42 / 0.55)",
                  color: "inherit",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  gap: "5px",
                });
                const top = document.createElement("div");
                Object.assign(top.style, { display: "flex", justifyContent: "space-between", fontSize: "0.78em", color: isFocused ? "#93c5fd" : "#94a3b8", fontWeight: "700" });
                const slotName = document.createElement("span");
                slotName.textContent = `${idx + 1}. ${dataText(DATA_FILE, step.slotLabel)}`;
                const slotStam = document.createElement("span");
                slotStam.textContent = step.action ? `${LABELS.stamina} ${step.afterStamina}` : "";
                top.append(slotName, slotStam);

                const main = document.createElement("div");
                Object.assign(main.style, { fontWeight: step.action ? "700" : "500", color: step.action ? "#f8fafc" : "#64748b", fontSize: "0.95em" });
                main.textContent = step.action ? dataText(DATA_FILE, step.action.title) : `+ ${LABELS.emptySlot}`;
                slotBtn.append(top, main);
                if (step.action) {
                  const sub = document.createElement("div");
                  Object.assign(sub.style, { fontSize: "0.76em", color: "#cbd5e1" });
                  sub.textContent = `${LABELS.stamina} ${signed(step.action.staminaDelta)} / ${LABELS.score} +${step.action.scoreGain}`;
                  slotBtn.append(sub);
                }
                handles.push(
                  ui.button(slotBtn, {
                    onPress: () => {
                      handle.setState({ plan, activeSlot: idx });
                      render();
                    },
                  }),
                );
                slotRow.append(slotBtn);
              });

              const deck = document.createElement("div");
              Object.assign(deck.style, { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "10px" });
              const affordableActions = menu.actions.filter((a) => isActionAffordable(menu, plan, activeSlot, a.id, currentStamina));

              for (const act of menu.actions) {
                const affordable = affordableActions.some((a) => a.id === act.id);
                const isCurrentSlotPick = plan[activeSlot] === act.id;
                const btn = document.createElement("button");
                btn.type = "button";
                btn.dataset.actionId = act.id;
                const titleText = dataText(DATA_FILE, act.title);
                Object.assign(btn.style, {
                  textAlign: "left",
                  padding: "11px 14px",
                  borderRadius: "10px",
                  border: isCurrentSlotPick ? "1.5px solid #60a5fa" : "1px solid rgb(148 163 184 / 0.2)",
                  background: isCurrentSlotPick ? "rgb(37 99 235 / 0.26)" : "rgb(255 255 255 / 0.05)",
                  color: "inherit",
                  opacity: affordable ? "1" : "0.42",
                  cursor: affordable ? "pointer" : "not-allowed",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                });
                const head = document.createElement("div");
                Object.assign(head.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" });
                const nameSpan = document.createElement("span");
                Object.assign(nameSpan.style, { fontWeight: "700", fontSize: "0.98em" });
                nameSpan.textContent = titleText;
                const costPill = document.createElement("span");
                const isRecover = act.staminaDelta >= 0;
                Object.assign(costPill.style, {
                  fontSize: "0.78em",
                  fontWeight: "700",
                  padding: "2px 8px",
                  borderRadius: "999px",
                  background: !affordable ? "rgb(244 63 94 / 0.22)" : isRecover ? "rgb(16 185 129 / 0.22)" : "rgb(245 158 11 / 0.2)",
                  color: !affordable ? "#fda4af" : isRecover ? "#6ee7b7" : "#fcd34d",
                });
                costPill.textContent = !affordable ? LABELS.lowStamina : `${LABELS.stamina} ${signed(act.staminaDelta)}`;
                head.append(nameSpan, costPill);

                const meta = document.createElement("div");
                Object.assign(meta.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", fontSize: "0.8em", color: "#94a3b8" });
                const noteSpan = document.createElement("span");
                noteSpan.textContent = act.note ? dataText(DATA_FILE, act.note) : "";
                const gainSpan = document.createElement("span");
                Object.assign(gainSpan.style, { color: "#93c5fd", fontWeight: "600", whiteSpace: "nowrap" });
                const skillPart = act.skillGain ? ` / ${LABELS.skill} +${act.skillGain}` : "";
                gainSpan.textContent = `${LABELS.score} +${act.scoreGain}${skillPart}`;
                meta.append(noteSpan, gainSpan);
                btn.append(head, meta);

                handles.push(
                  ui.button(btn, {
                    label: titleText,
                    disabled: !affordable,
                    onPress: () => {
                      if (!affordable) return;
                      const nextPlan = [...plan];
                      nextPlan[activeSlot] = act.id;
                      const nextEmpty = nextPlan.findIndex((x, i) => i > activeSlot && x === null);
                      const anyEmpty = nextPlan.findIndex((x) => x === null);
                      const nextFocus = nextEmpty >= 0 ? nextEmpty : anyEmpty >= 0 ? anyEmpty : activeSlot;
                      handle.setState({ plan: nextPlan, activeSlot: nextFocus });
                      render();
                    },
                  }),
                );
                deck.append(btn);
              }

              const footer = document.createElement("div");
              Object.assign(footer.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", marginTop: "2px" });
              const leftBtns = document.createElement("div");
              Object.assign(leftBtns.style, { display: "flex", gap: "8px" });

              const undoBtn = document.createElement("button");
              undoBtn.type = "button";
              undoBtn.dataset.action = "undo";
              undoBtn.textContent = LABELS.undo;
              Object.assign(undoBtn.style, {
                padding: "8px 14px",
                borderRadius: "8px",
                border: "1px solid rgb(148 163 184 / 0.25)",
                background: "rgb(255 255 255 / 0.05)",
                color: "#cbd5e1",
                opacity: sim.filledCount > 0 ? "1" : "0.4",
                cursor: sim.filledCount > 0 ? "pointer" : "default",
              });
              handles.push(
                ui.button(undoBtn, {
                  disabled: sim.filledCount === 0,
                  onPress: () => {
                    const nextPlan = [...plan];
                    for (let i = nextPlan.length - 1; i >= 0; i--) {
                      if (nextPlan[i] !== null) {
                        nextPlan[i] = null;
                        handle.setState({ plan: nextPlan, activeSlot: i });
                        render();
                        return;
                      }
                    }
                  },
                }),
              );

              const clearBtn = document.createElement("button");
              clearBtn.type = "button";
              clearBtn.dataset.action = "clear";
              clearBtn.textContent = LABELS.clear;
              Object.assign(clearBtn.style, {
                padding: "8px 14px",
                borderRadius: "8px",
                border: "1px solid rgb(148 163 184 / 0.25)",
                background: "transparent",
                color: "#94a3b8",
                opacity: sim.filledCount > 0 ? "1" : "0.4",
                cursor: sim.filledCount > 0 ? "pointer" : "default",
              });
              handles.push(
                ui.button(clearBtn, {
                  disabled: sim.filledCount === 0,
                  onPress: () => {
                    handle.setState({ plan: slots.map(() => null), activeSlot: 0 });
                    render();
                  },
                }),
              );
              leftBtns.append(undoBtn, clearBtn);

              const confirmBtn = document.createElement("button");
              confirmBtn.type = "button";
              confirmBtn.dataset.action = "confirm";
              confirmBtn.textContent = LABELS.confirm;
              Object.assign(confirmBtn.style, {
                padding: "10px 24px",
                borderRadius: "9px",
                border: "none",
                background: sim.complete ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "rgb(148 163 184 / 0.16)",
                color: "#ffffff",
                fontWeight: "700",
                opacity: sim.complete ? "1" : "0.45",
                cursor: sim.complete ? "pointer" : "default",
              });
              handles.push(
                ui.button(confirmBtn, {
                  disabled: !sim.complete,
                  onPress: () => {
                    if (sim.complete) handle.close(plan.filter((x): x is string => x !== null));
                  },
                }),
              );
              footer.append(leftBtns, confirmBtn);

              panel.append(header, gauges, slotRow, deck, footer);
              root.append(panel);

              if (!sim.complete) {
                const targetSlot = firstEmpty >= 0 ? firstEmpty : activeSlot;
                const offerable = menu.actions.filter((a) => isActionAffordable(menu, plan, targetSlot, a.id, currentStamina));
                withdrawOffer = ctx.offer?.({
                  options: offerable.map((a) => dataText(DATA_FILE, a.title)),
                  targets: offerable.map((a) => a.eventTarget ?? routes.next ?? ""),
                  choose: (index) => {
                    const picked = offerable[index];
                    if (!picked) return;
                    const nextPlan = [...plan];
                    nextPlan[targetSlot] = picked.id;
                    const nextEmpty = nextPlan.findIndex((x) => x === null);
                    handle.setState({ plan: nextPlan, activeSlot: nextEmpty >= 0 ? nextEmpty : targetSlot });
                    render();
                  },
                });
              } else {
                const predictedTarget = resolveTarget(sim.rank, sim.eventTarget, routes) ?? "";
                withdrawOffer = ctx.offer?.({
                  options: [LABELS.confirm],
                  targets: [predictedTarget],
                  proceed: 0,
                  choose: () => handle.close(plan.filter((x): x is string => x !== null)),
                });
              }
            };

            handle.onBack(() => {
              const plan = normalizePlan(handle.state.plan, slots.length);
              for (let i = plan.length - 1; i >= 0; i--) {
                if (plan[i] !== null) {
                  plan[i] = null;
                  handle.setState({ plan, activeSlot: i });
                  render();
                  return true;
                }
              }
              return false;
            });

            render();
            return root;
          },
          {
            key: `training.play.${menuId}`,
            state: { plan: slots.map(() => null), activeSlot: 0 },
            allowMenu: true,
          },
        );

        try {
          return await screen.result;
        } finally {
          withdrawOffer?.();
          clearHandles();
        }
      },
    },
  },
});
