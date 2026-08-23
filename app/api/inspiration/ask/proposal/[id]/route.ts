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

import { requireMaxUser, remainingPostsToday } from "@/lib/plan";
import {
  readAskProposal,
  STALE_PROPOSAL_MESSAGE,
} from "@/lib/inspiration/ask-proposal";
import { evaluateBatchPlan } from "@/lib/planner/batch-plan";

type Params = { params: Promise<{ id: string }> };

export async function GET(
  _req: Request,
  { params }: Params,
): Promise<NextResponse> {
  // The SAME gate the Ask agent itself is behind (`requireMaxUser`), re-asked
  // NOW — a proposal lives an hour and a plan can lapse inside one. Matches the
  // sibling app/api/inspiration/ask/[id]/route.ts; the two must not drift, or a
  // creator could hold a proposal they are no longer allowed to read.
  const { userId, error } = await requireMaxUser();
  if (error) return error;

  const { id } = await params;
  const lookup = await readAskProposal(id, userId!);

  if (lookup.status === "expired") {
    return NextResponse.json(
      { status: "expired", error: STALE_PROPOSAL_MESSAGE },
      { status: 410 },
    );
  }

  const { proposal } = lookup;
  const offer = evaluateBatchPlan(
    { remainingPostsToday: await remainingPostsToday(userId!) },
    // Every proposed row is a row to FILM: no video is attached, so none of
    // them consumes day-cap quota. See the honest note in the docblock.
    proposal.items.map((i) => ({ ref: i.ref, hasVideo: false })),
  );

  return NextResponse.json({
    status: "pending",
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
    // `userId` is NOT echoed — the caller is the owner by construction (a
    // foreign owner already read as "expired"), so repeating it back would add
    // an identifier and no information.
    items: proposal.items,
    // ONE sentence, or null. Rendered verbatim; never re-worded, never split.
    blocked: offer.offered ? (offer.blocked?.detail ?? null) : offer.detail,
  });
}
