import { join } from "node:path";
import { containedPath } from "@liminalia/project/contained-path";
import { StudioError } from "./workspace.ts";

/** 素材・データ編集における対象ディレクトリのルートからの安全な相対パスを解決・検証する。 */
export function managedPath(root: string, rel: string, what: string): string {
  const parts = rel.split("/");
  const target = join(root, ...parts);
  if (parts.some((p) => !p || p.startsWith(".") || p.includes("\\")) || !containedPath(root, target)) {
    throw new StudioError(400, `${what}の名前として使えません: ${rel}`);
  }
  return target;
}
