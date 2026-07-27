/**
 * Back-fill `PublicCreator.popularCampaignId` (and, where possible,
 * `popularNicheId`) for popular creators that already have a real campaign
 * association but were never assigned one through the admin UI.
 *
 * Owner ask 2026-07-26: "for creators already apart of camapigns, auto assign
 * them that campaign" … "if the campaign is availabe if it doesnt show up
 * dont worry about it" … "after that run the auto assignment for creators who
 * have no assigned campaign but do have a campaign attached to them".
 *
 * ─── DRY RUN IS THE DEFAULT ─────────────────────────────────────────────────
 *
 *   npx tsx scripts/assign-popular-creator-campaigns.ts            # report only
 *   npx tsx scripts/assign-popular-creator-campaigns.ts --apply    # writes
 *   ... --include-communities   # also assign community-owned programs (off
 *                               # by default — see the `community` field)
 *
 * Nothing is written without `--apply`. The owner wants this run only AFTER
 * the `ref:instagram:<id>` placeholder handles are resolved on their own
 * branch, so it ships un-run.
 *
 * ─── Where the association comes from (and where it does NOT) ──────────────
 *
 * The ONLY source is `CampaignRefreshLink` — the row that says "this campaign
 * tracks this creator as a refresh/inspiration source". That is a real,
 * explicit campaign membership.
 *
 * COMMUNITIES ARE NOT CAMPAIGNS. The owner was explicit: "some popular
 * creators have community tags, communities arent the same thing as
 * campaigns". A community is a User (`role: BRAND`, `orgType: COMMUNITY`) that
 * may OWN campaigns; the blue tag on the admin popular-creator row renders a
 * campaign name, and in production the largest one ("Creator Catalyst UGC
 * Program", 29 of 221 links) is a community's master campaign. This script
 * never reads community membership, never reads `User`, and never infers an
 * association from an org relationship — only from an actual
 * CampaignRefreshLink row. A creator whose only connection to a community is
 * "the community exists" gets nothing.
 *
 * ─── Tie-break, stated explicitly ──────────────────────────────────────────
 *
 * A creator can be linked to many campaigns (production: several creators are
 * linked to 5+ replica campaigns of the same brand). The rule, identical to
 * the one the admin list already displays so the script and the UI can never
 * disagree:
 *
 *   1. Walk the creator's CampaignRefreshLink rows MOST RECENT FIRST
 *      (`createdAt desc`) — the newest tracking decision wins.
 *   2. Resolve a replica to its master (`masterCampaignId`), so all of a
 *      brand's replicas collapse onto the one campaign an admin would pick
 *      from the "Assign to campaign…" dropdown.
 *   3. Take the first one. There is no "most links wins" heuristic: link
 *      counts are an artifact of how many creators happened to join, not of
 *      which campaign the creator belongs to.
 *
 * This is `deriveInspirationCampaignsForCreators` verbatim — the script calls
 * it rather than re-implementing the rule.
 *
 * ─── Niche handling (a deliberate, documented divergence) ───────────────────
 *
 * The manual "Assign to campaign…" path resolves the campaign's niche
 * (own → master's) and WRITES it as `popularNicheId`, refusing outright when
 * the campaign has none. This script:
 *
 *   - resolves the niche with the SAME rule (`resolveCampaignNicheId`), and
 *   - writes it FILL-IF-NULL — a niche an admin picked by hand is never
 *     overwritten by a bulk backfill, and
 *   - still assigns `popularCampaignId` when the campaign has no niche at all,
 *     rather than refusing the whole row.
 *
 * That last point matters in practice: a read-only production probe on
 * 2026-07-26 found that NOT ONE campaign linked to a popular creator has a
 * niche set. Under the manual path's rule this script would assign nothing,
 * forever. `popularCampaignId` is provenance (it is what the admin dropdown
 * binds to); `popularNicheId` is what drives member visibility. Recording the
 * provenance is useful on its own and cannot mis-target anybody, because a
 * null niche surfaces the creator under "All" exactly as it does today.
 */
import { PrismaClient } from "@prisma/client";
import {
  deriveInspirationCampaignsForCreators,
  resolveCampaignNicheId,
} from "@/lib/campaign/niche-stamp";

const prisma = new PrismaClient();

interface Plan {
  creatorId: string;
  username: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  /** Niche we would write, or null when the campaign resolves to none. */
  nicheId: string | null;
  /** True when the creator already has a hand-picked niche we must not touch. */
  nicheAlreadySet: boolean;
  /**
   * True when the target campaign is owned by a COMMUNITY org
   * (`campaign.brand.orgType === "COMMUNITY"` — the same test
   * `isCommunityCampaign` in lib/campaign-categories.ts uses, and the same one
   * the admin row's chip renders). SKIPPED unless `--include-communities`.
   *
   * Why skipped by default, owner 2026-07-26: "some popular creators have
   * community tags, communities arent the same thing as campaigns". Measured
   * on this dry run: 14 of the 49 derivable assignments point at one of the
   * two community masters ("Creator Catalyst UGC Program", "User Generated
   * Motion UGC Program").
   *
   * The decisive argument is coherence, not just the owner's wording: both
   * community masters are `isJoinable: false` with `nicheId: null`, so
   *   - the admin "Assign to campaign…" dropdown filters them OUT
   *     (AdminInspirationTab: `isJoinable && niche`), and
   *   - the manual service path THROWS on them
   *     ("This campaign has no niche yet", popular-creators.ts).
   * Writing by script a `popularCampaignId` the UI refuses to write and
   * cannot display would leave the row bound to a campaign the admin can
   * neither see nor change. Recording nothing is the honest state, and the
   * owner already blessed doing nothing here: "if the campaign is availabe if
   * it doesnt show up dont worry about it".
   */
  community: boolean;
}

export interface AssignResult {
  /** Popular creators with no popularCampaignId — the candidate pool. */
  scanned: number;
  /** Candidates with a derivable campaign. */
  planned: number;
  /** Candidates with NO derivable campaign — left alone, by design. */
  noCampaign: number;
  /** Of `planned`, how many would also get a niche written. */
  nicheWritable: number;
  /** Of `planned`, how many campaigns resolve to no niche at all. */
  nicheUnavailable: number;
  /** Of `planned`, how many already have a manual niche we preserve. */
  nicheKeptManual: number;
  /** Rows actually written (0 unless --apply). */
  applied: number;
  plans: Plan[];
}

export async function planCampaignAssignments(
  client: Pick<PrismaClient, "publicCreator" | "campaign"> = prisma,
): Promise<{ plans: Plan[]; scanned: number; noCampaign: number }> {
  // Scope: creators that are ON the Popular Creators page and carry no
  // campaign assignment. `popularCampaignId` is only ever rendered for popular
  // rows, so backfilling it for the rest would be invisible bookkeeping.
  const candidates = await client.publicCreator.findMany({
    where: { isPopular: true, popularCampaignId: null },
    select: {
      id: true,
      username: true,
      platform: true,
      popularNicheId: true,
    },
    orderBy: { username: "asc" },
  });

  const derived = await deriveInspirationCampaignsForCreators(
    candidates.map((c) => c.id),
  );

  const plans: Plan[] = [];
  let noCampaign = 0;
  // Cache niche resolution per campaign — several creators share a campaign.
  const nicheByCampaign = new Map<string, string | null>();

  // Which of the target campaigns belong to a COMMUNITY org? One batch query
  // over the distinct campaign ids rather than a lookup per creator — the 49
  // assignments in production resolve to roughly 20 campaigns.
  const targetCampaignIds = [
    ...new Set([...derived.values()].map((d) => d.campaignId)),
  ];
  const communityCampaignIds = new Set<string>();
  if (targetCampaignIds.length > 0) {
    const rows = await client.campaign.findMany({
      where: { id: { in: targetCampaignIds } },
      select: { id: true, brand: { select: { orgType: true } } },
    });
    for (const r of rows) {
      if (r.brand?.orgType === "COMMUNITY") communityCampaignIds.add(r.id);
    }
  }

  for (const c of candidates) {
    const association = derived.get(c.id);
    if (!association) {
      noCampaign += 1;
      continue;
    }
    if (!nicheByCampaign.has(association.campaignId)) {
      nicheByCampaign.set(
        association.campaignId,
        await resolveCampaignNicheId(association.campaignId),
      );
    }
    plans.push({
      creatorId: c.id,
      username: c.username,
      platform: c.platform,
      campaignId: association.campaignId,
      campaignName: association.campaignName,
      nicheId: nicheByCampaign.get(association.campaignId) ?? null,
      nicheAlreadySet: c.popularNicheId !== null,
      community: communityCampaignIds.has(association.campaignId),
    });
  }

  return { plans, scanned: candidates.length, noCampaign };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const includeCommunities = process.argv.includes("--include-communities");
  const { plans: allPlans, scanned, noCampaign } =
    await planCampaignAssignments();

  // Communities are not campaigns (see the `community` field's doc). Split
  // them out BEFORE anything is counted or written, so the skip is visible in
  // the report rather than an invisible filter.
  const communityPlans = allPlans.filter((p) => p.community);
  const plans = includeCommunities
    ? allPlans
    : allPlans.filter((p) => !p.community);

  const nicheKeptManual = plans.filter((p) => p.nicheAlreadySet).length;
  const nicheWritable = plans.filter(
    (p) => !p.nicheAlreadySet && p.nicheId !== null,
  ).length;
  const nicheUnavailable = plans.filter(
    (p) => !p.nicheAlreadySet && p.nicheId === null,
  ).length;

  console.log(
    apply ? "=== APPLYING ===" : "=== DRY RUN (no writes; pass --apply) ===",
  );
  console.log(`popular creators with no campaign assigned : ${scanned}`);
  console.log(`  → campaign derivable                     : ${allPlans.length}`);
  console.log(`  → no campaign derivable (left null)      : ${noCampaign}`);
  console.log(
    `  → community-owned program ${
      includeCommunities ? "(INCLUDED)  " : "(skipped)   "
    }   : ${communityPlans.length}`,
  );
  console.log(`  → WOULD ASSIGN                           : ${plans.length}`);
  console.log(`     of the assignable rows:`);
  console.log(`       niche also written                  : ${nicheWritable}`);
  console.log(`       campaign has no niche (left null)   : ${nicheUnavailable}`);
  console.log(`       manual niche preserved              : ${nicheKeptManual}`);

  if (communityPlans.length > 0 && !includeCommunities) {
    console.log(
      "\n--- skipped: community-owned programs (pass --include-communities to assign) ---",
    );
    for (const p of communityPlans) {
      console.log(`  @${p.username} (${p.platform}) → ${p.campaignName}`);
    }
  }

  if (plans.length > 0) {
    console.log("\n--- plan ---");
    for (const p of plans) {
      const niche = p.nicheAlreadySet
        ? "niche: keep manual"
        : p.nicheId
          ? `niche: ${p.nicheId}`
          : "niche: none available";
      console.log(
        `  @${p.username} (${p.platform}) → ${p.campaignName} [${p.campaignId}] · ${niche}`,
      );
    }
  }

  let applied = 0;
  if (apply) {
    for (const p of plans) {
      await prisma.publicCreator.update({
        where: { id: p.creatorId },
        data: {
          popularCampaignId: p.campaignId,
          // Fill-if-null only — see the module header. `undefined` tells
          // Prisma to omit the column from the UPDATE entirely.
          popularNicheId:
            !p.nicheAlreadySet && p.nicheId ? p.nicheId : undefined,
        },
      });
      applied += 1;
    }
    console.log(`\nApplied ${applied} assignment(s).`);
  } else {
    console.log("\nNothing written. Re-run with --apply to commit.");
  }
}

// Only run when invoked directly, so the planning function stays unit-testable.
if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
