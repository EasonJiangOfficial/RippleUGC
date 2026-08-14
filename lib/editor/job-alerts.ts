/**
 * lib/editor/job-alerts.ts — THE EDITOR DASHBOARD'S "there is work waiting"
 * READ, and the editor-owned switch for the job-digest email.
 *
 * Owner: *"make it so that editors get allerts on their dashboard for new jobs
 * and also get email notifications about them"*, said while looking at
 * /editor/marketplace. The complaint is that an editor has to keep re-opening
 * the marketplace to notice a job landed.
 *
 * ═══ WHAT THIS IS NOT ══════════════════════════════════════════════════════
 * It is NOT a second notification transport. The email half of the owner's ask
 * already exists end-to-end and is NOT rebuilt here:
 *   · the per-request IN-APP fan-out — `notifyEditorsRequestAvailable`
 *     (lib/editor/notifications.ts), writing one `EDITOR_REQUEST_AVAILABLE` row
 *     per (editor, request);
 *   · the batched EMAIL — `runEditorJobDigest` (worker/editor-job-digest.ts),
 *     one message per editor per 4h window, gated on `EditorProfile.
 *     emailOnNewJobs`, skipping at-capacity editors, registered on the worker
 *     cron.
 * This module adds the DASHBOARD read that was missing, and the write that lets
 * an editor actually turn that email off — the preference column existed and was
 * honoured by the worker, but nothing in the product could set it (a default-on
 * email with no off switch is an unsubscribe complaint waiting to happen, and
 * /settings is unreachable for a confined editor, so the switch has to live on
 * the editor surface).
 *
 * ═══ SCOPE IS THE MARKETPLACE'S, NOT A SECOND OPINION ══════════════════════
 * The count runs through `editRequestScopeWhere` (lib/editor/scope.ts) — the
 * SAME predicate the pool read and the claim CAS use. A `null` scope (inactive,
 * unapproved, or brand-scoped with no seat) means the editor reaches NOTHING, so
 * the count is zero and `inScope` is false; it is never an unfiltered query.
 * Telling an unapproved applicant "9 jobs waiting" while every claim is refused
 * is the exact bug that predicate exists to make impossible.
 *
 * ═══ CAPACITY IS REPORTED, NOT USED TO SUPPRESS ════════════════════════════
 * An editor at `EDITOR_MAX_ACTIVE_CLAIMS` cannot claim anything, so the DIGEST
 * skips them (a periodic push they can only be annoyed by — and safe there
 * precisely because it recurs). This surface is a PULL: the editor is already
 * looking at it, and hiding the board's real state from them would just make the
 * dashboard disagree with the marketplace they can open in one click. So the
 * count is always honest and the capacity rides along, letting the card say
 * "you're full" instead of "go claim these".
 *
 * lib-only + WORKER-SAFE by construction (Prisma only), like the scope and
 * capacity modules it composes.
 */
import { prisma } from "@/lib/prisma";
import { editRequestScopeWhere, resolveEditorScope } from "@/lib/editor/scope";
import {
  countActiveClaims,
  toCapacity,
  type EditorCapacity,
} from "@/lib/editor/capacity";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

export interface EditorJobAlert {
  /**
   * FALSE ⇒ this editor reaches no marketplace work at all (unapproved,
   * revoked, or brand-scoped with no seat). The card renders NOTHING in that
   * state rather than a "0 open jobs" that implies they could claim one.
   */
  readonly inScope: boolean;
  /**
   * AVAILABLE requests in this editor's scope, right now. An exact `count`, not
   * a page length — the pool read caps its rows at `MAX_REQUEST_ROWS` and a
   * capped length rendered as a total is a number the surface cannot back up.
   */
  readonly openJobs: number;
  readonly capacity: EditorCapacity;
  /** The digest opt-in. FALSE when the editor has no profile at all. */
  readonly emailOnNewJobs: boolean;
}

/**
 * One editor's job-alert state. Read-only: this NEVER writes a notification and
 * NEVER enqueues an email — a dashboard poll that sent mail would be the spam
 * bug the digest was built to avoid.
 */
export async function getEditorJobAlert(
  editorUserId: string,
  actingBrandId: string | null,
): Promise<EditorJobAlert> {
  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);

  const [profile, activeClaims, openJobs] = await Promise.all([
    prisma.editorProfile.findUnique({
      where: { userId: editorUserId },
      select: { emailOnNewJobs: true },
    }),
    // Counted even when the scope is null: an admin who revokes a seat does NOT
    // release that editor's existing claims, so "you reach nothing" and "you
    // hold nothing" are different facts (same reasoning as request-queue.ts).
    countActiveClaims(editorUserId),
    scopeWhere
      ? prisma.editRequest.count({
          where: { status: EDIT_REQUEST_STATUS.AVAILABLE, ...scopeWhere },
        })
      : Promise.resolve(0),
  ]);

  return {
    inScope: scopeWhere !== null,
    openJobs,
    capacity: toCapacity(activeClaims),
    emailOnNewJobs: profile?.emailOnNewJobs ?? false,
  };
}

/**
 * Flip the job-digest email for one editor. Returns FALSE when there is no
 * `EditorProfile` to write — the preference is a property of the EDITOR ROLE
 * (see the column's docblock), so this must never CREATE a profile: that would
 * hand marketplace participation to somebody an admin never granted it to.
 */
export async function setEditorJobEmails(
  editorUserId: string,
  enabled: boolean,
): Promise<boolean> {
  const existing = await prisma.editorProfile.findUnique({
    where: { userId: editorUserId },
    select: { emailOnNewJobs: true },
  });
  if (!existing) return false;
  await prisma.editorProfile.update({
    where: { userId: editorUserId },
    data: { emailOnNewJobs: enabled },
  });
  return true;
}
