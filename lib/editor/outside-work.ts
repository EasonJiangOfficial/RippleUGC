/**
 * Org "editors may work outside" — shared copy + the CLAIM-only lookup.
 *
 * The flag lives on the org User row (`User.editorsMayWorkOutside`, default
 * TRUE). The only door that reads it for a refusal is `claimEditRequest`.
 * Deliver / release / escalate / payout must never import this check.
 */
import { prisma } from "@/lib/prisma";

/** Editor seats that can bind the org's outside-work rule. */
const EDITOR_SEAT_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

export function orgRestrictsOutsideWorkMessage(orgName: string): string {
  return `${orgName} restricts outside work.`;
}

export function orgSeatCostsOutsideWorkCopy(orgName: string): string {
  return `A seat at ${orgName} means you cannot claim new outside marketplace jobs. Jobs you already claimed will still finish.`;
}

export function orgDisplayName(org: {
  brandName?: string | null;
  name?: string | null;
}): string {
  return org.brandName || org.name || "This organization";
}

/**
 * An editor may claim an open marketplace job UNLESS they hold a seat on an
 * org whose `editorsMayWorkOutside` is false AND this job is outside that org.
 *
 * "Outside" = the request's `brandId` is not that restricted org (including
 * `brandId: null` marketplace / own-content jobs).
 * "Inside" = `brandId` matches a restricted org they sit on — those jobs
 * stay claimable.
 *
 * No editor seat → null (today's no-org editor). Leaving the org deletes the
 * seat and this function stops matching — no separate leave rule.
 */
export async function findRestrictingEditorOrg(
  editorUserId: string,
  requestBrandId: string | null,
): Promise<{ orgId: string; orgName: string } | null> {
  const seats = await prisma.brandTeamMember.findMany({
    where: {
      userId: editorUserId,
      role: { in: [...EDITOR_SEAT_ROLES] },
    },
    select: { brandId: true },
  });
  if (seats.length === 0) return null;

  const orgs = await prisma.user.findMany({
    where: { id: { in: seats.map((s) => s.brandId) } },
    select: {
      id: true,
      name: true,
      brandName: true,
      editorsMayWorkOutside: true,
    },
  });

  const restricted = orgs.filter((org) => org.editorsMayWorkOutside === false);
  if (restricted.length === 0) return null;
  if (requestBrandId && restricted.some((org) => org.id === requestBrandId)) {
    return null;
  }

  const actor = restricted[0]!;
  return { orgId: actor.id, orgName: orgDisplayName(actor) };
}
