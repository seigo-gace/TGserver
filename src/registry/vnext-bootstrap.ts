import {
  GroupCatalogRecord,
  GroupPoolRecord,
  GroupCatalogState,
} from "./postgres-group-catalog";
import {
  BotSlotRecord,
  ProviderMode,
  ProviderRecord,
} from "../providers/provider-registry";

export type VNextBootstrapProvider = {
  providerId: string;
  mode: ProviderMode;
};

export type VNextBootstrapBotSlot = {
  botSlotId: string;
  providerId: string;
  credentialRef: string;
};

export type VNextBootstrapPool = {
  poolKey: string;
  storageClass: string;
};

export type VNextBootstrapGroup = {
  groupKey: string;
  poolKey: string;
  providerId: string;
  bootstrapBotSlotId: string;
  telegramChatId: string;
  shardKey: string;
};

export type VNextBootstrapPlan = {
  providers: readonly VNextBootstrapProvider[];
  botSlots: readonly VNextBootstrapBotSlot[];
  pools: readonly VNextBootstrapPool[];
  groups: readonly VNextBootstrapGroup[];
};

export type VNextBootstrapRegistration = {
  providers: ProviderRecord[];
  botSlots: BotSlotRecord[];
  pools: GroupPoolRecord[];
  groups: GroupCatalogRecord[];
};

export class VNextBootstrapPlanError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextBootstrapPlanError";
  }
}

export interface BootstrapProviderRegistrar {
  registerProvider(input: { providerId: string; mode: ProviderMode }): Promise<ProviderRecord>;
  registerBotSlot(input: {
    botSlotId: string;
    providerId: string;
    credentialRef: string;
  }): Promise<BotSlotRecord>;
}

export interface BootstrapGroupRegistrar {
  registerPool(input: {
    poolKey: string;
    storageClass: string;
    initialState?: GroupCatalogState;
  }): Promise<GroupPoolRecord>;
  registerGroup(input: {
    groupKey: string;
    poolKey: string;
    providerId: string;
    botSlotId: string;
    telegramChatId: string;
    shardKey: string;
    initialState?: GroupCatalogState;
  }): Promise<GroupCatalogRecord>;
}

function text(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextBootstrapPlanError(code);
  return normalized;
}

function logicalCredentialRef(value: string): string {
  const normalized = text(value, "BOOTSTRAP_CREDENTIAL_REF_REQUIRED");
  if (!/^[a-z][a-z0-9._-]{2,127}$/.test(normalized)) {
    throw new VNextBootstrapPlanError("BOOTSTRAP_CREDENTIAL_REF_INVALID");
  }
  return normalized;
}

function providerMode(value: ProviderMode): ProviderMode {
  if (value !== "HOSTED_BOT_API" && value !== "LOCAL_BOT_API") {
    throw new VNextBootstrapPlanError("BOOTSTRAP_PROVIDER_MODE_INVALID");
  }
  return value;
}

function unique(values: readonly string[], code: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw new VNextBootstrapPlanError(code);
    seen.add(value);
  }
}

export function normalizeVNextBootstrapPlan(plan: VNextBootstrapPlan): VNextBootstrapPlan {
  const providers = plan.providers.map((provider) => ({
    providerId: text(provider.providerId, "BOOTSTRAP_PROVIDER_ID_REQUIRED"),
    mode: providerMode(provider.mode),
  }));
  const botSlots = plan.botSlots.map((bot) => ({
    botSlotId: text(bot.botSlotId, "BOOTSTRAP_BOT_SLOT_ID_REQUIRED"),
    providerId: text(bot.providerId, "BOOTSTRAP_BOT_PROVIDER_ID_REQUIRED"),
    credentialRef: logicalCredentialRef(bot.credentialRef),
  }));
  const pools = plan.pools.map((pool) => ({
    poolKey: text(pool.poolKey, "BOOTSTRAP_POOL_KEY_REQUIRED"),
    storageClass: text(pool.storageClass, "BOOTSTRAP_STORAGE_CLASS_REQUIRED"),
  }));
  const groups = plan.groups.map((group) => ({
    groupKey: text(group.groupKey, "BOOTSTRAP_GROUP_KEY_REQUIRED"),
    poolKey: text(group.poolKey, "BOOTSTRAP_GROUP_POOL_KEY_REQUIRED"),
    providerId: text(group.providerId, "BOOTSTRAP_GROUP_PROVIDER_ID_REQUIRED"),
    bootstrapBotSlotId: text(group.bootstrapBotSlotId, "BOOTSTRAP_GROUP_BOT_SLOT_ID_REQUIRED"),
    telegramChatId: text(group.telegramChatId, "BOOTSTRAP_GROUP_CHAT_ID_REQUIRED"),
    shardKey: text(group.shardKey, "BOOTSTRAP_GROUP_SHARD_KEY_REQUIRED"),
  }));

  unique(providers.map((provider) => provider.providerId), "BOOTSTRAP_PROVIDER_ID_DUPLICATE");
  unique(botSlots.map((bot) => bot.botSlotId), "BOOTSTRAP_BOT_SLOT_ID_DUPLICATE");
  unique(pools.map((pool) => pool.poolKey), "BOOTSTRAP_POOL_KEY_DUPLICATE");
  unique(groups.map((group) => group.groupKey), "BOOTSTRAP_GROUP_KEY_DUPLICATE");
  unique(groups.map((group) => group.telegramChatId), "BOOTSTRAP_GROUP_CHAT_ID_DUPLICATE");

  const providersById = new Map(providers.map((provider) => [provider.providerId, provider]));
  const botsById = new Map(botSlots.map((bot) => [bot.botSlotId, bot]));
  const poolKeys = new Set(pools.map((pool) => pool.poolKey));

  for (const bot of botSlots) {
    if (!providersById.has(bot.providerId)) {
      throw new VNextBootstrapPlanError("BOOTSTRAP_BOT_PROVIDER_NOT_PLANNED");
    }
  }
  for (const group of groups) {
    if (!poolKeys.has(group.poolKey)) {
      throw new VNextBootstrapPlanError("BOOTSTRAP_GROUP_POOL_NOT_PLANNED");
    }
    if (!providersById.has(group.providerId)) {
      throw new VNextBootstrapPlanError("BOOTSTRAP_GROUP_PROVIDER_NOT_PLANNED");
    }
    const bot = botsById.get(group.bootstrapBotSlotId);
    if (!bot) throw new VNextBootstrapPlanError("BOOTSTRAP_GROUP_BOT_NOT_PLANNED");
    if (bot.providerId !== group.providerId) {
      throw new VNextBootstrapPlanError("BOOTSTRAP_GROUP_BOT_PROVIDER_MISMATCH");
    }
  }

  return { providers, botSlots, pools, groups };
}

/**
 * Safe Control Store registration boundary for an already-decided bootstrap plan.
 *
 * This service deliberately performs registration only. It never verifies or
 * activates Providers, Bots, Pools, Groups, Routes, or traffic. Concrete pool
 * mapping, capability evidence, and activation remain explicit caller-owned
 * approval steps; raw Bot tokens are not accepted by this contract.
 */
export class VNextBootstrapRegistrar {
  constructor(
    private readonly providerRegistry: BootstrapProviderRegistrar,
    private readonly groupCatalog: BootstrapGroupRegistrar,
  ) {}

  async register(planInput: VNextBootstrapPlan): Promise<VNextBootstrapRegistration> {
    const plan = normalizeVNextBootstrapPlan(planInput);
    const providers: ProviderRecord[] = [];
    const botSlots: BotSlotRecord[] = [];
    const pools: GroupPoolRecord[] = [];
    const groups: GroupCatalogRecord[] = [];

    for (const provider of plan.providers) {
      providers.push(await this.providerRegistry.registerProvider(provider));
    }
    for (const bot of plan.botSlots) {
      botSlots.push(await this.providerRegistry.registerBotSlot(bot));
    }
    for (const pool of plan.pools) {
      pools.push(await this.groupCatalog.registerPool({ ...pool, initialState: "VERIFYING" }));
    }
    for (const group of plan.groups) {
      groups.push(await this.groupCatalog.registerGroup({
        groupKey: group.groupKey,
        poolKey: group.poolKey,
        providerId: group.providerId,
        botSlotId: group.bootstrapBotSlotId,
        telegramChatId: group.telegramChatId,
        shardKey: group.shardKey,
        initialState: "VERIFYING",
      }));
    }

    return { providers, botSlots, pools, groups };
  }
}
