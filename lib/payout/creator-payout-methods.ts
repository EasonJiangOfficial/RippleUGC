/**
 * Which payout destinations a creator may choose FOR A GIVEN BRAND — the ONE
 * predicate behind both the creator settings UI and the server that accepts the
 * creator's choice.
 *
 * ─── Why this exists ───────────────────────────────────────────────────────
 * The rule it enforces is a product invariant, not a UI detail: a creator must
 * never be able to select a destination that cannot receive money in their
 * brand's configuration. Before this module the answer lived inline in
 * `GET /api/creator/brand-payout-info/[brandId]` and was consulted ONLY by that
 * read — the POST that persists the choice accepted `method: "PAYPAL"` from any
 * member of any brand, so a stale tab, a direct API call, or a brand that
 * disconnected PayPal after the fact could all leave a `CreatorPayoutInfo` row
 * pointing at a rail nobody can pay. The brand then opens "Pay Now", the modal
 * reports "PayPal not connected", and its CTA used to send them to
 * `/brand/settings#integrations` — a page that no longer carries the connect
 * row at all. The Wise/PayPal connect card now lives, unconditionally, at
 * `/brand/payments#brand-funding-source`
 * (components/brand/BrandFundingSection.tsx). It was a dead end at the end of
 * a money flow.
 *
 * ─── The two lanes a brand can pay over ────────────────────────────────────
 * "Can this brand pay method M?" has TWO true answers, and the old inline
 * version only knew the first:
 *
 *  1. BRAND-CREDENTIAL lane — the brand has its own CONNECTED
 *     `PaymentIntegration` row for that provider and pays from its own account.
 *     This is what the previous inline query measured.
 *
 *  2. PLATFORM-CREDENTIAL (escrow) lane — the brand is `User.escrowEnabled`, so
 *     it deposits into Ripple and RIPPLE pays creators out of its OWN Wise and
 *     PayPal accounts. An escrow brand connects no providers at all (its
 *     settings page renders `EscrowPointerCard` instead of the provider rows),
 *     and `lib/escrow/disburse.ts` dispatches real PAYPAL and WISE legs from
 *     `lib/payout/platform-credentials.ts` for exactly these brands.
 *
 * Measuring lane 1 alone gets escrow brands EXACTLY BACKWARDS: they would be
 * reported as accepting nothing, and the settings card would tell their
 * creators "this brand hasn't configured a payout method yet" — for brands that
 * can, in fact, pay both rails. That is also why the coherent fix for the
 * PayPal dead end is NOT "stop offering PayPal to creators": the escrow lane
 * pays PayPal today, from platform credentials, with no brand-side button
 * involved. Removing the option outright would break it.
 *
 * ─── What this module is NOT ───────────────────────────────────────────────
 * It answers "is this destination REACHABLE at all for this brand?" and nothing
 * else. It is not a launch gate, not a kill switch, and not a treasury check.
 * Every send still passes the real money gates at dispatch time
 * (`lib/payout/launch-gate.ts`, `lib/escrow/kill-switch.ts`,
 * `lib/escrow/treasury.ts`). Being listed here never means "this payment will
 * succeed" — only "choosing this is not self-evidently futile".
 */
import { prisma } from "@/lib/prisma";

/** The two destinations a `CreatorPayoutInfo` row can name. */
export type CreatorPayoutMethod = "PAYPAL" | "WISE";

/**
 * Which lane makes the brand's accepted methods payable. Callers use it to
 * explain WHY a method is (un)available without re-deriving the reason.
 */
export type BrandPayoutLane =
  /** Ripple pays from platform credentials (`User.escrowEnabled`). */
  | "ESCROW_PLATFORM"
  /** The brand pays from its own connected provider accounts. */
  | "BRAND_CREDENTIAL";

export interface BrandAcceptedPayoutMethods {
  lane: BrandPayoutLane;
  methods: CreatorPayoutMethod[];
}

/**
 * The rails the ESCROW disburse router can actually dispatch from platform
 * credentials. Kept as an explicit constant rather than "both members of
 * CreatorPayoutMethod" so that adding a third `CreatorPayoutMethod` later does
 * not silently claim escrow can pay it.
 *
 * Deliberately does NOT include Stripe Connect: that is a creator-global
 * account (`ConnectedPayoutAccount`), not a per-brand `CreatorPayoutInfo`
 * destination, and the settings card sources its availability separately from
 * `GET /api/creator/payout-account`.
 */
const ESCROW_PLATFORM_METHODS: readonly CreatorPayoutMethod[] = ["PAYPAL", "WISE"];

/**
 * Resolve the methods `brandId` can actually pay a creator over.
 *
 * Escrow is checked FIRST and short-circuits: an escrow brand's own
 * `PaymentIntegration` rows (if any legacy ones linger) are irrelevant, because
 * its cycles are disbursed by `lib/escrow/disburse.ts` from Ripple's platform
 * credentials, never from the brand's.
 */
export async function resolveBrandAcceptedPayoutMethods(
  brandId: string,
): Promise<BrandAcceptedPayoutMethods> {
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { escrowEnabled: true },
  });

  if (brand?.escrowEnabled) {
    return { lane: "ESCROW_PLATFORM", methods: [...ESCROW_PLATFORM_METHODS] };
  }

  const integrations = await prisma.paymentIntegration.findMany({
    where: { brandId, status: "CONNECTED", provider: { in: ["PAYPAL", "WISE"] } },
    select: { provider: true },
  });
  return {
    lane: "BRAND_CREDENTIAL",
    methods: Array.from(
      new Set(integrations.map((i) => i.provider as CreatorPayoutMethod)),
    ),
  };
}

/**
 * Server-side enforcement helper for the write path: `true` when `brandId` can
 * receive a creator's choice of `method`.
 *
 * The UI already hides an unpayable method, but the UI is not the gate — a
 * stale tab or a direct POST bypasses it entirely, and the brand's
 * configuration can change between the read that populated the form and the
 * write that submits it.
 */
export async function brandAcceptsPayoutMethod(
  brandId: string,
  method: CreatorPayoutMethod,
): Promise<boolean> {
  const { methods } = await resolveBrandAcceptedPayoutMethods(brandId);
  return methods.includes(method);
}
