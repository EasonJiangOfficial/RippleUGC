/**
 * POST /api/org/preview-role/exit — end the current "Preview as a role" session.
 *
 * The one non-GET path allowed while the `rc_preview_role` cookie is present
 * (exempted in lib/community/mutation-guard.ts), so an owner can always exit.
 * Closes the live PreviewRoleSession audit row and clears the cookie. Requires
 * a logged-in session so anonymous callers cannot poke it. Returns the owner's
 * correct dashboard so the banner routes there even if this POST later fails.
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { requireBrandSession } from "@/lib/brand-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  PREVIEW_ROLE_COOKIE,
  verifyPreviewRoleToken,
} from "@/lib/org/preview-role-cookie";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function resolveHome(): Promise<string> {
  const brand = await requireBrandSession();
  if (brand.error) return "/brand/dashboard";
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  return org?.orgType === COMMUNITY_ORG_TYPE
    ? "/community/dashboard"
    : "/brand/dashboard";
}

async function postHandler() {
  const { error } = await requireSession();
  if (error) return error;

  const home = await resolveHome();

  // Close the live audit row (best-effort) — clearing the cookie is what ends
  // the preview regardless.
  try {
    const store = await cookies();
    const claim = await verifyPreviewRoleToken(
      store.get(PREVIEW_ROLE_COOKIE)?.value,
    );
    if (claim) {
      await prisma.previewRoleSession.updateMany({
        where: { id: claim.previewId, endedAt: null },
        data: { endedAt: new Date() },
      });
    }
  } catch {
    /* ignore — the cookie clear below is the authoritative end */
  }

  const res = NextResponse.json({ ok: true, home });
  res.cookies.set({
    name: PREVIEW_ROLE_COOKIE,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}

export const POST = withJsonErrorBoundary("org/preview-role/exit POST", postHandler);
