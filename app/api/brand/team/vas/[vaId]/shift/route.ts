/**
 * app/api/brand/team/vas/[vaId]/shift/route.ts — brand-manager per-VA shift
 * editor for a brand org's OWN VAs.
 *
 *   GET  → the VA's current { timezone, workingHours }.
 *   PUT  → upsert VaProfile for this VA. Body is validated against the shared
 *          shift contract (lib/va/shift-profile) and round-tripped through
 *          buildShiftProfile before persisting, so a brand write can never leave
 *          the row in a throw-on-read state.
 *
 * HARD FENCES (a brand manager may edit ONLY a VA of THEIR OWN brand):
 *   1. requireOrgManager — a TRUE owner/manager of the acting org (the session
 *      `teamRole` collapses VA/EDITOR to MANAGER, so this re-reads the raw role;
 *      a VA/EDITOR/non-member is denied 403). The org id is resolved SERVER-SIDE.
 *   2. PLATFORM-STAFF FENCE — the VA is 404'd when they hold ANY platform-org VA
 *      seat (any seat, not just the oldest — closes the mixed-seat evasion an
 *      oldest-seat check would miss). Ripple's own staff VAs are not editable by
 *      a brand manager.
 *   3. CROSS-BRAND FENCE — the VA's CANONICAL seat (their OLDEST VA
 *      BrandTeamMember, the same oldest-seat-wins resolution `resolveVaCreatorIds`
 *      uses to decide WHICH org owns the VA) must be THIS org. Another brand's VA
 *      404s (never reveal). The client never supplies an org id, so nothing here
 *      can be spoofed.
 *
 * Every rejection is the uniform 404 "VA not found" — no new oracle.
 *
 * SHIFT SHRINK is allowed with no capacity block (advisory, like every other
 * shift writer).
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgManager } from "@/lib/community/auth";
import { VA_ROLE } from "@/lib/va/auth";
import { buildShiftProfile } from "@/lib/va/shift-profile";
import {
  vaShiftBodySchema,
  toWorkingHoursJson,
} from "@/lib/va/shift-profile";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/**
 * Resolve the acting brand manager's org, then confirm the target VA is one this
 * org may edit: a non-platform-staff VA whose CANONICAL (oldest) seat is THIS
 * org. Returns the org id on success, or a NextResponse to short-circuit with. A
 * single chokepoint so GET and PUT fence identically.
 */
async function resolveEditableBrandVa(
  vaId: string,
): Promise<{ orgId: string } | { error: NextResponse }> {
  const { orgId, userId, error } = await requireOrgManager();
  if (error) return { error };
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "vas");
  if (disabled) return { error: disabled };

  const notFound = () =>
    NextResponse.json({ error: "VA not found" }, { status: 404 });

  // Oldest VA seat wins (mirrors resolveVaCreatorIds / seat-conflict semantics):
  // a VA's workspace resolves to their OLDEST VA membership. Used ONLY to decide
  // WHICH brand may edit — never as the platform-staff test (see below).
  const seat = await prisma.brandTeamMember.findFirst({
    where: { userId: vaId, role: VA_ROLE },
    select: { brandId: true },
    orderBy: { invitedAt: "asc" },
  });
  // Not a VA at all → never reveal.
  if (!seat) return { error: notFound() };

  // PLATFORM-STAFF FENCE: ANY platform-org VA seat — not just the oldest — makes
  // this Ripple staff. Closes the mixed-seat evasion (older brand seat + newer
  // platform seat) that an oldest-seat check would miss.
  const platformSeat = await prisma.brandTeamMember.findFirst({
    where: { userId: vaId, role: VA_ROLE, brand: { isPlatformOrg: true } },
    select: { id: true },
  });
  if (platformSeat) return { error: notFound() };

  // CROSS-BRAND FENCE: the VA's canonical org must be the acting brand — another
  // brand's VA is invisible here.
  if (seat.brandId !== orgId) return { error: notFound() };

  return { orgId: orgId! };
}

/** GET — the VA's current shift profile (no capacity report; see file header). */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ vaId: string }> },
): Promise<NextResponse> {
  const { vaId } = await params;
  const resolved = await resolveEditableBrandVa(vaId);
  if ("error" in resolved) return resolved.error;

  const row = await prisma.vaProfile.findUnique({
    where: { vaUserId: vaId },
    select: { timezone: true, workingHours: true },
  });

  return NextResponse.json({
    profile: row
      ? { timezone: row.timezone, workingHours: row.workingHours ?? null }
      : null,
  });
}

/** PUT — upsert the VA's shift (validated to the dispatch contract). */
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ vaId: string }> },
): Promise<NextResponse> {
  const { vaId } = await params;
  const resolved = await resolveEditableBrandVa(vaId);
  if ("error" in resolved) return resolved.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = vaShiftBodySchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join("; ");
    return NextResponse.json(
      { error: msg || "Invalid shift profile" },
      { status: 400 },
    );
  }
  const { timezone, workingHours } = parsed.data;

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
        where: { vaUserId: vaId },
        create: { vaUserId: vaId, timezone, workingHours: workingHoursWrite },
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
