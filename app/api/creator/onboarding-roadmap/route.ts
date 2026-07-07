/**
 * GET /api/creator/onboarding-roadmap — creator lifecycle milestones.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const roadmap = await getCreatorOnboardingRoadmap(userId!);
  return NextResponse.json(roadmap);
}
