/**
 * GET /api/creator/onboarding-roadmap — creator lifecycle milestones.
 *
 * Resolves the acting creator via `resolveActingUserId` (the SAME read-swap
 * `/api/dashboard` uses), NOT `requireSession`. Off-impersonation this is
 * byte-identical — `actingUserId === session user id` — so a creator's own
 * roadmap is unchanged. Under a valid live read-only "View as", it returns the
 * IMPERSONATED creator's roadmap so the dashboard's onboarding gate reflects the
 * creator being viewed (a verified current member; mutations are middleware-
 * blocked). Classified `scoped-by-relation` in impersonation-route-classes.ts.
 */
import { NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import { editorOnlyOnboardingHome } from "@/lib/creator/onboarding-access";

export async function GET() {
  const { actingUserId, error } = await resolveActingUserId();
  if (error) return error;
  if (await editorOnlyOnboardingHome(actingUserId!)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const roadmap = await getCreatorOnboardingRoadmap(actingUserId!);
  return NextResponse.json(roadmap);
}
