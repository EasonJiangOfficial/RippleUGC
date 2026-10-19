/**
 * Server-side page guard for creator nav items gated by the onboarding roadmap.
 * Mirrors Sidebar `isNavUnlocked` rules — direct URL hits redirect to the next step.
 */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import {
  CREATOR_ROADMAP_PATH,
  isNavUnlocked,
} from "@/lib/creator/onboarding-roadmap-shared";
import { prisma } from "@/lib/prisma";
import { editorOnlyOnboardingHome } from "@/lib/creator/onboarding-access";

/**
 * The guard's DECISION, without the redirect. `redirectIfCreatorNavLocked` is
 * this plus the two redirects; `GET /api/creator/finances-access` is this plus
 * a boolean, so the Auto Poster's earnings calendar shows for exactly the
 * users `/finances` lets in (owner, 2026-10-19: "this should be on the
 * autoposter page aswell").
 */
export async function creatorNavAccess(
  href: string,
): Promise<"login" | "open" | "locked"> {
  const session = await getServerSession(authOptions);
  if (!session?.user) return "login";

  const sessionUser = session.user as {
    id?: string;
    role?: string;
    isCoachingAccount?: boolean;
  };

  if (sessionUser.role === "BRAND" || sessionUser.isCoachingAccount) return "open";

  const sessionUserId = sessionUser.id;
  if (!sessionUserId) return "login";

  // Read-only "View as": leaders browse the creator app unlocked (matches Sidebar).
  const acting = await resolveActingUserId(sessionUserId);
  if ("error" in acting && acting.error) return "login";
  if (acting.impersonating) return "open";
  if (await editorOnlyOnboardingHome(acting.actingUserId)) return "open";

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  // The EFFECTIVE table, not the code constant: this server guard and the
  // sidebar must agree, or a route the admin ungated would still redirect on a
  // direct hit while looking open in the nav.
  if (isNavUnlocked(href, roadmap.steps, roadmap.navRules)) return "open";

  // ═══ THE ROADMAP PAGE, NOT A STEP HREF (2026-08-26) ═══════════════════════
  //
  // Was `roadmap.nextStep?.href`. That already existed to dodge a trap: the
  // step gating /finances is "accounts", whose href is the accounts MODAL,
  // which is itself gated on "campaign" — so redirecting to the BLOCKING step
  // could land a creator on a SECOND locked surface. `nextStep` avoided it by
  // always naming the earliest actionable thing.
  //
  // `CREATOR_ROADMAP_PATH` retires the dodge instead of tuning it. It is in
  // `CREATOR_UNGATEABLE_PATHS`, so it is the one destination that CANNOT be
  // locked — by the code table or by an admin's configuration — which makes
  // "redirect somewhere open" true by construction rather than by an argument
  // about step ordering that has to be re-checked every time a rule is added.
  // It is also now the onboarding page the owner asked for, so a creator who
  // direct-hits a locked route sees the whole checklist and where they are in
  // it, not just the single next thing.
  //
  // ⚠️ STILL THE SECURITY BOUNDARY. This runs on the SERVER, per page. The
  // sidebar padlock is chrome and a direct URL bypasses it; this is what a
  // direct URL cannot bypass. It stays even though `creatorOnboardingBounce`
  // now also redirects client-side, because that one is chrome too.
  return "locked";
}

export async function redirectIfCreatorNavLocked(href: string): Promise<void> {
  const access = await creatorNavAccess(href);
  if (access === "open") return;
  // `return` after each: a mocked `redirect()` does not throw.
  if (access === "login") {
    redirect("/login");
    return;
  }
  redirect(CREATOR_ROADMAP_PATH);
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
  if (await editorOnlyOnboardingHome(acting.actingUserId)) return;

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
