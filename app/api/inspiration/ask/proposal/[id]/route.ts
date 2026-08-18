/**
 * `GET /api/inspiration/ask/proposal/[id]` — what the confirm card should show.
 *
 * The Ask agent hands the browser an opaque proposal id and nothing else (see
 * lib/inspiration/ask-proposal.ts). This is how the card gets its rows back —
 * and, after a reload or a second tab, how it learns the proposal has since
 * been confirmed by the other one.
 *
 * ═══ WHY A READ DOOR EXISTS AT ALL ══════════════════════════════════════════
 * Because the alternative is the client keeping the list, and a client that
 * keeps the list is a client that can change it. The whole point of the store
 * is that the browser holds an id; a reload therefore has to be able to ask.
 *
 * ═══ IT PLANS NOTHING ═══════════════════════════════════════════════════════
 * The write door is `POST /api/posts/batch-plan` with `{ proposalId }`, which
 * is where every entitlement, ownership and volume guard lives. This route
 * takes no claim, marks nothing, and cannot mint a row.
 *
 * ═══ THE FOUR STATES, AND THE ONE THAT IS A 410 ═════════════════════════════
 * `pending` / `applying` / `applied` answer 200 with the state, because a card
 * needs to render all three. `expired` answers **410 with the same plain
 * sentence the confirm door uses** (`STALE_PROPOSAL_MESSAGE`), so the client
 * handles a dead proposal identically whichever door it knocked on. The store
 * answers `"expired"` for a missing key, an unreadable one, a Redis outage AND
 * a foreign owner, deliberately indistinguishably — so this route cannot leak
 * which, and does not try.
 */
import { NextResponse } from "next/server";

import { requireSoftwareFeatureUser } from "@/lib/plan";
import { readAskProposal } from "@/lib/inspiration/ask-proposal";
import { STALE_PROPOSAL_MESSAGE } from "@/lib/planner/batch-plan";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params): Promise<NextResponse> {
  // The same gate the Ask agent itself is behind, re-asked NOW — a proposal
  // lives an hour and a plan can lapse inside one. Matches the sibling
  // app/api/inspiration/ask/[id]/route.ts; the two must not drift, or a creator
  // could hold a proposal they are no longer allowed to read.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id } = await params;
  const lookup = await readAskProposal(id, userId!);

  if (lookup.status === "expired") {
    return NextResponse.json(
      { status: "expired", error: STALE_PROPOSAL_MESSAGE },
      { status: 410 },
    );
  }
  if (lookup.status === "applying") {
    return NextResponse.json({ status: "applying", proposalId: id });
  }
  if (lookup.status === "applied") {
    return NextResponse.json({ status: "applied", proposalId: id, ...lookup.summary });
  }

  return NextResponse.json({
    status: "pending",
    proposalId: id,
    campaignId: lookup.proposal.campaignId,
    createdAt: lookup.proposal.createdAt,
    // The start date and cadence the agent asked for, or null when it asked for
    // none. Normalised at proposal time and stored, so this is exactly what
    // `expandProposalItems` will schedule — which is the only reason the card
    // is allowed to print a date next to a confirm button. `?? null` because a
    // blob minted before the field existed parses back without the key.
    schedule: lookup.proposal.schedule ?? null,
    // The planner stage every row will land in, or null for the column default.
    // Same `?? null` reason as `schedule` above. ⛔ THE CARD MUST PRINT THIS
    // BEFORE THE BUTTON: `POSTED` is the one value that also decides the row's
    // `PostStatus` (see `phaseRow`, app/api/posts/batch-plan/route.ts), and a
    // row landing as already-published without the creator having read that is
    // worse than not offering the stage at all.
    phase: lookup.proposal.phase ?? null,
    // Served verbatim from the store. `userId` is NOT echoed — the caller is
    // the owner by construction (a foreign owner already read as "expired"),
    // so repeating it back would add an identifier and no information.
    items: lookup.proposal.items,
  });
}
