/**
 * GET /api/creator/finances-access -> { open: boolean }
 *
 * Whether `/finances` would let this user in — the SAME decision its layout
 * guard makes (`creatorNavAccess`), so the Auto Poster mounts the Finances
 * earnings calendar for exactly those users and never for anyone the
 * Finances page would bounce (owner, 2026-10-19).
 */
import { NextResponse } from "next/server";
import { creatorNavAccess } from "@/lib/creator/require-onboarding-nav";

export const dynamic = "force-dynamic";

export async function GET() {
  const access = await creatorNavAccess("/finances");
  if (access === "login") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json({ open: access === "open" });
}
