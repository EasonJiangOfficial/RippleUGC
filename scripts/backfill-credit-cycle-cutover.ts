/**
 * V2 CUTOVER — audit (and optionally stamp) the credit cycle every existing
 * paying subscriber is about to be opened on.
 *
 * ═══ WHAT WENT WRONG, AND WHAT ALREADY FIXES IT ════════════════════════════
 * On cutover night NO subscriber has a `CreditAccount`. The 03:00 cron
 * (`worker/index.ts` → `runCreditCycle`) used to open the period each user was
 * ALREADY MID-WAY THROUGH — a period that began before credits existed for
 * them — and then their `createdAt` anniversary opened the next one days later.
 * Two allotments inside one Stripe billing month, for every existing
 * subscriber, once, and PERMANENTLY: credits roll over with no cap and
 * `expireCycleCredits` has no scheduled caller.
 *
 * ⚠️ THAT IS FIXED IN THE CODE, NOT HERE. `lib/credits/cycle-driver.ts` now
 * grants a first-ever cycle under the key of the period ABOUT TO OPEN — the
 * same rule `lib/credits/activation.ts` already applies at checkout. Nothing in
 * this script is required for that fix to hold, and the fix needs no data
 * migration: it is derived per user, per tick, and is idempotent.
 *
 * ═══ SO WHAT IS THIS FOR ═══════════════════════════════════════════════════
 * TWO THINGS, and the default is the harmless one.
 *
 *   DRY RUN (default) — an AUDIT. Prints, per subscriber, the cycle key the
 *   fixed driver will grant on its first tick, the allotment, and the blast
 *   radius as a row count and a credit total. Run this BEFORE V2 ships: the
 *   cron is unattended and this is the only way to see what it will do first.
 *
 *   --apply — STAMPS `CreditAccount.currentCycleKey` with that same key WITHOUT
 *   granting anything, which makes the first nightly tick a structural no-op
 *   (the driver's strictly-greater guard fires) and moves each subscriber's
 *   FIRST allotment to the day that period actually opens.
 *
 * ⚠️⚠️ --apply IS A PRODUCT DECISION, NOT A SAFETY MEASURE. It DELAYS every
 * existing subscriber's first allotment by up to a full billing period, and
 * credits gate scheduling — a stamped subscriber cannot schedule a post until
 * their next cycle boundary. Apply it ONLY if the intended policy is "credits
 * start at your next renewal, because you bought V1 without them". If the
 * policy is "credits work the day V2 ships", DO NOT APPLY IT — the driver fix
 * alone already gives exactly one allotment per billing month.
 *
 * ═══ SAFETY ════════════════════════════════════════════════════════════════
 *   - DRY RUN BY DEFAULT. `--apply` is required to write; `--dry-run` is
 *     accepted explicitly and simply means "do not write".
 *   - IDEMPOTENT. The write is an upsert with an EMPTY `update`, so a second
 *     run — and any account that already exists for any reason — is untouched.
 *     It can never overwrite a real granted `currentCycleKey`.
 *   - It writes NO balance, NO ledger entry and NO `CreditCycleEvent`. It
 *     cannot grant, expire or move a single credit.
 *   - It touches STRIPE not at all.
 *
 *     tsx scripts/backfill-credit-cycle-cutover.ts            # audit
 *     tsx scripts/backfill-credit-cycle-cutover.ts --apply    # stamp
 *
 * Needs DATABASE_URL.
 */
import { nextBillingCycleKey, billingCycleKey, formatCycleKey } from "@/lib/credits/billing-cycle";
import { CREDIT_METERED_PLANS, monthlyCreditAllotment } from "@/lib/credits/plans";
// The repo's ONE definition of "a real Stripe subscription" (a `sub_` prefix —
// NOT `admin-override`, NOT `dual-account-max`, NOT null). Deliberately the
// same helper every other real-payer gate uses; this script must not invent a
// second notion of real. Safe to import HERE — `lib/plan.ts` carries Next.js,
// which is why `lib/credits/*` may not touch it, but a `tsx` script may.
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { isTrialFunded } from "@/lib/trial-gate";

const APPLY = process.argv.includes("--apply");
const TAG = "[credit-cycle-cutover]";

interface Skipped {
  email: string;
  reason: string;
}

async function main(): Promise<void> {
  const now = new Date();

  // Candidates are the STORED metered plans — the same population
  // `candidateWhere` scans. Trial and comped rows are admitted here on purpose
  // so they can be reported as explicit skips rather than silently missed.
  const users = await prisma.user.findMany({
    where: { plan: { in: [...CREDIT_METERED_PLANS] } },
    select: {
      id: true,
      email: true,
      plan: true,
      createdAt: true,
      trialEndsAt: true,
      stripeSubscriptionId: true,
      trialDecisionMade: true,
      creditAccount: { select: { id: true, currentCycleKey: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  console.log(
    `${TAG} ${users.length} stored PRO/MAX row(s) examined at ${now.toISOString()}` +
      (APPLY ? " — APPLYING (stamping currentCycleKey, granting nothing)" : " — DRY RUN (audit only)"),
  );

  const skipped: Skipped[] = [];
  let stamped = 0;
  let creditsAtStake = 0;

  for (const u of users) {
    // ── SKIPS, each one named ────────────────────────────────────────────────
    if (u.creditAccount) {
      // Already in the credit system: either genuinely granted, or holding an
      // account from a purchased top-up. Never re-stamped — overwriting a real
      // `currentCycleKey` would re-open a period that was already paid for.
      skipped.push({
        email: u.email,
        reason: `already has a CreditAccount (currentCycleKey=${u.creditAccount.currentCycleKey ?? "null"})`,
      });
      continue;
    }
    if (!isRealStripeSubscriptionId(u.stripeSubscriptionId)) {
      // Comped / operator-provisioned / lapsed. They still get their allotment
      // from the driver — this script simply has no billing date to reason
      // about for them, so it declines to touch them at all.
      skipped.push({
        email: u.email,
        reason: `no real Stripe subscription (stripeSubscriptionId=${u.stripeSubscriptionId ?? "null"}) — comped or lapsed, left to the driver`,
      });
      continue;
    }
    if (isTrialFunded(u, now)) {
      // Registration stores plan "MAX", so trialing rows land in this query.
      // The trial is outside the credit system entirely (owner, 2026-08-13).
      skipped.push({ email: u.email, reason: "active free trial — not credit-metered" });
      continue;
    }

    const containing = billingCycleKey(u, now);
    // The same branch `rollUserCycle` takes: on the anchor day itself there is
    // no unpaid stub to skip past, so the containing period IS the grant key.
    const key = containing === formatCycleKey(now) ? containing : nextBillingCycleKey(u, now);
    const allotment = monthlyCreditAllotment(u.plan) ?? 0;
    creditsAtStake += allotment;

    console.log(
      `${TAG} ${APPLY ? "STAMP" : "would stamp"} ${u.email} (${u.plan}) ` +
        `currentCycleKey=${key} — standing in ${containing}, allotment ${allotment}`,
    );

    if (APPLY) {
      // EMPTY `update` — an account that appeared between the read above and
      // this write (a top-up, a checkout, the cron itself) wins, and a re-run
      // is a genuine no-op. This is what makes the script idempotent.
      await prisma.creditAccount.upsert({
        where: { userId: u.id },
        create: { userId: u.id, currentCycleKey: key },
        update: {},
      });
      stamped += 1;
    }
  }

  const eligible = users.length - skipped.length;
  console.log(
    `${TAG} done — ${eligible} eligible subscriber(s), ` +
      `${APPLY ? `${stamped} stamped` : "0 stamped (dry run)"}, ${skipped.length} skipped, ` +
      `${creditsAtStake} credit(s) of first allotment at stake`,
  );

  for (const s of skipped) console.log(`${TAG} SKIP ${s.email} — ${s.reason}`);

  if (!APPLY) {
    console.log(
      `${TAG} Nothing was written. Read this file's header before passing --apply: ` +
        `stamping DELAYS each subscriber's first allotment to their next cycle ` +
        `boundary. The driver fix alone already prevents the double grant.`,
    );
  }
}

main()
  .catch((e) => {
    console.error(TAG, e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
