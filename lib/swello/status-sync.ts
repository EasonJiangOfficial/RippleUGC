import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { swelloSweepConfig, swelloSweepEnabled } from "./config";
import { SwelloError } from "./errors";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { canonicalSwelloRequest } from "./operation-journal";
import { verifySwelloPostRow, type SwelloLocalPostIdentity, type SwelloPost, type SwelloPlatform, type SwelloRowRejection } from "./types";
import { createHash } from "node:crypto";
import { linkSwelloPlatformPostInTx } from "./platform-post-link";

const TX = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const MIN_POLL_MS = 60_000;
/** ⛳ ONE definition of the per-tick ceilings, for BOTH the read and the sweep.
 * The `6` used to be written twice — once in `readSwelloStatusObservation`'s
 * guard and once in `syncSwelloPostStatuses`'s. A disagreement between them was
 * unobservable: the inner `throw` landed in the sweep's own `catch`, which
 * treats everything it catches as a provider read failure, so the row rotated
 * with `STATUS:READ_FAILED` forever and nothing ever said the budget was wrong.
 * The catch below now rethrows anything that is not a `SwelloError`, the same
 * line `lib/swello/metrics-sync.ts` already draws. */
export const SWELLO_STATUS_BUDGET_LIMITS = { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 } as const;
type Budget = { maxOperations: number; maxRequests: number; maxDurationMs: number };
const DEFAULT_BUDGET: Budget = { ...SWELLO_STATUS_BUDGET_LIMITS };
const withinLimit = (value: number, limit: number) => Number.isInteger(value) && value >= 1 && value <= limit;
const digest = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");

/** Only public post paths. Never retain userinfo, fragments, arbitrary paths,
 * redirects, or query credentials from a provider envelope. */
export function safeSwelloPostUrl(raw: string | null, platform: string): string | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    const allowed = platform === "instagram" ? /^(www\.)?instagram\.com$/.test(host) && /^\/(p|reel|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
      : platform === "tiktok" ? /^(www\.)?tiktok\.com$/.test(host) && /^\/@[A-Za-z0-9._-]+\/video\/\d+\/?$/.test(url.pathname)
      : platform === "youtube" ? /^(www\.)?youtube\.com$/.test(host) && (/^\/shorts\/[A-Za-z0-9_-]{11}\/?$/.test(url.pathname) || (url.pathname === "/watch" && /^[A-Za-z0-9_-]{11}$/.test(url.searchParams.get("v") ?? "")))
      : false;
    if (!allowed) return null;
    const video = platform === "youtube" && url.pathname === "/watch" ? url.searchParams.get("v") : null;
    url.search = ""; url.hash = "";
    if (video) url.searchParams.set("v", video);
    return url.toString();
  } catch { return null; }
}

const candidateSelect = {
  id: true, version: true, scheduledPostId: true, accountMappingId: true, clientReference: true,
  remoteAccountId: true, remoteContentId: true, remotePostId: true,
  scheduledPost: { select: { userId: true, campaignId: true } },
  accountMapping: { select: { platform: true, creatorMappingId: true, connectedAccountId: true } },
} as const;
type Candidate = Prisma.SwelloOperationGetPayload<{ select: typeof candidateSelect }>;

async function persistObservation(candidate: Candidate, observation: SwelloPost | null, checkedAt: Date, observedAt: Date, providerCooldown = false, readReason = "UNKNOWN") {
  // Diagnostic only. It records which observation path ran, never authorizes
  // one: an unresolved row stays unresolved no matter what it says.
  const syncReason = `STATUS:${readReason}`.slice(0, 200);
  return prisma.$transaction(async tx => {
    const uid = candidate.scheduledPost.userId, cid = candidate.scheduledPost.campaignId;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
    if (cid) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${cid} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${candidate.scheduledPostId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${candidate.scheduledPostId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${candidate.scheduledPostId} ORDER BY id FOR UPDATE`;
    const op = await tx.swelloOperation.findUnique({ where: { id: candidate.id } });
    // Rate limiting is provider-wide, not observation identity proof. Keep its
    // deadline even if another writer advanced this operation's version while
    // HTTP was in flight. Only bookkeeping changes; stale facts stay untouched.
    if (providerCooldown && op && op.scheduledPostId === candidate.scheduledPostId && op.action === "SCHEDULE") {
      if (!op.statusCheckedAt || op.statusCheckedAt < checkedAt) await tx.swelloOperation.update({ where: { id: op.id }, data: { statusCheckedAt: checkedAt, syncReason, version: { increment: 1 } } });
      return op.version === candidate.version ? "unresolved" as const : "stale" as const;
    }
    if (!op || op.scheduledPostId !== candidate.scheduledPostId || op.accountMappingId !== candidate.accountMappingId || op.version !== candidate.version || op.state !== "RECEIPT_CONFIRMED" || op.action !== "SCHEDULE" || op.remoteAccountId !== candidate.remoteAccountId || op.remoteContentId !== candidate.remoteContentId || op.remotePostId !== candidate.remotePostId || op.clientReference !== candidate.clientReference) return "stale" as const;
    // Rotation is local bookkeeping, not a provider updated_since watermark.
    // It also rotates invalid/unavailable rows so they cannot starve siblings.
    const rotate = async () => {
      await tx.swelloOperation.update({ where: { id: op.id }, data: { statusCheckedAt: checkedAt, syncReason, version: { increment: 1 } } });
      return "unresolved" as const;
    };
    if (!observation) return rotate();
    const post = await tx.scheduledPost.findUnique({ where: { id: candidate.scheduledPostId } });
    const campaign = cid ? await tx.campaign.findUnique({ where: { id: cid }, select: { userId: true } }) : null;
    if (!post || post.userId !== uid || post.campaignId !== cid || campaign?.userId !== uid || post.publishTransport !== "SWELLO" || post.publishJobId || post.publishHandoff || ["CANCELLED", "REJECTED"].includes(post.status)) return rotate();
    const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
    if (!stamp || stamp.source.userId !== uid || stamp.source.campaignId !== cid || stamp.source.scheduledPostId !== post.id || !stamp.operationIds.includes(op.id) || stamp.operationHashes[op.id] !== op.requestHash || digest(op.requestBody) !== op.requestHash) return rotate();
    const source = stamp.source.targets.find(row => row.accountMappingId === op.accountMappingId);
    const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id } });
    if (!source || targets.length !== stamp.source.targets.length || targets.some(target => !stamp.source.targets.some(row => row.targetId === target.id && row.connectedAccountId === target.connectedAccountId))) return rotate();
    const target = targets.find(row => row.id === source.targetId)!;
    if ((target.providerPostId && target.providerPostId !== op.remotePostId) || (target.platformPostId && target.providerPostId !== op.remotePostId)) return rotate();
    if (source.connectedAccountId !== candidate.accountMapping.connectedAccountId || source.remoteAccountId !== op.remoteAccountId || source.platform !== candidate.accountMapping.platform) return rotate();
    await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${candidate.accountMapping.creatorMappingId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${source.connectedAccountId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${op.accountMappingId} FOR UPDATE`;
    const mapping = await tx.swelloAccountMapping.findUnique({ where: { id: op.accountMappingId }, include: { creatorMapping: true, connectedAccount: true } });
    if (!mapping || mapping.creatorMappingId !== candidate.accountMapping.creatorMappingId || mapping.connectedAccountId !== source.connectedAccountId || mapping.remoteAccountId !== op.remoteAccountId || mapping.platform !== source.platform || mapping.creatorMapping.creatorUserId !== uid || mapping.creatorMapping.campaignId !== cid || mapping.connectedAccount?.userId !== uid || mapping.connectedAccount.campaignId !== cid || mapping.connectedAccount.platform !== source.platform || mapping.connectedAccount.provider !== "PARTNER" || mapping.connectedAccount.providerAccountId !== String(op.remoteAccountId) || mapping.connectedAccount.platformUserId !== `partner:swello:${op.remoteAccountId}`) return rotate();
    const cancels = await tx.swelloOperation.findMany({ where: { scheduledPostId: post.id, accountMappingId: op.accountMappingId, action: { not: "SCHEDULE" } } });
    if (cancels.some(row => row.action !== "CANCEL" || !["CANCEL_LOCKED", "CANCEL_UNCHANGED"].includes(row.state))) return rotate();
    // A terminal local result is stronger than an older remote read. Pending
    // cancellation likewise never becomes publication or a money decision.
    if (target.status === "CANCELLED" || (target.status === "PUBLISHED" && observation.status !== "posted") || (op.remoteStatus === "posted" && observation.status !== "posted")) return rotate();
    if (observation.status === "posted" && !observation.posted_at) return rotate();
    const publishedAt = observation.posted_at ? new Date(observation.posted_at) : null;
    if (publishedAt && (publishedAt > observedAt || (op.remotePostedAt && op.remotePostedAt.getTime() !== publishedAt.getTime()) || (target.publishedAt && target.publishedAt.getTime() !== publishedAt.getTime()))) return rotate();
    const url = safeSwelloPostUrl(observation.url, observation.platform);
    await tx.swelloOperation.update({ where: { id: op.id }, data: {
      remoteStatus: observation.status, ...(url ? { remoteUrl: url } : {}),
      ...(publishedAt ? { remotePostedAt: publishedAt } : {}),
      // Preserve the first terminal observation to bound missing-link retries.
      remoteObservedAt: op.remoteStatus === "posted" && op.remoteObservedAt ? op.remoteObservedAt : observedAt,
      statusCheckedAt: checkedAt, syncReason, version: { increment: 1 },
    } });
    if (["SCHEDULED", "PUBLISHING", "FAILED"].includes(target.status) && observation.status === "posted") {
      await tx.postTarget.update({ where: { id: target.id }, data: { status: "PUBLISHED", publishedAt, providerPostId: op.remotePostId } });
    } else if (["SCHEDULED", "PUBLISHING"].includes(target.status) && observation.status === "failed") {
      await tx.postTarget.update({ where: { id: target.id }, data: { status: "FAILED" } });
    }
    const freshTargets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id }, select: { status: true } });
    const terminal = freshTargets.every(row => ["PUBLISHED", "FAILED", "CANCELLED"].includes(row.status));
    if (terminal && post.status !== "PUBLISHED") {
      const published = freshTargets.filter(row => row.status === "PUBLISHED").length;
      const status = published === freshTargets.length ? "PUBLISHED" : published > 0 ? "PARTIALLY_PUBLISHED" : "FAILED";
      // All-cancelled is owned exclusively by the cancellation/refund flow.
      if (freshTargets.some(row => row.status !== "CANCELLED")) await tx.scheduledPost.update({ where: { id: post.id }, data: { status } });
    }
    if (observation.status === "posted") {
      // The public-link step has its own unpromised dependency (a usable public
      // `url` on the row). Record why it did not link instead of leaving a
      // published post silently unlinked.
      const link: { reason: string | null } = { reason: null };
      const linked = await linkSwelloPlatformPostInTx(tx, op.id, op.version + 1, code => { link.reason = code; });
      if (!linked && link.reason) await tx.swelloOperation.update({ where: { id: op.id }, data: { syncReason: `${syncReason}/LINK:${link.reason}`.slice(0, 200) } });
    }
    return "applied" as const;
  }, TX);
}

/** ── Degraded read paths ───────────────────────────────────────────────────
 * The 2026-09-10 contract correction says the supplied exports do NOT promise
 * `client_reference` GET filtering. We still send it (it costs nothing and the
 * partner may honour it), but the client verifies every returned row itself and
 * records which of these it actually got. Without this, a silently ignored
 * filter is byte-identical to "no matching posts": the scan reads as "nothing
 * to do" while nothing is ever resolved. */
export type SwelloStatusReadReason =
  /** The verified row was found, and no foreign row proved the filter was
   * ignored. NOT a claim that it was applied — see `filterIgnored`. */
  | "MATCH_FILTER_UNPROVEN"
  /** Filter PROVEN ignored (foreign rows came back); found by client verification. */
  | "MATCH_UNFILTERED"
  /** No such post in what came back, and no foreign row proved the filter was
   * ignored. The weakest of the negatives: it cannot tell a genuinely empty
   * result from a filtered one. */
  | "NO_MATCH_FILTER_UNPROVEN"
  /** Filter NOT honoured; whole feed observed and our post is not in it. */
  | "NO_MATCH_UNFILTERED"
  /** Filter NOT honoured and the request budget ran out first. This is NOT
   * "nothing to do": we never saw enough of the feed to say anything. */
  | "UNFILTERED_SCAN_INCOMPLETE"
  /** Filter apparently honoured but the page budget ran out mid-pagination. */
  | "SCAN_INCOMPLETE"
  /** A row claimed our post id and contradicted a confirmed identifier. */
  | "ROW_REJECTED"
  /** ONE PAGE repeated a post id: that page is not a trustworthy exact lookup. */
  | "DUPLICATE_ROW"
  /** A later page re-emitted a row an earlier page already had. A live feed
   * gains rows while it is paginated, so this is NOT a contract violation and
   * never fatal — but the window moved, so a row could have slid from page 2
   * to page 1 after page 1 was read and never been seen. Absence from a scan
   * like that is not absence from the feed. */
  | "FEED_SHIFTED"
  /** has_more with a missing or repeated cursor. */
  | "PAGINATION_UNUSABLE"
  /** Shutdown, flag flip or config loss between pages. */
  | "STOPPED";

export interface SwelloStatusReadResult {
  requests: number;
  /** Only ever set when the whole filtered/unfiltered scan completed with no
   * rejected row. Never a partial-scan guess. */
  observation: SwelloPost | null;
  complete: boolean;
  invalid: boolean;
  stopped: boolean;
  /** True only once a row for ANOTHER post comes back: that row is PROOF the
   * server did not apply the `client_reference` filter we asked for. False is
   * the ABSENCE of that proof and nothing more — a feed holding only our post,
   * or no posts at all, is byte-identical whether the filter ran or not, so
   * this field must never be read as "the filter was honoured". */
  filterIgnored: boolean;
  reason: SwelloStatusReadReason;
  rejection: SwelloRowRejection | null;
}

const WIRE_PLATFORMS: readonly string[] = ["instagram", "tiktok", "youtube", "facebook"];

/** One bounded exact-reference read, with an explicit fallback for a filter the
 * partner never promised. Foreign rows no longer poison the read (under the
 * corrected contract they are the EXPECTED result of an ignored filter, and
 * refusing on them means status never resolves and never says why); a row that
 * contradicts a confirmed identifier still stops everything, and a match is
 * still only accepted from a fully observed scan. */
export async function readSwelloStatusObservation(input: {
  /** Async: the gate is `SiteSettings.swelloEnabled`, a database read. Asked
   * immediately before EVERY page request, so a switch flipped off mid-scan
   * stops the next page instead of finishing the scan. */
  clientFor: () => Promise<Pick<SwelloClient, "posts"> | null>;
  identity: SwelloLocalPostIdentity;
  deadline: number;
  maxRequests: number;
  onRequest?: () => void;
}): Promise<SwelloStatusReadResult> {
  if (!withinLimit(input.maxRequests, SWELLO_STATUS_BUDGET_LIMITS.maxRequests) || !Number.isFinite(input.deadline)) throw new Error("Invalid status read budget");
  let match: SwelloPost | null = null, complete = false, invalid = false, stopped = false, filterIgnored = false;
  let rejection: SwelloRowRejection | null = null;
  let duplicate = false, pagination = false, shifted = false;
  let requests = 0, cursor: string | undefined;
  const cursors = new Set<string>(), seen = new Set<string>();
  // The platform filter comes from the older supplied Posts export and is
  // already relied on by the metrics read. Narrowing costs nothing when the
  // reference filter works and shrinks the fallback scan when it does not.
  const wire = input.identity.platform.toLowerCase();
  const platform = WIRE_PLATFORMS.includes(wire) ? ([wire] as SwelloPlatform[]) : undefined;
  while (Date.now() < input.deadline && requests < input.maxRequests) {
    const client = await input.clientFor();
    if (!client) { stopped = true; break; }
    requests++;
    input.onRequest?.();
    const page = await client.posts({ client_reference: input.identity.clientReference, status: "all", limit: 500, ...(platform ? { platform } : {}), ...(cursor ? { cursor } : {}) });
    // Duplicate detection is PER PAGE. `seen` used to be one set for the whole
    // scan, so an ordinary cross-page repeat — six pages of five hundred rows
    // against a feed that is still being written to — latched the candidate
    // into DUPLICATE_ROW on that tick and every tick after it. Inside one page
    // a repeated id is still the provider contradicting itself; across pages it
    // is just a feed that moved, and it costs the scan its right to say "not
    // there", not its right to exist.
    const pageIds = new Set<string>();
    for (const row of page.data.posts) {
      if (pageIds.has(row.id)) { invalid = true; duplicate = true; }
      else if (seen.has(row.id)) shifted = true;
      pageIds.add(row.id); seen.add(row.id);
      const verdict = verifySwelloPostRow(row, input.identity);
      if (verdict.kind === "MATCH") match = row;
      else if (verdict.kind === "FOREIGN") filterIgnored = true;
      else { invalid = true; rejection ??= verdict.reason; }
    }
    if (!page.data.has_more) { complete = true; break; }
    const next = page.data.next_cursor;
    if (!next || cursors.has(next)) { invalid = true; pagination = true; break; }
    cursors.add(next); cursor = next;
  }
  // A found row is verified against five identifiers, so a shifted window does
  // not weaken it; an ABSENCE from a shifted window proves nothing at all.
  const reason: SwelloStatusReadReason = duplicate ? "DUPLICATE_ROW"
    : pagination ? "PAGINATION_UNUSABLE"
    : rejection ? "ROW_REJECTED"
    : stopped ? "STOPPED"
    : !complete ? (filterIgnored ? "UNFILTERED_SCAN_INCOMPLETE" : "SCAN_INCOMPLETE")
    : match ? (filterIgnored ? "MATCH_UNFILTERED" : "MATCH_FILTER_UNPROVEN")
    : shifted ? "FEED_SHIFTED"
    : filterIgnored ? "NO_MATCH_UNFILTERED" : "NO_MATCH_FILTER_UNPROVEN";
  return { requests, observation: complete && !invalid ? match : null, complete, invalid, stopped, filterIgnored, reason, rejection };
}

/** Bounded exact-reference polling; no shared changed-feed watermark needed.
 * No remote writes, notification, credit, metrics or earnings mutation.
 * Existing PlatformPost identity links may be attached without changing facts. */
export async function syncSwelloPostStatuses(dependencies: { fetch?: typeof fetch; shouldContinue?: () => boolean | Promise<boolean> } = {}, budget: Budget = DEFAULT_BUDGET) {
  const result = { checked: 0, applied: 0, unresolved: 0, stale: 0, requests: 0, capped: false };
  // ⛳ ONE ADMIN KILL SWITCH, NOT `SWELLO_STATUS_SYNC_ENABLED` (owner
  // 2026-09-11). Cached read: this sweep is read-only — bounded provider GETs
  // and observation writes — so it does not pay for the freshness the dispatch
  // money seam takes. A thrown settings read answers OFF (getSwelloEnabled).
  if ((await dependencies.shouldContinue?.()) === false) return result;
  const config = await swelloSweepConfig();
  if (!config) return result;
  if (!withinLimit(budget.maxOperations, SWELLO_STATUS_BUDGET_LIMITS.maxOperations) || !withinLimit(budget.maxRequests, SWELLO_STATUS_BUDGET_LIMITS.maxRequests) || !withinLimit(budget.maxDurationMs, SWELLO_STATUS_BUDGET_LIMITS.maxDurationMs)) throw new Error("Invalid status sync budget");
  const deadline = Date.now() + budget.maxDurationMs;
  const candidates = await prisma.$transaction(async tx => {
    // A future checkedAt is a durable provider-wide Retry-After deadline, not
    // normal fairness rotation (which is always <= now). Check it before every
    // batch, including after restart, so untouched siblings cannot bypass it.
    if (await tx.swelloOperation.findFirst({ where: { action: "SCHEDULE", statusCheckedAt: { gt: new Date() } }, select: { id: true } })) return [];
    return tx.swelloOperation.findMany({ where: {
    action: "SCHEDULE", state: "RECEIPT_CONFIRMED", firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null },
    AND: [
      { OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: new Date(Date.now() - MIN_POLL_MS) } }] },
      // Terminal facts leave the scan. A missing public link gets at most one
      // day of bounded followups; metrics do not justify polling this forever.
      { OR: [{ remoteStatus: null }, { remoteStatus: { notIn: ["posted", "failed"] } }, { remoteStatus: "posted", remoteUrl: null, remoteObservedAt: { gte: new Date(Date.now() - 86_400_000) } }] },
    ],
    }, select: candidateSelect, orderBy: [{ statusCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: budget.maxOperations + 1 });
  }, TX);
  result.capped = candidates.length > budget.maxOperations;
  const batch = candidates.slice(0, budget.maxOperations);
  for (let index = 0; index < batch.length; index++) {
    const candidate = batch[index];
    if (Date.now() >= deadline || result.requests >= budget.maxRequests || !(await swelloSweepEnabled()) || (await dependencies.shouldContinue?.()) === false) { result.capped = true; break; }
    // ⛳ FAIR SHARE. `budget.maxRequests` is the PROVIDER ceiling for the whole
    // tick, not this row's allowance. Handed the remaining budget outright, a
    // candidate whose unfiltered fallback paginates spends every request in the
    // tick and no sibling is looked at at all. Rotation by `statusCheckedAt`
    // does reach them on later ticks — this is fairness inside a tick, not
    // starvation across them — but a tick that can afford six reads should not
    // spend all six on one row. The share is what is left divided by the rows
    // still to try, so a lone candidate still gets the whole ceiling and a
    // candidate that finishes in one request hands its unused share onward.
    const remaining = budget.maxRequests - result.requests;
    const share = Math.max(1, Math.floor(remaining / (batch.length - index)));
    let read: SwelloStatusReadResult | null = null, stop = false, providerCooldown = false;
    let reason: string = "READ_FAILED";
    let checkedAt = new Date();
    try {
      read = await readSwelloStatusObservation({
        clientFor: async () => {
          // Re-asked before EVERY page, switch included: with the switch off no
          // client exists, so there is no object a page request could be made on.
          const pageConfig = await swelloSweepConfig();
          if (!pageConfig || (await dependencies.shouldContinue?.()) === false) return null;
          return new SwelloClient({ ...pageConfig, timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())) }, dependencies);
        },
        identity: { clientReference: candidate.clientReference, platform: candidate.accountMapping.platform, remotePostId: candidate.remotePostId!, remoteAccountId: candidate.remoteAccountId, remoteContentId: candidate.remoteContentId! },
        deadline, maxRequests: share,
        onRequest: () => { result.requests++; },
      });
      reason = read.rejection ? `${read.reason}:${read.rejection}` : read.reason;
      stop = read.stopped;
    } catch (error) {
      // A PROVIDER failure rotates the row and the sweep carries on. Anything
      // else — a budget invariant, a client bug — is ours, and laundering it
      // into `STATUS:READ_FAILED` is how a broken sweep looks like a flaky
      // partner forever. Same line metrics-sync.ts draws.
      if (!(error instanceof SwelloError)) throw error;
      if (error.status === 429 || error.retryAfterMs !== null) {
        providerCooldown = true;
        reason = "PROVIDER_COOLDOWN";
        const delay = error.retryAfterMs !== null && Number.isFinite(error.retryAfterMs) ? Math.max(0, error.retryAfterMs) : 300_000;
        checkedAt = new Date(Math.min(8_640_000_000_000_000, Date.now() + delay));
        stop = true;
      }
    }
    result.checked++;
    result[await persistObservation(candidate, read?.observation ?? null, checkedAt, new Date(), providerCooldown, reason)]++;
    if (read && !read.complete && !read.invalid) result.capped = true;
    if (stop) { result.capped = true; break; }
  }
  return result;
}
