import { ProviderBotRegistry, EligibleBotSlot } from "../providers/provider-registry";
import { ActiveGroup, PostgresRoutingRegistry } from "../registry/postgres-routing-registry";
import {
  GroupPlacementDecision,
  GroupPressureSnapshot,
  MeasuredGroupPlacementStrategy,
} from "../routing/group-placement";
import {
  BotPressureSnapshot,
  BotSelectionDecision,
  MeasuredBotSelectionStrategy,
} from "./bot-selection";

export interface DispatchPressureSource {
  groups(groups: readonly ActiveGroup[], nowMs: number): Promise<readonly GroupPressureSnapshot[]>;
  bots(slots: readonly EligibleBotSlot[], nowMs: number): Promise<readonly BotPressureSnapshot[]>;
}

export type DispatchPlan = {
  group: GroupPlacementDecision;
  bot: BotSelectionDecision;
};

export class VNextDispatchPlanner {
  constructor(
    private readonly routing: Pick<PostgresRoutingRegistry, "listActiveGroups">,
    private readonly providers: Pick<ProviderBotRegistry, "listEligibleBotSlotsForGroup">,
    private readonly groupPlacement: MeasuredGroupPlacementStrategy,
    private readonly botSelection: MeasuredBotSelectionStrategy,
    private readonly pressure: DispatchPressureSource,
  ) {}

  async plan(input: {
    poolId: string;
    nowMs: number;
    nowIso: string;
  }): Promise<DispatchPlan> {
    const poolId = input.poolId.trim();
    if (!poolId) throw new Error("POOL_ID_REQUIRED");
    if (!Number.isFinite(input.nowMs) || input.nowMs <= 0) throw new Error("DISPATCH_NOW_INVALID");
    const now = new Date(input.nowIso);
    if (Number.isNaN(now.getTime())) throw new Error("DISPATCH_NOW_ISO_INVALID");

    const groups = await this.routing.listActiveGroups(poolId);
    const groupSnapshots = await this.pressure.groups(groups, input.nowMs);
    const group = this.groupPlacement.select(groups, groupSnapshots, input.nowMs);

    const slots = await this.providers.listEligibleBotSlotsForGroup(
      group.selected.groupId,
      now.toISOString(),
    );
    const botSnapshots = await this.pressure.bots(slots, input.nowMs);
    const bot = this.botSelection.select(slots, botSnapshots, input.nowMs);

    return { group, bot };
  }
}
