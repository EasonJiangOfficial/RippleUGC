/**
 * Per-creator rows for the Alerts page's "Manage per creator" Daily Discord
 * digest list — the expandable detail behind the bulk toggle at
 * /api/brand/alerts/digest (which only returns aggregate counts).
 *
 *  - GET /api/brand/alerts/digest/creators → { creators: [{ id, name, email,
 *    image, discordDigestEnabled, discord: {connected, channelMapped} }] }
 *
 * Org-kind-agnostic BY DESIGN, same as the bulk endpoint (see its docblock):
 * requireBrandSession resolves the acting org for BOTH brand and community
 * sessions, and blockIfCommunityOrg does not apply to the digest feature.
 *
 * Per-row PATCH is intentionally NOT here — the list reuses the existing
 * per-creator toggle endpoint (app/api/brand/creators/[id]/digest/route.ts,
 * itself org-kind-agnostic + IDOR-safe) that used to back the now-removed
 * CreatorDigestToggleCard on the creator-detail page.
 *
 * Cross-tenant safety: every query below is scoped `where: { brandId }`
 * resolved server-side from the session — no client-supplied org id exists
 * on this route.
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { listDigestCreators } from "@/lib/alerts/digest-admin";

export async function GET() {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  return NextResponse.json({ creators: await listDigestCreators(brandId!) });
}
