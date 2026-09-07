import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { SwelloClient } from "@/lib/swello/client";
import { swelloConfig } from "@/lib/swello/config";
import { SwelloMappingRefusal, verifySwelloCreatorMapping } from "@/lib/swello/account-mapping";
import { SwelloError } from "@/lib/swello/errors";

const bodySchema = z.object({
  creatorUserId: z.string().min(1), remoteCreatorId: z.number().int().positive().max(2_147_483_647),
}).strict();

export const POST = routeHandler("admin/campaigns/[id]/swello-mapping POST", async (req, ctx: { params: Promise<{ id: string }> }) => {
  const { userId, error } = await requireAdmin("boosted-accounts.attach");
  if (error) return error;
  const config = swelloConfig();
  if (process.env.SWELLO_ACCOUNT_SYNC_ENABLED !== "true" || !config) {
    return NextResponse.json({ error: "Swello account sync is not enabled." }, { status: 503 });
  }
  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) return NextResponse.json({ error: "Provide the creator and Swello creator IDs." }, { status: 400 });
  const { id: campaignId } = await ctx.params;
  try {
    const remote = await new SwelloClient(config).creators();
    const mapping = await verifySwelloCreatorMapping({ ...parsed.data, campaignId, adminUserId: userId! }, remote);
    return NextResponse.json({ id: mapping.id, campaignId: mapping.campaignId, remoteCreatorId: mapping.remoteCreatorId });
  } catch (err) {
    if (err instanceof SwelloMappingRefusal) return NextResponse.json({ error: err.message, code: err.reason }, { status: 409 });
    if (err instanceof SwelloError) return NextResponse.json({ error: "Swello account verification is unavailable. Retry later." }, { status: 503 });
    throw err;
  }
});
