import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { SwelloClient } from "@/lib/swello/client";
import { swelloConfig } from "@/lib/swello/config";
import { SwelloMappingRefusal, verifySwelloCreatorMapping } from "@/lib/swello/account-mapping";
import { SwelloError } from "@/lib/swello/errors";
import { legacyAdoptionPlanSchema, LegacyAdoptionRefusal, reconcileSwelloLegacyAccounts } from "@/lib/swello/legacy-account-adoption";

const bodySchema = z.object({
  creatorUserId: z.string().min(1), remoteCreatorId: z.number().int().positive().max(2_147_483_647),
}).strict();
const adoptionSchema = z.object({ creatorUserId: z.string().min(1), remoteCreatorId: z.number().int().positive(), accounts: z.array(z.object({ connectedAccountId: z.string().min(1), remoteAccountId: z.number().int().positive(), platform: z.enum(["INSTAGRAM", "TIKTOK", "YOUTUBE", "SNAPCHAT"]) }).strict()).min(1).max(4), adoptionMode: z.enum(["preview", "apply"]).optional() }).strict();

export const POST = routeHandler("admin/campaigns/[id]/swello-mapping POST", async (req, ctx: { params: Promise<{ id: string }> }) => {
  const { userId, error } = await requireAdmin("boosted-accounts.attach");
  if (error) return error;
  const config = swelloConfig();
  if (process.env.SWELLO_ACCOUNT_SYNC_ENABLED !== "true" || !config) {
    return NextResponse.json({ error: "Swello account sync is not enabled." }, { status: 503 });
  }
  const parsed = z.union([bodySchema, adoptionSchema]).safeParse(await parseJsonBody(req));
  if (!parsed.success) return NextResponse.json({ error: "Provide the creator and Swello creator IDs." }, { status: 400 });
  const { id: campaignId } = await ctx.params;
  try {
    if ("accounts" in parsed.data) {
      const { adoptionMode, ...selection } = parsed.data;
      const plan = legacyAdoptionPlanSchema.safeParse({ ...selection, campaignId });
      if (!plan.success) return NextResponse.json({ error: "Provide distinct, explicit account IDs and platforms." }, { status: 400 });
      const result = await reconcileSwelloLegacyAccounts(plan.data, () => new SwelloClient(config).creators(), { apply: adoptionMode === "apply" });
      return NextResponse.json(result);
    }
    const remote = await new SwelloClient(config).creators();
    const mapping = await verifySwelloCreatorMapping({ ...parsed.data, campaignId, adminUserId: userId! }, remote);
    return NextResponse.json({ id: mapping.id, campaignId: mapping.campaignId, remoteCreatorId: mapping.remoteCreatorId });
  } catch (err) {
    if (err instanceof LegacyAdoptionRefusal) return NextResponse.json({ error: "Account adoption was refused. Refresh the account identities and review the selection.", code: err.reason }, { status: 409 });
    if (err instanceof SwelloMappingRefusal) return NextResponse.json({ error: err.message, code: err.reason }, { status: 409 });
    if (err instanceof SwelloError) return NextResponse.json({ error: "Swello account verification is unavailable. Retry later." }, { status: 503 });
    throw err;
  }
});


export const GET = routeHandler("admin/campaigns/[id]/swello-mapping GET", async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const { error } = await requireAdmin("boosted-accounts.attach");
  if (error) return error;
  const unavailable = (reason: string, status = 200) => NextResponse.json({ available: false, reason, creatorUserId: null, mapping: null }, { status, headers: { "Cache-Control": "no-store" } });
  if (process.env.SWELLO_ACCOUNT_SYNC_ENABLED !== "true") return unavailable("disabled");
  if (!swelloConfig()) return unavailable("missing_configuration");
  const { id: campaignId } = await ctx.params;
  try {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { userId: true, fulfilment: true, archivedAt: true, user: { select: { role: true, isCreatorEnabled: true } } } });
    if (!campaign || campaign.archivedAt || campaign.fulfilment !== "BOOSTED" || !isCreatorCapable(campaign.user)) return unavailable("campaign_unavailable");
    const mapping = await prisma.swelloCreatorMapping.findUnique({ where: { campaignId }, select: {
      creatorUserId: true, remoteCreatorId: true, revokedAt: true, lastSyncedAt: true,
      accounts: { take: 100, orderBy: { id: "asc" }, select: { id: true, platform: true, remoteAccountId: true, schedulable: true, unschedulableReason: true, trialReelEligible: true,
        connectedAccount: { select: { id: true, username: true, userId: true, campaignId: true, disconnectedAt: true, provider: true, providerAccountId: true } },
      } },
    } });
    if (mapping && mapping.creatorUserId !== campaign.userId) return unavailable("campaign_unavailable");
    const partnerIds = mapping ? new Set((await prisma.connectedAccount.findMany({ where: { id: { in: mapping.accounts.flatMap(a => a.connectedAccount ? [a.connectedAccount.id] : []) }, provider: "PARTNER", accessToken: "" }, select: { id: true } })).map(a => a.id)) : new Set<string>();
    return NextResponse.json({ available: true, reason: null, creatorUserId: campaign.userId, mapping: mapping ? {
      remoteCreatorId: mapping.remoteCreatorId, revoked: !!mapping.revokedAt, lastSyncedAt: mapping.lastSyncedAt?.toISOString() ?? null,
      accounts: mapping.accounts.map(a => {
        const c = a.connectedAccount;
        const disconnected = !c || c.disconnectedAt || c.userId !== campaign.userId || c.campaignId !== campaignId || c.providerAccountId !== String(a.remoteAccountId) || !partnerIds.has(c.id);
        return { id: a.id, platform: a.platform, username: c?.username ?? null, state: disconnected ? "disconnected" : a.schedulable ? "ready" : "waiting", reason: disconnected ? null : a.unschedulableReason, trialReelEligible: a.trialReelEligible };
      }),
    } : null }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return unavailable("database_unavailable", 503);
  }
});
