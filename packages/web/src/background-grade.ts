import type { UiConfig } from "@liminalia/lang";

const GRADES: NonNullable<UiConfig["backgroundGrades"]> = {
  morning: { brightness: 114, saturation: 83, contrast: 91, sepia: 12 },
  dusk: { brightness: 81, saturation: 110, contrast: 105, sepia: 35, hue: -14 },
  night: { brightness: 44, saturation: 70, contrast: 108, sepia: 40, hue: 156 },
  indoor: { brightness: 96, saturation: 96, contrast: 102, sepia: 14 },
  rain: { brightness: 86, saturation: 74, contrast: 103, hue: 8 },
  memory: { brightness: 104, saturation: 58, contrast: 94, sepia: 38 },
};

/** 背景画像レイヤーにのみ適用する色調補正 CSS filter を返す（立ち絵や UI の色を変えずに時間帯差分などを表現できる）。 */
export function backgroundGrade(name: string | undefined, ui: UiConfig | undefined): string {
  if (!name || name === "none") return "";
  const overrides = ui?.backgroundGrades;
  const grade = overrides && Object.hasOwn(overrides, name) ? overrides[name] : Object.hasOwn(GRADES, name) ? GRADES[name] : undefined;
  if (!grade) return "";
  const values = [
    ["brightness", grade.brightness, 0, 200, "%"],
    ["saturate", grade.saturation, 0, 200, "%"],
    ["contrast", grade.contrast, 0, 200, "%"],
    ["sepia", grade.sepia, 0, 100, "%"],
    ["hue-rotate", grade.hue, -180, 180, "deg"],
    ["blur", grade.blur, 0, 16, "px"],
  ] as const;
  return values.flatMap(([key, value, min, max, unit]) => typeof value === "number" && Number.isFinite(value) ? [`${key}(${Math.max(min, Math.min(max, value))}${unit})`] : []).join(" ");
}
