import { t, type CommandDefinition } from "@liminalia/plugin-host";
import type { Value } from "@liminalia/runtime";
import { num, text } from "./image.ts";

const KEY = "std.lighting";
export type LightingItem = {
  kind: "light" | "shadow" | "reflection";
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  color: string;
  axis?: "horizontal" | "vertical";
};
export interface Lighting {
  darkness: number;
  items: Record<string, LightingItem>;
}

export function readLighting(extra: Record<string, Value>): Lighting | null {
  return (extra[KEY] as unknown as Lighting | undefined) ?? null;
}

function save(extra: Record<string, Value>, next: Lighting): void {
  if (next.darkness || Object.keys(next.items).length) extra[KEY] = next as unknown as Value;
  else delete extra[KEY];
}

const position = { x: t.required(t.number("左からの位置（px）")), y: t.required(t.number("上からの位置（px）")) };
const name = t.required(t.string("名前。同じ名前を指定すると置き換える"));

function place(kind: LightingItem["kind"], args: Record<string, Value>, extra: Record<string, Value>): void {
  const before = readLighting(extra) ?? { darkness: 0, items: {} };
  const radius = num(args.radius) ?? 180;
  const item: LightingItem = {
    kind,
    x: num(args.x) ?? 0,
    y: num(args.y) ?? 0,
    width: Math.max(1, num(args.width) ?? radius * 2),
    height: Math.max(1, num(args.height) ?? radius * 2),
    opacity: Math.max(0, Math.min(100, num(args.opacity) ?? (kind === "light" ? 100 : 45))),
    color: text(args.color),
    ...(kind === "reflection" && args.axis === "vertical" ? { axis: "vertical" as const } : {}),
  };
  save(extra, { ...before, items: { ...before.items, [text(args.name)]: item } });
}

export const COMMANDS: CommandDefinition[] = [
  {
    name: "lighting",
    summary: "画面の明かりの外を暗くする",
    positional: ["darkness"],
    params: { darkness: t.required(t.int("明かりの外の暗さ（0〜100）")) },
    example: "@lighting 75",
    apply(args, extra) {
      save(extra, { darkness: Math.max(0, Math.min(100, num(args.darkness) ?? 0)), items: readLighting(extra)?.items ?? {} });
    },
  },
  {
    name: "light",
    summary: "画面上に光源を置く",
    positional: ["name"],
    params: { name, ...position, radius: t.number("光が届く半径（px）", "180"), color: t.color("光の色。省略すると光が当たる場所だけを明るくする"), opacity: t.int("光の強さ（0〜100）", "100") },
    example: "@light lamp x=280 y=350 radius=230 color=#f5c087",
    apply: (args, extra) => place("light", args, extra),
  },
  {
    name: "shadow",
    summary: "接地する影を置く",
    positional: ["name"],
    params: { name, ...position, width: t.number("影の幅（px）", "160"), height: t.number("影の高さ（px）", "48"), opacity: t.int("影の濃さ（0〜100）", "45") },
    example: "@shadow chair x=640 y=560 width=190 height=48",
    apply: (args, extra) => place("shadow", args, extra),
  },
  {
    name: "reflection",
    summary: "指定した範囲に立ち絵を反転して映す",
    positional: ["name"],
    params: { name, ...position, axis: t.enum(["horizontal", "vertical"], "反射面の向き。horizontal は水面、vertical は縦の鏡", "horizontal"), width: t.required(t.number("反射する範囲の幅（px）")), height: t.required(t.number("反射する範囲の高さ（px）")), opacity: t.int("反射の不透明度（0〜100）", "45") },
    example: "@reflection pond x=200 y=470 width=800 height=210",
    apply: (args, extra) => place("reflection", args, extra),
  },
  {
    name: "lighting-off",
    summary: "明かり、影、反射を解除する",
    positional: ["name"],
    params: { name: t.string("解除する名前。省略すると暗さも含めてすべて解除する") },
    example: "@lighting-off lamp",
    apply(args, extra) {
      const current = readLighting(extra);
      if (!current || args.name === undefined) {
        delete extra[KEY];
        return;
      }
      const items = { ...current.items };
      delete items[text(args.name)];
      save(extra, { ...current, items });
    },
  },
];
