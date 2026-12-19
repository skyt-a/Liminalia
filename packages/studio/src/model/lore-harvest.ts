export const LORE_KINDS = ["character", "world", "timeline", "term"] as const;
export type LoreKind = (typeof LORE_KINDS)[number];

export type LoreScope = { kind: "project" } | { kind: "file"; file: string } | { kind: "scene"; file: string; line: number };

export type LoreTarget =
  | { kind: "cast"; character: string }
  | { kind: "reference"; path: string }
  | { kind: "glossary"; term: string };

export interface LoreCandidate {
  id: string;
  kind: LoreKind;
  file: string;
  line: number;
  quote: string;
  text: string;
  target: LoreTarget;
  status: "pending" | "ignored" | "applied";
}

export interface LoreState {
  candidates: LoreCandidate[];
}

export interface LoreEdit {
  id: string;
  text: string;
  path?: string;
}
