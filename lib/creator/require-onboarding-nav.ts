/**
 * Server-side page guard for creator nav items gated by the onboarding roadmap.
 * Mirrors Sidebar `isNavUnlocked` rules — direct URL hits redirect to the next step.
 */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import { isNavUnlocked } from "@/lib/creator/onboarding-roadmap-shared";

export async function redirectIfCreatorNavLocked(href: string): Promise<void> {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    redirect("/login");
    return;
  }

  const sessionUser = session.user as {
    id?: string;
    role?: string;
    isCoachingAccount?: boolean;
  };

  if (sessionUser.role === "BRAND" || sessionUser.isCoachingAccount) return;

  const sessionUserId = sessionUser.id;
  if (!sessionUserId) {
    redirect("/login");
    return;
  }

  // Read-only "View as": leaders browse the creator app unlocked (matches Sidebar).
  const acting = await resolveActingUserId(sessionUserId);
  if ("error" in acting && acting.error) {
    redirect("/login");
    return;
  }
  if (acting.impersonating) return;

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  if (isNavUnlocked(href, roadmap.steps)) return;

  redirect(roadmap.nextStep?.href ?? "/dashboard");
}
