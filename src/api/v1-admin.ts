import { Router } from "express";
import {
  VNextBootstrapPlan,
  VNextBootstrapPlanError,
  VNextBootstrapRegistration,
} from "../registry/vnext-bootstrap";
import { GroupCatalogConflictError } from "../registry/postgres-group-catalog";
import { ActiveRouteBinding } from "../registry/postgres-routing-registry";
import {
  ProvisionTopicInput,
  TopicProvisioningConflictError,
} from "../registry/topic-provisioner";
import { ProviderDeliveryError } from "../providers/provider-errors";
import { ProviderRegistryConflictError, ProviderMode } from "../providers/provider-registry";

export type V1AdminAction = "bootstrap:register" | "topic:provision";

export class V1AdminAuthorizationError extends Error {
  constructor(public readonly code: "ADMIN_UNAUTHORIZED" | "ADMIN_FORBIDDEN") {
    super(code);
    this.name = "V1AdminAuthorizationError";
  }
}

export interface V1AdminAuthorizer {
  authorize(input: {
    authorization?: string;
    action: V1AdminAction;
  }): Promise<void>;
}

export interface V1BootstrapControl {
  register(plan: VNextBootstrapPlan): Promise<VNextBootstrapRegistration>;
}

export interface V1TopicProvisionControl {
  provision(input: ProvisionTopicInput): Promise<ActiveRouteBinding>;
}

export type V1AdminResponse = {
  statusCode: number;
  body: Record<string, unknown>;
};

function record(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function list(value: unknown, code: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(code);
  return value.map((item) => record(item, code));
}

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function optionalText(value: unknown, code: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return text(value, code);
}

function mode(value: unknown): ProviderMode {
  const normalized = text(value, "BOOTSTRAP_PROVIDER_MODE_REQUIRED");
  if (normalized !== "HOSTED_BOT_API" && normalized !== "LOCAL_BOT_API") {
    throw new Error("BOOTSTRAP_PROVIDER_MODE_INVALID");
  }
  return normalized;
}

function plan(body: unknown): VNextBootstrapPlan {
  const input = record(body, "BOOTSTRAP_BODY_INVALID");
  return {
    providers: list(input.providers, "BOOTSTRAP_PROVIDERS_INVALID").map((item) => ({
      providerId: text(item.provider_id, "BOOTSTRAP_PROVIDER_ID_REQUIRED"),
      mode: mode(item.mode),
    })),
    botSlots: list(input.bot_slots, "BOOTSTRAP_BOT_SLOTS_INVALID").map((item) => ({
      botSlotId: text(item.bot_slot_id, "BOOTSTRAP_BOT_SLOT_ID_REQUIRED"),
      providerId: text(item.provider_id, "BOOTSTRAP_BOT_PROVIDER_ID_REQUIRED"),
      credentialRef: text(item.credential_ref, "BOOTSTRAP_CREDENTIAL_REF_REQUIRED"),
    })),
    pools: list(input.pools, "BOOTSTRAP_POOLS_INVALID").map((item) => ({
      poolKey: text(item.pool_key, "BOOTSTRAP_POOL_KEY_REQUIRED"),
      storageClass: text(item.storage_class, "BOOTSTRAP_STORAGE_CLASS_REQUIRED"),
    })),
    groups: list(input.groups, "BOOTSTRAP_GROUPS_INVALID").map((item) => ({
      groupKey: text(item.group_key, "BOOTSTRAP_GROUP_KEY_REQUIRED"),
      poolKey: text(item.pool_key, "BOOTSTRAP_GROUP_POOL_KEY_REQUIRED"),
      providerId: text(item.provider_id, "BOOTSTRAP_GROUP_PROVIDER_ID_REQUIRED"),
      bootstrapBotSlotId: text(item.bootstrap_bot_slot_id, "BOOTSTRAP_GROUP_BOT_SLOT_ID_REQUIRED"),
      telegramChatId: text(item.telegram_chat_id, "BOOTSTRAP_GROUP_CHAT_ID_REQUIRED"),
      shardKey: text(item.shard_key, "BOOTSTRAP_GROUP_SHARD_KEY_REQUIRED"),
    })),
  };
}

function topicInput(body: unknown): ProvisionTopicInput {
  const input = record(body, "TOPIC_PROVISION_BODY_INVALID");
  return {
    routeId: text(input.route_id, "ROUTE_ID_REQUIRED"),
    groupId: text(input.group_id, "GROUP_ID_REQUIRED"),
    reservationKey: text(input.reservation_key, "RESERVATION_KEY_REQUIRED"),
    topicName: text(input.topic_name, "TOPIC_NAME_REQUIRED"),
    topicGenerationId: optionalText(input.topic_generation_id, "TOPIC_GENERATION_ID_REQUIRED"),
  };
}

function registrationBody(value: VNextBootstrapRegistration): Record<string, unknown> {
  return {
    status: "registered_verifying",
    providers: value.providers.map((item) => ({
      provider_id: item.providerId,
      mode: item.mode,
      state: item.state,
    })),
    bot_slots: value.botSlots.map((item) => ({
      bot_slot_id: item.botSlotId,
      provider_id: item.providerId,
      state: item.state,
    })),
    pools: value.pools.map((item) => ({
      pool_id: item.poolId,
      pool_key: item.poolKey,
      storage_class: item.storageClass,
      state: item.state,
    })),
    groups: value.groups.map((item) => ({
      group_id: item.groupId,
      group_key: item.groupKey,
      pool_id: item.poolId,
      telegram_chat_id: item.telegramChatId,
      state: item.state,
    })),
    activation_performed: false,
  };
}

function topicBody(value: ActiveRouteBinding): Record<string, unknown> {
  return {
    status: "topic_generation_activated",
    route_id: value.routeId,
    group_id: value.groupId,
    generation: value.generation,
    message_thread_id: value.messageThreadId,
    activation_performed: true,
  };
}

function errorResponse(error: unknown): V1AdminResponse {
  if (error instanceof V1AdminAuthorizationError) {
    return {
      statusCode: error.code === "ADMIN_UNAUTHORIZED" ? 401 : 403,
      body: { status: "rejected", code: error.code },
    };
  }
  if (error instanceof ProviderDeliveryError) {
    return error.certainty === "NOT_COMMITTED"
      ? { statusCode: 503, body: { status: "not_committed", code: error.code } }
      : { statusCode: 409, body: { status: "uncertain", code: error.code } };
  }
  if (
    error instanceof VNextBootstrapPlanError
    || error instanceof GroupCatalogConflictError
    || error instanceof ProviderRegistryConflictError
    || error instanceof TopicProvisioningConflictError
  ) {
    return { statusCode: 409, body: { status: "rejected", code: error.code } };
  }
  if (error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message)) {
    return { statusCode: 422, body: { status: "rejected", code: error.message } };
  }
  return { statusCode: 500, body: { status: "failed", code: "INTERNAL_ERROR" } };
}

export class V1AdminApi {
  constructor(
    private readonly authorizer: V1AdminAuthorizer,
    private readonly bootstrap: V1BootstrapControl,
    private readonly topics?: V1TopicProvisionControl,
  ) {}

  async registerBootstrap(
    authorization: string | undefined,
    body: unknown,
  ): Promise<V1AdminResponse> {
    try {
      await this.authorizer.authorize({ authorization, action: "bootstrap:register" });
      const registered = await this.bootstrap.register(plan(body));
      return { statusCode: 201, body: registrationBody(registered) };
    } catch (error) {
      return errorResponse(error);
    }
  }

  async provisionTopic(
    authorization: string | undefined,
    body: unknown,
  ): Promise<V1AdminResponse> {
    try {
      await this.authorizer.authorize({ authorization, action: "topic:provision" });
      if (!this.topics) throw new Error("TOPIC_PROVISION_CONTROL_UNAVAILABLE");
      const activated = await this.topics.provision(topicInput(body));
      return { statusCode: 201, body: topicBody(activated) };
    } catch (error) {
      return errorResponse(error);
    }
  }
}

export function createV1AdminRouter(api: V1AdminApi): Router {
  const router = Router();
  router.post("/admin/bootstrap/register", async (req, res) => {
    const result = await api.registerBootstrap(req.header("authorization") ?? undefined, req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/admin/topics/provision", async (req, res) => {
    const result = await api.provisionTopic(req.header("authorization") ?? undefined, req.body);
    res.status(result.statusCode).json(result.body);
  });
  return router;
}
