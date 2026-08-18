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
import { instantToLocal, addCalendarDays } from "@/lib/va/schedule/tz";
import type { CalendarDate } from "@/lib/va/schedule/types";
import { coerceCreativePhase, type CreativePhase } from "@/lib/planner/creative-phase";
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

/**
 * IANA zone a bare `YYYY-MM-DD` from the agent is resolved in.
 *
 * ⛳ NOT UTC, AND THAT IS THE WHOLE POINT. `YYYY-MM-DD` carries no zone, so
 * reading it as UTC midnight lands a US creator's first row on the PREVIOUS
 * EVENING — a row a day early is the classic version of this bug. This repo
 * already has exactly one convention for "the local date a scheduled post
 * belongs to": `HANDOFF_SHEET_TIMEZONE` (lib/sheets/handoff-writer.ts), the
 * zone `post_date` / `post_time_et` are written and read in for every boosted
 * row on the staff handoff sheet. This is that convention, not a new one.
 *
 * ⚠️ RE-DECLARED RATHER THAN IMPORTED, deliberately: `handoff-writer.ts` pulls
 * in Prisma AND the Google Sheets client, and this module is imported by the
 * worker and by two route handlers that need neither. The two constants are
 * pinned equal by a test, so the duplication cannot silently drift.
 */
export const ASK_PROPOSAL_TIMEZONE = "America/New_York";

/**
 * The most rows one DAY of a proposal may carry.
 *
 * `MAX_ASK_PROPOSAL_ROWS`, deliberately the same number rather than a second
 * tunable: a proposal cannot hold more than 20 rows at all, so any `perDay`
 * above 20 puts the whole list on day one and is indistinguishable from 20.
 * Reusing the constant means there is no second bound to keep in step.
 */
export const MAX_ASK_PROPOSAL_PER_DAY = MAX_ASK_PROPOSAL_ROWS;

// ─── Shape ───────────────────────────────────────────────────────────────────

/**
 * The start date and cadence the agent asked for, NORMALISED — never the raw
 * model arguments. See {@link normalizeProposalSchedule} for what "normalised"
 * rules out; the short version is that a stored schedule is always a REAL
 * calendar date, always strictly in the future, and always a whole rate the
 * confirm door can actually spread.
 *
 * ⛳ BOTH FIELDS OR NEITHER. It is one nullable object rather than two nullable
 * fields precisely so "a date with no rate" and "a rate with no date" are not
 * representable — the confirm door would have to invent the missing half, and
 * an invented half is exactly the thing the card would then be lying about.
 */
export interface AskProposalSchedule {
  /**
   * The {@link ASK_PROPOSAL_TIMEZONE} calendar date the FIRST row lands on.
   * `YYYY-MM-DD`, and strictly after today in that zone when it is stored.
   */
  startDate: string;
  /** Rows per day, a whole number in `1..MAX_ASK_PROPOSAL_PER_DAY`. */
  perDay: number;
}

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
  /**
   * When and how fast the rows should land, or absent/null when the agent did
   * not ask for a schedule — in which case the confirm door keeps its own
   * "an hour from now, spread out" default and the card says so.
   *
   * ⚠️ OPTIONAL, NOT MERELY NULLABLE, and that is about blobs already in Redis.
   * A proposal minted before this field existed parses back with the key
   * ABSENT, so every reader must treat `undefined` and `null` alike. Every one
   * of them tests truthiness for that reason.
   */
  schedule?: AskProposalSchedule | null;
  /**
   * The planner phase every row lands in, or absent/null for the column
   * default (`NOT_STARTED`).
   *
   * ⚠️ OPTIONAL, NOT MERELY NULLABLE, for the SAME Redis reason `schedule`
   * above is: a blob minted before this field existed parses back with the key
   * ABSENT, so every reader must treat `undefined` and `null` alike.
   *
   * ⛳ ONE PHASE PER PROPOSAL, NOT PER ROW. The creator says "add these as
   * filming"; they do not say it row by row. Per-row would need a per-row
   * argument on the tool, which is a wider blast radius on untrusted model
   * JSON for a request nobody has made.
   *
   * ⛔ `POSTED` IS NOT JUST A LABEL AT THE CONFIRM DOOR. See
   * `app/api/posts/batch-plan/route.ts` — a POSTED row is born
   * `PostStatus.PUBLISHED`, which is terminal for every actor, so it can never
   * be enqueued or swept into a real publish.
   */
  phase?: CreativePhase | null;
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

// ─── The schedule, normalised out of untrusted model arguments ───────────────

const pad2 = (n: number): string => String(n).padStart(2, "0");

const YYYY_MM_DD = /^(\d{4})-(\d{2})-(\d{2})$/;

function formatCalendarDate(cal: CalendarDate): string {
  return `${cal.year}-${pad2(cal.month)}-${pad2(cal.day)}`;
}

/**
 * `YYYY-MM-DD` that names a date that actually exists.
 *
 * `parseDateISO` (lib/va/schedule/tz.ts) checks the RANGES — month 1..12, day
 * 1..31 — which is what its callers need and is not enough here: `2026-02-31`
 * passes that and is not a day. The round-trip through `Date.UTC` is, because
 * `Date` normalises an overflowing day into the next month and the comparison
 * catches it.
 */
function isRealCalendarDate(value: string): boolean {
  const m = YYYY_MM_DD.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/** Today's date in {@link ASK_PROPOSAL_TIMEZONE}, as `YYYY-MM-DD`. */
function todayInProposalZone(now: Date): string {
  return formatCalendarDate(instantToLocal(now, ASK_PROPOSAL_TIMEZONE).cal);
}

/**
 * Turn the agent's `startDate` / `perDay` arguments into a schedule the confirm
 * door can honour, or into a REFUSAL SENTENCE the model is told verbatim.
 *
 * ═══ ⛔ THE PAST IS REFUSED, NEVER CLAMPED ═══════════════════════════════════
 * A model can and does emit yesterday. Clamping it forward to today would make
 * the ANSWER wrong rather than the rows wrong — the creator reads "starting
 * Monday" and gets Wednesday — and the card would then have to either repeat
 * the model's date (a date the door will not use) or contradict the answer next
 * to a confirm button. Refusing produces neither: no schedule is stored, the
 * card falls back to describing what the door really does, and the model is
 * handed a sentence telling it not to promise a date. A wrong schedule is worse
 * than no schedule, which is the same trade `scheduleApplied: false` already
 * made for the whole feature.
 *
 * ═══ ⛔ AND SO IS TODAY — READ THIS BEFORE "FIXING" IT ═══════════════════════
 * `startDate` must be STRICTLY after today in {@link ASK_PROPOSAL_TIMEZONE},
 * and today is refused for the same reason the past is, one step subtler.
 *
 * A proposal lives an hour ({@link ASK_PROPOSAL_TTL_SECONDS}) and the card is
 * rendered from what is STORED, while the door computes instants when the
 * button is PRESSED. Allow today and those two can disagree: a proposal minted
 * at 23:40 ET whose slots have all passed has to be floored forward to "soon",
 * "soon" is after midnight, and the card has already said today. Requiring
 * tomorrow removes the disagreement instead of managing it — the earliest slot
 * a stored schedule can name is 09:00 ET tomorrow, which is at least eight
 * hours after the last moment the proposal is still alive to confirm. No
 * clamping, no floor, no `now` in the door's arithmetic at all.
 *
 * ⛳ NOTHING IS LOST BY IT. "Start today" is what the door does WITHOUT a
 * schedule (an hour from confirmation, spread out), so a refused today falls
 * back to the behaviour it was asking for; the only casualty is the per-day
 * rate, and the note says so rather than hiding it.
 *
 * ═══ `perDay` IS CLAMPED, NOT REFUSED ═══════════════════════════════════════
 * The opposite treatment, because it is a RATE and not a promise about a named
 * day: nothing the creator reads becomes false when 50 becomes 20. Anything
 * that is not a whole number ≥ 1 — `0`, `-3`, `2.5`, `"3"`, `NaN` — becomes 1
 * rather than a divide-by-zero or an infinite spread, and anything above
 * {@link MAX_ASK_PROPOSAL_PER_DAY} is capped there. The card renders the
 * CLAMPED value, because the clamped value is what the door uses.
 *
 * ⛳ A `perDay` WITH NO `startDate` STARTS TOMORROW, not today, and that is the
 * only reading under which "N per day" is true of every day of the run: a
 * partial first day either lands fewer than N or crams N into an evening.
 *
 * @param now injected only so the tests can pin a date; production passes none.
 */
export function normalizeProposalSchedule(
  raw: { startDate?: unknown; perDay?: unknown },
  now: Date = new Date(),
): { schedule: AskProposalSchedule | null; refusal: string | null } {
  const askedDate = raw.startDate !== undefined && raw.startDate !== null;
  const askedRate = raw.perDay !== undefined && raw.perDay !== null;
  // Neither argument present is not a refusal — it is the ordinary case, and it
  // leaves the door's existing default in place.
  if (!askedDate && !askedRate) return { schedule: null, refusal: null };

  const perDay =
    typeof raw.perDay === "number" && Number.isFinite(raw.perDay) && raw.perDay >= 1
      ? Math.min(MAX_ASK_PROPOSAL_PER_DAY, Math.floor(raw.perDay))
      : 1;

  const today = todayInProposalZone(now);

  let startDate: string;
  if (!askedDate) {
    startDate = formatCalendarDate(
      addCalendarDays(instantToLocal(now, ASK_PROPOSAL_TIMEZONE).cal, 1),
    );
  } else {
    const trimmed = typeof raw.startDate === "string" ? raw.startDate.trim() : "";
    if (!isRealCalendarDate(trimmed)) {
      return {
        schedule: null,
        refusal:
          "The start date was not a real YYYY-MM-DD date, so no start date was " +
          "set. Do not promise the creator a date.",
      };
    }
    startDate = trimmed;
  }

  // Lexicographic comparison IS date comparison for zero-padded `YYYY-MM-DD`,
  // and both sides are built by the same formatter, so there is no parsing here
  // to get a zone wrong in.
  if (startDate <= today) {
    return {
      schedule: null,
      refusal:
        `${startDate} is not a future date (today is ${today} US Eastern), so no ` +
        `start date was set. The rows will simply start about an hour after the ` +
        `creator confirms. Say that, and do not promise a date or a per-day rate.`,
    };
  }

  return { schedule: { startDate, perDay }, refusal: null };
}

// ─── The phase, normalised out of untrusted model arguments ──────────────────

/**
 * The agent's `phase` argument → a real {@link CreativePhase}.
 *
 * ═══ CLAMPED, NEVER REFUSED — the `perDay` treatment, not the `startDate` one ═
 * A phase is a LABEL on rows the creator is about to see and can change from
 * the planner dropdown in one click. Nothing the creator reads becomes false
 * when an unknown value becomes "Not started", and the card renders the CLAMPED
 * value, so there is nothing to contradict. Refusing the whole proposal over a
 * mistyped label would throw away a correct list of videos to fix a one-click
 * detail — the trade `normalizeProposalSchedule` already makes for a rate.
 *
 * ⛳ CASE-INSENSITIVE, because the model writes "posted" and "Filming" as
 * readily as it writes the enum. Upper-casing first is the whole of it; the
 * membership test is then {@link coerceCreativePhase}'s, which is the SAME
 * "unknown falls back to NOT_STARTED, never silently drop a post" rule the
 * planner already applies to every legacy value in the database. There is no
 * second list here to drift out of step with the enum.
 */
export function normalizeProposalPhase(raw: unknown): CreativePhase {
  return coerceCreativePhase(
    typeof raw === "string" ? raw.trim().toUpperCase() : raw,
  );
}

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
  /**
   * ALREADY NORMALISED — the output of {@link normalizeProposalSchedule} and
   * never raw model arguments. Stored verbatim, so whatever survives that
   * function is exactly what the card renders and the confirm door schedules.
   */
  schedule?: AskProposalSchedule | null;
  /**
   * ALREADY NORMALISED — the output of {@link normalizeProposalPhase} and never
   * a raw model argument. Stored verbatim, so what the card renders and what
   * the confirm door writes are the same value.
   */
  phase?: CreativePhase | null;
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
    schedule: input.schedule ?? null,
    phase: input.phase ?? null,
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
