import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import type { SwelloConfig } from "./config";
import { confirmSwelloScheduleReceiptInTx, expireSwelloOperationLeases, lockSwelloOperationScopeInTx, swelloRemotePostAcceptance, SwelloJournalRefusal } from "./operation-journal";
import type { SwelloPost } from "./types";

const txOptions = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const DEFAULT_BUDGET = { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 };

/** GET-only reconciliation for a schedule whose successful response ALREADY
 * supplied stable remote IDs. Unknown commits without those IDs are untouched.
 * Confirmation means accepted by the provider, never published/paid/refunded.
 * The all-status feed is matched by globally unique post ID plus content and
 * platform identity. An optional account ID must not contradict the receipt.
 *
 * ⛳ IDENTITY IS NOT ACCEPTANCE. `status` is a REQUIRED field on every feed row
 * (types.ts:48) and this loop used to ignore it, so a row reading `failed` or
 * `cancelled` — the provider saying, in its own words, that this schedule is
 * not going out — minted the same terminal RECEIPT_CONFIRMED as a live one.
 * That is the stranding this work exists to end, re-created by the thing meant
 * to end it. The vocabulary is the journal's single one
 * (`swelloRemotePostAcceptance`), shared with the dispatcher's live check. A
 * contradicted row is NOT confirmed, NOT refused and NOT refunded: it keeps its
 * state and gains the observation as evidence (`remoteStatus`/`remoteObservedAt`
 * — the columns whose schema comment is "exact-reference observations"), which
 * is the only place a non-confirmed row's remote status is ever recorded
 * (status-sync.ts:246 scans RECEIPT_CONFIRMED rows only). */
export async function reconcileObservedSwelloReceipts(config: SwelloConfig, budget = DEFAULT_BUDGET, control: { shouldContinue?: () => boolean | Promise<boolean> } = {}) {
  if (!Number.isInteger(budget.maxOperations) || budget.maxOperations < 1 || budget.maxOperations > 10 || !Number.isInteger(budget.maxRequests) || budget.maxRequests < 1 || budget.maxRequests > 6 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 30_000) throw new Error("Invalid receipt reconciliation budget");
  const deadline = Date.now() + budget.maxDurationMs;
  /**
   * ⛳ `canContinue` IS ASYNC NOW, AND IT IS ASKED EXACTLY WHERE IT ALWAYS WAS.
   *
   * `shouldContinue` used to be a `process.env` lookup; the Swello gate is now
   * `SiteSettings.swelloEnabled`, a database value. Every call site below is
   * unchanged in POSITION — before each candidate, before each provider page,
   * after each page returns, and immediately before the mutating transaction
   * commits — because those positions are the point: the sweep must not write a
   * receipt for a switch that was flipped off while its HTTP request was in
   * flight, or while it was waiting on a row lock. Latching the value at the
   * loop boundary would have silently dropped both of those, and both are
   * pinned by tests ("does not mutate after disabled during http" / "during
   * lock").
   *
   * The await is cheap ON PURPOSE: the sweeps use the CACHED settings read
   * (`swelloSweepEnabled`, 30 s TTL), so all but one check in thirty seconds
   * resolves from memory and no extra query is opened inside the transaction.
   * The DISPATCH seam is the one that pays for freshness — see
   * `swelloScheduleDispatchConfig`.
   */
  const canContinue = async () =>
    Date.now() < deadline && (await control.shouldContinue?.()) !== false;
  const candidates = await prisma.$transaction(tx => tx.swelloOperation.findMany({
    where: { action: "SCHEDULE", state: "RECEIPT_PENDING", firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null } },
    select: { id: true, version: true, scheduledPostId: true, accountMappingId: true, clientReference: true, remoteAccountId: true, remoteContentId: true, remotePostId: true, scheduledPost: { select: { userId: true } }, accountMapping: { select: { platform: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: budget.maxOperations + 1,
  }), txOptions);
  const result = { checked: 0, confirmed: 0, pending: 0, contradicted: 0, stale: 0, requests: 0, capped: candidates.length > budget.maxOperations };
  for (const operation of candidates.slice(0, budget.maxOperations)) {
    if (!(await canContinue()) || result.requests >= budget.maxRequests) { result.capped = true; break; }
    let cursor: string | undefined;
    let matched = false, invalid = false, complete = false;
    let matchedStatus: unknown;
    const seen = new Set<string>(), postIds = new Set<string>();
    while ((await canContinue()) && result.requests < budget.maxRequests) {
      const client = new SwelloClient({ ...config, timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())) });
      result.requests++;
      const page = await client.posts({ status: "all", limit: 500, ...(cursor ? { cursor } : {}) });
      if (!(await canContinue())) break;
      for (const post of page.data.posts) {
        if (postIds.has(post.id)) invalid = true;
        postIds.add(post.id);
        if (post.id === operation.remotePostId) {
          if ((post.account_id === undefined || post.account_id === operation.remoteAccountId) && post.content_id === operation.remoteContentId && post.platform === operation.accountMapping.platform.toLowerCase() && (!("client_reference" in post) || post.client_reference === operation.clientReference)) { matched = true; matchedStatus = post.status; }
          else invalid = true;
        }
      }
      // IDs are globally unique by contract. Validate the whole observed page,
      // then settle a known match without an unbounded audit of later history.
      // Missing matches remain subject to the request/deadline cap.
      if (matched || !page.data.has_more) { complete = true; break; }
      const next = page.data.next_cursor;
      if (!next || seen.has(next)) { invalid = true; break; }
      seen.add(next); cursor = next;
    }
    if (!complete && !invalid) result.capped = true;
    result.checked++;
    // The observed row's own verdict, read from the one shared vocabulary. An
    // unmodelled status resolves nothing in either direction and rotates.
    const acceptance = matched && complete && !invalid ? swelloRemotePostAcceptance(matchedStatus) : null;
    if (!(await canContinue())) { result.capped = true; break; }
    const outcome = await prisma.$transaction(async tx => {
      if (!(await canContinue())) return "pending";
      // Same parent order as import/journal. Provider I/O finished before locks.
      let scoped = true;
      try {
        const mapping = await lockSwelloOperationScopeInTx(tx, operation.scheduledPostId, operation.accountMappingId, operation.scheduledPost.userId);
        if (mapping.platform !== operation.accountMapping.platform) scoped = false;
      }
      catch (error) { if (error instanceof SwelloJournalRefusal && error.reason === "SCOPE_CHANGED") scoped = false; else throw error; }
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${operation.id} FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: operation.id } });
      if (!(await canContinue())) return "pending";
      if (!current || current.state !== "RECEIPT_PENDING" || current.version !== operation.version || current.clientReference !== operation.clientReference || current.remoteAccountId !== operation.remoteAccountId || current.remoteContentId !== operation.remoteContentId || current.remotePostId !== operation.remotePostId) return "stale";
      if (scoped && (acceptance === "ACCEPTED" || acceptance === "PUBLISHED")) {
        const receipt = await confirmSwelloScheduleReceiptInTx(tx, { operationId: current.id, clientReference: current.clientReference, remoteAccountId: current.remoteAccountId, remoteContentId: current.remoteContentId!, remotePostId: current.remotePostId!, observationPath: "RECEIPT_RECONCILED_KNOWN_ID" }, new Date(), canContinue);
        return receipt.state === "RECEIPT_CONFIRMED" ? "confirmed" : "pending";
      }
      // The provider's own row says this schedule is not going out. Record what
      // was seen and stop; the money question this raises is an owner ruling and
      // no refund, cancel or resend is performed or authorized from here.
      if (scoped && acceptance === "NOT_ACCEPTED") {
        await tx.swelloOperation.update({ where: { id: current.id }, data: { remoteStatus: String(matchedStatus), remoteObservedAt: new Date(), updatedAt: new Date(), version: { increment: 1 } } });
        return "contradicted";
      }
      // Rotate unresolved checks, so one missing receipt cannot starve later
      // operations. Never extend firstAttemptAt, lease or the replay window.
      await tx.swelloOperation.update({ where: { id: current.id }, data: { updatedAt: new Date(), version: { increment: 1 } } });
      return "pending";
    }, txOptions);
    result[outcome]++;
  }
  return result;
}

/** The reference a row carries, if it carries one at all. `client_reference` is
 * NOT a promised response field (docs/integrations/SWELLO-REMAINING-CUTOVER.md,
 * contract correction), so absence is absence: it can never produce a match. */
function rowReference(row: SwelloPost): unknown {
  return "client_reference" in row ? (row as { client_reference?: unknown }).client_reference : undefined;
}

/** THE RECONCILER FOR OPERATIONS THAT NEVER GOT AN ANSWER — the other half of
 * `reconcileObservedSwelloReceipts`, which can only ever see rows that already
 * carry remote IDs. A lost response, a crash between POST and commit, or an
 * abandoned lease leaves an operation UNKNOWN with no IDs at all, and until now
 * nothing on any clock looked at those rows again: they stayed charged, silent
 * and permanently un-replaceable (`prepareSwelloOperationInTx` counts UNKNOWN as
 * pending, so no later revision of the same post can be created either).
 *
 * The ONLY evidence accepted is the operation's own immutable reference echoed
 * on a row of the documented all-status posts feed. Everything else is refused
 * on purpose: a post on the same account at about the same time is NOT this
 * operation, and the contract correction is explicit that nearby account/time
 * matches authorize neither a resend nor a refund.
 *
 * Unpromised fields and the fallback used for each:
 *  - `client_reference` as a QUERY FILTER is not promised, so it is never sent:
 *    the feed is paged with the documented `status`/`limit`/`cursor` only.
 *  - `client_reference` on a ROW is not promised: a feed that omits it simply
 *    never matches, and every operation stays UNRESOLVED. That is the correct
 *    answer, not a bug to work around.
 *  - `account_id` may be absent: it is checked when present and never demanded.
 *  - `content_id` may be absent: it IS demanded, because `remoteContentId` is a
 *    required identifier of an accepted schedule and inventing one would be a
 *    lie. A referenced row without it stays UNRESOLVED.
 *  - `updated_since` is not promised and is not used.
 *  - `status` IS promised (types.ts:48) and IS demanded: a referenced row that
 *    reads `failed` or `cancelled` proves the schedule is not going out, and a
 *    terminal RECEIPT_CONFIRMED minted from it would be the same silent
 *    stranding this reconciler exists to end. Such a row is recorded as an
 *    observation (`remoteStatus`/`remoteObservedAt`) and resolves nothing.
 *
 * GET only. This never re-POSTs, never refunds, never touches credits, targets
 * or publication state, and never writes REFUSED: absence of a row is not proof
 * of refusal. It resolves exactly one way — into the same independently proven
 * receipt the known-ID path writes — or not at all. */
export async function reconcileUnknownSwelloOperations(config: SwelloConfig, budget = DEFAULT_BUDGET, control: { shouldContinue?: () => boolean | Promise<boolean>; now?: () => Date } = {}) {
  if (!Number.isInteger(budget.maxOperations) || budget.maxOperations < 1 || budget.maxOperations > 10 || !Number.isInteger(budget.maxRequests) || budget.maxRequests < 1 || budget.maxRequests > 6 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 30_000) throw new Error("Invalid unknown reconciliation budget");
  const clock = control.now ?? (() => new Date());
  const deadline = Date.now() + budget.maxDurationMs;
  /**
   * ⛳ `canContinue` IS ASYNC NOW, AND IT IS ASKED EXACTLY WHERE IT ALWAYS WAS.
   *
   * `shouldContinue` used to be a `process.env` lookup; the Swello gate is now
   * `SiteSettings.swelloEnabled`, a database value. Every call site below is
   * unchanged in POSITION — before each candidate, before each provider page,
   * after each page returns, and immediately before the mutating transaction
   * commits — because those positions are the point: the sweep must not write a
   * receipt for a switch that was flipped off while its HTTP request was in
   * flight, or while it was waiting on a row lock. Latching the value at the
   * loop boundary would have silently dropped both of those, and both are
   * pinned by tests ("does not mutate after disabled during http" / "during
   * lock").
   *
   * The await is cheap ON PURPOSE: the sweeps use the CACHED settings read
   * (`swelloSweepEnabled`, 30 s TTL), so all but one check in thirty seconds
   * resolves from memory and no extra query is opened inside the transaction.
   * The DISPATCH seam is the one that pays for freshness — see
   * `swelloScheduleDispatchConfig`.
   */
  const canContinue = async () =>
    Date.now() < deadline && (await control.shouldContinue?.()) !== false;
  const result = { checked: 0, confirmed: 0, unresolved: 0, contradicted: 0, stale: 0, requests: 0, expired: 0, capped: false };
  if (!(await canContinue())) return result;
  // An abandoned lease is not an outcome. Apply the journal's own rule first so
  // a dead attempt becomes a visible UNKNOWN instead of a permanent ATTEMPTING.
  result.expired = (await expireSwelloOperationLeases(clock(), budget.maxOperations)).expired;
  if (!(await canContinue())) { result.capped = true; return result; }
  const candidates = await prisma.$transaction(tx => tx.swelloOperation.findMany({
    // No observed IDs by definition: a row that has them belongs to the
    // known-ID reconciler above and must not be resolved by reference here.
    where: { action: "SCHEDULE", state: "UNKNOWN", firstAttemptAt: { not: null }, remoteContentId: null, remotePostId: null },
    select: { id: true, version: true, scheduledPostId: true, accountMappingId: true, clientReference: true, remoteAccountId: true, scheduledPost: { select: { userId: true } }, accountMapping: { select: { platform: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: budget.maxOperations + 1,
  }), txOptions);
  result.capped ||= candidates.length > budget.maxOperations;
  for (const operation of candidates.slice(0, budget.maxOperations)) {
    if (!(await canContinue()) || result.requests >= budget.maxRequests) { result.capped = true; break; }
    let cursor: string | undefined;
    let invalid = false, complete = false;
    let match: SwelloPost | null = null;
    const seen = new Set<string>(), postIds = new Set<string>();
    while ((await canContinue()) && result.requests < budget.maxRequests) {
      const client = new SwelloClient({ ...config, timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())) });
      result.requests++;
      const page = await client.posts({ status: "all", limit: 500, ...(cursor ? { cursor } : {}) });
      if (!(await canContinue())) break;
      for (const post of page.data.posts) {
        if (postIds.has(post.id)) invalid = true;
        postIds.add(post.id);
        if (rowReference(post) !== operation.clientReference) continue;
        // Two rows for a reference this integration mints per single-account
        // operation is a shape we do not understand. Never pick one of them.
        if (match) invalid = true;
        match = post;
      }
      // The reference is minted locally and used once, so the first page that
      // carries it settles this operation; later history is not audited.
      if (match || !page.data.has_more) { complete = true; break; }
      const next = page.data.next_cursor;
      if (!next || seen.has(next)) { invalid = true; break; }
      seen.add(next); cursor = next;
    }
    if (!complete && !invalid) result.capped = true;
    result.checked++;
    // Every identifier the receipt needs must come from the referenced row
    // itself. A missing or contradicting one leaves the operation UNRESOLVED.
    const identified = complete && !invalid && match
      && match.platform.toUpperCase() === operation.accountMapping.platform
      && (match.account_id === undefined || match.account_id === operation.remoteAccountId)
      && Number.isInteger(match.content_id) && (match.content_id ?? 0) >= 1 && (match.content_id ?? 0) <= 2_147_483_647
      && match.id.trim().length > 0 ? match : null;
    // Identity first, then the row's own verdict. Only the provider saying the
    // post is live or on its way is proof of an accepted schedule.
    const acceptance = identified ? swelloRemotePostAcceptance(identified.status) : null;
    const proven = acceptance === "ACCEPTED" || acceptance === "PUBLISHED" ? identified : null;
    if (!(await canContinue())) { result.capped = true; break; }
    const outcome = await prisma.$transaction(async tx => {
      if (!(await canContinue())) return "unresolved";
      // Same parent order as import/journal. Provider I/O finished before locks.
      let scoped = true;
      try {
        const mapping = await lockSwelloOperationScopeInTx(tx, operation.scheduledPostId, operation.accountMappingId, operation.scheduledPost.userId);
        if (mapping.platform !== operation.accountMapping.platform || mapping.remoteAccountId !== operation.remoteAccountId) scoped = false;
      }
      catch (error) { if (error instanceof SwelloJournalRefusal && error.reason === "SCOPE_CHANGED") scoped = false; else throw error; }
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${operation.id} FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: operation.id } });
      if (!(await canContinue())) return "unresolved";
      if (!current || current.state !== "UNKNOWN" || current.version !== operation.version || current.clientReference !== operation.clientReference || current.remoteAccountId !== operation.remoteAccountId || current.remoteContentId !== null || current.remotePostId !== null) return "stale";
      if (scoped && proven) {
        const receipt = await confirmSwelloScheduleReceiptInTx(tx, { operationId: current.id, clientReference: current.clientReference, remoteAccountId: current.remoteAccountId, remoteContentId: proven.content_id!, remotePostId: proven.id, observationPath: "RECEIPT_RECONCILED_REFERENCE" }, clock(), canContinue);
        return receipt.state === "RECEIPT_CONFIRMED" ? "confirmed" : "unresolved";
      }
      // Our own reference, on a row the provider says is not going out. This is
      // the outcome and the evidence — never a receipt, never REFUSED, never a
      // resend and never a refund (that decision is an unbuilt owner ruling).
      if (scoped && identified && acceptance === "NOT_ACCEPTED") {
        await tx.swelloOperation.update({ where: { id: current.id }, data: { remoteStatus: identified.status, remoteObservedAt: clock(), updatedAt: clock(), version: { increment: 1 } } });
        return "contradicted";
      }
      // Rotate unresolved checks so one permanently lost operation cannot
      // starve later ones. Never extend firstAttemptAt, lease or replay window,
      // and never move the row toward REFUSED on absence alone.
      await tx.swelloOperation.update({ where: { id: current.id }, data: { updatedAt: clock(), version: { increment: 1 } } });
      return "unresolved";
    }, txOptions);
    result[outcome]++;
  }
  return result;
}
