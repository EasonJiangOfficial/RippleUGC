import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { refundableCredits, refundCreditsInTx } from "@/lib/credits/refund";
import { debitCreditsInTx, isCreditExempt } from "@/lib/credits/debit";
import { creditSpendRefusal } from "@/lib/credits/kill-switch";
import { PREMIUM_POST_CREDITS, SCHEDULED_POST_REF_TYPE, premiumPostChargeState } from "@/lib/scheduling/hooks";
import { buildSwelloBillingAllocation, readSwelloBillingAllocation, swelloBillingSchema, swelloShareRefundsInTx, swelloTrialReelRefundKey, type SwelloBillingAllocation } from "./billing-allocation";
import { billableBoostedTargetCount } from "./free-platforms";
import { swelloRefusalCopy, swelloRefusalCopyNoCredits } from "./refusal-copy";
import { canonicalSwelloRequest, prepareSwelloOperationInTx } from "./operation-journal";
import { buildSwelloScheduleSnapshotInTx, SWELLO_SOURCE_KIND } from "./schedule-snapshot";
import { isPostVideoOwner } from "./post-video-owner";
import { swelloScheduleDispatchConfig } from "./config";
import { validateSwelloScheduleInput } from "./client";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";
import { currentSwelloScheduleGroup, isDeadSwelloSchedule, isRefusedTrialReelSchedule } from "./errors";
import { BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { SWELLO_MEDIA_LIFETIME_SECONDS as MEDIA_LIFETIME_SECONDS, swelloStoredMediaUrl } from "./media-url";
import { inheritBoostedFacebookCrosspostForNewTargets } from "@/lib/connected-account/boosted-facebook-crosspost";

export const SWELLO_AUTHORIZATION_KIND = "ripple-swello-authorized-v1";
export const SWELLO_MEDIA_MIN_REMAINING_MS = 60_000;
const MAX_MEDIA_BYTES = BigInt(512 * 1_024 * 1_024);
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
type Source = Awaited<ReturnType<typeof buildSwelloScheduleSnapshotInTx>> & { caption: string };
export interface SwelloScheduleAuthorization {
  kind: typeof SWELLO_AUTHORIZATION_KIND;
  groupId: string;
  revision: number;
  source: Source;
  sourceHash: string;
  expectedOperationCount: number;
  operationIds: string[];
  operationHashes: Record<string, string>;
  media: { issuedAt: string; expiresAt: string; sourceHash: string };
  /** Funded: bound to the user's credit account. Exempt: a credit-exempt user
   * (lib/credits/debit.ts check 0a) is never debited, so the stamp requires 0
   * and binds no account. An exempt user whose post was PARTLY funded before
   * the exemption keeps that funding: `required` is what is really held, the
   * stamp binds the account it is held in, and a cancel refunds exactly that.
   * `charged`/`refunded` are this post's ledger totals either way. */
  credit:
    | { exempt?: undefined; accountId: string; required: number; charged: number; refunded: number; billing?: SwelloBillingAllocation }
    | { exempt: true; accountId?: string; required: number; charged: number; refunded: number; billing?: undefined };
}
/** This post's ledger totals for a user who has no credit account. */
export const NO_SWELLO_FUNDING = { chargedCredits: 0, alreadyRefundedCredits: 0, refundableCredits: 0 } as const;
export class SwelloAuthorizationRefusal extends Error {
  constructor(readonly reason: "DISABLED" | "INVALID_INPUT" | "LEAD_TIME" | "SOURCE_CHANGED" | "TRANSPORT_OWNED" | "PRIOR_OPERATION" | "MEDIA_EXPIRED" | "CREDIT_REFUSED" | "FUNDING_CHANGED") {
    super(`Swello authorization refused: ${reason}`);
  }
}
const refuse = (reason: SwelloAuthorizationRefusal["reason"]): never => { throw new SwelloAuthorizationRefusal(reason); };

/** ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21: "disable the credits system
 * except for editing"). The PREMIUM_POST debit below is never reached again:
 * this refuses before any read, write or debit, whatever SWELLO_* env says, so
 * turning dispatch back on cannot re-arm a charge. */
const SWELLO_POSTING_RETIRED: boolean = true;

/** The producer and lease guard must agree on every provider payload field. */
export function buildAuthorizedSwelloScheduleBody(source: Pick<Source, "caption" | "scheduledAt">, target: Source["targets"][number], videoUrl: string) {
  const { client_reference: _reference, ...body } = validateSwelloScheduleInput({
    accounts: [target.remoteAccountId], caption: source.caption, scheduled_for: source.scheduledAt,
    video_url: videoUrl, ...(target.title !== undefined ? { title: target.title } : {}),
    ...(target.platform === "TIKTOK" && target.soundUrl !== undefined ? { sound_url: target.soundUrl } : {}),
    ...(target.platform === "INSTAGRAM" && typeof target.facebookCrosspost === "boolean" ? { facebook_crosspost: target.facebookCrosspost } : {}),
    // D8: only true is ever sent, so every body without a trial reel (and its
    // hash) is byte-identical to before.
    ...(target.platform === "INSTAGRAM" && target.trialReel === true ? { trial_reel: true as const } : {}),
    client_reference: "internal-authorization-validation",
  });
  return body;
}

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const authorizationSchema = z.object({
  kind: z.literal(SWELLO_AUTHORIZATION_KIND), groupId: z.string().uuid(), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  source: z.custom<Source>(v => !!v && typeof v === "object" && !Array.isArray(v)), sourceHash: digestSchema,
  expectedOperationCount: z.number().int().positive(), operationIds: z.array(z.string().min(1)).min(1),
  operationHashes: z.record(digestSchema),
  media: z.object({ issuedAt: z.string().datetime(), expiresAt: z.string().datetime(), sourceHash: digestSchema }).strict(),
  // required 0 is accepted with the explicit exempt marker, or on a funded
  // stamp whose per-target billing proves every target free (a trial reel
  // refused before the debit). Consumers still recheck the
  // exemption itself under their own locks. An exempt stamp binds an account
  // exactly when it holds credits (required > 0).
  credit: z.union([
    z.object({ accountId: z.string().min(1), required: z.number().nonnegative().finite(), charged: z.number().nonnegative().finite(), refunded: z.number().nonnegative().finite(), billing: swelloBillingSchema.optional() }).strict()
      .refine(c => c.required > 0 || c.billing !== undefined),
    z.object({ exempt: z.literal(true), accountId: z.string().min(1).optional(), required: z.number().nonnegative().finite(), charged: z.number().nonnegative().finite(), refunded: z.number().nonnegative().finite() }).strict()
      .refine(c => (c.required === 0) === (c.accountId === undefined)),
  ]),
}).strict();

/** Untrusted persisted JSON must fail closed, including invalid dates/duplicates.
 * Shape alone is not authority: callers must also compare the locked source,
 * complete group, exact request hashes and current reference-specific funding. */
export function parseSwelloScheduleAuthorization(value: unknown): SwelloScheduleAuthorization | null {
  const parsed = authorizationSchema.safeParse(value);
  if (!parsed.success) return null;
  const stamp = parsed.data;
  // An older timestamp-based stamp must not gain broader authority on upgrade.
  if (stamp.source.kind !== SWELLO_SOURCE_KIND) return null;
  if (!readSwelloBillingAllocation(stamp.credit, stamp.source.targets)) return null;
  const ids = new Set(stamp.operationIds);
  const lifetime = Date.parse(stamp.media.expiresAt) - Date.parse(stamp.media.issuedAt);
  if (ids.size !== stamp.operationIds.length || ids.size !== stamp.expectedOperationCount || Object.keys(stamp.operationHashes).length !== ids.size || [...ids].some(id => !stamp.operationHashes[id]) || !Number.isFinite(lifetime) || lifetime <= 0 || lifetime > MEDIA_LIFETIME_SECONDS * 1_000) return null;
  try { if (hash(stamp.source) !== stamp.sourceHash || hash(stamp.source.video) !== stamp.media.sourceHash) return null; } catch { return null; }
  return stamp;
}

/** Server-only producer foundation. Not callable from an existing transaction:
 * lock order is User → Campaign → Post → source/mappings → CreditAccount.
 * No provider request, legacy enqueue, refund-on-error, or live caller is wired.
 * A dispatcher must independently validate this complete group under locks.
 */
export async function authorizeSwelloSchedule(input: {
  userId: string; scheduledPostId: string; revision: number; transport: "SWELLO";
}): Promise<{ operationIds: string[]; groupId: string; replayed: boolean; refused?: Array<{ operationId: string; code: string; creditsBack: boolean }> }> {
  if (SWELLO_POSTING_RETIRED || !swelloScheduleDispatchConfig()) return refuse("DISABLED");
  if (input.transport !== "SWELLO" || !input.userId || !input.scheduledPostId || !Number.isSafeInteger(input.revision) || input.revision < 1) return refuse("INVALID_INPUT");

  // Signing uses a server-read, owner-bound storage object, never a caller URL.
  // The signature is prepared outside database locks, then all source identity
  // is reread inside the transaction. It permits ingestion now, not at post time.
  const initial = await prisma.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, editedVideoId: true, video: { select: { id: true, userId: true, storagePath: true, sizeBytes: true, mimeType: true } } } });
  // A named editor's delivered cut is a Video row the EDITOR owns; once the
  // creator accepts it (videoId === editedVideoId) it is this post's video.
  // Same exception as the accept PATCH; only delivery routes write editedVideoId.
  if (!initial || initial.userId !== input.userId || !initial.video || !isPostVideoOwner(initial.video, initial, input.userId)) return refuse("SOURCE_CHANGED");
  const initialMedia = { id: initial.video.id, storagePath: initial.video.storagePath, sizeBytes: initial.video.sizeBytes.toString(), mimeType: initial.video.mimeType };
  const issuedAt = new Date();
  const expiresAt = new Date(+issuedAt + MEDIA_LIFETIME_SECONDS * 1_000);
  // The signature proves the object is signable now; only its credential-free
  // URL is stored. Every send signs the stamped storage path afresh
  // (media-url.ts): a presigned URL is a bearer credential, never a DB value.
  const signed = await createSignedDownloadUrl(initialMedia.storagePath, MEDIA_LIFETIME_SECONDS);
  let videoUrl: string;
  try { videoUrl = swelloStoredMediaUrl(signed); } catch { return refuse("INVALID_INPUT"); }

  const result = await prisma.$transaction(async tx => {
    // The snapshot takes every source lock itself (User → Campaign → Post →
    // targets → mappings). It runs once, and again only after a cross-post stamp.
    const prepare = async () => {
      const source = await buildSwelloScheduleSnapshotInTx(tx, input);
      if (hash(source.video) !== hash(initialMedia)) return refuse("SOURCE_CHANGED");
      const lead = +new Date(source.scheduledAt) - Date.now();
      if (lead < BOOSTED_PIPELINE_MIN_LEAD_MS) return refuse("LEAD_TIME");
      if (lead > 120 * 86_400_000) return refuse("INVALID_INPUT");
      const current = await tx.scheduledPost.findUniqueOrThrow({ where: { id: input.scheduledPostId }, select: { publishTransport: true } });
      if (current.publishTransport !== null && current.publishTransport !== "SWELLO" && current.publishTransport !== SWELLO_PENDING_TRANSPORT) return refuse("TRANSPORT_OWNED");
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: source.campaignId }, select: { defaultHashtags: true } });
      const fullSource: Source = { ...source, caption: buildFinalCaption(source.description, source.hashtags, campaign.defaultHashtags) };
      if (!fullSource.caption.trim() || BigInt(source.video.sizeBytes) > MAX_MEDIA_BYTES) return refuse("INVALID_INPUT");
      if (+expiresAt - Date.now() <= SWELLO_MEDIA_MIN_REMAINING_MS) return refuse("MEDIA_EXPIRED");
      // Reuse the exact transport validator BEFORE taking any credits. The
      // journal will mint its real reference; this internal placeholder is never
      // persisted or sent and carries no authority.
      const bodies = new Map<string, Prisma.InputJsonObject>();
      for (const target of source.targets) {
        try {
          const body = buildAuthorizedSwelloScheduleBody(fullSource, target, videoUrl);
          bodies.set(target.targetId, body as Prisma.InputJsonObject);
        } catch { return refuse("INVALID_INPUT"); }
      }
      return { source, fullSource, bodies, current };
    };
    let { source, fullSource, bodies, current } = await prepare();
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${input.scheduledPostId} ORDER BY id FOR UPDATE`;
    const journal = await tx.swelloOperation.findMany({ where: { scheduledPostId: input.scheduledPostId }, orderBy: { id: "asc" } });
    // A NEW revision (a reschedule after a refusal or a deadline cancel) may
    // only replace DEAD schedules: refused with nothing at Swello, or cancelled
    // there with proof. Their credits were returned by
    // retireDeadSwelloGroupInTx, so this revision is charged afresh
    // (refund-then-recharge). `prior` is this revision's own group only.
    const prior = journal.filter(op => op.action === "SCHEDULE" && op.revision === input.revision);
    const older = journal.filter(op => op.action === "SCHEDULE" && op.revision !== input.revision);
    if (older.some(op => op.revision > input.revision || !isDeadSwelloSchedule(op, journal)) || (input.revision > 1 && !older.length)) return refuse("PRIOR_OPERATION");
    // A CANCEL/PATCH on this revision's group (or naming no schedule) means it
    // is no longer a pristine paid intent to replay.
    if (prior.length && currentSwelloScheduleGroup(journal).tied.length) return refuse("PRIOR_OPERATION");

    const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
    // No account means no credits, except for a credit-exempt user. Same
    // predicate as the debit's check 0a, read in this transaction.
    const exempt = await isCreditExempt(input.userId, tx);
    if (!account && !exempt) return refuse("CREDIT_REFUSED");
    if (account) {
      await acquireCreditAccountLock(tx, account.id);
      const freshAccount = await tx.creditAccount.findUniqueOrThrow({ where: { id: account.id } });
      if (freshAccount.status === "FROZEN") return refuse("CREDIT_REFUSED");
    }
    if ((await creditSpendRefusal(tx)).refused) return refuse("CREDIT_REFUSED");
    const totals = async () => account ? refundableCredits(tx, account.id, SCHEDULED_POST_REF_TYPE, input.scheduledPostId) : NO_SWELLO_FUNDING;
    let funding = await totals();
    // A NULL Instagram target follows the UGC deal until it is sent. Resolve it
    // here, once, after the snapshot holds the locks, so stamp, price and body
    // are one decision. Never on a replay (its hash is fixed) and never on a
    // pre-funded post (it keeps its historic Instagram-only price).
    if (!prior.length && funding.refundableCredits === 0 && await inheritBoostedFacebookCrosspostForNewTargets(tx, { scheduledPostId: input.scheduledPostId, userId: input.userId, createdPost: true }) > 0) ({ source, fullSource, bodies, current } = await prepare());
    let billing: SwelloBillingAllocation | undefined = buildSwelloBillingAllocation(source.targets);
    let required = Object.values(billing.targetCredits).reduce((a, b) => a + b, 0);

    if (prior.length) {
      const stamp = parseSwelloScheduleAuthorization(prior[0].authorizationSnapshot);
      // A refused trial reel leaves its siblings a live paid intent (D5/D6):
      // its row is settled, and its share (if any) is the one refund it holds.
      const trialRefused = prior.filter(isRefusedTrialReelSchedule);
      const trialRefunds = await swelloShareRefundsInTx(tx, trialRefused.map(op => op.id));
      if (current.publishTransport !== "SWELLO" || !stamp || stamp.kind !== SWELLO_AUTHORIZATION_KIND || stamp.revision !== input.revision || stamp.expectedOperationCount !== source.targets.length || stamp.operationIds.length !== prior.length || prior.length !== source.targets.length || hash(stamp.source) !== stamp.sourceHash || stamp.sourceHash !== hash(fullSource)) return refuse("PRIOR_OPERATION");
      if (prior.some(op => op.action !== "SCHEDULE" || op.revision !== input.revision || (op.state !== "INTENT" && !trialRefused.includes(op)) || (op.state === "INTENT" && op.firstAttemptAt) || stamp.operationHashes?.[op.id] !== op.requestHash || hash(op.requestBody) !== op.requestHash || !stamp.operationIds.includes(op.id) || canonicalSwelloRequest(op.authorizationSnapshot) !== canonicalSwelloRequest(stamp))) return refuse("PRIOR_OPERATION");
      if (new Set(prior.map(op => op.accountMappingId)).size !== source.targets.length || source.targets.some(t => !prior.some(op => op.accountMappingId === t.accountMappingId && op.remoteAccountId === t.remoteAccountId))) return refuse("PRIOR_OPERATION");
      if ((stamp.credit.exempt ? !exempt || (stamp.credit.accountId !== undefined && stamp.credit.accountId !== account?.id) : stamp.credit.accountId !== account?.id) || stamp.credit.charged !== funding.chargedCredits || stamp.credit.refunded + trialRefunds !== funding.alreadyRefundedCredits || funding.refundableCredits !== stamp.credit.required - trialRefunds) return refuse("FUNDING_CHANGED");
      if (+new Date(stamp.media.issuedAt) > Date.now() || +new Date(stamp.media.expiresAt) - Date.now() <= SWELLO_MEDIA_MIN_REMAINING_MS) return refuse("MEDIA_EXPIRED");
      // A pre-funded post's refused trial reel got its unit back at the first pass.
      const creditsBack = trialRefused.length > 0 && (await tx.creditLedgerEntry.findMany({ where: { idempotencyKey: swelloTrialReelRefundKey(input.scheduledPostId, input.revision) }, select: { id: true } })).length > 0;
      return { operationIds: stamp.operationIds, groupId: stamp.groupId, replayed: true, refused: trialRefused.map(op => ({ operationId: op.id, code: op.refusalCode!, creditsBack })) };
    }
    // Revision 1 claims an unowned or selected post; a later revision keeps the
    // SWELLO owner its dead revision already holds.
    const ownerOk = current.publishTransport === null || current.publishTransport === SWELLO_PENDING_TRANSPORT || (older.length > 0 && current.publishTransport === "SWELLO");
    if (!ownerOk) return refuse("PRIOR_OPERATION");
    if (funding.chargedCredits < funding.alreadyRefundedCredits) return refuse("FUNDING_CHANGED");
    // Credit helpers intentionally refuse externally owned posts. Release only
    // OUR marker inside the already locked transaction; its final write is
    // SWELLO+complete intents. Outside readers never see NULL, and any refusal
    // rolls back to the marker, preserving no-fallback.
    if (current.publishTransport !== null) {
      await tx.scheduledPost.update({ where: { id: input.scheduledPostId, publishTransport: current.publishTransport }, data: { publishTransport: null } });
    }
    let unfunded = false;
    // Set when an exempt user's post holds funding that does not match the
    // full requirement (taken before the exemption). Nothing more is charged.
    let partlyFunded = false;
    // Set when a pre-funded post's refused trial reel got its unit back (D6).
    let trialReelRefunded = false;
    if (funding.refundableCredits === 0 && exempt) {
      // UNFUNDED. A credit-exempt user is never debited (check 0a would waive
      // the charge anyway): nothing is allocated and nothing is refundable.
      unfunded = true;
      required = 0;
      billing = undefined;
    } else if (funding.refundableCredits === 0 && required === 0) {
      // Every target is free (a refused trial reel): no debit.
      // The funded CreditAccount gate above still applied.
    } else if (funding.refundableCredits === 0) {
      const charge = await premiumPostChargeState(input.userId, input.scheduledPostId, tx);
      const debit = await debitCreditsInTx(tx, { userId: input.userId, plan: source.effectivePlan, action: "PREMIUM_POST", unitCount: required / PREMIUM_POST_CREDITS, refType: SCHEDULED_POST_REF_TYPE, refId: input.scheduledPostId, idempotencyKey: charge.idempotencyKey, memo: "Swello authorized schedule" });
      if (!debit.ok || !debit.metered) return refuse("CREDIT_REFUSED");
    } else {
      // A pre-funded legacy post retains its actual historic platform charge.
      // No retroactive surcharge, refund, or inferred new billing allocation.
      required = PREMIUM_POST_CREDITS * billableBoostedTargetCount(source.targets.filter(t => !t.trialReelRefused).map(t => t.platform));
      billing = undefined;
      // The save took a unit for a trial reel refused below (D5). Hand back
      // exactly that unit, never block the siblings over it (D6).
      const refusedUnits = PREMIUM_POST_CREDITS * billableBoostedTargetCount(source.targets.filter(t => t.trialReelRefused).map(t => t.platform));
      // Funded before Snapchat cost credits (2026-10-19): keep that historic
      // charge, never refuse the post over the newer price.
      const legacyRequired = PREMIUM_POST_CREDITS * billableBoostedTargetCount(source.targets.filter(t => !t.trialReelRefused && t.platform !== "SNAPCHAT").map(t => t.platform));
      if (legacyRequired > 0 && legacyRequired !== required && (funding.refundableCredits === legacyRequired || funding.refundableCredits === legacyRequired + refusedUnits)) required = legacyRequired;
      if (refusedUnits > 0 && funding.refundableCredits === required + refusedUnits) {
        const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: SCHEDULED_POST_REF_TYPE, refId: input.scheduledPostId, credits: refusedUnits, idempotencyKey: swelloTrialReelRefundKey(input.scheduledPostId, input.revision), memo: "Boosted post: the Instagram trial reel was not posted" });
        if (!refund.ok) return refuse("FUNDING_CHANGED");
        trialReelRefunded = true;
        funding = await totals();
      }
      if (funding.refundableCredits !== required) {
        // A post funded before its owner became credit-exempt (e.g. 0.5 for one
        // platform, then a second platform added as a full admin: the reconcile
        // debit no-ops). Never charge the difference; hold exactly what was
        // taken so a cancel refunds it. Only an exempt user gets here.
        if (!exempt) return refuse("FUNDING_CHANGED");
        partlyFunded = true;
        required = funding.refundableCredits;
      }
    }
    funding = await totals();
    if (funding.refundableCredits !== required) return refuse("FUNDING_CHANGED");
    await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: "SWELLO" } });
    const operations = [];
    for (const target of source.targets) {
      operations.push(await prepareSwelloOperationInTx(tx, { ...input, action: "SCHEDULE", accountMappingId: target.accountMappingId, requestBody: bodies.get(target.targetId)! }));
    }
    if (operations.length !== source.targets.length || +expiresAt - Date.now() <= SWELLO_MEDIA_MIN_REMAINING_MS) return refuse("MEDIA_EXPIRED");
    const stamp: SwelloScheduleAuthorization = {
      kind: SWELLO_AUTHORIZATION_KIND, groupId: randomUUID(), revision: input.revision,
      source: fullSource, sourceHash: hash(fullSource), expectedOperationCount: operations.length,
      operationIds: operations.map(op => op.id).sort(),
      operationHashes: Object.fromEntries(operations.map(op => [op.id, op.requestHash])),
      media: { issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString(), sourceHash: hash(initialMedia) },
      credit: unfunded
        ? { exempt: true, required: 0, charged: funding.chargedCredits, refunded: funding.alreadyRefundedCredits }
        : partlyFunded
        ? { exempt: true, accountId: account!.id, required, charged: funding.chargedCredits, refunded: funding.alreadyRefundedCredits }
        : { accountId: account!.id, required, charged: funding.chargedCredits, refunded: funding.alreadyRefundedCredits, ...(billing ? { billing } : {}) },
    };
    const stamped = await tx.swelloOperation.updateMany({ where: { id: { in: stamp.operationIds }, state: "INTENT", authorizationSnapshot: { equals: Prisma.DbNull } }, data: { authorizationSnapshot: stamp as unknown as Prisma.InputJsonObject } });
    if (stamped.count !== source.targets.length) return refuse("PRIOR_OPERATION");
    // D5: a trial reel this account cannot post is refused here, before any
    // send, on its own operation (priced 0 above, so never billed). Never a
    // normal reel instead: that would go on the grid. Its target FAILS; every
    // other target of the post stays a paid intent and is sent.
    const refused: Array<{ operationId: string; code: string; creditsBack: boolean }> = [];
    const refusalCopy = trialReelRefunded ? swelloRefusalCopy : swelloRefusalCopyNoCredits;
    for (const target of source.targets.filter(t => t.trialReelRefused)) {
      const op = operations.find(row => row.accountMappingId === target.accountMappingId)!;
      const { refuseSwelloScheduleInTx } = await import("./unknown-schedule-reconciliation");
      await refuseSwelloScheduleInTx(tx, { id: op.id, scheduledPostId: input.scheduledPostId, accountMappingId: op.accountMappingId, authorizationSnapshot: stamp as unknown as Prisma.JsonValue }, { refusalCode: "TRIAL_REEL_NOT_ELIGIBLE", level: "WARN", message: `Boosted posting: ${refusalCopy("TRIAL_REEL_NOT_ELIGIBLE")}` });
      refused.push({ operationId: op.id, code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: trialReelRefunded });
    }
    return { operationIds: stamp.operationIds, groupId: stamp.groupId, replayed: false, ...(refused.length ? { refused } : {}) };
  }, { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  // One notice per revision, after commit (it reads committed facts). A replay
  // sends it again: a crash between the commit and this line must not lose it,
  // and the revision's dedupe key (swello-refused:<post>:r<n>) keeps it to one
  // row and one email, rewritten in place from the same facts.
  if (result.refused?.length) {
    const { notifySwelloScheduleRefused } = await import("./unknown-schedule-reconciliation");
    await notifySwelloScheduleRefused({ userId: input.userId, scheduledPostId: input.scheduledPostId, operationId: result.refused[0].operationId, code: result.refused[0].code });
  }
  return result;
}
