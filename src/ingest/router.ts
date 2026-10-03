import { Severity, RoutingDestination } from "../types";
import { StorageRegistry } from "../storage/registry";

export class RouterError extends Error {
  constructor(public code: string, msg: string) { super(msg); }
}

export class Router {
  constructor(private reg: StorageRegistry) {}

  resolve(projectId: string, severity: Severity): RoutingDestination {
    const proj = this.reg.registry.projects[projectId];
    if (!proj) throw new RouterError("PROJECT_UNKNOWN", `unknown project ${projectId}`);
    const group = this.reg.registry.groups[proj.storage_group_id];
    if (!group) throw new RouterError("GROUP_UNKNOWN", `unknown group`);

    const topicName = proj.topic_name || `${proj.topic_prefix}${severity}`;
    const st = this.reg.state[projectId]?.[topicName];
    if (!st || st.topic_id === 0)
      throw new RouterError("TOPIC_NOT_PROVISIONED",
        `topic ${topicName} not provisioned. Run topics:provision first.`);

    return { chatId: group.telegram_chat_id, topicId: st.topic_id, topicName };
  }
}
