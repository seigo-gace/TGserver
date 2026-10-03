import * as fs from "fs";

interface Registry {
  groups: Record<string, { telegram_chat_id: string; projects: string[];
    capacity: { max_projects: number; max_topics: number } }>;
  projects: Record<string, { storage_group_id: string; topic_prefix: string; topic_name?: string }>;
}
type TopicState = Record<string, Record<string,
  { topic_id: number; created_at: string; successor_serial: number }>>;

export class StorageRegistry {
  registry: Registry;
  state: TopicState;
  constructor(regPath = "storage-registry.json", statePath = ".tgs-state/topics.json") {
    this.registry = JSON.parse(fs.readFileSync(regPath, "utf-8"));
    this.state = JSON.parse(fs.readFileSync(statePath, "utf-8"));
  }
}
