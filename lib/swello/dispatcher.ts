import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { SwelloError } from "./errors";
import { swelloScheduleDispatchConfig } from "./config";
import { isSwelloShadowTransport } from "./shadow-transport";
import { canonicalSwelloRequest, recordSwelloAttempt, swelloPreSendRefusal, SWELLO_ACCEPTED_POST_STATUSES } from "./operation-journal";
import type { SwelloScheduleInput } from "./types";
import { claimAuthorizedSwelloSchedule, SwelloAuthorizedClaimRefusal } from "./authorized-claim";
import { parseSwelloScheduleAuthorization, SWELLO_MEDIA_MIN_REMAINING_MS } from "./authorization";

export type SwelloDispatchResult =
  | { status: "SKIPPED"; reason: "DISABLED_OR_UNCONFIGURED" | "NOT_FOUND" | "UNSUPPORTED_INTENT" | "INVALID_BINDING" | "LEAD_TIME" | "NOT_CLAIMED" | "SCOPE_CHANGED" | "NOT_AUTHORIZED" }
  | { status: "RECEIPT_PENDING" | "UNKNOWN" | "CONFIRMATION_REQUIRED" | "REFUSED" };

const WARNING_CODES = new Set(["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"]);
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
    record(warning) && typeof warning.code === "string" && WARNING_CODES.has(warning.code) &&
    Object.keys(warning).every(key => ["code", "message"].includes(key)) && (warning.message === undefined || typeof warning.message === "string"));
}

/** ⛳ THE PRE-SEND REFUSAL RULE NOW LIVES IN ONE PLACE ONLY
 * (`swelloPreSendRefusal`, operation-journal.ts). This file used to carry its
 * own copy narrowed to `kind === "INVALID_INPUT"`, while
 * remote-cancellation.ts:515 carried an unnarrowed one — TWO rules for the one
 * fact "the client threw before it ever called fetch", disagreeing about
 * BACKOFF. The shared rule states that fact AND its permanence; this dispatcher
 * acts on the permanence, which is the only part that was ever its business:
 *   · PERMANENT — the client rejected this operation's own immutable body or
 *     key, so it will reject it forever. REFUSED is terminal and honest.
 *   · TRANSIENT — a client-side backoff window, which clears on a clock. It is
 *     NOT a terminal refusal and stays UNKNOWN here.
 * ⚠️ NOT SEEN: the TRANSIENT arm cannot be reached through this function today.
 * `retryAt` is a per-instance field (client.ts:106) and a fresh `SwelloClient`
 * is constructed per dispatch (below), so one attempt can never observe its own
 * backoff. It is classified anyway because the rule is shared with callers that
 * reuse a client.
 *
 * ⛔ PROVIDER REJECTIONS ARE DELIBERATELY NOT CLASSIFIED HERE. No supplied
 * export documents a schedule-refusal envelope, and
 * docs/integrations/SWELLO-DISPATCHER-VERIFICATION.md:11 rules that every HTTP
 * error — 400/409/423/429 included — stays UNKNOWN, because a 4xx never proves
 * the schedule did not land. Adding a status code here would be inventing a
 * contract, and the money moves in the wrong direction when it is wrong. */

const MIN_LEAD_MS = 2 * 60 * 60 * 1000;
const MAX_LEAD_MS = 120 * 24 * 60 * 60 * 1000;

/** One committed intent, one bounded attempt. No sweep, routes or workers call
 * this yet. The claim checks atomic source authorization and credit lineage
 * under locks; unclaimed generic journal intents cannot dispatch.
 * No HTTP runs inside a database transaction. An uncertain attempt never sends
 * again automatically, refunds money, or changes publication/earnings state.
 * REFUSED is reserved for the provably-unsent case above and moves no money
 * either; it only stops a request that can never land from sitting UNKNOWN. */
export async function dispatchSwelloSchedule(
  input: { operationId: string; userId: string },
  dependencies: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<SwelloDispatchResult> {
  // ⛔ SHADOW MODE NEVER REACHES PERSISTENCE. A shadow transport used to select
  // `swelloShadowDispatchConfig()` here and then run this whole function: the
  // claim below bumps the row's version and takes an attempt token, and
  // `recordSwelloAttempt` writes RECEIPT_PENDING with synthetic remote ids onto
  // a REAL operation — rows the receipt reconciler then selects under a
  // DIFFERENT flag (receipt-reconciliation.ts:34) and takes LIVE provider GETs
  // for. A shadow run has no business owning a row, so it is turned away at the
  // door, before the first database read, for every caller and every flag
  // state. The wire probe lives in shadow-transport.ts and needs no row.
  if (isSwelloShadowTransport(dependencies.fetch)) return { status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" };
  const config = swelloScheduleDispatchConfig();
  if (!config) return { status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" };
  const clock = dependencies.now ?? (() => new Date());
  // Constructor validation also precedes claims. Timeout below the journal's
  // 30-second lease; the lease is not authority to retry a failed HTTP request.
  const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: dependencies.fetch });
  const first = await prisma.swelloOperation.findUnique({ where: { id: input.operationId }, include: { accountMapping: { select: { platform: true } } } });
  if (!first) return { status: "SKIPPED", reason: "NOT_FOUND" };
  if (first.action !== "SCHEDULE") return { status: "SKIPPED", reason: "UNSUPPORTED_INTENT" };
  const body = first.requestBody;
  if (!body || Array.isArray(body) || typeof body !== "object") return { status: "SKIPPED", reason: "INVALID_BINDING" };
  // The journal mints the stable reference alongside (not inside) requestBody.
  // Derive the wire body once; never refresh URLs, merge current post fields,
  // add targets, force conflicts, or replace either persisted identifier.
  const digest = createHash("sha256").update(canonicalSwelloRequest(body)).digest("hex");
  if (digest !== first.requestHash || !Array.isArray(body.accounts) || body.accounts.length !== 1 || body.accounts[0] !== first.remoteAccountId ||
      (body.client_reference !== undefined && body.client_reference !== first.clientReference) ||
      body.facebook_crosspost === true || body.force === true || first.accountMapping.platform === "FACEBOOK") {
    return { status: "SKIPPED", reason: "INVALID_BINDING" };
  }
  const now = clock();
  const scheduled = typeof body.scheduled_for === "string" ? Date.parse(body.scheduled_for) : NaN;
  const lead = scheduled - now.getTime();
  if (!Number.isFinite(lead) || lead < MIN_LEAD_MS || lead > MAX_LEAD_MS) return { status: "SKIPPED", reason: "LEAD_TIME" };
  let claimed;
  try {
    claimed = await claimAuthorizedSwelloSchedule(first.id, input.userId, clock, { version: first.version, requestHash: first.requestHash, action: "SCHEDULE" });
  } catch (error) {
    if (error instanceof SwelloAuthorizedClaimRefusal) return { status: "SKIPPED", reason: "NOT_AUTHORIZED" };
    throw error;
  }
  if (!claimed) return { status: "SKIPPED", reason: "NOT_CLAIMED" };
  let outcome: "UNKNOWN" | "RECEIPT_PENDING" | "CONFIRMATION_REQUIRED" | "REFUSED" = "UNKNOWN";
  let remoteContentId: number | undefined, remotePostId: string | undefined;
  let remoteScheduledFor: Date | undefined;
  try {
    // A lock wait may consume the lead window. No network in that case, but
    // keep the claimed attempt uncertain instead of minting a fresh retry.
    const sendAt = clock().getTime();
    const remaining = scheduled - sendAt;
    const authorization = parseSwelloScheduleAuthorization(claimed.authorizationSnapshot);
    if (authorization && Date.parse(authorization.media.expiresAt) - sendAt > SWELLO_MEDIA_MIN_REMAINING_MS && remaining >= MIN_LEAD_MS && remaining <= MAX_LEAD_MS &&
        canonicalSwelloRequest(claimed.requestBody) === canonicalSwelloRequest(body) &&
        claimed.clientReference === first.clientReference && claimed.idempotencyKey === first.idempotencyKey) {
      const wire = { ...body, client_reference: claimed.clientReference } as unknown as SwelloScheduleInput;
      const response = await client.schedule(wire, claimed.idempotencyKey);
      const post = response.data.posts[0];
      if (response.data.posts.length === 1 && post.account_id === claimed.remoteAccountId &&
          post.platform.toUpperCase() === first.accountMapping.platform &&
          Date.parse(post.requested_for) === scheduled &&
          // Human-run accounts use assigned / in progress in the scheduled
          // group. This records acceptance only, never publication or earnings.
          SWELLO_ACCEPTED_POST_STATUSES.includes(post.status) &&
          response.data.content_id <= 2_147_483_647 &&
          (response.data.client_reference === undefined || response.data.client_reference === claimed.clientReference) &&
          (post.client_reference === undefined || post.client_reference === claimed.clientReference)) {
        outcome = "RECEIPT_PENDING";
        remoteContentId = response.data.content_id;
        remotePostId = post.id;
        remoteScheduledFor = new Date(post.scheduled_for);
      }
    }
  } catch (error) {
    if (isConfirmationRequired(error)) outcome = "CONFIRMATION_REQUIRED";
    // A refusal the client raised before sending is the one certain no-write
    // failure; it carries its evidence and nothing else changes here. Recording
    // REFUSED is NOT a refund: that action is an owner ruling and is unbuilt.
    else if (swelloPreSendRefusal(error) === "PERMANENT") outcome = "REFUSED";
    // All other errors remain uncertain. No raw envelope, force or refund.
  }
  // Do not catch persistence failure and invent success. The durable lease
  // survives; a later invocation makes it UNKNOWN and never re-POSTs it.
  const saved = await recordSwelloAttempt({ operationId: claimed.id, attemptToken: claimed.attemptToken!, outcome, remoteContentId, remotePostId, ...(remoteScheduledFor ? { remoteScheduledFor } : {}), ...(outcome === "REFUSED" ? { refusalCode: "REFUSED_BEFORE_SEND" as const } : {}) }, clock());
  // A concurrent receipt wins over a late warning or refusal; never claim no
  // remote write when the journal retained stronger acceptance evidence.
  if (["CONFIRMATION_REQUIRED", "REFUSED"].includes(outcome) && saved.state !== outcome) return { status: ["RECEIPT_PENDING", "RECEIPT_CONFIRMED"].includes(saved.state) ? "RECEIPT_PENDING" : "UNKNOWN" };
  return { status: outcome };
}
