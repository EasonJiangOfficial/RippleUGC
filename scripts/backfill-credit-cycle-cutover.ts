/**
 * V2 CUTOVER — AUDIT the credit cycle every existing paying subscriber is about
 * to be opened on. Run it as a dry run. DO NOT PASS `--apply`.
 *
 * ═══ READ THIS BEFORE YOU RUN ANYTHING ═════════════════════════════════════
 * ⚠️ THIS SCRIPT IS NOT A SAFETY STEP, AND `--apply` PREVENTS NOTHING.
 *
 * The double grant is already fixed, in `lib/credits/cycle-driver.ts`. Running
 * `--apply` does not stop a second grant — there is no second grant left to
 * stop. The ONLY thing it does is DELAY every existing subscriber's first
 * allotment by up to 30 days. Credits gate scheduling, so a stamped subscriber
 * cannot post at all until their next cycle boundary.
 *
 * If you have arrived here because cutover credits look wrong, this script
 * cannot repair it — read the driver. Owner ruling, 2026-08-15: AUDIT ONLY,
 * NEVER `--apply`.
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
 * ONE thing: the DRY RUN, which is the default and writes nothing.
 *
 *   DRY RUN (default) — an AUDIT. Prints, per subscriber, the cycle key the
 *   fixed driver will grant on its first tick, the allotment, and the blast
 *   radius as a row count and a credit total. Run this BEFORE V2 ships: the
 *   cron is unattended and this is the only way to see what it will do first.
 *
 *   --apply — stamps `CreditAccount.currentCycleKey` with that same key WITHOUT
 *   granting anything, so the first nightly tick becomes a no-op (the driver's
 *   strictly-greater guard fires) and each subscriber's FIRST allotment moves
 *   to the day that period actually opens.
 *
 * ⚠️⚠️ `--apply` IS A PRODUCT DECISION, NOT A SAFETY MEASURE, AND THE DECISION
 * HAS BEEN MADE: DO NOT USE IT. Applying it says "credits start at your next
 * renewal, because you bought V1 without them" — a pricing choice, taken at the
 * cost of up to 30 days of subscribers being unable to schedule. The policy is
 * the opposite: credits work the day V2 ships. The driver fix alone already
 * gives exactly one allotment per billing month, so `--apply` buys nothing and
 * costs a month of service. It survives in this file only because deleting it
 * would delete the explanation of why it is wrong.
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
 *     tsx scripts/backfill-credit-cycle-cutover.ts            # audit — do this
 *     tsx scripts/backfill-credit-cycle-cutover.ts --apply    # DO NOT DO THIS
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
      // ⚠️ `creditAccounts`, PLURAL, and that is the SCHEMA's shape, not this
      // script's preference. `CreditAccount.userId` is `@unique`, so the
      // back-relation should be a to-one `creditAccount CreditAccount?` — the
      // merged schema declares a LIST. Flagged to the integrator; `take: 1` is
      // exact either way because the unique constraint allows no second row.
      creditAccounts: {
        select: { id: true, currentCycleKey: true },
        take: 1,
      },
    },
    orderBy: { createdAt: "asc" },
  });

  if (APPLY) {
    // The header says this at length; nobody reading a terminal has read the
    // header. Say it again, here, where the decision is actually being taken.
    console.warn(
      `${TAG} ⚠️ --apply DOES NOT PREVENT THE DOUBLE GRANT. That is already ` +
        `fixed in lib/credits/cycle-driver.ts. Stamping only DELAYS every ` +
        `subscriber's first allotment by up to 30 days, and credits gate ` +
        `scheduling, so they cannot post until then. Owner ruling 2026-08-15: ` +
        `audit only, never --apply. Ctrl-C now unless you are deliberately ` +
        `changing the pricing policy.`,
    );
  }

  console.log(
    `${TAG} ${users.length} stored PRO/MAX row(s) examined at ${now.toISOString()}` +
      (APPLY ? " — APPLYING (stamping currentCycleKey, granting nothing)" : " — DRY RUN (audit only)"),
  );

  const skipped: Skipped[] = [];
  let stamped = 0;
  let creditsAtStake = 0;

  for (const u of users) {
    // ── SKIPS, each one named ────────────────────────────────────────────────
    const creditAccount = u.creditAccounts[0];
    if (creditAccount) {
      // Already in the credit system: either genuinely granted, or holding an
      // account from a purchased top-up. Never re-stamped — overwriting a real
      // `currentCycleKey` would re-open a period that was already paid for.
      skipped.push({
        email: u.email,
        reason: `already has a CreditAccount (currentCycleKey=${creditAccount.currentCycleKey ?? "null"})`,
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
      `${TAG} Nothing was written, and nothing needs to be. This script is an ` +
        `AUDIT, not a safety step: the double grant is already fixed in ` +
        `lib/credits/cycle-driver.ts. --apply would NOT prevent a second grant ` +
        `— it would only DELAY every subscriber's first allotment by up to 30 ` +
        `days, and credits gate scheduling, so they could not post meanwhile. ` +
        `Owner ruling 2026-08-15: audit only, never --apply.`,
    );
  }
}

main()
  .catch((e) => {
    console.error(TAG, e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
