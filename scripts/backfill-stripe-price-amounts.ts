/**
 * Backfill `User.stripePriceAmountCents` / `stripePriceInterval` — what each
 * subscriber ACTUALLY pays — by READING Stripe.
 *
 * WHY THIS EXISTS. `stripePriceId` records WHICH price a subscription is on;
 * nothing recorded HOW MUCH it charges, so admin revenue fell back to the
 * TIER'S CURRENT LIST PRICE. Spec P4 ("No migration of existing users") keeps
 * grandfathered subscribers renewing on RETIRED prices forever, so an
 * early-bird MAX subscriber paying $49/mo was reported at $349/mo, and both the
 * per-user margin and the platform MRR total inherited that error.
 * `STRIPE_PRICE_LEGACY_*` maps a retired id to a TIER and carries no amount, so
 * the real figure for an existing row is genuinely NOT derivable in-process.
 * Stripe is the only authority. Hence this script.
 *
 * READ-ONLY AGAINST STRIPE. It calls `subscriptions.retrieve` and NOTHING else.
 * It creates/updates/cancels no Stripe object, changes no price, and never
 * alters what any customer is charged. The only writes are to two reporting
 * columns on our own User rows.
 *
 * DRY RUN BY DEFAULT — prints what it would write and exits without touching
 * the database. Pass --apply to commit.
 *
 *   tsx scripts/backfill-stripe-price-amounts.ts            # dry run
 *   tsx scripts/backfill-stripe-price-amounts.ts --apply    # write
 *
 * Needs DATABASE_URL and STRIPE_SECRET_KEY.
 *
 * Idempotent: only rows with a real `sub_` subscription and no recorded amount
 * are considered, so a re-run after a partial failure resumes cleanly. A row
 * whose subscription Stripe cannot resolve is REPORTED AND SKIPPED — it is left
 * null ("unknown") rather than being given a guessed number, which is the exact
 * failure this whole change exists to end.
 */
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";

const APPLY = process.argv.includes("--apply");
const TAG = "[backfill-price-amounts]";

async function main(): Promise<void> {
  const users = await prisma.user.findMany({
    where: {
      stripeSubscriptionId: { startsWith: "sub_" },
      stripePriceAmountCents: null,
    },
    select: {
      id: true,
      email: true,
      plan: true,
      stripeSubscriptionId: true,
      stripePriceId: true,
    },
    orderBy: { createdAt: "asc" },
  });
  console.log(
    `${TAG} ${users.length} subscriber(s) with no recorded billed amount` +
      (APPLY ? " — APPLYING" : " — DRY RUN (pass --apply to write)"),
  );

  const stripe = getStripe();
  let written = 0;
  let skipped = 0;

  for (const u of users) {
    try {
      // READ ONLY. Never `subscriptions.update`.
      const sub = await stripe.subscriptions.retrieve(u.stripeSubscriptionId!);
      const billed = subscriptionBilledAmount(sub);
      if (billed.amountCents === null || billed.interval === null) {
        skipped++;
        console.warn(
          `${TAG} SKIP ${u.email} (${u.plan}) — subscription ${u.stripeSubscriptionId} ` +
            `exposes no usable unit_amount/interval; leaving NULL (unknown)`,
        );
        continue;
      }
      const monthly =
        billed.interval === "year"
          ? billed.amountCents / 12 / 100
          : billed.amountCents / 100;
      console.log(
        `${TAG} ${u.email} (${u.plan}) -> ${billed.amountCents} cents / ${billed.interval} ` +
          `(~$${monthly.toFixed(2)}/mo)`,
      );
      if (APPLY) {
        // Guarded on the subscription id we actually read, so a concurrent
        // webhook that moved this user to a different subscription wins
        // instead of being clobbered with a stale amount.
        await prisma.user.updateMany({
          where: { id: u.id, stripeSubscriptionId: u.stripeSubscriptionId },
          data: {
            stripePriceAmountCents: billed.amountCents,
            stripePriceInterval: billed.interval,
          },
        });
        written++;
      }
    } catch (e) {
      skipped++;
      // Never print the Stripe key or the raw error payload — id + message only.
      console.error(
        `${TAG} FAILED ${u.email} sub=${u.stripeSubscriptionId}:`,
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  console.log(
    `${TAG} done — ${APPLY ? `${written} written` : "0 written (dry run)"}, ${skipped} skipped/unknown`,
  );
  if (skipped > 0) {
    console.log(
      `${TAG} skipped rows stay NULL and keep rendering as "List est." in the ` +
        `admin cost/revenue table. That is intentional: an unknown price must ` +
        `look unknown, never like a fact.`,
    );
  }
}

main()
  .catch((e) => {
    console.error(TAG, e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
