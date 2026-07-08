/**
 * lib/ultra/va-capacity.ts — admin-side capacity/phase guard for the ULTRA VA
 * scheduler (Inc 5, plan §2.2 "Capacity guard").
 *
 * Runs the MERGED Inc-1 `capacityGuard` (from `@/lib/va/schedule`) over the
 * roster a proposed edit WOULD produce, so the admin cannot push a VA past their
 * shift's warmup budget (`timeFeasible=false`) or into a phase-infeasible cadence
 * where per-brand intervals + the 15-min stagger collide (`phaseFeasible=false`).
 *
 * The scheduling MATH is NOT reimplemented here — this module only assembles the
 * same inputs dispatch uses (`buildShiftProfile` for the VA shift,
 * `loadVaRosterCampaignSlots` for the roster) and calls the shared guard, then
 * formats a clear admin rejection.
 *
 * Hook sites (both run the guard on the RESULTING roster BEFORE committing):
 *   1. VaAssignment create — `extraCreatorIds: [newCreator]` inside the
 *      Serializable tx (pass the tx client).
 *   2. Campaign.dailyVideos edit for a VA-managed creator — `overrideCampaigns`
 *      carries the affected campaigns with their NEW dailyVideos (also covers the
 *      0 → N case the roster's `dailyVideos > 0` filter would otherwise miss).
 */
import {
  capacityGuard,
  VA_MIN_GAP,
  type CapacityReport,
  type CampaignSlot,
} from "@/lib/va/schedule";
import {
  buildShiftProfile,
  loadVaRosterCampaignSlots,
  type PrismaClientOrTx,
} from "@/lib/ultra/schedule-context";
import { prisma } from "@/lib/prisma";

export interface VaCapacityOptions {
  /** Creators being ADDED to this VA (VaAssignment create guard). */
  readonly extraCreatorIds?: readonly string[];
  /**
   * Campaigns whose dailyVideos (or presence) the edit changes. Each entry
   * REPLACES the same-campaignId slot in the loaded roster (or is added when the
   * roster's `dailyVideos > 0` filter excluded a currently-0 campaign). Only
   * entries whose `creatorId` is in THIS VA's roster are applied — so the same
   * list can be passed when guarding multiple affected VAs.
   */
  readonly overrideCampaigns?: readonly CampaignSlot[];
  /**
   * MUTATING callers set this so a VA with NO `VaProfile` row makes the guard
   * THROW `MissingVaProfileError` instead of silently guarding against the
   * fabricated default 09:00–17:00 shift. Dispatch (loadUltraScheduleContext)
   * THROWS on a missing profile and holds every post for that VA, so a mutating
   * guard must never ACCEPT a roster dispatch would reject. The admin GET
   * capacity PREVIEW leaves this false — it is a preview, not a write.
   */
  readonly requireProfile?: boolean;
}

/**
 * Thrown by `checkVaCapacity` when `requireProfile` is set but the VA has no
 * `VaProfile` row. Mutating callers translate it into their own rejection
 * (assignment create → 409 "set the shift first"; the campaign edit hook →
 * SKIP that VA's guard, matching dispatch which would throw + hold posts).
 */
export class MissingVaProfileError extends Error {
  constructor(public readonly vaUserId: string) {
    super(`VA ${vaUserId} has no VaProfile row — set the shift before scheduling`);
    this.name = "MissingVaProfileError";
  }
}

/**
 * Compute the capacity report for the roster a proposed edit would produce.
 *
 * A VA with NO `VaProfile` row is guarded against the DEFAULT shift (09:00–17:00,
 * PRE 10 / POST 5) — `buildShiftProfile` treats `workingHours: null` as that
 * default — UNLESS `opts.requireProfile` is set, in which case a missing row
 * THROWS `MissingVaProfileError` (mutating callers must not accept what dispatch
 * would reject). This is a pre-flight preview; the real integrity guards (3-cap
 * count, the dispatch-time re-load) remain authoritative.
 *
 * @throws MissingVaProfileError when `opts.requireProfile` and the VA has no
 *         `VaProfile` row.
 *
 * @param client Prisma client or an interactive-tx client (so the VaAssignment
 *   create guard can run inside its Serializable transaction).
 */
export async function checkVaCapacity(
  vaUserId: string,
  opts: VaCapacityOptions = {},
  client: PrismaClientOrTx = prisma,
): Promise<CapacityReport> {
  const assignments = await client.vaAssignment.findMany({
    where: { vaUserId },
    select: { creatorUserId: true },
  });
  const managedCreatorIds = new Set(assignments.map((a) => a.creatorUserId));
  for (const id of opts.extraCreatorIds ?? []) managedCreatorIds.add(id);

  const profileRow = await client.vaProfile.findUnique({
    where: { vaUserId },
    select: { timezone: true, workingHours: true },
  });
  // A mutating caller (requireProfile) must NOT be guarded against a fabricated
  // default shift — dispatch throws on the missing row, so accepting here would
  // let through a roster dispatch will reject. Preview callers fall back below.
  if (opts.requireProfile && profileRow == null) {
    throw new MissingVaProfileError(vaUserId);
  }
  // Default shift when the VA has no profile yet (workingHours: null path).
  const profile = buildShiftProfile(
    profileRow ?? { timezone: "America/Los_Angeles", workingHours: null },
  );

  const loaded = await loadVaRosterCampaignSlots([...managedCreatorIds], client);

  // Key by campaignId; overrides for THIS VA's creators replace/add entries.
  const byId = new Map<string, CampaignSlot>(
    loaded.map((s) => [s.campaignId, s]),
  );
  for (const override of opts.overrideCampaigns ?? []) {
    if (managedCreatorIds.has(override.creatorId)) {
      byId.set(override.campaignId, override);
    }
  }

  return capacityGuard(profile, [...byId.values()]);
}

/**
 * Human-readable admin rejection for an over-capacity / phase-infeasible roster.
 * Distinguishes the two failure modes so the admin knows the fix (shorten the
 * roster / raise the shift vs. reduce dailyVideos or widen the post interval).
 */
export function capacityRejectionMessage(report: CapacityReport): string {
  const parts: string[] = [];
  if (!report.timeFeasible) {
    parts.push(
      `over shift capacity (needs ${report.requiredMinutes} min of warmup, only ${report.usableMinutes} usable)`,
    );
  }
  if (!report.phaseFeasible) {
    parts.push(
      `phase-infeasible (per-brand cadence + ${VA_MIN_GAP}-min stagger collide — reduce daily videos or widen the post interval)`,
    );
  }
  const detail = parts.length > 0 ? parts.join("; ") : "roster does not fit";
  return `This VA's schedule can't absorb the change: ${detail}.`;
}
