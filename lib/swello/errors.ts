import type { SwelloOperation } from "@prisma/client";

/** REFUSED means this call was rejected locally before HTTP. It does not prove
 * that a previous attempt with the same operation identity did not commit. */
export type SwelloOutcome = "READ_FAILED" | "REFUSED" | "UNKNOWN_COMMIT";
export type SwelloErrorKind =
  | "TIMEOUT"
  | "TRANSPORT"
  | "BACKOFF"
  | "HTTP"
  | "INVALID_RESPONSE"
  | "PAGINATION"
  | "INVALID_INPUT";

/** The raw provider envelope is accessible for reconciliation but deliberately
 * non-enumerable: logging the Error must not print content, captions or tokens. */
export class SwelloError extends Error {
  declare readonly response: unknown;
  constructor(
    readonly kind: SwelloErrorKind,
    readonly outcome: SwelloOutcome,
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null,
    response?: unknown,
  ) {
    super(
      `Swello ${kind.toLowerCase()} (${outcome.toLowerCase()})${status ? `: HTTP ${status}` : ""}.`,
    );
    this.name = "SwelloError";
    Object.defineProperty(this, "response", {
      value: response,
      enumerable: false,
    });
  }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The allowlisted `error.code` of a Swello envelope `{error:{code,message}}`,
 * or null. Never the provider's free-text message. */
export function swelloErrorCode(error: unknown): string | null {
  if (!(error instanceof SwelloError) || !record(error.response) || !record(error.response.error)) return null;
  const code = error.response.error.code;
  return typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : null;
}

/** Swello's trial reel refusal codes, upper-cased as stored in refusalCode. */
export const TRIAL_REEL_REFUSAL_CODES: readonly string[] = ["TRIAL_REEL_NOT_ELIGIBLE", "TRIAL_REEL_DAILY_CAP"];

/** The envelope's trial reel refusal code (any letter case), upper-cased, or null. */
function trialReelRefusalCode(error: SwelloError): string | null {
  const detail = record(error.response) && record(error.response.error) ? error.response.error : null;
  const code = typeof detail?.code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(detail.code) ? detail.code.toUpperCase() : null;
  return code && TRIAL_REEL_REFUSAL_CODES.includes(code) ? code : null;
}

/** A trial reel refused with nothing at Swello: by Swello (attempted) or by
 * Ripple before any debit (never attempted). Only that Instagram target fails;
 * its unsent siblings still go (D5/D6). */
export function isRefusedTrialReelSchedule(op: Pick<SwelloOperation, "action" | "state" | "refusalCode" | "remoteContentId" | "remotePostId">): boolean {
  return op.action === "SCHEDULE" && op.state === "REFUSED" && TRIAL_REEL_REFUSAL_CODES.includes(op.refusalCode ?? "") && op.remoteContentId === null && op.remotePostId === null;
}

/** What a failed POST/PATCH means, per the owner's Swello docs (spec §3):
 *  REFUSED   - a documented definitive error (400 + code, 401, 404, or a local
 *              refusal before any HTTP). Swello wrote nothing.
 *  RETRYABLE - 429 rate_limited / 503 temporarily_unavailable (or our own
 *              Retry-After backoff before HTTP). Not processed, but a resend
 *              still waits for Retry-After and a GET check that no post exists.
 *  LOCKED    - 423 locked (inside Swello's 2h lock window).
 *  CONFIRMATION_REQUIRED - 409 needs_confirmation (nothing written).
 *  UNKNOWN   - timeouts, transport loss, malformed or undocumented responses:
 *              the commit is uncertain and only reconciliation may settle it. */
export type SwelloMutationVerdict =
  | { kind: "REFUSED"; code: string }
  | { kind: "RETRYABLE"; code: "RATE_LIMITED" | "TEMPORARILY_UNAVAILABLE"; retryAfterMs: number }
  | { kind: "LOCKED" }
  | { kind: "CONFIRMATION_REQUIRED" }
  | { kind: "UNKNOWN" };

export function classifySwelloMutationError(error: unknown): SwelloMutationVerdict {
  if (!(error instanceof SwelloError)) return { kind: "UNKNOWN" };
  const retryAfter = (fallback: number) => error.retryAfterMs !== null && Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0 ? error.retryAfterMs : fallback;
  if (error.kind === "INVALID_INPUT") return { kind: "REFUSED", code: "INVALID_INPUT" };
  if (error.kind === "BACKOFF") return { kind: "RETRYABLE", code: "RATE_LIMITED", retryAfterMs: retryAfter(60_000) };
  if (error.kind !== "HTTP") return { kind: "UNKNOWN" };
  // Swello refuses a trial reel the account cannot post (not eligible, or its
  // 10th of the day already went) and schedules nothing. Any 4xx carrying the
  // code is that refusal, whatever the status. Ripple sends one account per
  // request, so only that Instagram target fails (D6).
  // ponytail: no local 10-a-day trial reel counter. Ripple's 6h same-account
  // spacing inside the 08:00-02:00 ET window (boosted-slot-guard.ts,
  // boosted-window.ts) caps Ripple at ~4 posts per account per day, so the cap
  // only bites when other Swello clients post trial reels on the same account.
  // Add a per-account ET-day count before the send if this refusal shows up.
  const trialCode = trialReelRefusalCode(error);
  if (trialCode && error.status !== null && error.status >= 400 && error.status < 500) return { kind: "REFUSED", code: trialCode };
  const code = swelloErrorCode(error);
  switch (error.status) {
    // A 400 without Swello's envelope may be a proxy page: not proof.
    case 400: return code ? { kind: "REFUSED", code: code.toUpperCase() } : { kind: "UNKNOWN" };
    case 401: return { kind: "REFUSED", code: "UNAUTHORIZED" };
    case 404: return { kind: "REFUSED", code: "REMOTE_NOT_FOUND" };
    case 409: return code === "needs_confirmation" ? { kind: "CONFIRMATION_REQUIRED" } : { kind: "UNKNOWN" };
    case 423: return code === "locked" ? { kind: "LOCKED" } : { kind: "UNKNOWN" };
    case 429: return { kind: "RETRYABLE", code: "RATE_LIMITED", retryAfterMs: retryAfter(60_000) };
    case 503: return { kind: "RETRYABLE", code: "TEMPORARILY_UNAVAILABLE", retryAfterMs: retryAfter(30_000) };
    default: return { kind: "UNKNOWN" };
  }
}

/** Retry-After can be seconds or an HTTP date. It is guidance to the caller,
 * never permission to blindly retry a mutation whose commit is unknown. */
export function swelloRetryAfter(
  value: string | null,
  now = Date.now(),
): number | null {
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value.trim()))
    return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

// ─── What each operation's outcome proves ────────────────────────────────
// Pure journal facts shared by the dispatcher, journal, claim, edit and
// cancellation modules. A leaf (type-only imports), so any module, and any
// test that stubs the journal, can use them.

type OpFacts = Pick<SwelloOperation, "id" | "action" | "state" | "revision" | "accountMappingId" | "remoteContentId" | "remotePostId" | "receiptObservedAt" | "receiptConfirmedAt" | "requestBody">;

/** A SCHEDULE whose POST receipt (or GET observation) carried Swello's remote
 * IDs. Editable and cancellable: Swello holds it under those IDs (B4). */
export function hasSwelloScheduleReceipt(op: Pick<SwelloOperation, "action" | "state" | "remoteContentId" | "remotePostId" | "receiptObservedAt" | "receiptConfirmedAt">): boolean {
  if (op.action !== "SCHEDULE" || !Number.isInteger(op.remoteContentId) || op.remoteContentId! < 1 || !op.remotePostId?.trim()) return false;
  return op.state === "RECEIPT_CONFIRMED" ? op.receiptConfirmedAt != null : op.state === "RECEIPT_PENDING" && op.receiptObservedAt != null;
}

/** A CANCEL/PATCH row acting on one SCHEDULE (its body names that schedule). */
export function isTiedToSwelloSchedule(row: Pick<SwelloOperation, "action" | "requestBody">, scheduleId: string): boolean {
  return row.action !== "SCHEDULE" && record(row.requestBody) && row.requestBody.scheduleOperationId === scheduleId;
}

/** refusalCode of a Snapchat schedule Ripple settled as not landed: still not
 * out a stale window after its time, its share returned (snapchat-not-landed.ts). */
export const SNAPCHAT_NOT_LANDED = "SNAPCHAT_NOT_LANDED";

/** A SCHEDULE that can never post: refused with nothing at Swello, cancelled
 * there with proof, failed or cancelled BY Swello (status sync returned its
 * share then, K5), or a Snapchat post Ripple settled as not landed (its share
 * returned; the DELETE may have met Swello's lock) until Swello says it posted.
 * Only these may be replaced by a new revision, and an edit leaves them off
 * the post, so a reschedule never sends a refunded post out again. */
export function isDeadSwelloSchedule(op: OpFacts & Pick<SwelloOperation, "remoteStatus" | "refusalCode">, all: readonly OpFacts[]): boolean {
  if (op.action !== "SCHEDULE") return false;
  if (op.state === "REFUSED" && op.remoteContentId === null && op.remotePostId === null) return true;
  if (op.state === "RECEIPT_CONFIRMED" && (op.remoteStatus === "failed" || op.remoteStatus === "cancelled")) return true;
  if (op.state === "RECEIPT_CONFIRMED" && op.refusalCode === SNAPCHAT_NOT_LANDED && op.remoteStatus !== "posted") return true;
  return all.some(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED" && isTiedToSwelloSchedule(row, op.id));
}

/** The newest SCHEDULE revision is the live group; older revisions are dead
 * history (the journal refuses a new revision over anything live). `tied` is
 * every CANCEL/PATCH row except those acting on an older revision: rows on the
 * live group, plus any row naming no schedule (fail closed). */
export function currentSwelloScheduleGroup<T extends OpFacts>(all: readonly T[]) {
  const schedules = all.filter(op => op.action === "SCHEDULE");
  const revision = Math.max(0, ...schedules.map(op => op.revision));
  const group = schedules.filter(op => op.revision === revision);
  const older = schedules.filter(op => op.revision !== revision);
  return { revision, group, tied: all.filter(row => row.action !== "SCHEDULE" && !older.some(op => isTiedToSwelloSchedule(row, op.id))) };
}

/** refusalCode prefix of a 429/503 attempt parked for a documented retry. */
export const SWELLO_RETRY_PREFIX = "RETRY:";

/** A Change Time Swello answered 429/503 ("not processed"): REFUSED with that
 * code and parked until `leaseExpiresAt` (its Retry-After) for the resend pass
 * (remote-edit.ts resendParkedSwelloEdit). Settling it clears the lease. */
export const SWELLO_PARKED_EDIT_CODES: readonly string[] = ["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE"];
export function isParkedSwelloEdit(op: { action: string; state: string; refusalCode?: string | null; leaseExpiresAt?: Date | null }): boolean {
  return op.action === "PATCH" && op.state === "REFUSED" && !!op.leaseExpiresAt && SWELLO_PARKED_EDIT_CODES.includes(op.refusalCode ?? "");
}

/** A SCHEDULE Swello answered 429/503 ("not processed"), parked with no remote
 * IDs until its Retry-After for the checked resend (recover-intents.ts
 * retryParkedSwelloSchedules). Neither live nor dead until a GET says which. */
export function isParkedSwelloSchedule(op: Pick<SwelloOperation, "action" | "state" | "refusalCode" | "remoteContentId" | "remotePostId">): boolean {
  return op.action === "SCHEDULE" && op.state === "UNKNOWN" && !!op.refusalCode?.startsWith(SWELLO_RETRY_PREFIX) && op.remoteContentId === null && op.remotePostId === null;
}

/** refusalCode prefix of a DELETE Swello refused outright (a 4xx that is not
 * busy, locked or not_found): the same DELETE would be refused again, so it is
 * never re-sent by itself, and staff are alerted. */
export const SWELLO_CANCEL_REFUSED_PREFIX = "REFUSED:";

/** A DELETE with no clear answer (lost, busy, or a crash on the wire) whose
 * lease or Retry-After ran out: a later call sends it again (K2). A DELETE is
 * idempotent at Swello, so a resend never makes a second post. */
export function isResendableSwelloCancel(op: { action: string; state: string; refusalCode?: string | null; leaseExpiresAt?: Date | null }, now: number): boolean {
  return op.action === "CANCEL" && ["CANCEL_UNKNOWN", "CANCEL_ATTEMPTING"].includes(op.state) &&
    !op.refusalCode?.startsWith(SWELLO_CANCEL_REFUSED_PREFIX) && (!op.leaseExpiresAt || op.leaseExpiresAt.getTime() <= now);
}

/** Only a settled PATCH permits conflicting work on its schedule. */
export function isSettledSwelloEdit(op: { action: string; state: string }) {
  return op.action === "PATCH" && ["REFUSED", "RECEIPT_CONFIRMED"].includes(op.state);
}

/** A sibling with nothing at Swello that never will be sent by itself:
 * refused, an unclaimed INTENT, or a no-write 409 awaiting confirmation. */
export function isNotLiveSwelloSchedule(op: Pick<SwelloOperation, "action" | "state" | "remoteContentId" | "remotePostId" | "firstAttemptAt" | "attemptToken" | "leaseExpiresAt">): boolean {
  if (op.action !== "SCHEDULE" || op.remoteContentId !== null || op.remotePostId !== null) return false;
  return op.state === "REFUSED" || op.state === "CONFIRMATION_REQUIRED" || (op.state === "INTENT" && !op.firstAttemptAt && !op.attemptToken && !op.leaseExpiresAt);
}
