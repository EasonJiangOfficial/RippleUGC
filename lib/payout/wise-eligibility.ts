/**
 * Shared Wise-eligibility rules for a pay cycle's creators.
 *
 * App-safe (no worker-only imports): imported by BOTH the worker batch
 * (`wise-batch.ts`, which pays the eligible set) AND the Next.js close-confirm
 * funding preview (`app/api/brand/pay-cycles/[id]/funding-preview/route.ts`,
 * which shows the brand the eligible total + how many creators fall to the manual
 * lane — Codex F1/F8). Keeping the "is this creator Wise-payable" rule in ONE
 * place stops the preview from promising a payout the batch won't actually make.
 *
 * The batch resolves eligibility from materialised Payment rows (post-close); the
 * preview runs BEFORE close (Payment rows don't exist yet) and resolves from the
 * cycle's PayCycleEntry set. Both apply the SAME per-creator rule:
 *   method === "WISE" AND a non-empty wiseEmail, AND not detached, AND not a
 *   self-payment (creatorId === brandId).
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { decrypt } from "@/lib/encrypt";
import { toNum } from "@/lib/money";

/**
 * K-3 (codex finding 1, F-I2): a canonical, order-independent digest of the Wise-eligible
 * SET — sorted `creatorId:amountCents` pairs, hashed. Binds BOTH set membership AND each
 * creator's exact cents, so an equal-total creator SWAP and a per-creator amount change both
 * change the digest. The close echoes the preview's digest and requires EXACT equality (no
 * tolerance on the Wise rail — the amount is known exactly), so neither a swap nor a +1¢
 * inflation between preview and close can pass.
 */
export function wiseEligibleSetDigest(
  pairs: ReadonlyArray<{ creatorId: string; amountCents: number }>,
): string {
  const canonical = pairs
    .map((p) => `${p.creatorId}:${p.amountCents}`)
    .sort()
    .join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Extract a trimmed `wiseEmail` from an encrypted `CreatorPayoutInfo.details`
 * blob, or `undefined` when it's absent/corrupted/undecryptable. Single source
 * used by both the batch and the preview so the two never disagree on "has a
 * usable Wise email".
 */
export function parseWiseEmail(encryptedDetails: string): string | undefined {
  try {
    const parsed = JSON.parse(decrypt(encryptedDetails));
    if (parsed && typeof parsed === "object") {
      const email = (parsed as { wiseEmail?: unknown }).wiseEmail;
      if (typeof email === "string" && email.trim().length > 0) {
        return email.trim();
      }
    }
  } catch {
    /* corrupted / undecryptable details → treat as no email (not eligible) */
  }
  return undefined;
}

/**
 * Extract the creator's chosen DELIVERY currency from an encrypted
 * `CreatorPayoutInfo.details` blob, or `undefined` when absent/blank/corrupted.
 *
 * Absent is the norm, not an error: every creator who has not picked a currency
 * (i.e. everyone, until they opt in) yields `undefined`, which `sendWisePayout`
 * resolves to USD along the exact legacy code path.
 *
 * Deliberately NOT part of the Wise ELIGIBILITY rule above — a creator with an
 * unusable currency is still Wise-eligible. Eligibility feeds
 * `wiseEligibleSetDigest`, which the close-confirm flow binds against, so adding
 * a currency condition there would silently change which rows a already-previewed
 * close may pay. The currency only ever decides what the send DELIVERS.
 */
export function parseWisePayoutCurrency(
  encryptedDetails: string,
): string | undefined {
  try {
    const parsed = JSON.parse(decrypt(encryptedDetails));
    if (parsed && typeof parsed === "object") {
      const currency = (parsed as { wisePayoutCurrency?: unknown })
        .wisePayoutCurrency;
      if (typeof currency === "string" && currency.trim().length > 0) {
        return currency.trim().toUpperCase();
      }
    }
  } catch {
    /* corrupted / undecryptable details → no currency → the USD default */
  }
  return undefined;
}

export interface WiseEligibilitySplit {
  /** Σ of the Wise-payable creators' cycle pay, in whole cents. */
  wiseEligibleTotalCents: number;
  /** How many positive-pay creators the batch WILL pay via Wise. */
  eligibleCount: number;
  /**
   * How many positive-pay creators are NOT Wise-payable (different method / no
   * Wise email) and therefore remain for the manual payout lane.
   */
  ineligibleCount: number;
  /**
   * Fix-round I (I-2): the exact creator IDs Wise-eligible at THIS moment. The close
   * path stamps provider=WISE on ONLY these creators' Payment rows to FREEZE which rows
   * the batch may pay, so a creator switching to Wise after close can never be pulled in.
   */
  eligibleCreatorIds: string[];
  /**
   * K-3 (F-I2): canonical digest of the eligible SET — sorted `creatorId:amountCents`
   * pairs (see {@link wiseEligibleSetDigest}). The preview echoes it to the close-confirm
   * modal; the close recomputes it under the boundary lock and requires EXACT equality.
   */
  digest: string;
}

/**
 * PHASE C (gap G3): the funding-preview route's balance observation for the
 * WISE_BATCH route. Prior to this, the preview showed the Wise-eligible total but
 * NEVER checked whether the brand's Wise balance could actually cover it — the
 * only balance check ran AFTER close (wise-batch.ts's all-or-nothing pre-flight),
 * so a successful close could pay nobody (insufficient funds discovered too
 * late to warn the brand before they confirm). This states, alongside the
 * eligible total, whether the CURRENTLY OBSERVED balance would cover it.
 *
 * "unknown" (never a guessed "sufficient") covers every case where the balance
 * could not be confidently read: the fetch failed, or either input is not a
 * finite, non-negative number (defensive — the eligible total is always a
 * non-negative sum of cents in practice, but this must never silently treat a
 * corrupt/negative/NaN figure as fundable).
 */
export type WiseBalanceState = "sufficient" | "insufficient" | "unknown";

/**
 * sufficient  ⇔ availableBalanceCents >= eligibleTotalCents (equal is sufficient —
 *               the batch's own pre-flight uses the same >= comparison).
 * insufficient ⇔ availableBalanceCents  <  eligibleTotalCents.
 * unknown      ⇔ the balance is null (fetch failed) OR either figure is not a
 *               finite, non-negative number — fails CLOSED, never guesses.
 */
export function computeWiseBalanceState(
  availableBalanceCents: number | null,
  eligibleTotalCents: number,
): WiseBalanceState {
  if (
    availableBalanceCents === null ||
    !Number.isFinite(availableBalanceCents) ||
    availableBalanceCents < 0 ||
    !Number.isFinite(eligibleTotalCents) ||
    eligibleTotalCents < 0
  ) {
    return "unknown";
  }
  return availableBalanceCents >= eligibleTotalCents ? "sufficient" : "insufficient";
}

/**
 * The funding-preview route's full WISE_BATCH payload: the eligible split PLUS
 * the balance observation, spread flat (never nested) — see the route's exact
 * response shape in its test file's header comment. The close-confirm modal
 * (I1) and the close's confirm-echo (D1) both consume this exact shape: the
 * brand confirms "route, total, eligible-set digest, balance observation"
 * (spec 3.2) before the close binds against the digest.
 */
export interface WiseFundingPreview extends WiseEligibilitySplit {
  route: "WISE_BATCH";
  /** The brand's currently observed available Wise USD balance, in cents. `null` on
   *  ANY balance-fetch failure (never a guessed number). */
  availableBalanceCents: number | null;
  balanceState: WiseBalanceState;
}

/**
 * Pre-close preview of a cycle's Wise-eligible split, computed from its
 * PayCycleEntry set + each creator's CreatorPayoutInfo. Mirrors the batch's
 * `resolveEligiblePayouts` rule (see file header). Detached entries (creatorId
 * null) and self-payment leaks (creatorId === brandId) are skipped from BOTH
 * counts exactly as the batch skips them.
 *
 * Throws "Pay cycle not found" when the cycle doesn't exist (Codex F9: the route
 * maps this to 404, giving deleted/foreign cycles the same 404 on the Wise path
 * as on the Connect path).
 */
export async function previewWiseEligibilitySplit(
  brandId: string,
  payCycleId: string,
  // Codex fix-round H (F1/F2): pass a `tx` to read the cycle's entries INSIDE a
  // caller's transaction — the close-tx re-assert computes the Wise-eligible total
  // from entries recomputed under the boundary lock (uncommitted), which the module
  // `prisma` client could not see. Defaults to `prisma` (byte-identical for the
  // pre-close preview route, which reads committed entries).
  db: Prisma.TransactionClient = prisma,
  // Fix-round I (I-1): the PURE funding preview passes the would-be entries computed IN
  // MEMORY (computePreviewPayCycleEntries) instead of reading the cycle's persisted rows,
  // so the Wise preview never has to MATERIALISE PayCycleEntry rows first. When present,
  // the cycle read below is skipped (its only purpose was to fetch the entries + prove
  // existence, and the route has already validated existence); everything else here is a
  // READ of creatorPayoutInfo.
  entriesOverride?: ReadonlyArray<{
    creatorId: string | null;
    totalPay: Prisma.Decimal;
  }>,
): Promise<WiseEligibilitySplit> {
  let sourceEntries: ReadonlyArray<{
    creatorId: string | null;
    totalPay: Prisma.Decimal;
  }>;
  if (entriesOverride) {
    sourceEntries = entriesOverride;
  } else {
    const cycle = await db.payCycle.findUnique({
      where: { id: payCycleId },
      select: {
        id: true,
        entries: { select: { creatorId: true, totalPay: true } },
      },
    });
    if (!cycle) throw new Error("Pay cycle not found");
    sourceEntries = cycle.entries;
  }

  // Positive-pay, attached, non-self-payment entries — the universe the batch
  // would ever consider paying.
  const payable = sourceEntries
    .filter(
      (e): e is { creatorId: string; totalPay: (typeof e)["totalPay"] } =>
        e.creatorId !== null && e.creatorId !== brandId,
    )
    .map((e) => ({
      creatorId: e.creatorId,
      cents: Math.round(toNum(e.totalPay) * 100),
    }))
    .filter((e) => e.cents > 0);

  if (payable.length === 0) {
    return {
      wiseEligibleTotalCents: 0,
      eligibleCount: 0,
      ineligibleCount: 0,
      eligibleCreatorIds: [],
      digest: wiseEligibleSetDigest([]),
    };
  }

  const infos = await db.creatorPayoutInfo.findMany({
    where: {
      brandId,
      creatorId: { in: payable.map((e) => e.creatorId) },
    },
    select: { creatorId: true, method: true, details: true },
  });
  const infoByCreator = new Map(infos.map((i) => [i.creatorId, i]));

  let wiseEligibleTotalCents = 0;
  let eligibleCount = 0;
  let ineligibleCount = 0;
  const eligibleCreatorIds: string[] = [];
  const eligiblePairs: Array<{ creatorId: string; amountCents: number }> = [];

  for (const entry of payable) {
    const info = infoByCreator.get(entry.creatorId);
    const wiseEmail =
      info && info.method === "WISE" ? parseWiseEmail(info.details) : undefined;
    if (info && info.method === "WISE" && wiseEmail) {
      wiseEligibleTotalCents += entry.cents;
      eligibleCount += 1;
      eligibleCreatorIds.push(entry.creatorId);
      eligiblePairs.push({ creatorId: entry.creatorId, amountCents: entry.cents });
    } else {
      ineligibleCount += 1;
    }
  }

  return {
    wiseEligibleTotalCents,
    eligibleCount,
    ineligibleCount,
    eligibleCreatorIds,
    // K-3: bind the exact set + per-creator cents (order-independent).
    digest: wiseEligibleSetDigest(eligiblePairs),
  };
}
