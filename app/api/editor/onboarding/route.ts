/**
 * GET /api/editor/onboarding — the editor onboarding roadmap.
 *
 * `requireEditor()`, not `resolveActingUserId` (the creator route's pattern):
 * every other /api/editor/* route gates the same way, and admin "Log in as
 * editor" act-as is a session-carried EDITOR claim on the impersonated user
 * already (see app/editor/layout.tsx's docblock) — there is no separate
 * "acting user" concept in this route group.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorOnboardingRoadmap } from "@/lib/editor/onboarding";

export async function GET() {
  const { userId, error } = await requireEditor();
  if (error) return error;
  const roadmap = await getEditorOnboardingRoadmap(userId);
  return NextResponse.json(roadmap);
}
