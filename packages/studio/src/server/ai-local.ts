import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { AiRoutine } from "@liminalia/editor/routine-types";
import { writeAtomic } from "./versions.ts";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");

/** 作品に含まれる予定と、この端末で利用者が許可した自動送信を分ける。本文や指示は記録しない。 */
export class LocalAiAccess {
  private readonly notice: string;
  constructor(private readonly root: string, private readonly store: string) {
    this.notice = join(dirname(store), "studio-ai-notice-v1");
  }

  private outside(file: string): boolean {
    let dir = file;
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    const rel = relative(realpathSync(this.root), realpathSync(dir));
    return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
  }

  private matches(file: string, value: string): boolean {
    try {
      return existsSync(file) && this.outside(file) && readFileSync(file, "utf8") === value;
    } catch {
      // 確認記録や作品を読み取れない場合に自動送信を許可しない。
      return false;
    }
  }

  informed(): boolean {
    return this.matches(this.notice, "1");
  }

  acknowledge(): void {
    if (!this.outside(this.notice)) throw new Error("AI の確認記録を作品内には保存できません");
    writeAtomic(this.notice, "1");
  }

  private file(id: string): string {
    return join(this.store, "automatic-reviews", digest(id));
  }

  private key(routine: AiRoutine, instructions: string): string {
    const path = realpathSync(this.root);
    const { dev, ino, birthtimeMs } = statSync(path);
    return digest(JSON.stringify([path, dev, ino, birthtimeMs, routine, instructions.trim()]));
  }

  allowed(routine: AiRoutine, instructions: string): boolean {
    if (!routine.enabled || !routine.agent || !routine.run.includes("aiReview") || !this.informed()) return false;
    try {
      return this.matches(this.file(routine.id), this.key(routine, instructions));
    } catch {
      // 確認記録や作品を読み取れない場合に自動送信を許可しない。
      return false;
    }
  }

  allow(routine: AiRoutine, instructions: string): void {
    const file = this.file(routine.id);
    if (!routine.enabled || !routine.agent || !routine.run.includes("aiReview") || !this.informed() || !this.outside(file)) {
      throw new Error("AI の自動実行を許可できません");
    }
    writeAtomic(file, this.key(routine, instructions));
  }

  revoke(id: string): void {
    const file = this.file(id);
    if (existsSync(file) && this.outside(file)) rmSync(file, { force: true });
  }
}
