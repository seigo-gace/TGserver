import Redis from "ioredis";
import { config } from "../config";

export const redis = new Redis(config.redis.url, {
  enableAutoPipelining: true,
  maxRetriesPerRequest: 3,
});

export async function pingRedis(): Promise<string> {
  return redis.ping();
}
