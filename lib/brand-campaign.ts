import { prisma } from "@/lib/prisma";
import { createId } from "@paralleldrive/cuid2";

/**
 * Get or create the brand's single UGC-program Campaign record.
 * Each brand has exactly one ongoing campaign.
 *
 * `orderBy` MUST fully order the candidate set (createdAt, then id) — there
 * is no unique constraint on (userId, brandId) in the schema, and several
 * settings-page widgets independently GET /api/brand/campaign on mount, each
 * running this same non-atomic check-then-create. A brand-new account can
 * therefore end up with more than one row here, sharing (or nearly sharing)
 * the same createdAt. Without a secondary tiebreaker, ORDER BY ties are not
 * guaranteed to resolve to the same row on every call — a PATCH could update
 * one duplicate while the very next GET resolves to the other, silently
 * "reverting" any field just saved (reported bug: Daily Video Target
 * reverting to its default after a page refresh). `id` is unique, so adding
 * it as the secondary sort key makes the resolved row fully deterministic
 * across calls even when duplicates already exist in production.
 */
export async function getOrCreateBrandCampaign(brandId: string) {
  // Try existing — prefer the one where this brand is both owner and brand
  const existing = await prisma.campaign.findFirst({
    where: { brandId, userId: brandId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (existing) return existing;

  // Fallback: any campaign where brandId matches (brand created but userId differs)
  const brandLinked = await prisma.campaign.findFirst({
    where: { brandId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (brandLinked) return brandLinked;

  // Fetch brand info for naming
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { brandName: true, brandColors: true, name: true },
  });

  const colors = (brand?.brandColors as { primary?: string } | null) ?? null;
  const primaryColor = colors?.primary ?? "#3B82F6";
  const brandLabel = brand?.brandName ?? brand?.name ?? "Brand";

  return prisma.campaign.create({
    data: {
      userId: brandId, // brand is both "owner" and "brand"
      brandId,
      name: `${brandLabel} UGC Program`,
      description: "Ongoing UGC creator program",
      color: primaryColor,
      inviteCode: createId().slice(0, 8).toUpperCase(),
      // Stack 2 owner ruling: NEW brand programs count views for 14 days
      // (brand-adjustable 1-365 in Payment Structure). Deliberately an
      // APP-LEVEL default, not a schema default — existing campaigns keep
      // NULL (= inherit the admin site setting, byte-identical behavior).
      viewFreezeDays: 14,
      // Stack 3 owner ruling: NEW brand programs opt into a 14-day
      // post-close maturity window out of the box (brand-adjustable in
      // Payment Structure, or switchable back to CYCLE_ONLY). Same
      // app-level-default-not-schema-default reasoning as viewFreezeDays
      // above — existing campaigns keep NULL (= inherit the platform
      // default, which stays CYCLE_ONLY so no existing brand's money
      // behavior silently changes).
      cyclePayoutMode: "MATURITY_WINDOW",
      maturityWindowDays: 14,
      // Owner ruling 2026-07-29 ("Even on the brand side, they're gonna have it
      // on. Every brand, every campaign approves videos."): a NEW brand program
      // holds creators' posts for review out of the box, reviewable in the
      // on-site Approvals queue. Brand-adjustable at any time in the Post
      // Approval card on brand settings.
      //
      // APP-LEVEL default, NOT a schema default — same reasoning as
      // viewFreezeDays / cyclePayoutMode above, and here it is load-bearing
      // rather than stylistic. `Campaign.requireApproval @default(false)` and
      // `approvalMode @default("NONE")` are the FAIL-CLOSED FLOOR for the
      // null-carry path in lib/campaign/brand-approval-carry.ts: a replica
      // created from a master that is not brand-sponsored carries NOTHING and
      // must land on those defaults (asserted against real Postgres in
      // integration/join-brand-approval-carry.integration.test.ts). Flipping
      // the schema default would arm approval on every campaign row that never
      // opted in, including creators' own campaigns and standalone replicas.
      // Setting it HERE arms exactly one thing: a brand program being created
      // right now.
      requireApproval: true,
      approvalMode: "ON_SITE",
    },
  });
}
