/**
 * PATCH /api/finances/post-payment
 *
 * Per-post payment control for a single finances row. Replaces the old
 * exclude-checkbox + override-pencil UX with one modal-driven endpoint.
 *
 * The `earningId` may be either:
 *   - a UnifiedVideo id (cross-platform group) — change applies to ALL
 *     linked PlatformPost rows, or
 *   - a single PlatformPost id (standalone) — only that row changes.
 *
 * Body (zod-validated). Both fields are optional; at least one must be
 * present:
 *   {
 *     earningId: string,
 *     ignorePayment?: boolean,            // true = exclude from totals
 *     paymentOverride?: number | null,    // dollar amount, or null to clear
 *   }
 *
 *   - `ignorePayment` maps to PlatformPost.excludeFromEarnings.
 *   - `paymentOverride` maps to PlatformPost.manualEarningsOverride.
 *     A null value clears the override (revert to computed pay).
 *   - `paymentOverride` must be a non-negative finite number when set.
 *
 * Auth: requireSession + ownership check via ConnectedAccount.userId
 * (standalone) or UnifiedVideo.userId (group).
 *
 * Response: { success: true, updatedRows: number }
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const schema = z
  .object({
    earningId: z.string().min(1),
    ignorePayment: z.boolean().optional(),
    paymentOverride: z
      .number()
      .finite()
      .nonnegative()
      .nullable()
      .optional(),
  })
  .refine(
    (v) => v.ignorePayment !== undefined || v.paymentOverride !== undefined,
    { message: "Provide ignorePayment and/or paymentOverride" },
  );

/**
 * Build the Prisma update payload from the validated body. Only the fields
 * the caller actually sent are written — an absent field is left untouched.
 *
 * Override ATTRIBUTION is stamped in lockstep with the amount (mirrors the
 * brand route): setting a self-override marks overrideSource = "SELF" and clears
 * any prior brand attribution (a creator who edits their own pay OWNS it now —
 * the "Adjusted by your brand" message must not linger); clearing the override
 * nulls all attribution. `overrideOriginalCents` / `overrideReason` are stamped
 * ONLY by the brand path, so the creator path always nulls them. A creator can
 * never set overrideSource = "BRAND" — this route is the only self-override
 * writer and it hard-codes "SELF".
 */
function buildUpdateData(input: {
  ignorePayment?: boolean;
  paymentOverride?: number | null;
}): {
  excludeFromEarnings?: boolean;
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
  overrideOriginalCents?: number | null;
  overrideReason?: string | null;
} {
  const data: {
    excludeFromEarnings?: boolean;
    manualEarningsOverride?: number | null;
    overrideSource?: string | null;
    overrideOriginalCents?: number | null;
    overrideReason?: string | null;
  } = {};
  if (input.ignorePayment !== undefined) {
    data.excludeFromEarnings = input.ignorePayment;
  }
  if (input.paymentOverride !== undefined) {
    data.manualEarningsOverride = input.paymentOverride;
    data.overrideSource = input.paymentOverride === null ? null : "SELF";
    // Standard-original + reason are BRAND-only attribution; a self-override
    // clears them (they'd otherwise be stale from a prior brand adjustment).
    data.overrideOriginalCents = null;
    data.overrideReason = null;
  }
  return data;
}

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().formErrors.join(", ") || "Invalid input" },
      { status: 400 },
    );
  }

  const { earningId, ignorePayment, paymentOverride } = parsed.data;
  const updateData = buildUpdateData({ ignorePayment, paymentOverride });

  // Try as a UnifiedVideo first — change propagates to every linked post.
  const unified = await prisma.unifiedVideo.findUnique({
    where: { id: earningId },
    select: {
      userId: true,
      links: { select: { platformPostId: true } },
    },
  });

  if (unified) {
    if (unified.userId !== userId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const postIds = unified.links.map((l) => l.platformPostId);
    if (postIds.length === 0) {
      return NextResponse.json({ success: true, updatedRows: 0 });
    }
    const result = await prisma.platformPost.updateMany({
      where: { id: { in: postIds } },
      data: updateData,
    });
    return NextResponse.json({ success: true, updatedRows: result.count });
  }

  // Otherwise treat as a standalone PlatformPost id.
  const post = await prisma.platformPost.findUnique({
    where: { id: earningId },
    select: {
      id: true,
      connectedAccount: { select: { userId: true } },
    },
  });

  if (!post || post.connectedAccount.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.platformPost.update({
    where: { id: post.id },
    data: updateData,
  });

  return NextResponse.json({ success: true, updatedRows: 1 });
}
