import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { checkRateLimit } from "@/lib/rate-limit";
import { parseJsonBody, routeHandler } from "@/lib/api/json-boundary";
import { confirmSwelloWarnings, SwelloConfirmationRefusal } from "@/lib/swello/confirmation-service";
import { SwelloAuthorizedClaimRefusal } from "@/lib/swello/authorized-claim";
import { SwelloScheduleRefusal } from "@/lib/swello/schedule-snapshot";
import { SwelloJournalRefusal } from "@/lib/swello/operation-journal";
const schema = z.object({ operationId: z.string().min(1).max(128), expectedVersion: z.number().int().nonnegative().max(2_147_483_647), acknowledged: z.literal(true) }).strict();
export const POST = routeHandler("posts/[id]/swello/confirm POST", async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { userId, error } = await requireSession(); if (error) return error;
  const impersonation = await guardAdminImpersonation(); if (impersonation) return impersonation;
  const limit = await checkRateLimit(`swello-confirm:${userId}`, { maxRequests: 20, windowSec: 60 });
  if (!limit.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const parsed = schema.safeParse(await parseJsonBody(request));
  if (!parsed.success) return NextResponse.json({ error: "Acknowledge the current scheduling warnings." }, { status: 400 });
  try {
    return NextResponse.json(await confirmSwelloWarnings({ userId, scheduledPostId: (await params).id, operationId: parsed.data.operationId, expectedVersion: parsed.data.expectedVersion }));
  } catch (error) {
    if (error instanceof SwelloConfirmationRefusal && error.reason === "NOT_FOUND") return NextResponse.json({ error: "Post not found" }, { status: 404 });
    if (error instanceof SwelloConfirmationRefusal || error instanceof SwelloAuthorizedClaimRefusal || error instanceof SwelloScheduleRefusal || error instanceof SwelloJournalRefusal) return NextResponse.json({ error: "Confirmation could not proceed. Refresh the scheduling status." }, { status: 409 });
    // Never expose provider envelopes or stored payloads through errors.
    return NextResponse.json({ error: "Confirmation outcome could not be verified. Refresh the scheduling status." }, { status: 500 });
  }
});
