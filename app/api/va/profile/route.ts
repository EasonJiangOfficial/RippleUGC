/**
 * GET /api/va/profile — the acting VA's OWN shift, resolved to display strings
 * (Inc 5, plan §2.4 read-only hours card). Session-gated by the /api/va/*
 * middleware blanket + `requireVa`.
 *
 * READ-ONLY: there is NO VA-side write path for the shift (admin is the single
 * writer — see app/api/admin/ultra/va-profile). To request a change the VA uses
 * POST /api/va/profile/request-change, which only NOTIFIES admins.
 *
 * MONEY-FREE: returns hours only — no pay/token/earnings fields.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { buildShiftProfile } from "@/lib/ultra/schedule-context";
import { minutesToHhmm } from "@/lib/ultra/va-profile-contract";

const DEFAULT_TIMEZONE = "America/Los_Angeles";

export async function GET(): Promise<NextResponse> {
  const { vaUserId, error } = await requireVa();
  if (error) return error;

  const row = await prisma.vaProfile.findUnique({
    where: { vaUserId },
    select: { timezone: true, workingHours: true },
  });

  // buildShiftProfile throws on a PRESENT-but-malformed config (same law as
  // dispatch). For a read-only display we degrade to the default shift and flag
  // it rather than 500 — the admin editor is where a bad config is surfaced.
  //
  // `isDefault` tracks whether the VA is actually on the fallback 09:00–17:00
  // shift — true when there is no row, no explicit workingHours, OR a malformed
  // config we degraded past. It must reflect whether buildShiftProfile ACTUALLY
  // produced a real configured shift, NOT the raw non-null-ness of workingHours
  // (a malformed non-null value degrades to default but is still fallback hours).
  let profile;
  let isDefault: boolean;
  try {
    profile = buildShiftProfile(
      row ?? { timezone: DEFAULT_TIMEZONE, workingHours: null },
    );
    // Succeeded — the VA is on real configured hours only when an explicit
    // (non-null) workingHours was present; a null workingHours still resolves
    // to the default shift.
    isDefault = row == null || row.workingHours == null;
  } catch {
    // Malformed present config → degraded to the default shift = fallback hours.
    profile = buildShiftProfile({
      timezone: row?.timezone ?? DEFAULT_TIMEZONE,
      workingHours: null,
    });
    isDefault = true;
  }

  return NextResponse.json({
    shift: {
      timezone: profile.timezone,
      start: minutesToHhmm(profile.shiftStartMin),
      end: minutesToHhmm(profile.shiftEndMin),
      breaks: profile.breaks.map((b) => ({
        start: minutesToHhmm(b.startMin),
        end: minutesToHhmm(b.endMin),
      })),
      prePostScrollMin: profile.warmupPreMin,
      postPostScrollMin: profile.warmupPostMin,
      // true when the VA is on the fallback default hours (no explicit shift set,
      // or a malformed one we degraded past).
      isDefault,
    },
  });
}
