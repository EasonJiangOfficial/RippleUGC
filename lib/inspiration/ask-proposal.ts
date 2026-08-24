/**
 * lib/inspiration/ask-proposal.ts — SERVER-HELD "ADD THESE TO MY PLANNER"
 * PROPOSALS.
 *
 * ═══ THE GAP THIS CLOSES ════════════════════════════════════════════════════
 * The owner asked the research agent twice — *"can you add this video in the
 * planner as a phrasy video"* and *"can you add 5 phrasly rows to my post
 * planner with some viral reference videos attached from that niche from this
 * week?"* — and got INSTRUCTIONS FOR DOING IT BY HAND both times. The agent
 * could answer and could not act. This module gives it exactly one action:
 * propose rows the creator confirms.
 *
 * ═══ A PROPOSAL IS A SUGGESTION, NOT A PENDING WRITE ════════════════════════
 * Nothing here touches Prisma. Creating a proposal writes ONE Redis key with a
 * one-hour TTL and hands the browser an opaque id. The rows are minted only
 * when the creator presses Confirm, and they are minted by
 * `POST /api/posts/batch-plan` — the door that already owns the whole-batch
 * refusal, the day cap, and `BatchOperation` idempotency.
 *
 * ═══ ⛳ WHY THE `batchRunId` IS MINTED HERE, ONCE ════════════════════════════
 * `POST /api/posts/batch-plan` claims `(userId, flow, batchRunId, ref)` under a
 * database unique index IN THE SAME TRANSACTION as each row. Minting the id at
 * PROPOSAL time — not at press time — is what makes a double-press, a
 * double-tab, or a retry after a dropped response return the ORIGINAL rows
 * instead of a second set. It is stored on the blob and re-served on every read
 * of the proposal, so every confirm attempt against one proposal carries one
 * identity.
 *
 * ⚠️ V2 SOLVED THIS WITH A REDIS CLAIM KEY (`SET ... NX EX 120`) AND A
 * `applying` / `applied` STATE MACHINE. None of that is ported: a claim expires,
 * and V2's own docblock admits "a retry after it can duplicate". A row in a
 * unique index does not expire. The claim, the applied-summary key, and the two
 * extra lookup states are DELETED rather than adapted.
 *
 * ═══ ⛔ THIS READ FAILS CLOSED — THE OPPOSITE OF `checkRateLimit` ════════════
 * `checkRateLimit` fails OPEN, because a limiter that denies during a Redis
 * blip turns a blip into an outage. The worst case here is not one extra
 * request — it is showing a confirm button for a proposal the server can no
 * longer see. So every failure collapses to `"expired"`:
 *
 *   • the key is gone (TTL elapsed)          → "expired"
 *   • Redis is unreachable or returns junk   → "expired"
 *   • a DIFFERENT user asks for this id      → "expired"
 *
 * The wrong-user case answering identically to the missing case is deliberate:
 * a distinct "forbidden" confirms the id EXISTS, which makes the id space
 * enumerable. One indistinguishable answer means a probe learns nothing.
 *
 * ═══ ⛔ NO MODEL-WRITTEN TEXT IS STORED ═════════════════════════════════════
 * Items carry `hasScript: boolean` and never script or transcript CONTENT. The
 * script and the caption are filled by `linkReferenceVideo`
 * (lib/posts/reference-video.ts) reading the SOURCE ROW at attach time, so a
 * hallucinated script has no channel through which it can reach a planner row.
 * Adding a `script` field here would open exactly that channel.
 *
 * ⚠️ NO CREDIT CONCEPT EXISTS ON THIS PATH. V2's card quoted "0 credits now"
 * and its store carried a premium rail. There is no per-row charge on main and
 * credits are permanently forbidden here, so the affordance is deleted rather
 * than blanked.
 */
import { randomUUID } from "crypto";

import { sharedRedis } from "@/lib/rate-limit";
import { newBatchRunId, spreadSchedule } from "@/lib/planner/batch-plan";

// ─── Tunables ────────────────────────────────────────────────────────────────

/**
 * Proposal lifetime (seconds). One hour: long enough to read the answer,
 * reload the page, wander off for a coffee and still come back to a live
 * confirm button. NOT long enough to survive a workday — deals get archived and
 * plans lapse on workday timescales, and a proposal that outlives the world it
 * was computed against is a proposal that plans the wrong thing.
 */
export const ASK_PROPOSAL_TTL_SECONDS = 3600;

/**
 * The most rows ONE proposal may carry.
 *
 * 20, deliberately TIGHTER than `MAX_BATCH_ITEMS` (50) on the manual batch
 * route. Those two numbers are sized for different humans: 50 is for a creator
 * who personally staged 50 files and is watching a progress bar. A proposal is
 * read as a LIST IN A CHAT CARD, and 20 is about the most anyone reads before
 * they stop reading and press.
 *
 * ⚠️ THIS IS THE ONLY VOLUME BOUND ON THE AGENT PATH. Nothing upstream limits
 * how many videos the model names. Raise it if 20 proves too small; do not
 * delete it.
 */
export const MAX_ASK_PROPOSAL_ROWS = 20;

/** Rows per day the agent may ask for. Above this is clamped, never refused. */
export const MAX_ASK_PROPOSAL_PER_DAY = MAX_ASK_PROPOSAL_ROWS;

/**
 * How far ahead the FIRST proposed row lands, in hours.
 *
 * ⛳ THE INSTANTS ARE COMPUTED AT PROPOSAL TIME AND STORED, not recomputed when
 * the button is pressed. That is what lets the card print real dates next to a
 * confirm button and be telling the truth: what is shown IS what is sent. A
 * proposal lives one hour, so the earliest row is still in the future at the
 * last moment it can be confirmed.
 *
 * ⚠️ V2 stored a `startDate` + `perDay` and expanded them inside the confirm
 * door, which forced ~150 lines of untrusted-date normalisation (a real
 * calendar date, strictly-future-in-US-Eastern, a refusal sentence handed back
 * to the model) plus a timezone module, all to keep the card and the door
 * agreeing. Storing the instants removes the disagreement instead of managing
 * it. The agent consequently cannot promise a named START DAY — the tool
 * description says so — only a cadence.
 */
const PROPOSAL_LEAD_HOURS = 1;

// ─── Shape ───────────────────────────────────────────────────────────────────

/** The two corpora a planner row's reference video may point at. */
export type AskProposalReferenceType = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";

export interface AskProposalItem {
  /**
   * Stable handle for this row, minted server-side as `${proposalId}:${i}`.
   * This is the `ref` half of the `BatchOperation` unique key, so it must be
   * stable across every confirm attempt — which it is, because it is stored.
   */
  ref: string;
  /** The instant this row is scheduled for. ISO, computed once — see above. */
  scheduledAt: string;

  /**
   * ⛳ THE REFERENCE VIDEO. ONE SHAPE COVERS BOTH SOURCES, AND THAT IS NOT AN
   * OVERSIGHT.
   *
   * A row the agent CITED from the corpus is a `TrendVideo` /
   * `PublicCreatorVideo` id, obviously. A link the CREATOR PASTED into the
   * question is one too: `resolveUserVideoLinks` (lib/inspiration/ask-links.ts)
   * find-or-creates the library row while it is transcribing, and hands back
   * `{ id, source }` for it. So the owner's *"can you add this video in the
   * planner"* case needs no second reference kind, no URL field on this blob,
   * and no second attach door — `POST /api/posts/[id]/reference-video/from-url`
   * (which would re-scrape the same link inline, for up to ~60s per row) is
   * deliberately NOT used here.
   *
   * Either way it is evidence the model was HANDED, never something it
   * invented: a corpus ref must be one of the `[n]` citations printed in its
   * prompt, and a link ref must be one of the `[Provided video n]` blocks
   * extracted from the creator's own question.
   *
   * Nullable because a row with no reference is still a legitimate planner row;
   * the card says "no reference video" rather than pretending one is coming.
   */
  referenceType: AskProposalReferenceType | null;
  referenceId: string | null;

  /** Display only — enough to render the card without a second query. */
  handle: string | null;
  thumbnailUrl: string | null;
  postUrl: string | null;
  /** ISO date the source video was posted, or null when unknown. */
  postedAt: string | null;
  /** Whether a transcript exists to build a script FROM. Never the text. */
  hasScript: boolean;
  /**
   * WHERE THIS VIDEO CAME FROM, when retrieval had to fall back to find it —
   * `"Phrasly deal · this week"`, `"adapted from other niches · the last 30
   * days"` (lib/inspiration/ask-fallback.ts#askRungLabel).
   *
   * ⛳ THE CARD IS WHAT THEY ACT ON. The chat answer already says which rung
   * each item came from; without this the confirm card — the thing the creator
   * actually presses — showed seven identical rows and no hint that four of
   * them are from a different niche entirely. Copied VERBATIM from the
   * citation the model was handed, so the sentence above the card and the chip
   * on it come from one value and cannot drift.
   *
   * Absent (the common case) when the tightest scope answered on its own, and
   * on any blob written before this shipped — the card simply renders no chip.
   * It is a LABEL, never a claim the confirm door acts on: nothing here
   * changes which deal a row is planned under.
   */
  rungLabel?: string | null;
}

/**
 * One row the agent offers to UN-PLAN.
 *
 * ⛔ `postId` IS SERVER-RESOLVED, ALWAYS. The model names a POSITION in the
 * `[Planner row n]` block the worker printed from its own query
 * (lib/inspiration/ask-planner-rows.ts); the worker maps that position to an
 * id it already held. No id-shaped field is ever read off model JSON, which is
 * the same argument the `[n]` citation indices make on the add path.
 */
export interface AskRemovalItem {
  /** The `ScheduledPost.id`, resolved server-side. Never model input. */
  postId: string;
  /** The instant the row is currently scheduled for. ISO. */
  scheduledAt: string;
  /** The row's own caption, truncated, for the card. Never model-written. */
  label: string;
  /** Whether the row currently carries a reference video. */
  hasReference: boolean;
  /**
   * `delete` removes the whole row; `detach` drops only its reference video
   * and leaves the row. Both go through doors that already exist — see
   * components/inspiration/AskProposalCard.tsx.
   */
  action: "delete" | "detach";
}

interface AskProposalCommon {
  id: string;
  userId: string;
  /** ISO timestamp the proposal was minted. */
  createdAt: string;
}

/** The ADD proposal — rows to create. Unchanged from #1431 apart from `kind`. */
export interface AskAddProposal extends AskProposalCommon {
  kind: "add";
  /** UGC deal the rows are planned under, or null for none. */
  campaignId: string | null;
  /**
   * ⛳ THE IDEMPOTENCY KEY, MINTED ONCE. See the module docblock. Every confirm
   * attempt for this proposal sends this value to `POST /api/posts/batch-plan`,
   * so a second press cannot mint a second set of rows.
   */
  batchRunId: string;
  items: AskProposalItem[];
  /**
   * TRUE when the retrieval that produced these rows PADDED — the question's
   * keywords matched nothing and retrieval re-ran without them, the pgvector
   * set fell entirely below the similarity floor, or the set hung on one
   * low-signal caption word. See `AskRetrievalContext.widened`
   * (lib/inspiration/ask.ts), which is the single value this copies; the two
   * cannot drift because there is only one.
   *
   * ⛳ THE CARD IS WHERE THIS HAS TO LAND. The widening was already declared
   * to the MODEL in the scope note, and the model was told to open with it —
   * but the confirm card is what the creator PRESSES, and it showed seven
   * ordinary rows with no hint that none of them matched what was asked for.
   * Owner report 2026-08-24: *"Add 7 videos to Phrasly from the top trending
   * Ai tool videos this week"* returned two 177k-view name-list videos with
   * nothing to do with the deal, ready to schedule. A disclosed wider set is
   * fine; an undisclosed one is the bug.
   *
   * Absent on a blob written before this shipped — falsy, i.e. "not widened",
   * which is the pre-change rendering.
   */
  widened?: boolean;
}

/**
 * The REMOVE proposal — rows to un-plan.
 *
 * ⛳ CARRIES NO `batchRunId`, AND THAT IS NOT AN OVERSIGHT. A unique index
 * stops a second press from MINTING a duplicate. There is no duplicate to
 * mint here: `DELETE /api/posts/[id]` answers 404 for a row already gone and
 * the detach is an update to nulls, so removal is idempotent by nature. Adding
 * an identity would be machinery guarding a race that cannot happen.
 */
export interface AskRemovalProposal extends AskProposalCommon {
  kind: "remove";
  items: AskRemovalItem[];
}

export type AskProposal = AskAddProposal | AskRemovalProposal;

export type AskProposalLookup =
  /** Missing, expired, unreadable, or owned by someone else. See the docblock. */
  | { status: "expired" }
  | { status: "pending"; proposal: AskProposal };

/**
 * The one sentence every dead-proposal path says, so a creator who waited too
 * long reads the same thing whichever door they knocked on.
 *
 * It OFFERS THE RE-ASK rather than only reporting the failure: an expired
 * proposal must never silently write stale rows against a planner that has
 * moved on, and "it's gone" with no next step is how a creator concludes the
 * feature is broken.
 */
export const STALE_PROPOSAL_MESSAGE =
  "This suggestion has expired, so nothing was added. Ask again and I will put a fresh one together.";

// ─── Keys ────────────────────────────────────────────────────────────────────

const key = (proposalId: string) => `ask-proposal:${proposalId}`;

// ─── Schedule ────────────────────────────────────────────────────────────────

/**
 * `count` instants, `perDay` of them in each 24 hours, starting an hour out.
 *
 * `spreadSchedule` (lib/planner/batch-plan.ts) is REUSED rather than
 * reimplemented — it already clamps the interval so two rows can never land on
 * one instant, and reusing it means the agent path and the manual batch
 * composer space their rows by the same arithmetic.
 *
 * @param now injected only so tests can pin the clock; production passes none.
 */
export function proposalSchedule(
  count: number,
  perDay: number,
  now: Date = new Date(),
): readonly string[] {
  // Anything that is not a whole number >= 1 — 0, -3, 2.5, "3", NaN — becomes
  // the default rather than a divide-by-zero or an infinite spread. CLAMPED,
  // never refused: a rate is not a promise about a named day, so nothing the
  // creator reads becomes false when 50 becomes 20.
  const safePerDay =
    typeof perDay === "number" && Number.isFinite(perDay) && perDay >= 1
      ? Math.min(MAX_ASK_PROPOSAL_PER_DAY, Math.floor(perDay))
      : 1;
  return spreadSchedule({
    startISO: new Date(
      now.getTime() + PROPOSAL_LEAD_HOURS * 3_600_000,
    ).toISOString(),
    // One per day is 24h apart; four per day is 6h apart. `safePerDay` is a
    // whole number >= 1 by construction, so this cannot divide by zero, and
    // `spreadSchedule` clamps its own floor, so a huge perDay cannot stack rows
    // on one instant.
    intervalHours: 24 / safePerDay,
    count,
  });
}

// ─── Write ───────────────────────────────────────────────────────────────────

export type AskProposalCreate =
  | { ok: true; proposalId: string }
  | { ok: false; reason: "empty" | "too_many" | "unavailable" };

/**
 * Store a proposal and return its opaque id.
 *
 * ⛔ REFUSES OVER-CAP AS ONE THING, NEVER TRUNCATES. Silently dropping rows 21+
 * would show the creator a card that does not match what the answer said —
 * the same whole-batch rule `evaluateBatchPlan` applies to a manual batch.
 *
 * `items` are accepted WITHOUT their `ref` and WITHOUT `scheduledAt`: both are
 * minted here, so they are guaranteed to belong to this proposal and cannot be
 * supplied by a caller.
 */
export async function createAskProposal(input: {
  userId: string;
  campaignId?: string | null;
  /** Rows per day. Clamped by {@link proposalSchedule}; 1 when absent. */
  perDay?: number;
  items: Array<Omit<AskProposalItem, "ref" | "scheduledAt">>;
  /** See {@link AskAddProposal.widened}. Defaults to false. */
  widened?: boolean;
  /** Injected only by tests to pin the schedule. */
  now?: Date;
}): Promise<AskProposalCreate> {
  if (input.items.length === 0) return { ok: false, reason: "empty" };
  if (input.items.length > MAX_ASK_PROPOSAL_ROWS) {
    return { ok: false, reason: "too_many" };
  }

  const proposalId = randomUUID();
  const times = proposalSchedule(
    input.items.length,
    input.perDay ?? 1,
    input.now ?? new Date(),
  );
  const proposal: AskAddProposal = {
    kind: "add",
    id: proposalId,
    userId: input.userId,
    createdAt: (input.now ?? new Date()).toISOString(),
    campaignId: input.campaignId ?? null,
    batchRunId: newBatchRunId(),
    widened: input.widened === true,
    items: input.items.map((it, i) => ({
      ...it,
      ref: `${proposalId}:${i}`,
      scheduledAt: times[i]!,
    })),
  };

  try {
    await sharedRedis().set(
      key(proposalId),
      JSON.stringify(proposal),
      "EX",
      ASK_PROPOSAL_TTL_SECONDS,
    );
  } catch (err) {
    // Fail closed on the WRITE too: handing back an id we did not store would
    // produce a confirm button guaranteed to answer "expired".
    console.error("[ask-proposal] Redis error on create:", err);
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, proposalId };
}

// ─── Read ────────────────────────────────────────────────────────────────────

/**
 * Read a proposal for rendering the card. Fails closed: every error path,
 * including a foreign owner, returns `"expired"`.
 */
export async function readAskProposal(
  proposalId: string,
  userId: string,
): Promise<AskProposalLookup> {
  try {
    const raw = await sharedRedis().get(key(proposalId));
    if (!raw) return { status: "expired" };
    // Read LOOSE, narrow deliberately: the blob is whatever a previous deploy
    // wrote, so it is untrusted shape until the checks below have run.
    let parsed: Record<string, unknown> | null;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { status: "expired" };
    }
    // Wrong owner answers exactly like "gone" — see the module docblock.
    if (!parsed || parsed.userId !== userId) return { status: "expired" };
    if (!Array.isArray(parsed.items)) return { status: "expired" };

    // ⛳ A BLOB WITH NO `kind` IS AN ADD. Blobs written by the deploy before
    // this one carry no discriminator, and a card that blanks mid-deploy is a
    // creator who thinks the feature broke. The store is a one-hour cache, so
    // this is one release of tolerance, not a permanent branch.
    if (parsed.kind === "remove") {
      return {
        status: "pending",
        proposal: parsed as unknown as AskRemovalProposal,
      };
    }
    // The idempotency key is required on the ADD path ONLY: a blob without it
    // predates that field and cannot be confirmed safely. Removals never carry
    // one — see AskRemovalProposal.
    if (!parsed.batchRunId) return { status: "expired" };
    return {
      status: "pending",
      proposal: { ...(parsed as unknown as AskAddProposal), kind: "add" },
    };
  } catch (err) {
    console.error("[ask-proposal] Redis error on read, failing CLOSED:", err);
    return { status: "expired" };
  }
}

/**
 * Store a REMOVAL proposal and return its opaque id.
 *
 * Same key namespace, same TTL, same failure semantics as
 * {@link createAskProposal} — the two differ only in what the blob carries.
 * `items` arrive already resolved to `postId`s by the worker; nothing here is
 * read off model JSON.
 */
export async function createAskRemovalProposal(input: {
  userId: string;
  items: AskRemovalItem[];
  /** Injected only by tests to pin `createdAt`. */
  now?: Date;
}): Promise<AskProposalCreate> {
  if (input.items.length === 0) return { ok: false, reason: "empty" };
  if (input.items.length > MAX_ASK_PROPOSAL_ROWS) {
    return { ok: false, reason: "too_many" };
  }

  const proposalId = randomUUID();
  const proposal: AskRemovalProposal = {
    kind: "remove",
    id: proposalId,
    userId: input.userId,
    createdAt: (input.now ?? new Date()).toISOString(),
    items: input.items,
  };

  try {
    await sharedRedis().set(
      key(proposalId),
      JSON.stringify(proposal),
      "EX",
      ASK_PROPOSAL_TTL_SECONDS,
    );
  } catch (err) {
    console.error("[ask-proposal] Redis error on create (removal):", err);
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, proposalId };
}
