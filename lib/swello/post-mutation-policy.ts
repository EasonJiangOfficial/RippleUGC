/**
 * ⛳ THE ONE PLACE THAT DECIDES WHAT A MUTATION OF A SWELLO-OWNED POST IS.
 *
 * Owner ruling 3 (2026-09-10): build the PATCH/replacement protocol rather than
 * keeping Swello-owned posts immutable. This file is the PURE half of it — no
 * database, no HTTP, no clock — so every dangerous seam below is decidable in a
 * unit test rather than only in a live provider run:
 *
 *   · which requested changes the provider's documented PATCH can even express;
 *   · which local revision a mutation gets, and when an edit is STALE;
 *   · whether a readback CONFIRMS, CONTRADICTS, or says nothing about a change;
 *   · whether confirmed cancellation authorizes a replacement (the double-post
 *     seam — an empty or unconfirmed sibling set never authorizes one).
 *
 * ⚠️ A 2xx IS NOT SUCCESS. `docs/integrations/SWELLO-REMAINING-CUTOVER.md`
 * (contract correction, 2026-09-10): *"PATCH success remains opaque and must be
 * confirmed by supported readback, not inferred from the DELETE example."* So
 * nothing here has a code path that turns an HTTP status into CONFIRMED, and
 * the ABSENCE of evidence is INDETERMINATE — never confirmation, never failure.
 */

/** Planner fields do not authorize a send, cancellation, media change or editor job. */
const PLANNER_FIELDS = new Set(["script", "sortOrder", "creativePhase", "manualPostUrls"]);
export function isPlannerOnlyPostMutation(body: Record<string, unknown>): boolean {
  return Object.entries(body).every(([key, value]) => value === undefined || PLANNER_FIELDS.has(key));
}
export class PostTransportOwnedError extends Error {
  constructor() { super("This post is managed by its publishing provider. Reload before changing its schedule or media."); }
}
export const POST_TRANSPORT_OWNED_CODE = "POST_TRANSPORT_OWNED";

/**
 * Ripple PATCH-body fields the provider's documented `PATCH /v1/schedule/{id}`
 * can express: `caption` (description + hashtags, composed by
 * `buildFinalCaption`) and `scheduled_for`.
 *
 * ⚠️ `youtubeSettings` IS DELIBERATELY ABSENT even though the wire has a
 * `title`. The wire `title` is content-level (one `content_id` covers every
 * account) while Ripple's title is per PostTarget, so one PATCH cannot express
 * a per-target title change — and the stale-title fence that refuses a title
 * which no longer matches its target snapshot
 * (`lib/swello/schedule-snapshot.ts:66,73`) only runs when a snapshot is built.
 * Routing titles through PATCH would step around that fence, so titles keep the
 * existing refusal until the partner supplies the per-post title readback.
 */
const SWELLO_PATCH_FIELDS = new Set(["description", "hashtags", "scheduledAt"]);
/**
 * Changes with NO PATCH field at all. The documented PATCH cannot replace the
 * video or move a post to another account, so expressing them at all requires
 * cancel-and-recreate — which may only start from a CONFIRMED cancellation
 * (see {@link authorizeSwelloReplacement}).
 */
const SWELLO_REPLACEMENT_FIELDS = new Set(["videoId", "editedVideoId", "postToAccountIds"]);

export type SwelloMutationKind = "PLANNER_LOCAL" | "REMOTE_PATCH" | "REPLACEMENT" | "UNSUPPORTED";

/**
 * Classify one parsed PATCH body against a Swello-owned post. Used by BOTH the
 * route's refusal and the orchestrator, so a field the route calls unsupported
 * can never reach the wire through the orchestrator, and vice versa.
 *
 * A request that MIXES planner fields with remote fields is UNSUPPORTED, not a
 * partial apply: the planner half would commit locally while the remote half
 * stayed unconfirmed, which is exactly the torn state this lane exists to stop.
 */
export function classifySwelloPostMutation(body: Record<string, unknown>): { kind: SwelloMutationKind; fields: string[] } {
  const fields = Object.entries(body).filter(([, value]) => value !== undefined).map(([key]) => key).sort();
  if (fields.every(field => PLANNER_FIELDS.has(field))) return { kind: "PLANNER_LOCAL", fields };
  if (fields.some(field => PLANNER_FIELDS.has(field))) return { kind: "UNSUPPORTED", fields };
  if (fields.some(field => !SWELLO_PATCH_FIELDS.has(field) && !SWELLO_REPLACEMENT_FIELDS.has(field))) return { kind: "UNSUPPORTED", fields };
  if (fields.some(field => SWELLO_REPLACEMENT_FIELDS.has(field))) return { kind: "REPLACEMENT", fields };
  return { kind: "REMOTE_PATCH", fields };
}

/**
 * ⛳ THE POST HAS LEFT THE SCHEDULE — NOTHING REMOTE MAY TOUCH IT.
 *
 * `scopeInTx` proved ownership, funding, identity and the operation journal, but
 * never read `ScheduledPost.status` (remote-cancellation.ts:88 before this
 * change), so a post the worker had ALREADY PUBLISHED still satisfied every
 * check and could be PATCHed at the provider — rewriting the caption of a live
 * post — or "cancelled" and refunded after it had gone out.
 *
 * These three statuses mean the publishing pipeline has taken the post: there is
 * no longer a scheduled item to edit or to cancel, and money has been earned.
 *
 * ⚠️ CANCELLED IS NOT HERE, ON PURPOSE. Cancellation is idempotent — the
 * pristine path re-enters on an already-CANCELLED post to replay its refund
 * (remote-cancellation.ts:159) and the remote path flips the post to CANCELLED
 * as soon as its last target is confirmed — so refusing CANCELLED would strand
 * a half-finished cancellation with its credits unrefunded. FAILED and
 * REJECTED are likewise absent: those posts never went out, so cancelling and
 * refunding them stays correct.
 */
export const SWELLO_REMOTE_CLOSED_POST_STATUSES: ReadonlySet<string> = new Set(["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"]);
export function swelloRemoteMutationClosed(status: unknown): boolean {
  return typeof status === "string" && SWELLO_REMOTE_CLOSED_POST_STATUSES.has(status);
}

export class SwelloMutationRefusal extends Error {
  constructor(readonly reason: "INVALID_INPUT" | "STALE_REVISION" | "NO_CHANGE" | "CANCELLATION_NOT_CONFIRMED" | "AMBIGUOUS_SIBLINGS") {
    super(`Swello mutation refused: ${reason}`);
  }
}
const refuse = (reason: SwelloMutationRefusal["reason"]): never => { throw new SwelloMutationRefusal(reason); };

/** Matches `SwelloOperation.revision` (Int) so a revision can never overflow the column. */
export const SWELLO_MUTATION_REVISION_MAX = 2_147_483_647;

/**
 * Each mutation is its own operation with its own IMMUTABLE revision, exactly
 * like a schedule. `baseRevision` is what the caller read under the row lock;
 * if the journal has moved on, the caller's edit was computed against a
 * superseded state and must be refused rather than applied on top of it.
 *
 * ⚠️ This is the request-level fence only. The durable one is the journal's
 * `@@unique([scheduledPostId, accountMappingId, action, revision])`
 * (`prisma/schema.prisma:11112`): two edits that both read revision N and both
 * compute N+1 cannot both insert, so they serialize instead of interleaving.
 */
export function nextSwelloMutationRevision(input: { latestRevision: number; baseRevision: number }): number {
  const { latestRevision, baseRevision } = input;
  if (!Number.isSafeInteger(latestRevision) || !Number.isSafeInteger(baseRevision) || latestRevision < 0 || baseRevision < 0) return refuse("INVALID_INPUT");
  if (baseRevision !== latestRevision) return refuse("STALE_REVISION");
  const next = latestRevision + 1;
  if (next > SWELLO_MUTATION_REVISION_MAX) return refuse("INVALID_INPUT");
  return next;
}

/** Exactly the documented PATCH fields this protocol sends. Never a wire envelope. */
export type SwelloPatchIntent = { caption?: string; scheduled_for?: string };
export type SwelloMutationVerdict = "CONFIRMED" | "CONTRADICTED" | "INDETERMINATE";

/** Build the PATCH body as the DIFF against the last confirmed remote state.
 * Refuses a no-op so a mutation operation is never minted for nothing. */
export function buildSwelloPatchIntent(previous: SwelloPatchIntent, next: SwelloPatchIntent): SwelloPatchIntent {
  if (next.caption !== undefined && typeof next.caption !== "string") return refuse("INVALID_INPUT");
  if (next.scheduled_for !== undefined && (typeof next.scheduled_for !== "string" || !Number.isFinite(Date.parse(next.scheduled_for)))) return refuse("INVALID_INPUT");
  const intent: SwelloPatchIntent = {};
  if (next.caption !== undefined && next.caption !== previous.caption) intent.caption = next.caption;
  if (next.scheduled_for !== undefined && !sameInstant(next.scheduled_for, previous.scheduled_for)) intent.scheduled_for = next.scheduled_for;
  if (Object.keys(intent).length === 0) return refuse("NO_CHANGE");
  return intent;
}

function sameInstant(left: string | undefined, right: string | undefined): boolean {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Date.parse(left), b = Date.parse(right);
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

/** A readback record from the DOCUMENTED posts feed. `.passthrough()` keeps
 * fields the typed schema does not name, so every field is read defensively. */
export type SwelloReadbackRecord = Record<string, unknown> | null | undefined;

/**
 * ⛳ THE NO-INFERENCE RULE, IMPLEMENTED.
 *
 * Per intended field, against the readback of the KNOWN remote post id:
 *   · reads back as the value we asked for → that field is CONFIRMED;
 *   · reads back as the value it had BEFORE → CONTRADICTED (nothing landed);
 *   · reads back as a third value, or the feed does not carry the field at all,
 *     or the post is not in the feed → INDETERMINATE.
 *
 * ⚠️ THE THIRD-VALUE CASE IS NOT A CONTRADICTION, ON PURPOSE. The schedule
 * response carries `jitter_minutes` (`lib/swello/types.ts:109`) — the provider
 * moves a requested time by design — so a `scheduled_for` that matches neither
 * value is a legitimately jittered ACCEPTED time as easily as a lost write.
 * Calling that failure would strand a mutation that actually landed.
 *
 * ⚠️ INDETERMINATE IS THE EXPECTED ANSWER TODAY. The documented posts feed
 * (`swelloPostSchema`) carries no `caption` and no `scheduled_for`, so with the
 * current contract this returns INDETERMINATE for every field — which is the
 * correct answer, not a gap: the mutation stays UNKNOWN and retryable with the
 * same immutable key, and local state does not move. The moment the partner
 * supplies those readback fields this same function starts confirming.
 */
export function evaluateSwelloPatchReadback(input: {
  remotePostId: string;
  intent: SwelloPatchIntent;
  previous: SwelloPatchIntent;
  readback: SwelloReadbackRecord;
}): SwelloMutationVerdict {
  const intended = Object.entries(input.intent).filter(([, value]) => value !== undefined);
  if (!input.remotePostId.trim() || intended.length === 0) return refuse("INVALID_INPUT");
  const readback = input.readback;
  if (!readback || typeof readback !== "object" || readback.id !== input.remotePostId) return "INDETERMINATE";
  let confirmed = 0;
  for (const [field, value] of intended) {
    const observed = readback[field];
    if (typeof observed !== "string") continue;
    const previous = input.previous[field as keyof SwelloPatchIntent];
    const matches = field === "scheduled_for" ? sameInstant(observed, value as string) : observed === value;
    if (matches) { confirmed += 1; continue; }
    const unchanged = field === "scheduled_for" ? sameInstant(observed, previous) : typeof previous === "string" && observed === previous;
    if (unchanged) return "CONTRADICTED";
  }
  return confirmed === intended.length ? "CONFIRMED" : "INDETERMINATE";
}

/** Scheduled-group and terminal states from the documented posts feed
 * (`lib/swello/types.ts:8`). Any of them proves the post was NOT cancelled. */
const NOT_CANCELLED_STATES = new Set(["scheduled", "queued", "assigned", "in progress", "posted", "failed"]);

/**
 * Cancellation confirmed by supported readback of the KNOWN remote post id —
 * NOT by the DELETE response. A post missing from the feed is INDETERMINATE:
 * absence is not proof of cancellation, and treating it as proof is precisely
 * how a replacement double-posts.
 */
export function evaluateSwelloCancellationReadback(input: { remotePostId: string; readback: SwelloReadbackRecord }): SwelloMutationVerdict {
  if (!input.remotePostId.trim()) return refuse("INVALID_INPUT");
  const readback = input.readback;
  if (!readback || typeof readback !== "object" || readback.id !== input.remotePostId) return "INDETERMINATE";
  if (readback.status === "cancelled") return "CONFIRMED";
  if (typeof readback.status === "string" && NOT_CANCELLED_STATES.has(readback.status)) return "CONTRADICTED";
  return "INDETERMINATE";
}

export type SwelloReplacementDecision =
  | { allowed: true; confirmed: string[] }
  | { allowed: false; reason: "NO_SIBLINGS" | "CANCELLATION_NOT_CONFIRMED"; unconfirmed: string[] };

/**
 * ⛳ THE SINGLE MOST DANGEROUS SEAM IN THIS LANE, AND ITS ONLY GATE.
 *
 * A replacement may be created ONLY when EVERY original sibling of the group
 * has a readback-CONFIRMED cancellation. One sibling still INDETERMINATE means
 * a post may still be live at the old time; creating the replacement then
 * publishes the same video twice.
 *
 * ⚠️ AN EMPTY SIBLING SET IS REFUSED, NOT VACUOUSLY ALLOWED. `[].every(...)` is
 * `true`; a caller that loses its group (a filtered query, a scope change) would
 * otherwise be handed a replacement authorization it never proved.
 */
export function authorizeSwelloReplacement(
  siblings: ReadonlyArray<{ remotePostId: string; verdict: SwelloMutationVerdict }>,
): SwelloReplacementDecision {
  if (!Array.isArray(siblings) || siblings.length === 0) return { allowed: false, reason: "NO_SIBLINGS", unconfirmed: [] };
  const ids = siblings.map(sibling => sibling.remotePostId);
  if (ids.some(id => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) return refuse("AMBIGUOUS_SIBLINGS");
  const unconfirmed = siblings.filter(sibling => sibling.verdict !== "CONFIRMED").map(sibling => sibling.remotePostId);
  if (unconfirmed.length) return { allowed: false, reason: "CANCELLATION_NOT_CONFIRMED", unconfirmed };
  return { allowed: true, confirmed: ids };
}

// ─────────────────────────────────────────────────────────────────────────────
// A REVISION'S OUTCOME, AND THE TORN-POST SIGNAL
// ─────────────────────────────────────────────────────────────────────────────

/** The two states a PATCH operation may end in. Everything else is in flight. */
export const SWELLO_TERMINAL_PATCH_STATES: ReadonlySet<string> = new Set(["RECEIPT_CONFIRMED", "REFUSED"]);

export type SwelloRevisionOutcome = "IN_FLIGHT" | "APPLIED" | "DIVERGED";

/**
 * ⛳ A REVISION THAT ENDED HALF-APPLIED IS A TORN POST, AND IT MUST SAY SO.
 *
 * Before this, `confirmSwelloPostMutation` asked only "is every sibling
 * RECEIPT_CONFIRMED?" (remote-cancellation.ts:529). When one sibling came back
 * CONTRADICTED that answer was `false`, so local state correctly did not move —
 * and then NOTHING else happened. The post was left with the new caption on one
 * account and the old caption on another, permanently, with no marker on the
 * journal and no signal a creator could ever see.
 *
 * The three answers are distinct and only one of them is silent:
 *   · IN_FLIGHT — at least one sibling has not reached a verdict; wait.
 *   · APPLIED   — every sibling confirmed; local state may move.
 *   · DIVERGED  — every sibling reached a verdict and they DISAGREE. The
 *                 accounts are torn. Local state must NOT move, and the caller
 *                 must record it.
 *
 * ⚠️ An empty set is IN_FLIGHT, never APPLIED. `[].every(...)` is `true`, so a
 * caller that lost its rows would otherwise be told the revision landed.
 */
export function evaluateSwelloRevisionOutcome(
  rows: ReadonlyArray<{ id: string; state: string }>,
): SwelloRevisionOutcome {
  if (!Array.isArray(rows) || rows.length === 0) return "IN_FLIGHT";
  if (new Set(rows.map(row => row.id)).size !== rows.length) return refuse("AMBIGUOUS_SIBLINGS");
  if (rows.some(row => !SWELLO_TERMINAL_PATCH_STATES.has(row.state))) return "IN_FLIGHT";
  return rows.every(row => row.state === "RECEIPT_CONFIRMED") ? "APPLIED" : "DIVERGED";
}

// ─────────────────────────────────────────────────────────────────────────────
// ⛳ THE REPLACEMENT AUTHORIZATION IS A GRANT, NOT AN OPINION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How long a replacement authorization is worth anything.
 *
 * The authorization's whole evidence is a provider readback taken OUTSIDE any
 * lock. The provider's own scheduler acts on posts continuously, so that
 * observation goes stale on its own: five minutes after it was taken, "this post
 * reads back as cancelled" is a claim about the past, not the present. Minting a
 * replacement takes seconds, so five minutes is generous for the honest caller
 * and short enough that a forgotten grant cannot authorize a double-post an hour
 * later. An authorization with NO expiry is not a gate — any holder, forever.
 */
export const SWELLO_REPLACEMENT_AUTHORIZATION_TTL_MS = 5 * 60 * 1000;

export type SwelloReplacementGrantState = {
  state: string;
  /** The exact journal state the readbacks were taken against. */
  fingerprint: string;
  /** Absolute expiry. A grant with no expiry is treated as already expired. */
  expiresAt: Date | null;
};
export type SwelloReplacementGrantVerdict =
  | { usable: true }
  | { usable: false; reason: "NOT_AUTHORIZED" | "EXPIRED" | "CONSUMED" | "STATE_MOVED" };

export const SWELLO_REPLACEMENT_GRANT_AUTHORIZED = "REPLACE_AUTHORIZED";
export const SWELLO_REPLACEMENT_GRANT_CONSUMED = "REPLACE_CONSUMED";
export const SWELLO_REPLACEMENT_GRANT_EXPIRED = "REPLACE_EXPIRED";

/**
 * ⛳ THE FOUR WAYS A REPLACEMENT AUTHORIZATION IS WORTHLESS, IN ONE PREDICATE.
 *
 * The authorization used to be a return value — `{status:'AUTHORIZED'}` — bound
 * to nothing, expiring never, recorded nowhere. Two concurrent callers both got
 * one, each minted a replacement, and the creator's video went out twice.
 *
 * A grant is usable only if ALL of these hold, and each maps to a real failure:
 *   · it EXISTS (a caller that never authorized has nothing to present);
 *   · it is still AUTHORIZED — a CONSUMED grant is the second minter arriving,
 *     which is exactly the double-post;
 *   · it has not EXPIRED — a stale observation is not evidence;
 *   · the journal state still fingerprints the same — the readbacks were taken
 *     against THAT state, and if it moved the evidence no longer describes the
 *     post being replaced.
 *
 * ⚠️ Every failure REFUSES. There is no branch here that lets an unusable grant
 * through with a warning.
 */
export function evaluateSwelloReplacementGrant(input: {
  grant: SwelloReplacementGrantState | null | undefined;
  fingerprint: string;
  now: Date;
}): SwelloReplacementGrantVerdict {
  if (!input.fingerprint.trim() || !Number.isFinite(input.now.getTime())) return refuse("INVALID_INPUT");
  const grant = input.grant;
  if (!grant) return { usable: false, reason: "NOT_AUTHORIZED" };
  if (grant.state === SWELLO_REPLACEMENT_GRANT_CONSUMED) return { usable: false, reason: "CONSUMED" };
  if (grant.state !== SWELLO_REPLACEMENT_GRANT_AUTHORIZED) return { usable: false, reason: "NOT_AUTHORIZED" };
  // No expiry stamp means the grant cannot be shown to be fresh. Fail closed.
  if (!grant.expiresAt || !Number.isFinite(grant.expiresAt.getTime()) || grant.expiresAt.getTime() <= input.now.getTime()) return { usable: false, reason: "EXPIRED" };
  if (grant.fingerprint !== input.fingerprint) return { usable: false, reason: "STATE_MOVED" };
  return { usable: true };
}
