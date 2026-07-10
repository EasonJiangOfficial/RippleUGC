/**
 * app/api/admin/ultra/va-profile/route.ts — the SINGLE VaProfile writer (Inc 5,
 * plan §2.4). Admin-only; there is deliberately NO VA-side write endpoint (the
 * VA workspace shows hours read-only + a notify-admin "Request change").
 *
 *   GET  ?vaUserId=…  → the VA's current { timezone, workingHours } + a LIVE
 *                       capacity report for their roster (so the editor can show
 *                       usable vs required minutes + phaseFeasible before a save).
 *   PUT               → upsert VaProfile on vaUserId. Body validated to the EXACT
 *                       dispatch contract (lib/ultra/va-profile-contract) so the
 *                       stored JSON never makes buildShiftProfile throw.
 *
 * GRID NOTE: dispatch reads VaProfile FRESH on every approval
 * (loadUltraScheduleContext → prisma.vaProfile.findUnique), so there is NO cache
 * to bust here — but changing a shift changes ALL future grids/slot times.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { VA_ROLE } from "@/lib/va/auth";
import { buildShiftProfile } from "@/lib/ultra/schedule-context";
import { checkVaCapacity } from "@/lib/ultra/va-capacity";
import {
  vaProfilePayloadSchema,
  toWorkingHoursJson,
} from "@/lib/ultra/va-profile-contract";

/** GET the current profile + a live capacity report for one VA. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const vaUserId = req.nextUrl.searchParams.get("vaUserId");
  if (!vaUserId) {
    return NextResponse.json({ error: "vaUserId is required" }, { status: 400 });
  }

  const [row, capacity] = await Promise.all([
    prisma.vaProfile.findUnique({
      where: { vaUserId },
      select: { timezone: true, workingHours: true },
    }),
    checkVaCapacity(vaUserId),
  ]);

  return NextResponse.json({
    profile: row
      ? { timezone: row.timezone, workingHours: row.workingHours ?? null }
      : null,
    capacity,
  });
}

/** PUT — upsert the VA's shift profile (validated to the dispatch contract). */
export async function PUT(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = vaProfilePayloadSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join("; ");
    return NextResponse.json(
      { error: msg || "Invalid shift profile" },
      { status: 400 },
    );
  }
  const { vaUserId, timezone, workingHours } = parsed.data;

  // The target must be an actual VA staff seat.
  const seat = await prisma.brandTeamMember.findFirst({
    where: { userId: vaUserId, role: VA_ROLE },
    select: { id: true },
  });
  if (!seat) {
    return NextResponse.json({ error: "VA not found" }, { status: 404 });
  }

  const whJson = toWorkingHoursJson(workingHours);

  // Belt-and-suspenders: prove the JSON round-trips through the dispatch parser
  // BEFORE persisting, so a write can never leave a VA in the throw-on-dispatch
  // state (the contract zod already guarantees this, but the parser is the law).
  try {
    buildShiftProfile({ timezone, workingHours: whJson });
  } catch {
    return NextResponse.json(
      { error: "Working hours failed the scheduler contract" },
      { status: 400 },
    );
  }

  // `Prisma.DbNull` writes SQL NULL into the JSON column (the ONLY legal
  // fallback → default 09:00–17:00). A present object writes the validated shape.
  const workingHoursWrite: Prisma.InputJsonValue | typeof Prisma.DbNull =
    whJson === null ? Prisma.DbNull : (whJson as Prisma.InputJsonValue);

  const saved = await prisma.$transaction(
    async (tx) =>
      tx.vaProfile.upsert({
        where: { vaUserId },
        create: { vaUserId, timezone, workingHours: workingHoursWrite },
        update: { timezone, workingHours: workingHoursWrite },
        select: { timezone: true, workingHours: true },
      }),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  return NextResponse.json({
    ok: true,
    profile: {
      timezone: saved.timezone,
      workingHours: saved.workingHours ?? null,
    },
  });
}

/**
 * PATCH — set the VA's CONFIGURABLE creator cap (VaProfile.maxCreators). Admin
 * only. Separate from the shift PUT above so the cap can be tuned without
 * re-sending the whole shift contract.
 *
 * Guards:
 *  - zod: an integer in [1, 10] (rejects 0, negatives, >10, and non-numbers).
 *  - The target must already have a VaProfile row (its shift must be set first —
 *    we deliberately do NOT auto-create a bare profile, which would silently
 *    grant a default 09:00–17:00 shift the admin never reviewed; see the
 *    va-assignments create guard). 404 otherwise.
 *  - LOWER-BELOW-CURRENT-COUNT is rejected 409 (never silently orphan
 *    assignments): the count is read INSIDE the Serializable tx alongside the
 *    update, so a concurrent assignment can't slip the VA over the new cap.
 */
const maxCreatorsSchema = z.object({
  vaUserId: z.string().min(1),
  maxCreators: z.number().int().min(1).max(10),
});

class CapError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = maxCreatorsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "maxCreators must be an integer between 1 and 10" },
      { status: 400 },
    );
  }
  const { vaUserId, maxCreators } = parsed.data;

  try {
    const saved = await prisma.$transaction(
      async (tx) => {
        // Must be an actual VA staff seat (parity with the PUT shift writer).
        const seat = await tx.brandTeamMember.findFirst({
          where: { userId: vaUserId, role: VA_ROLE },
          select: { id: true },
        });
        if (!seat) throw new CapError(404, "VA not found");

        const profile = await tx.vaProfile.findUnique({
          where: { vaUserId },
          select: { id: true },
        });
        if (!profile) {
          throw new CapError(
            404,
            "Set this VA's shift before changing their creator cap.",
          );
        }

        // Never lower the cap below what the VA already manages — that would
        // orphan assignments. The admin must reassign creators FIRST.
        const count = await tx.vaAssignment.count({ where: { vaUserId } });
        if (maxCreators < count) {
          throw new CapError(
            409,
            `This VA currently manages ${count} creators. Reassign ${
              count - maxCreators
            } before lowering the cap to ${maxCreators}.`,
          );
        }

        return tx.vaProfile.update({
          where: { vaUserId },
          data: { maxCreators },
          select: { maxCreators: true },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    return NextResponse.json({ ok: true, maxCreators: saved.maxCreators });
  } catch (e) {
    if (e instanceof CapError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    throw e;
  }
}
