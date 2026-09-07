/**
 * What each credit pack COSTS, read from Stripe at request time.
 *
 * ═══ WHY THIS IS NOT A TABLE IN lib/credits/packs.ts ══════════════════════
 * Owner, 2026-09-01: *"As the credit packages increase add some discounts"*.
 * A discount is a relationship between two numbers — the pack size and the
 * amount charged — and only ONE of those lives in this repo. The amount lives
 * in Stripe, is what the creator is actually billed, and can be changed in the
 * dashboard without a deploy. Writing `priceCents: 140000` beside the Agency
 * pack would create a second copy that silently becomes a lie the first time
 * a price is edited, and the page would advertise a saving the checkout does
 * not give. So the amount is READ, and nothing derived from it is stored.
 *
 * ⚠️ IT LIVES IN lib/stripe, NOT lib/credits, AND A TEST ENFORCES THAT.
 * `lib/credits` is a worker-safe, PRISMA-ONLY closure: the Railway worker
 * imports it, and `lib/credits/__tests__/boundary.test.ts` fails the moment
 * anything in that closure reaches for another external package. This file was
 * written as `lib/credits/pack-prices.ts` first and broke exactly that guard —
 * one `import { getStripe }` would have pulled the whole Stripe SDK into the
 * worker's dependency graph for every consumer of lib/credits, not just this
 * page. lib/stripe already owns that dependency, so the lookup belongs here.
 *
 * The split is the same one the boundary is protecting: the PURE MATHS
 * (`centsPerCredit`, `packSavingPercent`) stays in lib/credits/packs.ts, where
 * the worker and the CLIENT component can both have it, and only the network
 * lookup lives on this side. A type-only import of `CreditPack` crosses the
 * other way, which erases at compile time and pulls in nothing.
 *
 * ⚠️ CACHED FOREVER, WHICH IS CORRECT RATHER THAN LAZY. A Stripe Price's
 * `unit_amount` is IMMUTABLE — repricing means creating a NEW price and
 * pointing the env var at it, which is a deploy and therefore a new process.
 * So a hit can never be stale, and /credits does not spend a Stripe round trip
 * per pack per page view.
 *
 * ⚠️ FAILS OPEN, NEVER CLOSED. No `STRIPE_SECRET_KEY`, a network error, a
 * deleted price: every one of them resolves to "amount unknown", the pack is
 * still sold, and the page simply shows no discount for it. A pack that
 * disappears because a badge could not be computed would be a far worse bug
 * than a missing badge.
 */
import { getStripe } from "@/lib/stripe";
import type { CreditPack } from "@/lib/credits/packs";

/** priceId -> unit_amount in cents. See the immutability note above. */
const AMOUNTS = new Map<string, number | null>();

async function amountForPrice(priceId: string): Promise<number | null> {
  const cached = AMOUNTS.get(priceId);
  if (cached !== undefined) return cached;
  let amount: number | null = null;
  try {
    const price = await getStripe().prices.retrieve(priceId);
    amount =
      typeof price.unit_amount === "number" && price.unit_amount > 0
        ? price.unit_amount
        : null;
  } catch {
    // Deliberately silent: see "FAILS OPEN" above. This is a display nicety on
    // a page whose real job is to sell the pack, so it must never be able to
    // stop the pack being sold, and it must never alert.
    amount = null;
  }
  // A miss is cached too. A runtime with no Stripe key would otherwise attempt
  // (and throw) five times per page view, forever.
  AMOUNTS.set(priceId, amount);
  return amount;
}

/**
 * Pack id -> price in cents, for every pack whose amount could be resolved.
 * A pack missing from the map is the honest "we do not know", which
 * `toPublicPack` turns into an absent `priceCents` on the wire.
 */
export async function packPriceCents(
  packs: readonly CreditPack[],
): Promise<Map<CreditPack["id"], number>> {
  const out = new Map<CreditPack["id"], number>();
  const resolved = await Promise.all(
    packs.map(async (pack) => {
      const priceId = process.env[pack.priceEnvVar]?.trim();
      if (!priceId) return null;
      const cents = await amountForPrice(priceId);
      return cents === null ? null : ([pack.id, cents] as const);
    }),
  );
  for (const entry of resolved) if (entry) out.set(entry[0], entry[1]);
  return out;
}

/** Test seam only: drop the process-lifetime price cache. */
export function __resetPackPriceCache(): void {
  AMOUNTS.clear();
}
