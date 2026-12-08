import { ACTIVITIES, ACTIVITY_METHODS, REPOSITORY_READS } from "./activities.js";
import { INSTRUCTION_BLOCKS } from "./instructions.js";

/**
 * What each kind of 2c8 work needs, for a client that loads only part of this server into
 * an agent's context: `get_methodology` topic `activity-index`.
 */
export function activityIndex() {
  return {
    id: "activity-index",
    version: 1,
    activities: ACTIVITIES,
    instructionBlocks: INSTRUCTION_BLOCKS,
    methods: ACTIVITY_METHODS,
    repositoryReads: REPOSITORY_READS,
  };
}
