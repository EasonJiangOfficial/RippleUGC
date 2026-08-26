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
  // The EFFECTIVE table, not the code constant: this server guard and the
  // sidebar must agree, or a route the admin ungated would still redirect on a
  // direct hit while looking open in the nav.
  if (isNavUnlocked(href, roadmap.steps, roadmap.navRules)) return;

  // DELIBERATELY the roadmap's global nextStep, NOT the step that blocks this
  // particular route.
  //
  // Redirecting to the BLOCKING step was tried (2026-08-08) and reverted, and
  // the reason is worth keeping: the step gating /finances is "accounts", whose
  // href is the accounts MODAL — which is itself gated on the campaign step. A
  // creator with no campaign who direct-hit /finances would have been sent to a
  // second locked surface. `nextStep` is the earliest thing they can actually
  // DO, which is the only destination guaranteed not to be locked as well.
  //
  // ⛔ CORRECTED 2026-08-14. This used to say that on a deployment where
  // Discord IS configured, an early direct hit on a locked route lands on
  // /settings (Discord) rather than /campaigns, "because that genuinely is the
  // first outstanding step". It no longer can: the Discord step is now
  // `optional: true`, and `buildCreatorOnboardingRoadmap` excludes optional
  // steps from `nextStep` by construction. So the destination here is again the
  // first outstanding REQUIRED step, which is what this redirect always wanted
  // — sending a creator who direct-hit /finances to a third-party signup was
  // never the right answer.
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
  // The THIRD argument is not optional in practice: without it this reader
  // falls back to the CODE table and silently ignores the admin's configured
  // rules, so a lock an operator turned off here stays on. Pinned by
  // lib/creator/__tests__/nav-rule-consumers.test.ts.
  if (isNavUnlocked("/dashboard/portfolio", roadmap.steps, roadmap.navRules))
    return;
  redirect("/campaigns?reason=add-ugc-deal");
}
