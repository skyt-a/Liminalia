export { containedFile as workFile } from "@liminalia/project/contained-path";
/**
 * AI エージェントに作業コピー上でプロジェクトの編集タスクを実行させ、検証・反映を行うパッケージ（@liminalia/agents）。
 * UI や Electron に依存しないため、Studio サーバー、CLI（lim）、外部エディタ統合から共通で利用できる。
 */
export * from "./types.ts";
export { ACP_REGISTRY_URL, BUILT_IN_AGENTS, buildCatalog, findOnPath, localAgent, registryAgents, type CatalogEntry } from "./catalog.ts";
export { ASSET_SKIP, ASSET_SNAPSHOT, assetFiles, diffAssets, readAdopted, snapshotAssets, workcopyAssets, writeAdopted, writeSnapshot, type AssetAdopted, type AssetChangeRaw, type AssetDiff } from "./assets.ts";
export { assetsTouched, changedFiles, createWorkcopy, gitFor, openWorkcopy, removeWorkcopy, textFiles, type Workcopy } from "./workcopy.ts";
export { adopt, filePair, folderWriter, PICKABLE_FILE, type AdoptOutcome, type AdoptRewrite, type AdoptWriter } from "./adopt.ts";
export { agentInstructions, agentInstructionsPreview, targetsNote } from "./instructions.ts";
export { attachmentMeta, imageBase64, withAttachmentNote } from "./attachments.ts";
export { mcpProfileOf, providerKeyOf, TaskManager, taskTurnsOf, type AdoptState, type PlanAgent, type TaskHost } from "./tasks.ts";
export { mergeChildren, type ChildResult, type MergeOutcome } from "./plan-merge.ts";
export { acpOptions, acpProbe, readAcpOptions, startAcp } from "./adapters/acp.ts";
export { codexOptions, codexOptionsFrom, codexProbe, startCodex } from "./adapters/codex.ts";
export { CLAUDE_OPTIONS, startClaude } from "./adapters/claude.ts";
export { startCli } from "./adapters/cli.ts";
export { agentOptions, agentProbe } from "./options.ts";
export { acpLoginFrom, codexLoginFrom, isAccountRestrictedMessage, isAuthMessage, isRateLimitMessage, isSubscriptionBlockedMessage, parseRateLimitCooldownMs, providerStopReason, type AgentProbe, type ProviderStop, type ProviderStopKind } from "./login.ts";
export { CLIENT_VERSION, claudeAgentEnv, claudeEnvOverrides, cleanAgentEnv, EMPTY_CREDENTIAL_ENV_KEYS, STRIPPED_AGENT_ENV_KEYS } from "./env.ts";
export { AgentGuard, DEFAULT_AGENT_GUARD_LIMITS, type AgentGuardLimits, type AgentPause } from "./guard.ts";
export { APPROVAL_OPTION, approvalLevel } from "./approval.ts";
export { startConsult, type ConsultMcp, type ConsultSession } from "./consult.ts";
export type { WorkStorage } from "./work-storage.ts";
