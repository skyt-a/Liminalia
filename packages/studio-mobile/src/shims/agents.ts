/**
 * AI エージェント連携パッケージ（@liminalia/agents）のブラウザ版向けスタブ実装。
 * モバイル / ブラウザ版ではローカルエージェントプロセスを起動できないため、カタログは空を返し実行も開始しない。
 * Studio サーバー（server/agents.ts）側では LIMINALIA_AGENTS_OFF 指定時と同様に無効状態として応答する。
 */
export const ACP_REGISTRY_URL = "";
export const buildCatalog = () => [];
export const registryAgents = () => [];
export const localAgent = () => null;
export const agentOptions = async () => [];
export const agentProbe = async () => ({ options: [], login: "unknown", reached: false });
export const agentInstructionsPreview = () => "";
export const findOnPath = () => null;
export const THIRD_PARTY_HARNESS_IDS = new Set(["acp:opencode", "acp:kilo", "acp:goose", "cli:aider"]);
export const isThirdPartyHarness = (a: { id: string; source: string }) => a.source === "registry" || THIRD_PARTY_HARNESS_IDS.has(a.id);
// ブラウザ版ではエージェントプロセスからの認証エラーやレート制限応答は発生しない
export const isAuthMessage = (_message: string) => false;
export const providerStopReason = (_detail: string) => null;
export const cleanAgentEnv = (base: Record<string, string | undefined>, overrides?: Record<string, string | undefined>) => ({ ...base, ...overrides });
export class AgentGuard {
  pauseOf() { return null; }
  resume() { return false; }
  cooldownOf() {
    return null;
  }
  assertAllowed() {
    return undefined;
  }
  recordInvalidResponse() {
    return null;
  }
  recordError() {
    return null;
  }
  refreshLogin() {
    return undefined;
  }
  run<T>(_agentId: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}
export const startConsult = async () => { throw new Error("スマホ版では使えません"); };
export const workFile = () => { throw new Error("スマホ版では使えません"); };
export const workcopyAssets = (assets: string) => assets;
export const openWorkcopy = () => null;
export const filePair = () => ({ base: null, mine: null, theirs: null });
// エージェント提案ワークコピーのアセット差分 API（server/agent-assets.ts 用スタブ）。ブラウザ版はワークコピーを作成しないため常に空を返す
export const assetsTouched = () => [];
export const diffAssets = () => ({ linked: false, changes: [], removed: 0 });
export const readAdopted = () => ({});
export const writeAdopted = () => undefined;
export const textFiles = () => [];
export class TaskManager {
  constructor() {
    throw new Error("スマホ版では AI に任せる機能を使えません");
  }
}
