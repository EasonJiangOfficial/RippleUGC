/**
 * GET  /api/portfolio/profile — the session creator's editable marketplace
 *                               profile (current settings, live preview, the
 *                               candidate pools, and the listing eligibility).
 * PUT  /api/portfolio/profile — save the creator's marketplace profile edits
 *                               (identity subset, tags/headline, curation, and
 *                               the opt-in `listed` flag).
 *
 * Session-authed (`requireSession`); the target portfolio is resolved server-
 * side from the session creatorId — never a client-supplied id (no IDOR). The
 * response is the creator's OWN public-safe profile data (no email/payout/token
 * leakage). Saving does NOT regenerate the static site; the public profile
 * reads live and the generated site picks up curation on its next regen.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  getCreatorProfileEditorData,
  savePortfolioProfile,
  savePortfolioProfileSchema,
} from "@/lib/marketplace/profile";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const data = await getCreatorProfileEditorData(userId!);
  return NextResponse.json(data);
}

export async function PUT(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = savePortfolioProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input.", issues: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const result = await savePortfolioProfile(userId!, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, ...(result.reasons ? { reasons: result.reasons } : {}) },
      { status: result.status },
    );
  }
  return NextResponse.json(result.data);
}
