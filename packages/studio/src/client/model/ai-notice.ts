// 一覧の表示、接続状態の取得、中止、差分の反映だけでは案内を出さない。
// 定期実行は設定時と手動実行時に確認し、自動実行中にダイアログは出さない。
const requests = new Set([
  "/agents/tasks", "/agents/consult", "/agents/lore-harvest/run", "/agents/character-knowledge",
  "/agents/playtests/start", "/agents/playtests/resume", "/agents/playtests/unpause", "/agents/playtests/evaluate", "/agents/playtests/chat",
  "/agents/plan", "/agents/plan/start", "/agents/plan/retry",
]);

export function sendsToAgent(method: string, path: string, body: unknown): boolean {
  return method === "POST" && (requests.has(path) || (path === "/agents/task" && (body as { action?: string } | undefined)?.action === "follow-up"));
}

export class AiNotice {
  private pending: Promise<boolean> | undefined;
  private confirmed = false;

  async ensure(showNotice: () => Promise<boolean>): Promise<boolean> {
    if (this.confirmed) return true;
    this.pending ??= showNotice().then((ok) => (this.confirmed = ok)).finally(() => { this.pending = undefined; });
    return this.pending;
  }
}
