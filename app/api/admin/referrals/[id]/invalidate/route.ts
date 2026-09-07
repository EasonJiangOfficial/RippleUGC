/**
 * POST /api/admin/referrals/[id]/invalidate — mark attribution INVALID with reason
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { invalidateReferralAttribution } from "@/lib/referral/analytics";

const bodySchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { error } = await requireAdmin("page:referrals");
  if (error) return error;

  const { id } = await params;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (err) {
    const message =
      err instanceof z.ZodError
        ? err.errors.map((e) => e.message).join(", ")
        : "Invalid request body";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const result = await invalidateReferralAttribution(id, body.reason);

  if (!result.ok) {
    const status =
      result.error === "Attribution not found"
        ? 404
        : result.error === "Attribution is already invalid"
          ? 409
          : 400;
    return NextResponse.json({ error: result.error }, { status });
  }

  return NextResponse.json({ ok: true });
}
