export type ProviderMode = "HOSTED_BOT_API" | "LOCAL_BOT_API";

export type ProviderState =
  | "STANDBY"
  | "VERIFYING"
  | "ACTIVE"
  | "DRAINING"
  | "RETIRED"
  | "QUARANTINED";

export type BotSlotState = ProviderState;
export type GroupBotSlotState = "STANDBY" | "ACTIVE" | "DRAINING" | "QUARANTINED";

export type ProviderCapabilities = {
  schemaVersion: 1;
  maxUploadBytes?: number;
  maxDownloadBytes?: number;
  supportsLocalPathUpload?: boolean;
  supportsBatchDelete?: boolean;
  supportsBatchCopy?: boolean;
  supportsBatchForward?: boolean;
  supportsTopicManagement?: boolean;
  supportsRichMessages?: boolean;
  supportsKnownLocatorLookup?: boolean;
};

export type ProviderRecord = {
  providerId: string;
  mode: ProviderMode;
  state: ProviderState;
  capabilities: ProviderCapabilities;
  capabilityRevision: number;
  lastVerifiedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type BotSlotRecord = {
  botSlotId: string;
  providerId: string;
  credentialRef: string;
  state: BotSlotState;
  cooldownUntil?: string;
  lastHealthyAt?: string;
  lastErrorCode?: string;
  createdAt: string;
  updatedAt: string;
};

export type EligibleBotSlot = {
  botSlotId: string;
  providerId: string;
  providerMode: ProviderMode;
  credentialRef: string;
  capabilities: ProviderCapabilities;
  capabilityRevision: number;
};

export class ProviderRegistryConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ProviderRegistryConflictError";
  }
}

function positiveSafeInteger(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function optionalBoolean(value: unknown, code: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(code);
  return value;
}

export function normalizeProviderCapabilities(value: unknown): ProviderCapabilities {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("PROVIDER_CAPABILITIES_INVALID");
  }
  const input = value as Record<string, unknown>;
  if (input.schemaVersion !== 1) throw new Error("PROVIDER_CAPABILITY_SCHEMA_UNSUPPORTED");
  const allowed = new Set([
    "schemaVersion",
    "maxUploadBytes",
    "maxDownloadBytes",
    "supportsLocalPathUpload",
    "supportsBatchDelete",
    "supportsBatchCopy",
    "supportsBatchForward",
    "supportsTopicManagement",
    "supportsRichMessages",
    "supportsKnownLocatorLookup",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new Error(`PROVIDER_CAPABILITY_FIELD_UNKNOWN:${key}`);
  }

  return {
    schemaVersion: 1,
    maxUploadBytes: input.maxUploadBytes === undefined
      ? undefined
      : positiveSafeInteger(input.maxUploadBytes, "PROVIDER_MAX_UPLOAD_BYTES_INVALID"),
    maxDownloadBytes: input.maxDownloadBytes === undefined
      ? undefined
      : positiveSafeInteger(input.maxDownloadBytes, "PROVIDER_MAX_DOWNLOAD_BYTES_INVALID"),
    supportsLocalPathUpload: optionalBoolean(
      input.supportsLocalPathUpload,
      "PROVIDER_LOCAL_PATH_CAPABILITY_INVALID",
    ),
    supportsBatchDelete: optionalBoolean(
      input.supportsBatchDelete,
      "PROVIDER_BATCH_DELETE_CAPABILITY_INVALID",
    ),
    supportsBatchCopy: optionalBoolean(
      input.supportsBatchCopy,
      "PROVIDER_BATCH_COPY_CAPABILITY_INVALID",
    ),
    supportsBatchForward: optionalBoolean(
      input.supportsBatchForward,
      "PROVIDER_BATCH_FORWARD_CAPABILITY_INVALID",
    ),
    supportsTopicManagement: optionalBoolean(
      input.supportsTopicManagement,
      "PROVIDER_TOPIC_MANAGEMENT_CAPABILITY_INVALID",
    ),
    supportsRichMessages: optionalBoolean(
      input.supportsRichMessages,
      "PROVIDER_RICH_MESSAGES_CAPABILITY_INVALID",
    ),
    supportsKnownLocatorLookup: optionalBoolean(
      input.supportsKnownLocatorLookup,
      "PROVIDER_LOCATOR_LOOKUP_CAPABILITY_INVALID",
    ),
  };
}

export interface ProviderBotRegistry {
  registerProvider(input: {
    providerId: string;
    mode: ProviderMode;
  }): Promise<ProviderRecord>;
  recordProviderVerification(input: {
    providerId: string;
    expectedRevision: number;
    capabilities: ProviderCapabilities;
    verifiedAt: string;
  }): Promise<ProviderRecord>;
  activateProvider(providerId: string): Promise<ProviderRecord>;
  registerBotSlot(input: {
    botSlotId: string;
    providerId: string;
    credentialRef: string;
  }): Promise<BotSlotRecord>;
  activateBotSlot(botSlotId: string): Promise<BotSlotRecord>;
  assignBotSlotToGroup(input: {
    groupId: string;
    botSlotId: string;
  }): Promise<void>;
  recordBotCooldown(input: {
    botSlotId: string;
    cooldownUntil: string;
    errorCode: string;
  }): Promise<BotSlotRecord>;
  clearBotCooldown(input: {
    botSlotId: string;
    healthyAt: string;
  }): Promise<BotSlotRecord>;
  listEligibleBotSlotsForGroup(groupId: string, now: string): Promise<EligibleBotSlot[]>;
}
