/**
 * Server-held store for "add these videos to your planner" proposals.
 *
 * ═══ WHAT THIS IS ═══════════════════════════════════════════════════════════
 * When the Ask agent proposes a batch of videos, the proposal is written HERE
 * and the browser receives only an opaque id. The confirm button later sends
 * that id back. The client never carries the list, so the client can never
 * change the list.
 *
 * ═══ WHY SERVER-HELD, NOT A SIGNED PAYLOAD ══════════════════════════════════
 * A signature proves the server BUILT the payload. It does not prove the
 * payload is still TRUE. A signed blob living in a browser is still replayable
 * after a plan downgrade or a campaign archive, and an ordinary front-end bug
 * can still reorder or duplicate it before it comes back. A server-held blob is
 * less code and strictly stronger, so there is no signing here at all.
 *
 * ═══ ⛔ THIS READ FAILS CLOSED — THE OPPOSITE OF checkRateLimit ══════════════
 * `checkRateLimit` (lib/rate-limit.ts) deliberately fails OPEN: when Redis is
 * down it returns `allowed: true`, because a rate limiter that denies during an
 * outage turns a Redis blip into a full product outage, and the worst case of
 * failing open is a burst of traffic nobody counted.
 *
 * This module inverts that, and must. The worst case here is not "one extra
 * request" — it is WRITING PLANNER ROWS from a proposal the server can no
 * longer see. So every failure mode collapses to one answer, `"expired"`:
 *
 *   • the key is gone (TTL elapsed)          → "expired"
 *   • Redis is unreachable or returns junk   → "expired"
 *   • a DIFFERENT user asks for this id      → "expired"
 *
 * Never "reconstruct the proposal from what the client sent". A client-supplied
 * list is exactly the thing this module exists to not trust.
 *
 * The wrong-user case answering identically to the missing case is deliberate:
 * a distinct "forbidden" confirms the id EXISTS, which makes the id space
 * enumerable. One indistinguishable answer means a probe learns nothing.
 *
 * ═══ ⛔ THE BLOB CARRIES NO MODEL-WRITTEN SCRIPT TEXT ════════════════════════
 * Items carry `hasScript: boolean` — never script or transcript CONTENT. The
 * write path reads the transcript from the source row itself at apply time, so
 * a hallucinated script has no channel through which it can reach a planner
 * row. Adding a `script` field here would open exactly that channel.
 */
import { sharedRedis } from "@/lib/rate-limit";
import type { AskCitationSource } from "@/lib/inspiration/ask";
import { randomUUID } from "crypto";

// ─── Tunables ────────────────────────────────────────────────────────────────

/**
 * Proposal lifetime (seconds). One hour: long enough to read the answer,
 * reload the page, wander off for a coffee and still come back to a live
 * confirm button. NOT long enough to survive a workday — campaigns get archived
 * and plans get downgraded on workday timescales, and a proposal that outlives
 * the world it was computed against is a proposal that plans the wrong thing.
 */
export const ASK_PROPOSAL_TTL_SECONDS = 3600;

/**
 * The most rows ONE proposal may carry.
 *
 * 20, deliberately TIGHTER than `MAX_BATCH_ITEMS` (50) on the manual batch
 * route. Those two numbers are sized for different humans. 50 is for a creator
 * who personally staged 50 files and is watching a progress bar — they chose
 * every one. A proposal is read as a LIST IN A CHAT CARD, and 20 is about the
 * most anyone actually reads before they stop reading and click.
 *
 * ⚠️ THIS IS THE ONLY VOLUME BOUND ON THE AGENT PATH. Nothing upstream limits
 * how many videos the model names. Remove this and there is nothing left —
 * raise it if 20 proves too small, but do not delete it.
 */
export const MAX_ASK_PROPOSAL_ROWS = 20;

/**
 * Lifetime of the in-flight claim (seconds). Short on purpose: it is the window
 * in which a crashed apply leaves the proposal stuck reading `"applying"`.
 * Two minutes is far longer than a batch write takes and short enough that a
 * crash self-heals while the proposal itself is still alive.
 *
 * ponytail: fixed TTL, not a heartbeat. If applies ever run longer than this,
 * renew the claim from the write loop rather than raising the constant.
 */
export const ASK_PROPOSAL_CLAIM_TTL_SECONDS = 120;

// ─── Shape ───────────────────────────────────────────────────────────────────

export interface AskProposalItem {
  /**
   * Stable handle for this row, minted server-side as `${proposalId}:${i}`.
   * The client refers to rows by `ref` and never by array position, so a
   * re-render or a reorder in the browser cannot re-point a confirmation at a
   * different video.
   */
  ref: string;
  /** Which corpus the row lives in — picks the table the write path reads. */
  source: AskCitationSource;
  /** Row id within that corpus. */
  videoId: string;
  /** Enough to render the card without a second query: */
  handle: string | null;
  thumbnailUrl: string | null;
  /** ISO date string, or null when the source row has no date. */
  postedAt: string | null;
  /** Whether a transcript exists to build a script FROM. Never the text. */
  hasScript: boolean;
}

export interface AskProposal {
  id: string;
  userId: string;
  /** ISO timestamp the proposal was minted. */
  createdAt: string;
  /** UGC Deal the rows should be planned under, or null for none. */
  campaignId: string | null;
  items: AskProposalItem[];
}

/** What actually happened when the proposal was applied. */
export interface AskProposalSummary {
  /** Planner rows created, in proposal order. */
  createdPostIds: string[];
  /** Refs that were NOT planned (source row gone, plan cap, dedupe). */
  skippedRefs: string[];
}

export type AskProposalLookup =
  /** Missing, expired, unreadable, or owned by someone else. See the docblock. */
  | { status: "expired" }
  | { status: "pending"; proposal: AskProposal }
  /** Another confirm holds the claim right now; no summary exists yet. */
  | { status: "applying" }
  | { status: "applied"; summary: AskProposalSummary };

/** {@link claimAskProposal} additionally hands the winner the proposal. */
export type AskProposalClaim =
  | AskProposalLookup
  | { status: "claimed"; proposal: AskProposal };

// ─── Keys ────────────────────────────────────────────────────────────────────

const key = (proposalId: string) => `ask-proposal:${proposalId}`;
/**
 * Apply state lives in its OWN key, which is what makes double-confirm safe
 * without a Lua script — see {@link claimAskProposal}. Three readings:
 *   absent      → never confirmed
 *   ""          → claimed, apply in flight
 *   JSON        → applied, this is the recorded summary
 */
const appliedKey = (proposalId: string) => `ask-proposal:${proposalId}:applied`;

const CLAIMED_MARKER = "";

// ─── Write ───────────────────────────────────────────────────────────────────

export type AskProposalCreate =
  | { ok: true; proposalId: string }
  | { ok: false; reason: "empty" | "too_many" | "unavailable" };

/**
 * Store a proposal and return its opaque id. Refuses over-cap rather than
 * truncating: silently dropping rows 21+ would show the user a card that does
 * not match what the agent said.
 *
 * `items` are accepted WITHOUT their `ref` — refs are minted here so they are
 * guaranteed to belong to this proposal and cannot be supplied by a caller.
 */
export async function createAskProposal(input: {
  userId: string;
  campaignId?: string | null;
  items: Omit<AskProposalItem, "ref">[];
}): Promise<AskProposalCreate> {
  if (input.items.length === 0) return { ok: false, reason: "empty" };
  if (input.items.length > MAX_ASK_PROPOSAL_ROWS) {
    return { ok: false, reason: "too_many" };
  }

  const proposalId = randomUUID();
  const proposal: AskProposal = {
    id: proposalId,
    userId: input.userId,
    createdAt: new Date().toISOString(),
    campaignId: input.campaignId ?? null,
    items: input.items.map((it, i) => ({ ...it, ref: `${proposalId}:${i}` })),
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
    // produce a confirm button that is guaranteed to answer "expired".
    console.error("[ask-proposal] Redis error on create:", err);
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, proposalId };
}

// ─── Read ────────────────────────────────────────────────────────────────────

/** Load + ownership-check the blob. Any failure reads as absent. */
async function loadOwned(
  proposalId: string,
  userId: string,
): Promise<AskProposal | null> {
  const raw = await sharedRedis().get(key(proposalId));
  if (!raw) return null;
  let parsed: AskProposal;
  try {
    parsed = JSON.parse(raw) as AskProposal;
  } catch {
    return null;
  }
  // Wrong owner answers exactly like "gone" — see the docblock.
  if (!parsed || parsed.userId !== userId) return null;
  return parsed;
}

function readApplied(marker: string | null): AskProposalLookup | null {
  if (marker === null) return null;
  if (marker === CLAIMED_MARKER) return { status: "applying" };
  try {
    return { status: "applied", summary: JSON.parse(marker) as AskProposalSummary };
  } catch {
    // A corrupt summary is still proof the apply RAN. Reporting "pending" here
    // would invite a second apply, which is the one outcome worth avoiding.
    return { status: "applying" };
  }
}

/**
 * Read a proposal without claiming it — for rendering the card.
 * Fails closed: every error path returns `"expired"`.
 */
export async function readAskProposal(
  proposalId: string,
  userId: string,
): Promise<AskProposalLookup> {
  try {
    const proposal = await loadOwned(proposalId, userId);
    if (!proposal) return { status: "expired" };
    const applied = readApplied(await sharedRedis().get(appliedKey(proposalId)));
    return applied ?? { status: "pending", proposal };
  } catch (err) {
    console.error("[ask-proposal] Redis error on read, failing CLOSED:", err);
    return { status: "expired" };
  }
}

/**
 * Take exclusive ownership of applying this proposal.
 *
 * ═══ WHAT MAKES DOUBLE-CONFIRM SAFE ═════════════════════════════════════════
 * `SET <key> "" NX EX` — the claim key is created only if it does not already
 * exist, and Redis evaluates that in one command. Exactly one of N concurrent
 * confirms gets `"OK"`; every other one gets `null` and applies NOTHING.
 *
 * The claim is taken BEFORE the write, which is the whole point. Recording
 * "applied" afterwards (compare-and-set on the blob) would NOT be enough: two
 * confirms could both read "not applied", both write planner rows, and only
 * then race to record it — duplicate work already done. A read-then-write CAS
 * cannot fix that; a pre-write claim can, and needs no Lua.
 *
 * Only the winner receives `{status:"claimed"}`. It MUST call
 * {@link markAskProposalApplied} when the write finishes, or the claim expires
 * after {@link ASK_PROPOSAL_CLAIM_TTL_SECONDS} and the proposal becomes
 * confirmable again.
 */
export async function claimAskProposal(
  proposalId: string,
  userId: string,
): Promise<AskProposalClaim> {
  try {
    const proposal = await loadOwned(proposalId, userId);
    if (!proposal) return { status: "expired" };

    const won = await sharedRedis().set(
      appliedKey(proposalId),
      CLAIMED_MARKER,
      "EX",
      ASK_PROPOSAL_CLAIM_TTL_SECONDS,
      "NX",
    );
    if (won) return { status: "claimed", proposal };

    // Lost the race — report whatever the winner has recorded so far.
    const applied = readApplied(await sharedRedis().get(appliedKey(proposalId)));
    return applied ?? { status: "applying" };
  } catch (err) {
    console.error("[ask-proposal] Redis error on claim, failing CLOSED:", err);
    return { status: "expired" };
  }
}

/**
 * Record the outcome. Overwrites the claim marker, so subsequent confirms read
 * `{status:"applied"}` with this summary instead of applying again.
 *
 * Returns false if the summary could not be stored — the rows ARE written at
 * that point, so the caller should return the summary to this client directly;
 * the only thing lost is the ability to replay it to a later one.
 */
export async function markAskProposalApplied(
  proposalId: string,
  summary: AskProposalSummary,
): Promise<boolean> {
  try {
    await sharedRedis().set(
      appliedKey(proposalId),
      JSON.stringify(summary),
      "EX",
      ASK_PROPOSAL_TTL_SECONDS,
    );
    return true;
  } catch (err) {
    console.error("[ask-proposal] Redis error on markApplied:", err);
    return false;
  }
}
