import type { Prisma } from "@prisma/client";
import { swelloScheduleDispatchConfig } from "./config";

/** Selected but not yet authorized. All legacy paths reject non-null owners. */
export const SWELLO_PENDING_TRANSPORT = "SWELLO_PENDING";

/**
 * ⛳ THE ONE FENCE EVERY LEGACY RAIL USES. Ownership of a post is
 * `publishTransport` and NOTHING ELSE — see the invariant below. Spread this
 * into any `where` that claims, re-claims or hands off a post on a legacy rail
 * so the question is asked in one spelling, in one place.
 *
 * ⛔ DO NOT ADD `targets: { none: { swelloUseAccountDefaults: true } }` BACK.
 * That clause is what made a consenting row invisible to BOTH rails: Swello
 * refused it (dispatch off) and the legacy sweeps refused it too, so it died
 * silently and unbilled. `lib/swello/__tests__/consent-is-not-ownership.test.ts`
 * fails the build if any legacy claim starts keying off consent again.
 */
export const LEGACY_TRANSPORT_WHERE = Object.freeze({ publishTransport: null });

/**
 * ⛳ CAN SWELLO ACTUALLY DELIVER RIGHT NOW? The single predicate every call site
 * that may select a transport must ask — never the raw env flag, and NEVER
 * "…or a target consents".
 *
 * It is deliberately the SAME config `submitReadySwelloPost` consults
 * (`swelloScheduleDispatchConfig`, i.e. the admin kill switch AND a credential),
 * so "we chose Swello" and "Swello can send" cannot disagree. A switch turned on
 * without a key used to pass this question and fail the next one, which is the
 * same strand by another route.
 *
 * ⛳ IT IS ALSO WHY THIS IS ASYNC NOW, and why it reads the switch FRESH. The
 * gate moved from `process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED` to
 * `SiteSettings.swelloEnabled` (owner 2026-09-11), so the question costs a
 * cached database read instead of a property lookup. Stamping a post
 * `SWELLO_PENDING` is an ownership decision that no legacy rail will ever take
 * back — it is the exact decision commit e56dd3e84 was written about — so it
 * asks the same FRESH question the dispatcher will ask, not a 30 s-old one.
 *
 * ⛳ AND IT FAILS TO *false*. `getSwelloEnabled` swallows a thrown settings read
 * and answers OFF (lib/site-settings.ts), so a database brownout selects the
 * LEGACY rail — a complete, charged, published post — rather than throwing out
 * of a creation transaction or, worse, stamping a rail that cannot deliver.
 */
export async function swelloTransportSelectionEnabled(): Promise<boolean> {
  return (await swelloScheduleDispatchConfig()) !== null;
}

/**
 * Called inside creation's transaction or an enqueue-owned transaction before
 * any legacy handoff. Selection is based on persisted mappings, never handles
 * supplied by a request. Partial mappings select Swello too, then authorization
 * refuses the incomplete set rather than quietly sending it through a legacy rail.
 *
 * ═══ CONSENT IS NOT OWNERSHIP (2026-09-10) ════════════════════════════════
 * `PostTarget.swelloUseAccountDefaults` is the creator saying *"post this with
 * my Swello account defaults when Swello posts it"*. It is a PREFERENCE about
 * settings, and it does not appear in this function at all any more.
 *
 * It used to. Consent alone both skipped the dispatch gate and stood in for a
 * missing account mapping, so a consenting post was stamped `SWELLO_PENDING`
 * in an environment where Swello could not send anything. `publish-transport.ts`
 * then refused it on every legacy rail, `ready-post.ts` answered DISABLED, and
 * nothing swept it: the post died silently, and (because creation deferred its
 * charge to an authorization that never ran) unbilled.
 *
 * So: `publishTransport` is the SINGLE SOURCE OF TRUTH for who owns a post,
 * this function is the only place a post may acquire that ownership, and it may
 * only hand it to Swello when Swello can actually deliver. Everything a
 * consenting post carries — its consent included — is preserved for the day
 * dispatch is enabled; until then the post is an ordinary legacy post, charged
 * and published like one.
 */
export async function selectSwelloTransportInTx(
  tx: Prisma.TransactionClient,
  input: { scheduledPostId: string; userId: string },
): Promise<boolean> {
  // ⛳ THE GATE IS READ BEFORE ANY ROW LOCK, AND THAT ORDERING IS THE POINT.
  //
  // This used to be `process.env` — free, synchronous, and connection-less — so
  // asking it in the middle of the locked section cost nothing. It is a
  // SiteSettings read now, which on a cache miss acquires a SECOND POOLED
  // CONNECTION. Asking it after the `FOR UPDATE` below meant holding a row lock
  // on this transaction's connection while waiting for another one out of the
  // same pool: under saturation every connection can end up holding a lock and
  // waiting for a peer that will never be freed.
  //
  // Read first, lock second. `getSiteSettings` caches for 30 s, so this is
  // usually not a query at all.
  //
  // ⚠️ IT CANNOT MOVE FURTHER DOWN, AND IT DOES NOT NEED TO MOVE FURTHER UP.
  // The ownership answer below (`publishTransport !== null`) must still be read
  // under the lock and must still be returned even when the switch is OFF — a
  // post already stamped mid-flight is owned by Swello whatever the switch says
  // now, and reporting otherwise would hand a live Swello post to a legacy rail.
  //
  // The cost of reading marginally early is a microsecond window in which an
  // operator flips the switch OFF between this read and the stamp. That post is
  // caught downstream: `dispatchSwelloSchedule` re-gates FRESH immediately
  // before sending, so it is stamped-but-never-sent, which is the same state as
  // any post awaiting dispatch.
  const selectionEnabled = await swelloTransportSelectionEnabled();
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: {
    userId: true, premiumRail: true, status: true, publishTransport: true, publishJobId: true, publishHandoff: true,
  } });
  if (!post || post.userId !== input.userId) return false;
  if (post.publishTransport !== null) return post.publishTransport === SWELLO_PENDING_TRANSPORT || post.publishTransport === "SWELLO";
  // Nothing may be selected while Swello cannot send. A post that stays here is
  // a complete legacy post, not a deferred Swello one. (Read above the lock —
  // see the note at the top of this function.)
  if (!selectionEnabled) return false;
  if (!post.premiumRail || post.status !== "SCHEDULED" || post.publishJobId || post.publishHandoff) return false;
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: input.scheduledPostId }, select: { connectedAccountId: true } });
  if (!targets.length) return false;
  // A mapping is the delivery address. Losing one blocks later authorization;
  // its absence never grants a fallback to another service, and consent has
  // never been an address.
  const mapped = await tx.swelloAccountMapping.findFirst({ where: { connectedAccountId: { in: targets.map(target => target.connectedAccountId) } }, select: { id: true } });
  if (!mapped) return false;
  await tx.scheduledPost.update({ where: { id: input.scheduledPostId, publishTransport: null }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } });
  return true;
}
