/**
 * The `/editing` SERVER guard.
 *
 * ⚠️ HIDING A NAV ROW IS VISIBILITY, NEVER AUTHORIZATION. A creator with no
 * org and no editor has nothing to see here, so typing the URL must bounce
 * them rather than render an empty board.
 *
 * ═══ THE RULE, AND THE CORRECTION IT CARRIES ═══════════════════════════════
 * It used to be `canSeeAutoEditingUi` — an ASSIGNED editor. Owner, 2026-08-19:
 * *"right now only for people assigned an editor does it show up undo that"*.
 * The page is now open to any creator in an org that HAS editors, because that
 * is the population that can be given one, and the page is where they ask.
 * `resolveEditingPageAccess` (lib/editor/editing-page-access.ts) is that rule
 * and the queue route reads the SAME function, so the row and the page cannot
 * disagree about whether this surface exists.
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

  redirect(EDITING_FALLBACK_HREF);
}
