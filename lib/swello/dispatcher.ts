import { createHash } from "node:crypto";
import type { SwelloOperation } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { createSignedDownloadUrl } from "@/lib/storage";
import { SwelloClient, validateSwelloScheduleInput } from "./client";
import { signSwelloMediaForSend, type SwelloSignMedia } from "./media-url";
import { classifySwelloMutationError, currentSwelloScheduleGroup, isRefusedTrialReelSchedule, SwelloError } from "./errors";
import { swelloScheduleDispatchConfig } from "./config";
import { canonicalSwelloRequest, confirmSwelloScheduleReceipt, recordSwelloAttempt } from "./operation-journal";
import { swelloReferenceAgrees, type SwelloScheduleInput } from "./types";
import { claimAuthorizedSwelloSchedule, SwelloAuthorizedClaimRefusal } from "./authorized-claim";
import { parseSwelloScheduleAuthorization, SWELLO_MEDIA_MIN_REMAINING_MS } from "./authorization";
import { isConfirmationWarningCode, normalizeConfirmationWarningCodes } from "./confirmation-warning-codes";
import { BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { formatBoostedInstant, type BoostedLimits, type BoostedSlotCode } from "@/lib/scheduling/boosted-window";
import { getBoostedLimits } from "./capabilities";
import { boostedSlotRefusalNow, sendTimeRefusalLog } from "./boosted-slot-guard";
import { notifySwelloScheduleRefused, refuseSwelloScheduleInTx } from "./unknown-schedule-reconciliation";
import { createNotification } from "@/lib/notification-service";
import { swelloRefusalCopy } from "./refusal-copy";
import { refundSkippedFacebookCrosspost } from "./remote-cancellation";

/** SETTLED: this intent can never be sent (its slot or media is gone, or a
 * sibling was refused), so it was REFUSED with `reason`, its target FAILED and
 * the creator told (B9). REFUSED: Swello (or its slot rule) refused it. */
export type SwelloDispatchResult =
  | { status: "SKIPPED"; reason: "DISABLED_OR_UNCONFIGURED" | "NOT_FOUND" | "UNSUPPORTED_INTENT" | "INVALID_BINDING" | "LEAD_TIME" | "NOT_CLAIMED" | "SCOPE_CHANGED" | "NOT_AUTHORIZED"; detail?: SwelloAuthorizedClaimRefusal["reason"] }
  | { status: "RECEIPT_PENDING" | "UNKNOWN" | "CONFIRMATION_REQUIRED" }
  | { status: "REFUSED"; reason: BoostedSlotCode | string; message: string };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
/** The reference guarantees no writes for needs_confirmation, but does not
 * specify every envelope layout. Accept only this conservative shape; extra
 * fields (including foreign binding/receipt data) and future layouts stay
 * UNKNOWN. Never retain or return the provider's free-text warning content. */
function isConfirmationRequired(error: unknown): boolean {
  if (!(error instanceof SwelloError) || error.kind !== "HTTP" || error.status !== 409) return false;
  const envelope = error.response;
  if (!record(envelope) || Object.keys(envelope).some(key => !["error", "warnings"].includes(key))) return false;
  const detail = envelope.error;
  if (!record(detail) || detail.code !== "needs_confirmation" || Object.keys(detail).some(key => !["code", "message"].includes(key)) || (detail.message !== undefined && typeof detail.message !== "string")) return false;
  return Array.isArray(envelope.warnings) && envelope.warnings.length > 0 && envelope.warnings.length <= 32 && envelope.warnings.every(warning =>
    record(warning) && isConfirmationWarningCode(warning.code) &&
    Object.keys(warning).every(key => ["code", "message"].includes(key)) && (warning.message === undefined || typeof warning.message === "string"));
}

/** Structure only: kind, HTTP status, allowlisted error code and key names.
 * Never the provider's free text, caption, media URL or identifiers. */
export function uncertainAttemptTelemetry(error: unknown): string {
  if (!(error instanceof SwelloError)) return "kind=UNEXPECTED";
  const envelope = record(error.response) ? error.response : null;
  const detail = envelope && record(envelope.error) ? envelope.error : null;
  const code = detail && typeof detail.code === "string" && /^[a-z0-9_]{1,64}$/.test(detail.code) ? detail.code : "none";
  const keys = (value: unknown) => record(value) ? Object.keys(value).filter(key => /^[A-Za-z0-9_]{1,64}$/.test(key)).sort().join(",") : "none";
  const warnings = envelope && Array.isArray(envelope.warnings) ? envelope.warnings : [];
  const warningCodes = warnings.map(w => record(w) && typeof w.code === "string" && /^[a-z0-9_]{1,64}$/.test(w.code) ? w.code : "?").join(",") || "none";
  return `kind=${error.kind} status=${error.status ?? "none"} code=${code} keys=${keys(envelope)} errorKeys=${keys(detail)} warnings=${warningCodes} warningKeys=${[...new Set(warnings.map(keys))].join("|") || "none"}`;
}

// Past the door: allows the time a saved post takes to get here.
const MIN_LEAD_MS = BOOSTED_PIPELINE_MIN_LEAD_MS;
const MAX_LEAD_MS = 120 * 24 * 60 * 60 * 1000;
const TX = CREDIT_TX_OPTIONS;
const LEAD_LOG = "Boosted posting: this post was not sent before its slot needed it (Boosted posts need 3 hours of lead time). Nothing was posted. Pick a new time.";
const MEDIA_LOG = "Boosted posting: the video link expired before this post could be sent. Nothing was posted. Pick a new time.";
const SIBLING_LOG = "Boosted posting: another account on this post was refused, so this account was not sent either. Nothing was posted here. Pick a new time.";

/** Settle one operation that will never reach Swello, under the post, target
 * and operation locks. `holder` is the lease this call owns, or "INTENT" for
 * an unclaimed intent at the version read before. Only that exact row state
 * may settle, so a second dispatch or tick is a no-op. */
async function settleNeverSent(
  op: Pick<SwelloOperation, "id" | "version" | "scheduledPostId">,
  holder: { attemptToken: string } | "INTENT",
  outcome: { refusalCode: string; level: "ERROR" | "WARN"; message: string },
  options: { onlyWithRefusedSibling?: boolean } = {},
) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${op.scheduledPostId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${op.scheduledPostId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${op.scheduledPostId} ORDER BY id FOR UPDATE`;
    const current = await tx.swelloOperation.findUnique({ where: { id: op.id } });
    if (!current || current.remoteContentId !== null || current.remotePostId !== null) return null;
    if (holder === "INTENT" ? current.state !== "INTENT" || current.version !== op.version || current.firstAttemptAt || current.attemptToken || current.leaseExpiresAt : current.state !== "ATTEMPTING" || current.attemptToken !== holder.attemptToken) return null;
    if (options.onlyWithRefusedSibling) {
      const { group } = currentSwelloScheduleGroup(await tx.swelloOperation.findMany({ where: { scheduledPostId: op.scheduledPostId }, orderBy: { id: "asc" } }));
      // A refused trial reel fails only its own target (D6): it never strands a sibling.
      if (!group.some(row => row.id !== current.id && row.state === "REFUSED" && !isRefusedTrialReelSchedule(row))) return null;
    }
    return refuseSwelloScheduleInTx(tx, current, outcome);
  }, TX);
}

/** One committed intent, one bounded attempt. The claim checks atomic source
 * authorization and credit lineage under locks; unclaimed generic journal
 * intents cannot dispatch. No HTTP runs inside a database transaction.
 * Outcomes (spec §3): a documented definitive error is REFUSED with its code,
 * the target FAILED, the creator told and an unposted group refunded; 429/503
 * is parked for a checked retry; only timeouts and transport loss stay
 * UNKNOWN. An intent that can never be sent is settled, never looped (B9). */
export async function dispatchSwelloSchedule(
  input: { operationId: string; userId: string },
  dependencies: { fetch?: typeof fetch; now?: () => Date; limits?: () => Promise<BoostedLimits>; signMedia?: SwelloSignMedia } = {},
): Promise<SwelloDispatchResult> {
  const config = swelloScheduleDispatchConfig();
  if (!config) return { status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" };
  const clock = dependencies.now ?? (() => new Date());
  // Constructor validation also precedes claims. Timeout below the journal's
  // 30-second lease; the lease is not authority to retry a failed HTTP request.
  const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: dependencies.fetch });
  const first = await prisma.swelloOperation.findUnique({ where: { id: input.operationId }, include: { accountMapping: { select: { platform: true, connectedAccountId: true } } } });
  if (!first) return { status: "SKIPPED", reason: "NOT_FOUND" };
  if (first.action !== "SCHEDULE") return { status: "SKIPPED", reason: "UNSUPPORTED_INTENT" };
  const body = first.requestBody;
  if (!body || Array.isArray(body) || typeof body !== "object") return { status: "SKIPPED", reason: "INVALID_BINDING" };
  // The journal mints the stable reference alongside (not inside) requestBody.
  // Derive the wire body once; never merge current post fields, add targets,
  // force conflicts, or replace either persisted identifier. The one field set
  // at send time is video_url: a fresh signature of the stamped video.
  const digest = createHash("sha256").update(canonicalSwelloRequest(body)).digest("hex");
  if (digest !== first.requestHash || !Array.isArray(body.accounts) || body.accounts.length !== 1 || body.accounts[0] !== first.remoteAccountId ||
      (body.client_reference !== undefined && body.client_reference !== first.clientReference) ||
      ((body.facebook_crosspost !== undefined || body.trial_reel !== undefined) && first.accountMapping.platform !== "INSTAGRAM") || body.force === true || first.accountMapping.platform === "FACEBOOK") {
    return { status: "SKIPPED", reason: "INVALID_BINDING" };
  }
  const settled = async (holder: { attemptToken: string } | "INTENT", refusalCode: string, message: string, options?: { onlyWithRefusedSibling?: boolean }): Promise<SwelloDispatchResult | null> => {
    const done = await settleNeverSent(first, holder, { refusalCode, level: "WARN", message }, options);
    if (!done) return null;
    await notifySwelloScheduleRefused({ userId: input.userId, scheduledPostId: first.scheduledPostId, operationId: first.id, code: refusalCode, refundedCredits: done.refundedCredits, ...(refusalCode.startsWith("BOOSTED_") ? { detail: message } : {}) });
    return { status: "REFUSED", reason: refusalCode, message };
  };
  const now = clock();
  const scheduled = typeof body.scheduled_for === "string" ? Date.parse(body.scheduled_for) : NaN;
  const lead = scheduled - now.getTime();
  // Time only runs down: a slot under the lead can never be sent (B9).
  if (Number.isFinite(lead) && lead < MIN_LEAD_MS && first.state === "INTENT") return await settled("INTENT", "LEAD_TIME", LEAD_LOG) ?? { status: "SKIPPED", reason: "LEAD_TIME" };
  if (!Number.isFinite(lead) || lead < MIN_LEAD_MS || lead > MAX_LEAD_MS) return { status: "SKIPPED", reason: "LEAD_TIME" };
  // Read Swello's live limits BEFORE the claim: no network inside a lock.
  const limits = await (dependencies.limits ?? getBoostedLimits)();
  let claimed;
  try {
    claimed = await claimAuthorizedSwelloSchedule(first.id, input.userId, clock, { version: first.version, requestHash: first.requestHash, action: "SCHEDULE" });
  } catch (error) {
    if (!(error instanceof SwelloAuthorizedClaimRefusal)) throw error;
    // Permanent refusals settle; anything that may still clear (funding,
    // source, a sibling awaiting confirmation) stays an intent until it does
    // or its slot runs out. A refused sibling strands the rest for good.
    // ⛳ OWNER 2026-10-19: Boosted posting on this deal is no longer covered.
    // DECIDED: a post not yet at Swello is settled now (refunded, the creator
    // told why with both ways out), never held with its credits until its slot.
    // If the plan comes back the deal works again; this post is re-scheduled.
    const permanent = error.reason === "BOOSTED_DEAL_UNCOVERED" || error.reason === "BOOSTED_DEAL_UNPAID" ? await settled("INTENT", error.reason, swelloRefusalCopy(error.reason))
      : error.reason === "LEAD_TIME" ? await settled("INTENT", "LEAD_TIME", LEAD_LOG)
      : error.reason === "MEDIA_EXPIRED" ? await settled("INTENT", "MEDIA_EXPIRED", MEDIA_LOG)
      : ["SOURCE_CHANGED", "INVALID_AUTHORIZATION"].includes(error.reason) ? await settled("INTENT", "SIBLING_REFUSED", SIBLING_LOG, { onlyWithRefusedSibling: true })
      : null;
    return permanent ?? { status: "SKIPPED", reason: "NOT_AUTHORIZED", detail: error.reason };
  }
  if (!claimed) return { status: "SKIPPED", reason: "NOT_CLAIMED" };
  const lease = { attemptToken: claimed.attemptToken! };
  // ⛳ SEND-TIME RE-CHECK (incident 2026-10-04). The write paths refuse a slot
  // Swello would refuse or question, but a sibling or Swello's limits may have
  // changed since. Same rule, same guard (BOOSTED_SLOT_LOCK). On a refusal
  // NOTHING is sent and no other time is ever substituted: the operation is
  // REFUSED with the rule's code and the post says why and what to pick.
  const refusal = await boostedSlotRefusalNow({
    connectedAccountIds: first.accountMapping.connectedAccountId ? [first.accountMapping.connectedAccountId] : [],
    scheduledAt: new Date(scheduled),
    excludePostId: first.scheduledPostId,
    limits,
    now: clock(),
  });
  if (refusal) {
    const message = sendTimeRefusalLog(refusal, ms => formatBoostedInstant(ms, limits));
    // ONE transaction, the same settlement NOT_RECEIVED uses: operation
    // REFUSED, target FAILED, post rolled up, WARN PostLog. Only the lease this
    // call holds may settle it, so a second dispatch or tick is a no-op.
    await settled(lease, refusal.code, message);
    return { status: "REFUSED", reason: refusal.code, message };
  }
  let outcome: "UNKNOWN" | "RECEIPT_PENDING" | "CONFIRMATION_REQUIRED" = "UNKNOWN";
  let remoteContentId: number | undefined, remotePostId: string | undefined;
  let remoteScheduledFor: Date | undefined;
  let warningCodes: string[] | undefined;
  let retry: { code: "RATE_LIMITED" | "TEMPORARILY_UNAVAILABLE"; notBefore: Date } | undefined;
  let facebookSkipped = false;
  let unsignable = false;
  const sendAt = clock().getTime();
  const remaining = scheduled - sendAt;
  const authorization = parseSwelloScheduleAuthorization(claimed.authorizationSnapshot);
  // A lock wait may consume the lead or the media window. Nothing was sent,
  // so this is a definite no-send, settled at once (B9).
  if (authorization && remaining < MIN_LEAD_MS) return await settled(lease, "LEAD_TIME", LEAD_LOG) ?? { status: "UNKNOWN" };
  if (authorization && Date.parse(authorization.media.expiresAt) - sendAt <= SWELLO_MEDIA_MIN_REMAINING_MS) return await settled(lease, "MEDIA_EXPIRED", MEDIA_LOG) ?? { status: "UNKNOWN" };
  try {
    if (authorization && remaining <= MAX_LEAD_MS &&
        canonicalSwelloRequest(claimed.requestBody) === canonicalSwelloRequest(body) &&
        claimed.clientReference === first.clientReference && claimed.idempotencyKey === first.idempotencyKey) {
      // The stored body must stand on its own (a corrupt one is never sent);
      // only then is the stamped, lock-verified storage path signed, right
      // before the HTTP call. A legacy row's stored presigned URL (long
      // expired) is never sent. A failed signature sends nothing, so it is a
      // definite no-send, settled at once like a spent media window (B9).
      validateSwelloScheduleInput({ ...body, client_reference: claimed.clientReference });
      const video_url = await signSwelloMediaForSend(authorization.source.video?.storagePath, dependencies.signMedia ?? createSignedDownloadUrl)
        .catch((error: unknown) => { unsignable = true; throw error; });
      const wire = { ...body, video_url, client_reference: claimed.clientReference } as unknown as SwelloScheduleInput;
      const response = await client.schedule(wire, claimed.idempotencyKey);
      const post = response.data.posts[0];
      if (response.data.posts.length === 1 && post.account_id === claimed.remoteAccountId &&
          post.platform.toUpperCase() === first.accountMapping.platform &&
          Date.parse(post.requested_for) === scheduled &&
          // Human-run accounts use assigned / in progress in the scheduled
          // group. This records acceptance only, never publication or earnings.
          ["scheduled", "queued", "assigned", "in progress"].includes(post.status) &&
          response.data.content_id <= 2_147_483_647 &&
          swelloReferenceAgrees(response.data.client_reference, claimed.clientReference) &&
          swelloReferenceAgrees(post.client_reference, claimed.clientReference)) {
        outcome = "RECEIPT_PENDING";
        remoteContentId = response.data.content_id;
        remotePostId = post.id;
        remoteScheduledFor = new Date(post.scheduled_for);
        // K14: Swello says it skipped the Facebook cross-post.
        facebookSkipped = (post as { facebook_crosspost?: unknown }).facebook_crosspost === false;
      } else {
        // A 2xx that fails the match stays UNKNOWN, but its one post for this
        // account still says whether Facebook was skipped: kept as owed, it is
        // refunded once reconciliation adopts the post (never before). Only a
        // reply whose references do not name another post: reconciliation may
        // adopt a different row that says nothing, and the unit would be paid
        // on another post's word.
        facebookSkipped = response.data.posts.length === 1 && post.account_id === claimed.remoteAccountId &&
          swelloReferenceAgrees(response.data.client_reference, claimed.clientReference) &&
          swelloReferenceAgrees(post.client_reference, claimed.clientReference) &&
          (post as { facebook_crosspost?: unknown }).facebook_crosspost === false;
        console.warn(`[swello-dispatch] uncertain attempt op=${claimed.id} kind=RECEIPT_MISMATCH posts=${response.data.posts.length} status=${/^[a-z ]{1,32}$/.test(post?.status ?? "") ? post.status : "?"}`);
      }
    } else console.warn(`[swello-dispatch] uncertain attempt op=${claimed.id} kind=SEND_SKIPPED_AFTER_CLAIM`);
  } catch (error) {
    if (unsignable) return await settled(lease, "MEDIA_EXPIRED", MEDIA_LOG) ?? { status: "UNKNOWN" };
    const verdict = classifySwelloMutationError(error);
    if (isConfirmationRequired(error)) {
      outcome = "CONFIRMATION_REQUIRED";
      warningCodes = normalizeConfirmationWarningCodes(((error as SwelloError).response as { warnings: { code: string }[] }).warnings.map(warning => warning.code))!;
    } else if (verdict.kind === "REFUSED" && error instanceof SwelloError && error.kind === "HTTP") {
      // Documented: Swello wrote nothing. No raw envelope is kept. (A local
      // input refusal after a validated claim means corruption: it stays
      // UNKNOWN for review, never a refund.)
      // The code stays in refusalCode; the creator reads only the sentence.
      // This sentence is also the save's scheduleWarning toast: no "Swello".
      const message = `Boosted posting: the posting partner refused this post for one account. ${swelloRefusalCopy(verdict.code)}`;
      return await settled(lease, verdict.code, message) ?? { status: "UNKNOWN" };
    } else if (verdict.kind === "RETRYABLE") {
      // Not processed. A resend still waits for Retry-After and a feed check.
      retry = { code: verdict.code, notBefore: new Date(clock().getTime() + verdict.retryAfterMs) };
      console.warn(`[swello-dispatch] parked attempt op=${claimed.id} ${uncertainAttemptTelemetry(error)}`);
    }
    // Timeouts, transport loss and undocumented replies remain uncertain.
    else console.warn(`[swello-dispatch] uncertain attempt op=${claimed.id} ${uncertainAttemptTelemetry(error)}`);
  }
  // Do not catch persistence failure and invent success. The durable lease
  // survives; a later invocation makes it UNKNOWN and never re-POSTs it.
  const saved = await recordSwelloAttempt({ operationId: claimed.id, attemptToken: claimed.attemptToken!, outcome, remoteContentId, remotePostId, ...(warningCodes ? { warningCodes, expectedRequestHash: claimed.requestHash, expectedVersion: claimed.version } : {}), ...(remoteScheduledFor ? { remoteScheduledFor } : {}), ...(retry ? { retry } : {}), ...(facebookSkipped && (outcome === "RECEIPT_PENDING" || outcome === "UNKNOWN") ? { facebookSkipped } : {}) }, clock());
  if (outcome === "RECEIPT_PENDING") {
    // The validated POST receipt carries the remote IDs: confirm from it now,
    // so edit, cancel and status sync work at once (B4). A mismatch keeps the
    // receipt pending for the GET pass; it never changes the send outcome.
    await confirmSwelloScheduleReceipt({ operationId: claimed.id, clientReference: claimed.clientReference, remoteAccountId: claimed.remoteAccountId, remoteContentId: remoteContentId!, remotePostId: remotePostId! }, clock()).catch(() => undefined);
    if (facebookSkipped) await refundSkippedFacebookCrosspost({ userId: input.userId, operationId: claimed.id, remotePostId: remotePostId! });
  }
  // A concurrent receipt wins over a late warning; never claim no remote write
  // when the journal retained stronger acceptance evidence.
  if (outcome === "CONFIRMATION_REQUIRED" && saved.state !== "CONFIRMATION_REQUIRED") return { status: ["RECEIPT_PENDING", "RECEIPT_CONFIRMED"].includes(saved.state) ? "RECEIPT_PENDING" : "UNKNOWN" };
  if (outcome === "CONFIRMATION_REQUIRED") {
    // Once per operation (B11): the creator must review and confirm.
    await createNotification({
      userId: input.userId,
      type: "POST_NEEDS_RESCHEDULE",
      title: "Confirm your Boosted post",
      body: `${warningCodes!.map(code => swelloRefusalCopy(code)).join(" ")} Open the post to review it and confirm, or pick a new time.`,
      linkUrl: `/posts/${first.scheduledPostId}`,
      dedupeKey: `swello-needs-confirmation:${claimed.id}`,
    }).catch(() => undefined);
  }
  return { status: outcome };
}
