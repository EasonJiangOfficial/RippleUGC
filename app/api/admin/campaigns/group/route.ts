/**
 * POST /api/admin/campaigns/group — fuzzy-merge grouping (Phase 1b; plan:
 * docs/plans/admin-campaigns-and-join.md).
 *
 * Turns N creator-made MANUAL campaigns — regardless of name; the admin can
 * combine ANY selection, not just same/similar-name clusters — into one
 * brand master group. RE-POINT, never copy: each creator's campaign row
 * keeps its id, posts, accounts, and metrics — only `brandId` +
 * `masterCampaignId` are written (plus an OPT-IN pay copy and an OPT-IN
 * rename). Body:
 *
 *   {
 *     campaignIds: string[],      // manual campaigns to group (≥1)
 *     brandId: string,            // existing brand org to group under
 *     masterName?: string,        // master campaign name (default: first campaign's)
 *     nicheId?: string,           // set on the master (creators inherit via stamp)
 *     copyPay?: boolean,          // default FALSE — a fresh master has blank pay
 *                                 //   and copying would wipe creators' settings
 *     renameReplicas?: boolean    // default FALSE — when true, each grouped
 *   }                             //   row's `name` is overwritten with the
 *                                 //   resolved master name (owner 2026-07-10:
 *                                 //   "replace it with the master group name")
 *
 * Per grouped creator (after the tx): BrandMembership upsert +
 * syncBrandInspirationForCreator (instant mutual inspiration — the daily
 * reconcile alone would lag 24h) + campaign-niche stamp. Guard: two selected
 * campaigns owned by the SAME creator are rejected.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  syncBrandInspirationForCreator,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { PAY_LANE_SELECT, payConsensus, paySnapshot } from "@/lib/campaign/pay-consensus";

const schema = z
  .object({
    campaignIds: z.array(z.string().min(1)).min(1).max(100),
    // Optional — a group can be STANDALONE (no brand org on Ripple).
    brandId: z.string().min(1).nullable().optional(),
    masterName: z.string().trim().min(1).max(120).optional(),
    nicheId: z.string().min(1).nullable().optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
      .optional(),
    copyPay: z.boolean().optional(),
    // Opt-in: overwrite each grouped row's own `name` with the resolved
    // master name. Default false preserves the pre-existing rename-nothing
    // behavior for the fuzzy-cluster flow.
    renameReplicas: z.boolean().optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const { campaignIds, brandId, masterName, nicheId, color, copyPay, renameReplicas } =
    parsed.data;

  if (brandId) {
    const brand = await prisma.user.findFirst({
      where: { id: brandId, role: "BRAND" },
      select: { id: true, orgType: true },
    });
    if (!brand) {
      return NextResponse.json({ error: "Brand org not found" }, { status: 404 });
    }
    if (brand.orgType === "COMMUNITY") {
      return NextResponse.json(
        { error: "Community orgs can't own campaigns." },
        { status: 400 },
      );
    }
  }

  // Only ACTIVE MANUAL campaigns are groupable — a brand-linked row already
  // belongs to another group and must be un-linked deliberately first.
  const campaigns = await prisma.campaign.findMany({
    where: { id: { in: campaignIds }, archivedAt: null },
    // Pay lane included to seed a NEW master with the group's consensus pay
    // (uniform → shared structure, mixed → most common). Member rows are
    // NEVER rewritten — creators legitimately run different rates.
    select: { id: true, name: true, userId: true, brandId: true, masterCampaignId: true, ...PAY_LANE_SELECT },
  });
  if (campaigns.length !== campaignIds.length) {
    return NextResponse.json(
      { error: "One or more campaigns were not found (or are archived)." },
      { status: 404 },
    );
  }
  const alreadyLinked = campaigns.filter((c) => c.brandId !== null);
  if (alreadyLinked.length > 0) {
    return NextResponse.json(
      {
        error: `Already brand-linked: ${alreadyLinked.map((c) => c.name).join(", ")}. Only manual campaigns can be grouped.`,
      },
      { status: 409 },
    );
  }
  // A standalone group keeps brandId null, so the brand-linked guard above
  // can't catch a campaign that's already in a group — check the master link.
  const alreadyGrouped = campaigns.filter((c) => c.masterCampaignId !== null);
  if (alreadyGrouped.length > 0) {
    return NextResponse.json(
      {
        error: `Already in a group: ${alreadyGrouped.map((c) => c.name).join(", ")}. These are already grouped under a master.`,
      },
      { status: 409 },
    );
  }
  const owners = campaigns.map((c) => c.userId);
  if (new Set(owners).size !== owners.length) {
    return NextResponse.json(
      {
        error:
          "Two selected campaigns belong to the same creator — a creator can hold only one campaign in a group.",
      },
      { status: 409 },
    );
  }

  if (nicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: nicheId },
      select: { id: true },
    });
    if (!niche) return NextResponse.json({ error: "Niche not found" }, { status: 404 });
  }

  const name = masterName ?? campaigns[0].name;

  // Master-name collision pre-check (Codex #3): a selected creator who ALSO
  // owns another active campaign with the master's exact name would make any
  // later master-rename propagation collide with the (userId, name) partial
  // unique — and that per-replica failure is swallowed. Reject up front.
  // This check is UNCONDITIONAL (runs whether or not renameReplicas is set):
  // it's cheap, and gating it on renameReplicas would let a same-name
  // collision slip through on a request that happens not to opt into the
  // rename yet — masterName is still resolved and meaningful either way.
  const nameCollisions = await prisma.campaign.findMany({
    where: {
      name,
      archivedAt: null,
      userId: { in: owners },
      id: { notIn: campaignIds },
    },
    select: { user: { select: { name: true, email: true } } },
  });
  if (nameCollisions.length > 0) {
    const who = nameCollisions
      .map((c) => c.user.name || c.user.email)
      .join(", ");
    return NextResponse.json(
      {
        error: `These creators already have another campaign named "${name}": ${who}. Pick a different master name.`,
      },
      { status: 409 },
    );
  }

  // Everything — master find/create/update, re-points, memberships — in ONE
  // interactive transaction (Codex #4: a master created outside the tx
  // survived a failed re-point as an orphan).
  const masterOwnerId = brandId ?? auth.userId!;

  // A standalone master is created under the admin (masterOwnerId = auth.userId)
  // with the cluster's name, and the admin may LEGITIMATELY be one of the grouped
  // creators — i.e. already own an active campaign with that exact name. That is
  // EXPECTED and how a cluster forms; it must NOT block grouping. Masters are
  // therefore EXEMPT from the active (userId, name) uniqueness: the partial index
  // Campaign_userId_name_active_key is scoped `WHERE ... AND "isMaster" = false`
  // (migration 20260703120000_campaign_master_name_exemption), so the master
  // create below COEXISTS with the admin's (and everyone's) regular same-name
  // campaign instead of hitting a P2002. Grouping never touches the members'
  // own campaigns except brandId/masterCampaignId (+ opt-in pay), so nothing
  // changes on the creators' end.

  const masterId = await prisma.$transaction(async (tx) => {
    let master = await tx.campaign.findFirst({
      where: brandId
        ? { brandId, userId: brandId, name, archivedAt: null }
        : { userId: masterOwnerId, isMaster: true, brandId: null, name, archivedAt: null },
      select: { id: true, ...PAY_LANE_SELECT },
    });

    // Group pay consensus (uniform → shared; mixed → most common). This only
    // ever fills the MASTER's own lane — member rows are never rewritten.
    const seed = payConsensus(campaigns)?.pay;

    if (!master) {
      // New master: seed its pay lane so the admin sees the group's pay and
      // future joiners copy it instead of blanks.
      master = await tx.campaign.create({
        data: {
          userId: masterOwnerId,
          brandId: brandId ?? null,
          isMaster: true,
          name,
          nicheId: nicheId ?? null,
          color: color ?? "#6366f1",
          ...(seed
            ? {
                paymentPerVideo: seed.paymentPerVideo,
                basePayMinViews: seed.basePayMinViews,
                viewBonuses: (seed.viewBonuses ??
                  Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
                viewBonusMode: seed.viewBonusMode,
                cpmRate: seed.cpmRate,
                cpmViewUnit: seed.cpmViewUnit,
                cpmCapViews: seed.cpmCapViews,
                cpmTiers: (seed.cpmTiers ??
                  Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
                cpmMode: seed.cpmMode,
                cpmMinViews: seed.cpmMinViews,
              }
            : {}),
        },
        select: { id: true, ...PAY_LANE_SELECT },
      });
    } else {
      // Existing master (created via the admin form, or a re-group): fill its
      // pay from the consensus ONLY when the lane is still blank — never
      // clobber a structure the admin set on purpose. Owner report 2026-07-02:
      // grouping into a form-made master left it with just a color/no pay.
      const cur = paySnapshot(master);
      const masterBlank =
        cur.paymentPerVideo == null &&
        cur.cpmRate == null &&
        !cur.viewBonuses &&
        !cur.cpmTiers;
      const fill = masterBlank ? seed : undefined;
      if (nicheId !== undefined || fill) {
        await tx.campaign.update({
          where: { id: master.id },
          data: {
            ...(nicheId !== undefined ? { nicheId } : {}),
            ...(fill
              ? {
                  paymentPerVideo: fill.paymentPerVideo,
                  basePayMinViews: fill.basePayMinViews,
                  viewBonuses: (fill.viewBonuses ??
                    Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
                  viewBonusMode: fill.viewBonusMode,
                  cpmRate: fill.cpmRate,
                  cpmViewUnit: fill.cpmViewUnit,
                  cpmCapViews: fill.cpmCapViews,
                  cpmTiers: (fill.cpmTiers ??
                    Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
                  cpmMode: fill.cpmMode,
                  cpmMinViews: fill.cpmMinViews,
                }
              : {}),
          },
        });
      }
    }

    // Optional pay copy — from the master onto the grouped rows. OPT-IN: a
    // freshly-created master has blank pay and copying would wipe each
    // creator's existing manual pay settings (audit-corrected assumption).
    const masterFull = copyPay
      ? await tx.campaign.findUnique({ where: { id: master.id } })
      : null;

    await Promise.all([
      ...campaigns.map((c) =>
        tx.campaign.update({
          where: { id: c.id },
          data: {
            brandId: brandId ?? null,
            masterCampaignId: master!.id,
            // Opt-in: replace the creator's own campaign name with the
            // resolved master name (owner 2026-07-10 — grouping dissimilar
            // names is expected; "just replace it with the master group
            // name"). The name-collision precheck above already guarantees
            // no other active campaign for these owners holds this name.
            ...(renameReplicas ? { name } : {}),
            // Full mirror of the master's pay lane (JsonNull CLEARS a bonus
            // lane the master doesn't use — `?? undefined` would wrongly keep
            // the creator's old values on a copy the admin opted into).
            ...(masterFull
              ? {
                  paymentPerVideo: masterFull.paymentPerVideo,
                  basePayMinViews: masterFull.basePayMinViews,
                  viewBonuses: (masterFull.viewBonuses ??
                    Prisma.JsonNull) as Prisma.InputJsonValue,
                  viewBonusMode: masterFull.viewBonusMode,
                  cpmRate: masterFull.cpmRate,
                  cpmViewUnit: masterFull.cpmViewUnit,
                  cpmCapViews: masterFull.cpmCapViews,
                  cpmTiers: (masterFull.cpmTiers ??
                    Prisma.JsonNull) as Prisma.InputJsonValue,
                  cpmMode: masterFull.cpmMode,
                  cpmMinViews: masterFull.cpmMinViews,
                }
              : {}),
          },
        }),
      ),
      ...(brandId
        ? campaigns.map((c) =>
            tx.brandMembership.upsert({
              where: { brandId_creatorId: { brandId, creatorId: c.userId } },
              create: { brandId, creatorId: c.userId },
              update: {},
            }),
          )
        : []),
    ]);

    return master.id;
  });

  // Post-tx side effects, best-effort per creator: instant mutual inspiration
  // (no lifecycle hook fires on a brandId write; the daily reconcile alone
  // would lag ~24h) + niche inheritance.
  for (const c of campaigns) {
    if (brandId) {
      await syncBrandInspirationForCreator(brandId, c.userId).catch((e) =>
        console.error("[campaigns/group] inspiration sync failed:", e),
      );
    } else {
      // Best-effort, same as the brandId branch: the tx already committed the
      // grouping, so a post-tx side-effect throw must NEVER 500 the request
      // (that surfaced as "Grouping failed" on an already-grouped cluster).
      await syncGroupInspirationForCreator(masterId, c.userId).catch((e) =>
        console.error("[campaigns/group] group inspiration sync failed:", e),
      );
    }
    await stampCreatorNicheFromCampaign(c.id, c.userId).catch((e) =>
      console.error("[campaigns/group] niche stamp failed:", e),
    );
  }

  // Backward-compatible response shape: `renamed` is additive (existing
  // callers reading masterId/grouped are unaffected). Computed from the
  // pre-tx snapshot — a row only counts as renamed if its ORIGINAL name
  // differed from the resolved master name (renaming a row that already
  // matched is a no-op, not a rename).
  const renamed = renameReplicas
    ? campaigns.filter((c) => c.name !== name).length
    : 0;

  return NextResponse.json({
    masterId,
    grouped: campaigns.length,
    renamed,
  });
}
