/**
 * Backend gating helpers for the Community feature.
 *
 * COMMUNITY orgs are metrics-only: no posting, no payout calc, no pay-cycles,
 * no payments, no post-approval. Brand mutating/payout/posting routes call
 * `assertCommunityAllowed` (alias `blockIfCommunityOrg`) immediately after
 * their existing role check to reject COMMUNITY orgs with a 403.
 *
 * Middleware `getToken()` does NOT run the jwt callback, so `orgType` is not
 * reliably on the token. These guards re-verify `orgType` from the DB — never
 * trust the token alone. See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/** Org sub-type discriminator value for a metrics-only community org. */
export const COMMUNITY_ORG_TYPE = "COMMUNITY" as const;

/** Brand nav prefixes hidden for COMMUNITY orgs (pay-cycles + payments). */
export const COMMUNITY_HIDDEN_BRAND_NAV: ReadonlySet<string> = new Set([
  "/brand/payments",
]);

/**
 * True when the given user's org is a metrics-only COMMUNITY. Reads `orgType`
 * from the DB (authoritative — does not trust a possibly-stale JWT).
 */
export async function isCommunityOrg(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { orgType: true },
  });
  return user?.orgType === COMMUNITY_ORG_TYPE;
}

/**
 * Guard for brand mutating/payout/posting routes: returns a 403 NextResponse
 * when the acting user's org is COMMUNITY, else `null` (caller proceeds).
 *
 * Usage at the top of a brand route, after the role check:
 *   const blocked = await assertCommunityAllowed(brandId);
 *   if (blocked) return blocked;
 */
export async function assertCommunityAllowed(
  userId: string,
): Promise<NextResponse | null> {
  if (await isCommunityOrg(userId)) {
    return NextResponse.json(
      { error: "Not available for communities" },
      { status: 403 },
    );
  }
  return null;
}

/**
 * Alias for {@link assertCommunityAllowed}, matching the spec's naming. Returns
 * a 403 NextResponse if the user's org is COMMUNITY, else `null`.
 */
export const blockIfCommunityOrg = assertCommunityAllowed;
