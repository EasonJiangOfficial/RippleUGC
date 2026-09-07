/**
 * `GET /api/inspiration/ask/proposal/[id]` — WHAT THE CONFIRM CARD SHOWS.
 *
 * The Ask agent hands the browser an opaque proposal id and nothing else (see
 * lib/inspiration/ask-proposal.ts). This is how the card gets its rows back,
 * and, after a reload or in a second tab, how it learns what it is about to
 * create.
 *
 * ═══ WHY A READ DOOR EXISTS AT ALL ══════════════════════════════════════════
 * Because the alternative is the client keeping the list, and a client that
 * keeps the list is a client that can change it. The browser holds an id, so a
 * reload has to be able to ask.
 *
 * ═══ IT PLANS NOTHING ═══════════════════════════════════════════════════════
 * The write door is `POST /api/posts/batch-plan`, which is where the
 * whole-batch refusal, the day cap, the campaign-ownership check and the
 * `BatchOperation` idempotency all already live. This route takes no claim,
 * marks nothing, and cannot mint a row. It is a GET, and it stays one.
 *
 * ═══ ⛳ THE REFUSAL IS SHOWN BEFORE THE BUTTON, NOT AFTER IT ════════════════
 * `evaluateBatchPlan` is called HERE, on the real gate, and its single
 * sentence is served as `blocked`. That is the whole reason the gate is a pure
 * function fed one shape: the sentence the creator reads before pressing and
 * the sentence the route would answer with after pressing come from one call.
 * The card disables Confirm and prints it verbatim — never twenty individual
 * errors.
 *
 * ⚠️ HONEST NOTE ON THE DAY CAP, so nobody reads more into this than is there.
 * Proposed rows carry NO video (`videoId` is null — they are rows to FILM), and
 * `countPostsCreatedToday` counts only rows with `videoId != null`. So
 * `videoCount` is 0 for every proposal and the `DAILY_POST_CAP` branch cannot
 * fire on this path TODAY. It is wired anyway, on the real gate, so that the
 * card follows automatically if that rule ever changes — and so there is exactly
 * one authority on "may this batch be created", not a second one here.
 *
 * ═══ EXPIRED IS A 410, WITH THE OFFER TO RE-ASK ═════════════════════════════
 * `STALE_PROPOSAL_MESSAGE` says the rows were NOT added and offers a fresh
 * ask. The store answers `"expired"` for a missing key, an unreadable one, a
 * Redis outage AND a foreign owner, deliberately indistinguishably — so this
 * route cannot leak which, and does not try.
 */
import { NextResponse } from "next/server";

import {
  batchGateRemaining,
  requireResearchAgentUser,
  remainingPostsToday,
} from "@/lib/plan";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  readAskProposal,
  readAskProposalApplyState,
  STALE_PROPOSAL_MESSAGE,
} from "@/lib/inspiration/ask-proposal";
import { listRemovableRows } from "@/lib/inspiration/ask-planner-rows";
import { evaluateBatchPlan } from "@/lib/planner/batch-plan";

type Params = { params: Promise<{ id: string }> };

export async function GET(
  _req: Request,
  { params }: Params,
): Promise<NextResponse> {
  // The SAME gate the Ask agent itself is behind (`requireResearchAgentUser`),
  // re-asked NOW - a proposal lives an hour and a plan can lapse inside one.
  // Matches the sibling app/api/inspiration/ask/[id]/route.ts; the two must not
  // drift, or a creator could hold a proposal they are no longer allowed to read.
  //
  // IT WAS `requireSoftwareFeatureUser` UNTIL 2026-08-31, when the research
  // agent narrowed to MAX / ADMIN / trial (owner: PRO gets the inspiration page
  // but not the ripple agent). All three Ask routes moved together, which is
  // the whole point of this note: this file has already drifted from its
  // siblings once (it reached for the Max-tier tombstone after the V2 catch-up
  // merge while both had widened), and a creator holding a proposal it 403s on
  // is exactly the shape of that bug.
  //
  // Still NOT the tombstoned Max-tier guard in lib/plan.ts: it keeps its zero
  // non-test callers. Pinned by lib/__tests__/plan-pro-max-feature-parity.test.ts.
  const { userId, error } = await requireResearchAgentUser();
  if (error) return error;

  /**
   * ⛳ A GET, GUARDED LIKE A MUTATION, AND ON PURPOSE.
   *
   * `middleware.ts` already 403s every non-GET `/api/*` under a community
   * view-as cookie, so the confirm PRESS was already blocked. This closes the
   * other door: an admin using "Log in as" must not even be able to LOAD the
   * card, because the button IS the creator's assent and an admin cannot give
   * it on their behalf. Returns null for an ordinary session, so a normal
   * creator never notices it.
   */
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const { id } = await params;
  const lookup = await readAskProposal(id, userId!);

  if (lookup.status === "expired") {
    return NextResponse.json(
      { status: "expired", error: STALE_PROPOSAL_MESSAGE },
      { status: 410 },
    );
  }
  // Already confirmed, or being confirmed right now in another tab. Reported as
  // itself rather than as a fresh card with a live Confirm button — see
  // `readAskProposalApplyState`.
  const applyState = await readAskProposalApplyState(id);
  if (applyState?.status === "applying") {
    return NextResponse.json({ status: "applying", proposalId: id });
  }
  if (applyState?.status === "applied") {
    return NextResponse.json({
      status: "applied",
      proposalId: id,
      ...applyState.summary,
    });
  }

  const { proposal } = lookup;

  /**
   * ⛳ A REMOVAL IS NOT A BATCH PLAN. `evaluateBatchPlan` and
   * `remainingPostsToday` measure rows about to be CREATED; a removal creates
   * nothing, so asking them would be a day-cap question about an act that
   * cannot consume a day cap.
   *
   * What IS re-asked is the line itself: `listRemovableRows` runs again, and a
   * row that stopped being removable since the proposal was minted (filmed,
   * published, handed to an editor, or rescheduled into the past) is DROPPED
   * from the card. Dropped, not refused whole — the creator did nothing wrong,
   * and the other nineteen rows are still exactly what they asked for. When
   * nothing survives there is no card left to press, and that reads as expired.
   */
  if (proposal.kind === "remove") {
    const removable = new Set(
      (await listRemovableRows(userId!)).map((r) => r.id),
    );
    const items = proposal.items.filter((i) => removable.has(i.postId));
    if (items.length === 0) {
      return NextResponse.json(
        { status: "expired", error: STALE_PROPOSAL_MESSAGE },
        { status: 410 },
      );
    }
    return NextResponse.json({
      status: "pending",
      kind: "remove",
      proposalId: id,
      createdAt: proposal.createdAt,
      items,
      // No write door to refuse in advance: each row goes through its own
      // per-row door, which carries its own guards.
      blocked: null,
    });
  }

  const offer = evaluateBatchPlan(
    { remainingPostsToday: batchGateRemaining(await remainingPostsToday(userId!)) },
    // Every proposed row is a row to FILM: no video is attached, so none of
    // them consumes day-cap quota. See the honest note in the docblock.
    proposal.items.map((i) => ({ ref: i.ref, hasVideo: false })),
  );

  return NextResponse.json({
    status: "pending",
    kind: "add",
    proposalId: id,
    createdAt: proposal.createdAt,
    campaignId: proposal.campaignId,
    /**
     * ⛳ SERVED SO THE CONFIRM PRESS CAN SEND IT BACK UNCHANGED. This is the
     * `BatchOperation` identity minted when the proposal was created; a second
     * press, a second tab, or a retry after a dropped response all carry the
     * same value and therefore return the ORIGINAL rows.
     */
    batchRunId: proposal.batchRunId,
    /**
     * The start date and cadence the agent asked for, or null when it asked for
     * none. Normalised at proposal time and stored, so this is exactly what the
     * confirm door will schedule — the only reason the card may print a date
     * next to a Confirm button. `?? null` for a blob minted before the field.
     */
    schedule: proposal.schedule ?? null,
    /**
     * The planner stage every row will land in, or null for the column default.
     * ⛔ THE CARD MUST PRINT THIS BEFORE THE BUTTON: `POSTED` is the one value
     * that also decides the row's `PostStatus` (see `phaseRow`,
     * app/api/posts/batch-plan/route.ts), and a row landing as
     * already-published without the creator having read that is worse than not
     * offering the stage at all.
     */
    phase: proposal.phase ?? null,
    // `userId` is NOT echoed — the caller is the owner by construction (a
    // foreign owner already read as "expired"), so repeating it back would add
    // an identifier and no information.
    items: proposal.items,
    /**
     * Retrieval PADDED rather than matched — see
     * lib/inspiration/ask-proposal.ts#AskAddProposal.widened. Served so the
     * card can say so above the Confirm button, which is the surface the
     * creator actually acts on. `=== true` normalises a blob written before
     * this shipped (no key) to `false`.
     */
    widened: proposal.widened === true,
    // ONE sentence, or null. Rendered verbatim; never re-worded, never split.
    blocked: offer.offered ? (offer.blocked?.detail ?? null) : offer.detail,
  });
}
