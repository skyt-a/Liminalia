import type { Widen } from "./widen.ts";
import type { stringsAgents } from "./agents.ts";
import { stringsAgentSettingsEn } from "./agent-settings-en.ts";
import { stringsPlaytestEn } from "./playtest-en.ts";
import { stringsAgentTasksEn } from "./agent-tasks-en.ts";

export const stringsAgentsEn: Widen<typeof stringsAgents> = {
  agents: {
    ...stringsAgentSettingsEn,
    ...stringsPlaytestEn,
    ...stringsAgentTasksEn,
  },
};
