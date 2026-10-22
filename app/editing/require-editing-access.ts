/**
 * The `/editing` SERVER guard.
 *
 * ⚠️ HIDING A NAV ROW IS VISIBILITY, NEVER AUTHORIZATION. A creator with no
 * org and no editor has nothing to see here, so typing the URL must bounce
 * them rather than render an empty board.
 *
 * ═══ THE RULE, AND THE CORRECTIONS IT CARRIES ══════════════════════════════
 * An ASSIGNED EDITOR, a POOL-ELIGIBLE PLAN, or an editing job already in
 * flight.
 *
 * ⚠️ TWO REVERSALS, BOTH RECORDED. Owner 2026-08-21 (*"… and also dont see the
 * editing page"*) reversed the 2026-08-19 widening this file used to describe
 * (*"the page is now open to any creator in an org that HAS editors"*), so
 * belonging to an org that employs editors stopped being enough. Owner
 * 2026-08-27 (*"it doesnt matter if you have an assigned editor vs not, you as
 * the creator should be able to submit videos to either your assigned editor
 * or to Ripple editors"*) then added the PLAN arm — and only that arm.
 * `orgHasEditors` is still not one.
 *
 * ⚠️ AN EMPTY QUEUE IS NOT A REASON TO REDIRECT. A pool-eligible creator with
 * nothing sent yet gets the page and its empty copy.
 *
 * `resolveEditingPageAccess` (lib/editor/editing-page-access.ts) owns the rule,
 * including the in-flight exception that stops a held post being stranded when
 * the assignment is taken away. The sidebar row and the queue route read the
 * SAME function, so the row and the page cannot disagree about whether this
 * surface exists.
 *
 * The creator's own auto-editing switch still applies: someone who turned the
 * feature off should not be handed a page devoted to it.
 *
 * Read-only "view as" is admitted, matching `redirectIfCreatorNavLocked`: a
 * leader browsing a creator's account sees the creator's real surfaces, and the
 * middleware already refuses every non-GET while they do.
 */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { resolveEditingPageAccess } from "@/lib/editor/editing-page-access";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";

/** Where a creator with no way into editing goes. Their planner, not a dead end. */
export const EDITING_FALLBACK_HREF = "/posts/create";

export async function requireEditingAccess(): Promise<void> {
  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) {
    redirect("/login");
    return;
  }

  const acting = await resolveActingUserId(sessionUserId);
  if (acting.error || !acting.actingUserId) {
    redirect("/login");
    return;
  }

  const [access, user] = await Promise.all([
    resolveEditingPageAccess(acting.actingUserId),
    prisma.user.findUnique({
      where: { id: acting.actingUserId },
      select: { autoEditingEnabled: true },
    }),
  ]);

  // A missing row cannot be read as "switched off": defaulting TRUE keeps an
  // unmigrated account on today's behaviour instead of silently locking it out.
  if (access.visible && user?.autoEditingEnabled !== false) return;

  // Not visible means no assigned editor, no job in flight AND a plan that does
  // not reach Ripple's editors (PRO / MAX / ADMIN are always visible). That is
  // the Lite / Free upsell the old plan lock sent to billing (owner 2026-10-21:
  // "only availbe on max and pro plan unless assigned an editor").
  redirect(access.visible ? EDITING_FALLBACK_HREF : PLAN_BILLING_HREF);
}
