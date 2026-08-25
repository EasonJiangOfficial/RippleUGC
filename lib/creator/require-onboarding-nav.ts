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
import { prisma } from "@/lib/prisma";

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


/** Public /portfolio/[slug]: only the owner during onboarding is sent back. Visitors stay. */
export async function redirectOwnerFromPortfolioIfOnboardingLocked(
  slug: string,
): Promise<void> {
  const session = await getServerSession(authOptions);
  if (!session?.user) return;

  const sessionUser = session.user as {
    id?: string;
    role?: string;
    isCoachingAccount?: boolean;
  };
  if (sessionUser.role === "BRAND" || sessionUser.isCoachingAccount) return;
  if (!sessionUser.id) return;

  const acting = await resolveActingUserId(sessionUser.id);
  if ("error" in acting && acting.error) return;
  if (acting.impersonating) return;

  const owns = await prisma.user.findFirst({
    where: {
      id: acting.actingUserId,
      OR: [
        { marketplaceSlug: slug },
        { portfolios: { some: { slug, status: { not: "DELETED" } } } },
      ],
    },
    select: { id: true },
  });
  if (!owns) return;

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  if (isNavUnlocked("/dashboard/portfolio", roadmap.steps)) return;
  redirect("/campaigns?reason=add-ugc-deal");
}
