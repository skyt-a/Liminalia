import { createSignal } from "solid-js";
import type { AgentTaskView } from "../protocol.ts";
import { ApiError } from "./api.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";

export function diffError(error: unknown): string {
  // 確認していた案の更新は想定内。サーバーの再チェック案内をそのまま表示する。
  if (error instanceof ApiError && error.status === 409 && error.message) return error.message;
  return S.agents.failed(errorText(error));
}

export type DiffReport = (id: string, stamp: string, path: string, failed: boolean) => void;

/** 確認に失敗したファイルが残る版だけ反映を止める。別ファイルの読み込み成功では解除しない。 */
export function diffFailures(current: () => Pick<AgentTaskView, "id" | "updated">) {
  const [blocked, setBlocked] = createSignal(new Map<string, { stamp: string; paths: Set<string> }>());
  const report: DiffReport = (id, stamp, path, failed) => {
    if (current().id !== id || current().updated !== stamp) return;
    setBlocked((before) => {
      const prior = before.get(id);
      const paths = new Set(prior?.stamp === stamp ? prior.paths : []);
      if (failed) paths.add(path);
      else paths.delete(path);
      const next = new Map(before);
      if (paths.size) next.set(id, { stamp, paths });
      else next.delete(id);
      return next;
    });
  };
  return { report, failed: () => blocked().get(current().id)?.stamp === current().updated };
}
