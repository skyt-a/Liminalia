export const RECORDING_FORMAT = "liminalia-playtest";
export const RECORDING_LIMIT = 2000;
export const RECORDING_SUFFIX = ".liminalia-playtest.json";

export interface PlayState {
  mode?: string;
  screen?: string | null;
  at?: string | null;
  pages?: number;
  waiting?: boolean;
  choosing?: boolean;
  background?: string | null;
}

export type PlayAction =
  | { type: "click"; x: number; y: number; button: "left" | "middle" | "right" }
  | { type: "key"; key: string }
  | { type: "role"; role: string; index: number }
  | { type: "wheel"; x: number; y: number; delta: number }
  | { type: "expect" };

export interface PlayStep {
  action: PlayAction;
  hold?: number;
  expect: PlayState;
}

export interface PlayRecording {
  format: typeof RECORDING_FORMAT;
  version: 1;
  project: string;
  viewport: { width: number; height: number };
  start?: string;
  autostart?: true;
  steps: PlayStep[];
}

/** 自由テキスト入力は記録対象外とし、ゲーム進行・操作に使用するキーのみを許可する。 */
const KEYS = /^(?:Enter|Space|Escape|Tab|Backspace|Delete|PageUp|PageDown|Home|End|Arrow(?:Up|Down|Left|Right)|[A-Za-z0-9]|F[1-7]|F9)$/;
export function playableKey(key: string): boolean {
  return KEYS.test(key);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function readState(input: unknown): PlayState | null {
  const state = object(input);
  if (!state) return null;
  const out: PlayState = {};
  for (const key of Object.keys(state)) {
    const value = state[key];
    switch (key) {
      case "mode":
        if (typeof value !== "string" || value.length > 40) return null;
        out.mode = value;
        break;
      case "screen":
      case "at":
      case "background":
        if (value !== null && (typeof value !== "string" || value.length > 512)) return null;
        out[key] = value;
        break;
      case "pages":
        if (!inRange(value, 0, 1_000_000) || !Number.isInteger(value)) return null;
        out.pages = value;
        break;
      case "waiting":
      case "choosing":
        if (typeof value !== "boolean") return null;
        out[key] = value;
        break;
      default:
        return null;
    }
  }
  return out;
}

function readAction(input: unknown): PlayAction | null {
  const a = object(input);
  if (!a) return null;
  switch (a.type) {
    case "expect":
      return { type: a.type };
    case "key":
      return typeof a.key === "string" && playableKey(a.key) ? { type: a.type, key: a.key } : null;
    case "role":
      return typeof a.role === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(a.role) && inRange(a.index ?? 0, 0, 999) && Number.isInteger(a.index ?? 0)
        ? { type: a.type, role: a.role, index: typeof a.index === "number" ? a.index : 0 } : null;
    case "click":
      return inRange(a.x, 0, 1) && inRange(a.y, 0, 1) && (a.button === "left" || a.button === "middle" || a.button === "right") ? { type: a.type, x: a.x, y: a.y, button: a.button } : null;
    case "wheel":
      return inRange(a.x, 0, 1) && inRange(a.y, 0, 1) && inRange(a.delta, -1200, 1200) ? { type: a.type, x: a.x, y: a.y, delta: a.delta } : null;
    default:
      return null;
  }
}

/** フィードバック添付データまたは操作記録の JSON を検証して読み込む。ブラウザ再生で扱う入力イベントをここで許可した種類のみに制限する。 */
export function readPlayRecording(raw: unknown): PlayRecording | null {
  const input = object(raw);
  const r = input?.kind === "liminalia-feedback" ? object(input.recording) : input;
  if (!r || r.format !== RECORDING_FORMAT || r.version !== 1 || typeof r.project !== "string" || r.project.length > 200) return null;
  const view = object(r.viewport);
  if (!view || !inRange(view.width, 1, 4096) || !inRange(view.height, 1, 4096) || !Number.isInteger(view.width) || !Number.isInteger(view.height)) return null;
  if (r.start !== undefined && (typeof r.start !== "string" || r.start.length > 512 || !r.start)) return null;
  if (!Array.isArray(r.steps) || r.steps.length === 0 || r.steps.length > RECORDING_LIMIT) return null;
  const steps: PlayStep[] = [];
  for (const raw of r.steps) {
    const step = object(raw);
    const expect = readState(step?.expect);
    const action = readAction(step?.action);
    if (!step || !expect || !action || (step.hold !== undefined && !inRange(step.hold, 0, 30_000))) return null;
    steps.push({ expect, action, ...(typeof step.hold === "number" ? { hold: step.hold } : {}) });
  }
  return { format: RECORDING_FORMAT, version: 1, project: r.project, viewport: { width: view.width, height: view.height }, ...(r.start ? { start: r.start } : {}), ...(r.autostart === true ? { autostart: true } : {}), steps };
}
