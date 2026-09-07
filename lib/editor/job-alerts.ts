/**
 * lib/editor/job-alerts.ts — THE EDITOR DASHBOARD'S "there is work waiting"
 * READ, and the editor-owned switch for the new-job email.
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
 *   · the per-job EMAIL — `runEditorJobNotify` (worker/editor-job-notify.ts),
 *     one message per (job, in-scope editor) pair, gated on `EditorProfile.
 *     emailOnNewJobs`, registered on the worker cron.
 * This module adds the DASHBOARD read that was missing, and the write that lets
 * an editor actually turn that email off. `app/editor/settings/page.tsx` is now
 * the OTHER surface that reads/writes the same preference through this same
 * `/api/editor/job-alerts` route (a settings page for editors did not exist
 * when this module was written — see that page's docblock), so this dashboard
 * tile and the settings toggle can never disagree: both are thin views over one
 * server-held preference.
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
  /** The new-job email opt-in. FALSE when the editor has no profile at all. */
  readonly emailOnNewJobs: boolean;
}

/**
 * One editor's job-alert state. Read-only: this NEVER writes a notification and
 * NEVER enqueues an email — a dashboard poll that sent mail would be a spam
 * bug of its own.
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

// `setEditorJobEmails` MOVED to lib/editor/provisioning.ts.
// Not a style choice: __tests__/admin-only-provisioning.test.ts forbids ANY
// file outside that module from writing `editorProfile`, and its docblock
// says to route the write there rather than allowlist the new file.
export { setEditorJobEmails } from "./provisioning";
