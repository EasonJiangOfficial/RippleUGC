/**
 * POST /api/creator/editing-queue/request-editor — "my org has not given me an
 * editor yet, please assign one."
 *
 * ═══ WHY THIS EXISTS AT ALL ════════════════════════════════════════════════
 * Owner, 2026-08-19: *"A dedicated editing page where they can choose editors
 * in a community or brand theyre apart of to get assigned … this request is
 * sent to the org to approve or the org assigns the editor to them on their
 * end"*, then narrowing it: *"actual dont implament editor choosing, only allow
 * the org to assign it to them"*.
 *
 * So the creator does NOT pick an editor, and this route does not accept one.
 * It tells the org's leadership that a creator is waiting. The assignment
 * itself happens on the org's own Team page, unchanged.
 *
 * ═══ WHY IT IS NOT `footageAction: "HAND_OFF"` ════════════════════════════
 * Because a hand-off with no assignment goes nowhere. `PATCH /api/posts/[id]`
 * gates HAND_OFF on `resolveSendClipsAccess().allowed`, and even if that gate
 * were widened, `notifyEditorsVideoHandedOff` returns early when the creator
 * has no `EditorAssignment` — the post would flip to EDITING and NOT ONE
 * PERSON would be told. A submission that silently disappears is worse than a
 * refusal, so the unassigned creator gets THIS, which reaches a human, and the
 * hand-off button stays honestly out of reach until an editor exists.
 *
 * ═══ WHO IS TOLD ═══════════════════════════════════════════════════════════
 * The org account itself plus its OWNER / MANAGER / HEAD_EDITOR seats — the
 * people who can actually make an assignment. Plain EDITOR seats are not
 * notified: they cannot assign, so it would be noise they can do nothing with.
 *
 * Deduped per creator per org per day, so a creator pressing it four times
 * while nothing happens does not bury the org.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import { createNotification } from "@/lib/notification-service";
import { resolveEditingPageAccess } from "@/lib/editor/editing-page-access";

/** Seats that can actually make the assignment. */
const CAN_ASSIGN_ROLES = ["OWNER", "MANAGER", "HEAD_EDITOR"] as const;

export const POST = routeHandler(
  "creator/editing-queue/request-editor",
  async () => {
    const { userId, error } = await requireSession();
    if (error) return error;

    const limit = await checkRateLimit(`editor-request:${userId}`, {
      maxRequests: 5,
      windowSec: 300,
    });
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "You already asked. Give your org a moment." },
        { status: 429 },
      );
    }

    const access = await resolveEditingPageAccess(userId!);
    if (access.hasAssignedEditor) {
      return NextResponse.json(
        { error: "You already have an editor." },
        { status: 409 },
      );
    }
    if (access.orgs.length === 0) {
      return NextResponse.json(
        { error: "None of your orgs has an editor to assign." },
        { status: 409 },
      );
    }

    const orgIds = access.orgs.map((o) => o.id);
    const [creator, leads, orgAccounts] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId! }, select: { name: true } }),
      prisma.brandTeamMember.findMany({
        where: {
          brandId: { in: orgIds },
          role: { in: [...CAN_ASSIGN_ROLES] },
        },
        select: { userId: true, brandId: true },
      }),
      // The Team page exists TWICE, once per lens, and there is no `/team`.
      // Which one this org's leadership actually has decides the link.
      prisma.user.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, isCoachingAccount: true },
      }),
    ]);
    const coachingOrgIds = new Set(
      orgAccounts.filter((o) => o.isCoachingAccount).map((o) => o.id),
    );

    const name = creator?.name?.trim() || "A creator";
    // The org ACCOUNT is always told, not only its team rows: a small community
    // often has no MANAGER seat at all, and the owner logs in as the org.
    const targets = new Map<string, string>();
    for (const org of access.orgs) targets.set(org.id, org.id);
    for (const lead of leads) targets.set(lead.userId, lead.brandId);

    const day = new Date().toISOString().slice(0, 10);
    for (const [targetUserId, brandId] of targets) {
      await createNotification({
        userId: targetUserId,
        type: "EDITOR_ASSIGNMENT_REQUESTED",
        title: "A creator is waiting for an editor",
        body: `${name} asked to be assigned an editor so they can send clips for editing.`,
        linkUrl: coachingOrgIds.has(brandId) ? "/community/team" : "/brand/team",
        dedupeKey: `editor-request:${userId}:${brandId}:${day}`,
      });
    }

    return NextResponse.json({ ok: true, notified: targets.size });
  },
);
