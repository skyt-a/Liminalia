import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseRateLimitCooldownMs, providerErrorDetail, providerStopReason, STOP_MESSAGES, type ProviderStopKind } from "./login.ts";

/**
 * エージェント呼び出しの保護（レート制限・規約拒否時のクールダウン遮断、同一エージェントへの同時多重起動とミリ秒単位の連続バーストの抑制）。
 * 単一の定額サブスクリプションアカウントから複数の子プロセスを同時に立ち上げて連続リクエストを投げ続ける挙動を防ぐ。
 */

export interface AgentGuardLimits {
  /** 同一エージェント ID で同時に動かしてよいターン・起動の数。 */
  maxConcurrentPerAgent: number;
  /** 同一エージェント ID へ続けて呼び出すときに空ける最小間隔（ミリ秒）。 */
  minGapMs: number;
  /** レート制限・利用上限に達したあと、自動・後続の呼び出しを抑止するクールダウン時間（ミリ秒）。 */
  rateLimitCooldownMs: number;
  /** サブスクリプション利用不可・アカウント制限が返ったあと、自動呼び出しを止める時間（ミリ秒）。 */
  policyCooldownMs: number;
  /** 複数の Studio プロセス間でクールダウン期限を共有するディレクトリのパス。 */
  cooldownDir?: string;
  now?(): number;
}

export const DEFAULT_AGENT_GUARD_LIMITS: AgentGuardLimits = {
  maxConcurrentPerAgent: 2,
  minGapMs: 350,
  rateLimitCooldownMs: 60_000,
  policyCooldownMs: 5 * 60_000,
};

export interface AgentPause {
  kind: "account" | "subscription";
  /** 確認画面の表示後に届いた別の拒否まで解除しないための識別子。 */
  revision: string;
  /** 再開を許可した後も守る、時間による制限の期限。 */
  until: number;
}

interface CooldownEntry {
  kind: ProviderStopKind;
  until: number;
  message: string;
  manual?: boolean;
}

interface AgentLane {
  active: number;
  lastStartAt: number | null;
  queue: (() => void)[];
}

export class AgentGuard {
  private readonly limits: AgentGuardLimits;
  private readonly cooldowns = new Map<string, CooldownEntry>();
  /** 保存先がない場合と、保存に失敗した場合の停止記録（複数マーカーを保持して account 制限の上書きを防ぐ）。 */
  private readonly localPauses = new Map<string, Set<string>>();
  private readonly lanes = new Map<string, AgentLane>();

  constructor(limits: Partial<AgentGuardLimits> = {}) {
    this.limits = { ...DEFAULT_AGENT_GUARD_LIMITS, ...limits };
  }

  private now(): number {
    return this.limits.now?.() ?? Date.now();
  }

  private directory(agentId: string): string | undefined {
    const dir = this.limits.cooldownDir;
    return dir && join(dir, createHash("sha256").update(agentId).digest("hex"));
  }

  private addLocalPause(agentId: string, marker: string): void {
    let set = this.localPauses.get(agentId);
    if (!set) {
      set = new Set();
      this.localPauses.set(agentId, set);
    }
    set.add(marker);
  }

  /** 待機期限と手動再開の要否は独立。片方を解除しても、もう片方は有効。 */
  private state(agentId: string) {
    const markers: string[] = [];
    const local = this.localPauses.get(agentId);
    if (local) markers.push(...local);
    const now = this.now();
    let entry = this.cooldowns.get(agentId);
    if (entry && now >= entry.until) {
      this.cooldowns.delete(agentId);
      entry = undefined;
    }
    const dir = this.directory(agentId);
    if (dir) {
      try {
        for (const name of readdirSync(dir)) {
          if (/^pause-(account|subscription)-[0-9a-f-]{36}$/.test(name)) {
            markers.push(name);
            continue;
          }
          const match = /^(rate_limit|account|subscription|permission)-(\d+)$/.exec(name);
          if (!match) continue;
          const kind = match[1] as ProviderStopKind;
          const until = Number(match[2]);
          if (!Number.isSafeInteger(until)) continue;
          if (until <= now) {
            try { unlinkSync(join(dir, name)); } catch { /* 別プロセスで削除済み */ }
          } else if (!entry || entry.kind === "auth" || entry.until < until) {
            entry = { kind, until, message: STOP_MESSAGES[kind] };
          }
        }
      } catch { /* ディレクトリ未作成または読み取り不可。メモリ上のクールダウン期限は維持する */ }
    }
    const pause: AgentPause | null = markers.length ? {
      kind: markers.some((name) => name.startsWith("pause-account-")) ? "account" : "subscription",
      revision: createHash("sha256").update(markers.sort().join(",")).digest("hex"),
      until: entry?.until ?? 0,
    } : null;
    return { pause, markers, entry: entry ?? null };
  }

  pauseOf(agentId: string): AgentPause | null {
    return this.state(agentId).pause;
  }

  /** ユーザーが確認した停止マーカーのみを解除する。新規の拒否やレート制限、時間ベースのクールダウン期限は解除しない。 */
  resume(agentId: string, revision: string): boolean {
    const { pause, markers } = this.state(agentId);
    if (!pause || pause.revision !== revision) return false;
    const dir = this.directory(agentId);
    const local = this.localPauses.get(agentId);
    const localNames: string[] = [];
    const diskNames: string[] = [];
    for (const name of markers) {
      if (local?.has(name)) localNames.push(name);
      else if (dir) diskNames.push(name);
    }
    // ディスク側の削除を先に行い、途中失敗時はローカル停止マーカーへ触れず削除済みディスクマーカーも可能な範囲で巻き戻す
    const unlinked: string[] = [];
    if (dir) {
      for (const name of diskNames) {
        try {
          unlinkSync(join(dir, name));
          unlinked.push(name);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            for (const removed of unlinked) {
              try {
                writeFileSync(join(dir, removed), "", { flag: "wx", mode: 0o600 });
              } catch { /* 復元失敗時は残りのマーカーで停止を維持する */ }
            }
          }
          // 別プロセスで解除済みまたは削除失敗。呼び出し側で停止状態を再取得させる
          return false;
        }
      }
    }
    if (local) {
      for (const name of localNames) local.delete(name);
      if (local.size === 0) this.localPauses.delete(agentId);
    }
    return !this.pauseOf(agentId);
  }

  cooldownOf(agentId: string): CooldownEntry | null {
    const { pause, entry } = this.state(agentId);
    return pause ? { kind: pause.kind, until: pause.until, message: STOP_MESSAGES[pause.kind], manual: true } : entry;
  }

  /** 設定画面からのログイン再確認時は、認証エラーによるクールダウンのみを解除する。 */
  refreshLogin(agentId: string): void {
    if (this.cooldownOf(agentId)?.kind === "auth") this.cooldowns.delete(agentId);
  }

  assertAllowed(agentId: string): void {
    const active = this.cooldownOf(agentId);
    if (!active) return;
    if (active.manual) throw new Error(active.message);
    const remainSec = Math.max(1, Math.ceil((active.until - this.now()) / 1000));
    // 再開確認済みの場合、同じ確認をもう一度促さない。
    const message = active.kind === "account" || active.kind === "subscription" ? STOP_MESSAGES.permission : active.message;
    throw new Error(`${message}（保護のためあと ${remainSec} 秒は呼び出しを控えます）`);
  }

  /** JSON の代わりにエラーだけが返った場合に限り、拒否理由を調べる。 */
  recordInvalidResponse(agentId: string, text: string, parsed: unknown): string | null {
    if (!parsed || typeof parsed !== "object") return this.recordError(agentId, text);
    if (!("error" in parsed) || !Object.keys(parsed).every((key) => ["error", "type", "status", "code", "request_id"].includes(key))) return null;
    return this.recordError(agentId, providerErrorDetail({ ...parsed, message: typeof parsed.error === "string" ? parsed.error : "" }));
  }

  /** エージェントから返った失敗メッセージを見て、レート制限や利用制限ならクールダウンを記録し、案内文を返す。 */
  recordError(agentId: string, errorMessage: string | undefined): string | null {
    if (!errorMessage) return null;
    const stop = providerStopReason(errorMessage);
    if (!stop) return null;
    const now = this.now();
    const minimum = stop.kind === "rate_limit" || stop.kind === "auth" ? this.limits.rateLimitCooldownMs : this.limits.policyCooldownMs;
    const wait = Math.max(minimum, parseRateLimitCooldownMs(errorMessage, now) ?? 0);
    const dir = this.directory(agentId);
    if (stop.kind === "account" || stop.kind === "subscription") {
      const marker = "pause-" + stop.kind + "-" + randomUUID();
      if (dir) {
        try {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          writeFileSync(join(dir, marker), "", { flag: "wx", mode: 0o600 });
        } catch {
          // 書き込めない場合も、このプロセスでは再開操作を必須にする。
          this.addLocalPause(agentId, marker);
        }
      } else this.addLocalPause(agentId, marker);
    }
    const current = this.state(agentId).entry;
    // 後続の認証失敗で、再確認では解除できない制限を上書きしない。
    if (!current || (stop.kind !== "auth" && (current.kind === "auth" || now + wait > current.until))) {
      const until = now + wait;
      this.cooldowns.set(agentId, { kind: stop.kind, until, message: stop.message });
      if (dir && stop.kind !== "auth") {
        // 同時に書いた短い期限が長い期限を消さないよう、種類と期限ごとに空ファイルを作る。原文は保存しない。
        try {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          writeFileSync(join(dir, stop.kind + "-" + until), "", { flag: "wx", mode: 0o600 });
        } catch { /* 同一期限のファイルが作成済み、または書き込み不可。メモリ上のクールダウンは維持する */ }
      }
    }
    return stop.message;
  }

  /**
   * 同一エージェントの同時実行数と最小起動間隔を守って処理を実行する。
   * signal が中断されたら順番待ちから抜ける。
   */
  async run<T>(agentId: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    this.assertAllowed(agentId);
    const release = await this.acquire(agentId, signal);
    try {
      signal?.throwIfAborted();
      this.assertAllowed(agentId);
      try {
        return await fn();
      } catch (e) {
        // 順番待ちの処理を起こす前に、例外で届いた拒否も記録する。
        if (!signal?.aborted) {
          const friendly = this.recordError(agentId, providerErrorDetail(e));
          if (friendly) throw new Error(friendly, { cause: e });
        }
        throw e;
      }
    } finally {
      release();
    }
  }

  private laneOf(agentId: string): AgentLane {
    let lane = this.lanes.get(agentId);
    if (!lane) {
      lane = { active: 0, lastStartAt: null, queue: [] };
      this.lanes.set(agentId, lane);
    }
    return lane;
  }

  private async acquire(agentId: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("中止しました");
    const lane = this.laneOf(agentId);
    if (lane.active >= this.limits.maxConcurrentPerAgent) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = lane.queue.indexOf(wake);
          if (idx >= 0) lane.queue.splice(idx, 1);
          reject(signal?.reason instanceof Error ? signal.reason : new Error("中止しました"));
        };
        const wake = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        lane.queue.push(wake);
      });
    } else {
      lane.active++;
    }
    try {
      while (lane.lastStartAt !== null) {
        const waitMs = lane.lastStartAt + this.limits.minGapMs - this.now();
        if (waitMs <= 0) break;
        await sleep(waitMs, signal);
      }
      signal?.throwIfAborted();
      lane.lastStartAt = this.now();
    } catch (e) {
      this.releaseLane(lane);
      throw e;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseLane(lane);
    };
  }

  private releaseLane(lane: AgentLane): void {
    const next = lane.queue.shift();
    if (next) next();
    else lane.active--;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("中止しました"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("中止しました"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
