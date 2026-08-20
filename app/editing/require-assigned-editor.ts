/**
 * The `/editing` SERVER guard. Ported from V2's `/editing` page unchanged in
 * spirit: the page's data model is different here, the access rule is not.
 *
 * ⚠️ HIDING A NAV ROW IS VISIBILITY, NEVER AUTHORIZATION. A creator with no
 * assigned editor has nothing to see on this page, so typing the URL must
 * bounce them — not render an empty board.
 *
 * It reuses the two predicates main already owns rather than restating either:
 *
 *   `resolveSendClipsAccess`  (lib/editor/editing-access.ts) — the SERVER read
 *       of "does this creator have an assigned editor", scoped exactly as the
 *       HAND_OFF route scopes it. One database answer, not a plan string.
 *
 *   `canSeeAutoEditingUi`     (lib/editor/send-clips-copy.ts) — the shared
 *       visibility rule: assigned editor AND the creator's own auto-editing
 *       switch. Owner, 2026-08-18: *"dont gate it to plans gate it to people
 *       with assigned editors"*. This page IS that surface, so it obeys the
 *       same rule the button on the planner obeys. Because an assigned editor
 *       is `canUseEditing`'s first branch, the rule is strictly narrower than
 *       the server authorization behind every editing endpoint: this page can
 *       never offer what those routes would refuse.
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
import { resolveSendClipsAccess } from "@/lib/editor/editing-access";
import { canSeeAutoEditingUi } from "@/lib/editor/send-clips-copy";

/** Where a creator with no editor goes. Their own planner, not a dead end. */
export const EDITING_FALLBACK_HREF = "/posts/create";

export async function requireAssignedEditor(): Promise<void> {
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
    resolveSendClipsAccess(acting.actingUserId),
    // The creator's own switch. `autoEditingEnabled` is a preference, not an
    // authorization answer, which is why it is read here and not folded into
    // `SendClipsAccess` — see that type's docblock.
    prisma.user.findUnique({
      where: { id: acting.actingUserId },
      select: { autoEditingEnabled: true },
    }),
  ]);

  // A missing row cannot be read as "switched off": defaulting TRUE keeps an
  // unmigrated account on today's behaviour instead of silently locking it out.
  const autoEditingEnabled = user?.autoEditingEnabled !== false;

  if (canSeeAutoEditingUi(access.hasAssignedEditor, autoEditingEnabled)) return;

  redirect(EDITING_FALLBACK_HREF);
}
