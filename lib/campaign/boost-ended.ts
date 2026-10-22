/**
 * lib/campaign/boost-ended.ts — THE CONVERTED-DEAL MARKER (seam S4).
 *
 * Owner, 2026-10-21: "revert all boosted camapigns to normal" and, for the
 * converted deals, "Convert + in-app prompt". The data migration turns every
 * BOOSTED deal NORMAL and KEEPS `boostedAt` (S5), so a deal that was boosted is
 * one that is NORMAL with a `boostedAt`. The in-app prompt ("Boosted posting
 * has ended. Connect your own accounts to keep posting.") shows on it until the
 * creator has connected one of their own accounts to it.
 *
 * `boostEnded` = fulfilment NORMAL, boostedAt set, not archived, and no bound
 * account that can post on the normal rail (a token, not disconnected, not a
 * PARTNER handle). The token is asked of Postgres and never projected.
 */
import { prisma } from "@/lib/prisma";
import { sameRailWhere } from "@/lib/connected-account/rails";

export interface BoostEndedCandidate {
  id: string;
  fulfilment: string;
  boostedAt: Date | null;
  archivedAt: Date | null;
}

/** Was this deal boosted before boosted posting ended? (No I/O.) */
export function wasBoosted(c: BoostEndedCandidate): boolean {
  return c.fulfilment === "NORMAL" && c.boostedAt != null && c.archivedAt == null;
}

/** The ids of the deals that should show the "Boosted posting has ended" prompt. One query. */
export async function loadBoostEndedIds(campaigns: readonly BoostEndedCandidate[]): Promise<Set<string>> {
  const candidates = campaigns.filter(wasBoosted).map((c) => c.id);
  if (candidates.length === 0) return new Set();
  const ownRail = await prisma.connectedAccount.findMany({
    where: {
      campaignId: { in: candidates },
      disconnectedAt: null,
      provider: { not: "PARTNER" },
      ...sameRailWhere(true),
    },
    select: { campaignId: true },
  });
  const connected = new Set(ownRail.map((a) => a.campaignId));
  return new Set(candidates.filter((id) => !connected.has(id)));
}
