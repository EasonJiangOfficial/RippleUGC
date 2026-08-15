/**
 * ADMIN-ONLY marketplace editor provisioning + THE MANUAL APPROVAL QUEUE.
 *
 *   GET    /api/admin/editors — list editors AND pending applicants.
 *   POST   /api/admin/editors — grant OR approve (same write; see below).
 *   PATCH  /api/admin/editors — flip an existing editor's scope.
 *   DELETE /api/admin/editors — revoke (soft: active=false).
 *
 * ⚠️ APPROVAL IS `POST`, NOT A NEW VERB. Owner, 2026-08-11: *"they can sign up
 * and then I manually approve them."* Approving an applicant and granting a
 * fresh editor produce the same state — `approvedAt` stamped, seat minted — so
 * they are one call to `provisionMarketplaceEditor`. Two endpoints would have
 * been two definitions of "approved", free to drift.
 *
 * ═══ TWO INDEPENDENT ADMIN CHECKS, ON PURPOSE ══════════════════════════════
 * `requireAdmin()` here (session `adminRole`), AND a second re-verification
 * against `User.adminRole` IN THE DATABASE inside
 * `lib/editor/provisioning.ts`. The second is not redundant: it is what makes the
 * rule hold for a FUTURE caller — a script, a worker job, another route — that
 * forgets this guard. `lib/editor/__tests__/admin-only-provisioning.test.ts`
 * closes the loop by statically asserting no other file writes `EditorProfile`.
 *
 * The self-serve counterpart (`/api/become-editor`) creates a PENDING profile and
 * nothing else. It cannot approve, cannot mint a seat, and cannot reach the pool
 * — this route is still the only door to any of that.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { normaliseEmail, enqueueEmail } from "@/lib/email/outbox";
import {
  provisionMarketplaceEditor,
  revokeMarketplaceEditor,
  setMarketplaceEditorScope,
} from "@/lib/editor/provisioning";
import { buildEditorApplicationApprovedEmail } from "@/lib/email/editor-marketplace";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  EDITOR_RELEASE_WINDOW_DAYS,
  getEditorReleaseStatsBatch,
  getOpenEditorReleaseAlertIds,
} from "@/lib/alerts/editor-releases";

// Admin picks a target by whichever they have handy — a raw userId, or (the
// common case, since nobody has a User.id memorized) the email address on the
// account already created via signup/invite. Exactly one must be present;
// `resolveTargetUserId` below turns an email into the id the provisioning
// layer actually wants. Same normalisation as login (`normaliseEmail`), so a
// case/whitespace variant still resolves to the exact row.
const grantSchema = z
  .object({
    userId: z.string().min(1).max(255).optional(),
    // .trim() BEFORE .email(): a copy-pasted address routinely carries
    // leading/trailing whitespace, and zod's .email() format check rejects
    // whitespace outright — validating the raw untrimmed string would 400 an
    // admin for exactly the "Editor@Example.com " case normaliseEmail() below
    // exists to handle.
    email: z.string().trim().email().optional(),
    /** Omit to take the default for `source`. */
    globalScope: z.boolean().optional(),
    source: z.enum(["ADMIN_DIRECT", "EDITOR_SIGNUP_APPROVAL"]).default("ADMIN_DIRECT"),
  })
  .refine((v) => Boolean(v.userId || v.email), {
    message: "userId or email is required",
  });

const scopeSchema = z.object({
  userId: z.string().min(1).max(255),
  globalScope: z.boolean(),
});

const revokeSchema = z.object({ userId: z.string().min(1).max(255) });

async function getHandler() {
  const { error } = await requireAdmin();
  if (error) return error;

  const editors = await prisma.editorProfile.findMany({
    select: {
      id: true,
      userId: true,
      globalScope: true,
      active: true,
      // NULL ⇒ a self-serve applicant waiting on the owner. The tab renders
      // this as its own status, never as "Active".
      approvedAt: true,
      grantedByUserId: true,
      grantedAt: true,
      // ─── THE APPLICATION (owner, 2026-08-15) ──────────────────────────────
      // "An approve button next to nothing" was the state this fixes: the
      // queue used to show a name, an email and two buttons, and the owner had
      // no way to tell one applicant from another. The blob is what the review
      // panel renders; the two promoted scalars are what the ROW renders (a
      // clickable portfolio link and a capacity chip) without every row having
      // to parse JSON to draw one line of itself.
      applicationAnswers: true,
      portfolioUrl: true,
      weeklyVideoCapacity: true,
      user: { select: { name: true, email: true } },
    },
    // ⚠️ APPLICANTS FIRST, AND `nulls: "first"` IS NOT OPTIONAL HERE. Postgres
    // sorts NULLS LAST on ASC by default, which would bury every pending
    // application under the approved editors — the exact opposite of what a
    // manual-approval queue needs. A pending row is the only row in this table
    // that requires a decision.
    orderBy: [
      { approvedAt: { sort: "asc", nulls: "first" } },
      { active: "desc" },
      { grantedAt: "desc" },
    ],
    take: 500,
  });

  // ─── THE RELEASE STAT + THE OPEN ALERT (owner, 2026-08-15) ────────────────
  // "if theres an editor thats cancelling a lot of jobs I should get notified,
  // also it should show up in admin dashboard... give me alerts about them in
  // the admin panel editor management page I have" — so the signal is attached
  // to the row he is already looking at rather than to a new destination.
  //
  // ⚠️ THREE QUERIES FOR THE WHOLE PAGE, not two per row. This list takes up to
  // 500 editors; a per-row read would be 1,000 round trips to draw one table.
  // `alertOpen` is READ FROM THE ALERT FEED rather than recomputed, so the badge
  // here and the incident in system health can never tell different stories.
  const editorUserIds = editors.map((e) => e.userId);
  const [releaseStats, alertedIds] = await Promise.all([
    getEditorReleaseStatsBatch(editorUserIds),
    getOpenEditorReleaseAlertIds(editorUserIds),
  ]);

  return NextResponse.json({
    editors: editors.map((e) => {
      const stats = releaseStats.get(e.userId);
      return {
        ...e,
        releaseStats: {
          releases: stats?.releases ?? 0,
          completions: stats?.completions ?? 0,
          decided: stats?.decided ?? 0,
          // Rounded ONCE, on the server, so every surface prints the same
          // integer rather than each rounding a float its own way.
          ratePct: Math.round((stats?.rate ?? 0) * 100),
          windowDays: EDITOR_RELEASE_WINDOW_DAYS,
          alertOpen: alertedIds.has(e.userId),
        },
      };
    }),
    releaseWindowDays: EDITOR_RELEASE_WINDOW_DAYS,
  });
}

async function postHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin();
  if (error) return error;

  const parsed = grantSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "userId or email is required" }, { status: 400 });
  }

  let targetUserId = parsed.data.userId;
  if (!targetUserId) {
    const target = await prisma.user.findUnique({
      where: { email: normaliseEmail(parsed.data.email!) },
      select: { id: true },
    });
    if (!target) {
      return NextResponse.json({ error: "No user with that email." }, { status: 404 });
    }
    targetUserId = target.id;
  }

  const result = await provisionMarketplaceEditor({
    actorUserId: actorUserId!,
    targetUserId,
    source: parsed.data.source,
    globalScope: parsed.data.globalScope,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  // ⚠️ THE APPROVAL EMAIL — best-effort, and never able to fail the approval
  // that already happened above. `provisionMarketplaceEditor` reads only
  // `{id}` (it is not transactional and has no email/name to send with), so
  // the contact details are fetched HERE, in the route, per the module's own
  // rule that it is the one door to any of this. Keyed on the USER, not the
  // request: a re-grant of an already-approved editor (or a re-approval after
  // a revoke) must never re-send it.
  try {
    const approved = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { email: true, name: true },
    });
    if (approved?.email) {
      const { subject, html } = buildEditorApplicationApprovedEmail({
        name: approved.name,
        marketplacePath: "/editor/marketplace",
        // ⚠️ The button goes HERE, not to the pool. Approval is not the last
        // gate: `EDITOR_ONBOARDING_BLOCKS_CLAIMING` is true, so a claim is
        // refused until PayPal + tax are done. See the template's header.
        onboardingPath: "/editor/onboarding",
      });
      await enqueueEmail({
        messageKey: `editor-application-approved:${targetUserId}`,
        to: approved.email,
        subject,
        html,
      });
    }
  } catch (err) {
    console.error(
      `[admin/editors] approval email failed for ${targetUserId}:`,
      err instanceof Error ? err.message : String(err),
    );
  }

  return NextResponse.json({
    ok: true,
    editorProfileId: result.editorProfileId,
    globalScope: result.globalScope,
    created: result.created,
    platformSeatId: result.platformSeatId,
  });
}

async function patchHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin();
  if (error) return error;

  const parsed = scopeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "userId and globalScope are required" },
      { status: 400 },
    );
  }

  const result = await setMarketplaceEditorScope({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
    globalScope: parsed.data.globalScope,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, globalScope: result.globalScope });
}

async function deleteHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin();
  if (error) return error;

  const parsed = revokeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const result = await revokeMarketplaceEditor({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const GET = routeHandler("admin/editors GET", getHandler);
export const POST = routeHandler("admin/editors POST", postHandler);
export const PATCH = routeHandler("admin/editors PATCH", patchHandler);
export const DELETE = routeHandler("admin/editors DELETE", deleteHandler);
