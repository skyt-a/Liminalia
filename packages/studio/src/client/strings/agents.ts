import { stringsAgentSettings } from "./agent-settings.ts";
import { stringsPlaytest } from "./playtest.ts";
import { stringsAgentTasks } from "./agent-tasks.ts";

export const stringsAgents = {
  agents: {
    ...stringsAgentSettings,
    ...stringsPlaytest,
    ...stringsAgentTasks,
  },
} as const;
