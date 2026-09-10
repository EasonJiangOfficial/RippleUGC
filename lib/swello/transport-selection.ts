import type { Prisma } from "@prisma/client";

/** Selected but not yet authorized. All legacy paths reject non-null owners. */
export const SWELLO_PENDING_TRANSPORT = "SWELLO_PENDING";

/**
 * ⛳ THE ONE GATE ON WRITING `SWELLO_PENDING`. Every write of that marker now
 * goes through this file, and this file asks exactly one question.
 *
 * ⚠️ IT USED TO BE POSSIBLE TO STAMP AN UNDELIVERABLE ROW, and the cost was
 * total. A persisted `swelloUseAccountDefaults` consent selected Swello with
 * dispatch OFF; the marker is then refused by legacy publishing
 * (`publish-transport.ts:2-8` — non-null is not legacy), answered `DISABLED` by
 * `submitReadySwelloPost` (`ready-post.ts:28`), invisible to
 * `recoverSwelloIntents` (`recover-intents.ts:24-27` scans committed INTENTs,
 * and with dispatch off no operation was ever authorized), and excluded from
 * every legacy sweep by `publishTransport: null`. The post published NOWHERE,
 * nothing swept it, and `lib/scheduling/create.ts` skipped its creation charge,
 * so it died unbilled as well.
 *
 * Consent NAMES a transport; it cannot CREATE one. With dispatch off the
 * consent stays persisted on the PostTarget rows untouched — nothing is erased,
 * and the row selects Swello the first time anything re-selects it after the
 * flag is on.
 *
 * ⚠️ THIS IS THE FLAG ONLY, NOT `swelloScheduleDispatchConfig()` — READ BEFORE
 * TIGHTENING. The deliverer's real predicate is `swelloScheduleDispatchConfig()`
 * (`config.ts:36-39`), which ALSO requires `SWELLO_API_KEY`; a deployment with
 * the flag on and no key still strands a row exactly like the bug above, and
 * `__tests__/qa/swello/drive-consent.db.test.ts:110` pins that a missing key
 * keeps the row owned today. Using the config here is the stricter and more
 * correct gate, but it is NOT a drop-in: every caller pre-checks the FLAG alone
 * (`lib/scheduling/enqueue.ts:195`, `app/api/posts/[id]/route.ts:5257`), and
 * three tests in `app/api/posts/[id]/__tests__/reschedule-handoff-downgrade.test.ts`
 * (the `describe` at :365 sets the flag and no key) pin flag-only selection.
 * Tightening this one line is the whole change; moving those callers and tests
 * with it is the rest, and it belongs to whoever owns them.
 */
export function canSelectSwelloTransport(): boolean {
  return process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED === "true";
}

/** Called inside creation's transaction or an enqueue-owned transaction before
 * any legacy handoff. Selection is based on persisted mappings, never handles
 * supplied by a request. Partial mappings select Swello too, then authorization
 * refuses the incomplete set rather than quietly sending it through a legacy rail.
 */
export async function selectSwelloTransportInTx(
  tx: Prisma.TransactionClient,
  input: { scheduledPostId: string; userId: string },
): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: {
    userId: true, premiumRail: true, status: true, publishTransport: true, publishJobId: true, publishHandoff: true,
  } });
  if (!post || post.userId !== input.userId) return false;
  // Ownership of an ALREADY-stamped row is reported as it is persisted, gate or
  // no gate: a row mid-flight on the Swello transport must keep excluding every
  // legacy rail even if dispatch is turned off under it. The gate below governs
  // only whether a NEW row may be stamped.
  if (post.publishTransport !== null) return post.publishTransport === SWELLO_PENDING_TRANSPORT || post.publishTransport === "SWELLO";
  if (!canSelectSwelloTransport()) return false;
  if (!post.premiumRail || post.status !== "SCHEDULED" || post.publishJobId || post.publishHandoff) return false;
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: input.scheduledPostId }, select: { connectedAccountId: true, swelloUseAccountDefaults: true } });
  if (!targets.length) return false;
  const explicitlySwello = targets.some(target => target.swelloUseAccountDefaults === true);
  // Losing a mapping blocks later authorization; it never grants a fallback to
  // another service.
  const mapped = await tx.swelloAccountMapping.findFirst({ where: { connectedAccountId: { in: targets.map(target => target.connectedAccountId) } }, select: { id: true } });
  if (!mapped && !explicitlySwello) return false;
  await tx.scheduledPost.update({ where: { id: input.scheduledPostId, publishTransport: null }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } });
  return true;
}

/**
 * Drive auto-import reservation — the SAME marker, the SAME gate, the SAME
 * compare-and-set, for the one case `selectSwelloTransportInTx` cannot express.
 *
 * A watch folder carries its own persisted `swelloUseAccountDefaults`, and
 * `buildDriveTargetSeeds` can only put that consent on TIKTOK seeds. So a
 * consenting folder whose accounts are non-TikTok, disconnected, or whose row is
 * still held for approval has consent that no PostTarget row carries — the
 * signal `selectSwelloTransportInTx` reads. Drive therefore reserves the
 * transport from the folder, so a later folder edit cannot erase the intent.
 *
 * ⚠️ THIS IS NOT A SECOND GATE. It exists because the CONSENT SOURCE differs,
 * not because the rule does; both Drive sites used to inline the string literal
 * instead, and the poller's inline copy carried no dispatch check at all.
 *
 * Compare-and-set on `publishTransport: null`, so a row this transaction (or
 * `selectSwelloTransportInTx`) already stamped is left exactly as it is.
 * Returns whether THIS call took ownership.
 */
export async function reserveSwelloTransportInTx(
  tx: Prisma.TransactionClient,
  input: { scheduledPostId: string },
): Promise<boolean> {
  if (!canSelectSwelloTransport()) return false;
  const claimed = await tx.scheduledPost.updateMany({
    where: { id: input.scheduledPostId, publishTransport: null },
    data: { publishTransport: SWELLO_PENDING_TRANSPORT },
  });
  return claimed.count === 1;
}
