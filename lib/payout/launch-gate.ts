/**
 * Wise production-launch rollout gate (WISE-DESIGN-SPEC.md §3.1, foundation).
 *
 * A SINGLE fail-closed policy resolved server-side. Every money/config route calls
 * `assertPayoutLaunchAllowed(brandId, rail)` BEFORE any read/decrypt/write, and the
 * close-time route resolver consults it so a gated-off brand resolves LEGACY_MANUAL.
 * The UI fetches the SAME effective gate (`resolveEffectivePayoutGate`) so the client
 * and server never disagree — this REPLACES the client-only `PAYOUT_INTEGRATIONS_ENABLED`
 * constant (components/brand/PaymentIntegrationsCard.tsx), which could be trivially
 * bypassed because every underlying API was callable server-side.
 *
 * Policy:
 *   • PAYPAL — allowlist-governed, exactly like the Wise rails. The blanket
 *     "PayPal is ALWAYS blocked" rail ban was REMOVED (owner decision 2026-07-24).
 *     The product is escrow: a brand deposits into Ripple and Ripple pays creators
 *     out over whichever rail each creator uses. Rail choice is a per-creator
 *     detail, so the platform must not refuse a whole rail wholesale — and the
 *     platform PayPal credentials are provisioned. The gate now returns ALLOWED
 *     for PayPal whenever the brand passes the allowlist, which (empty list =
 *     every brand) is every brand by default.
 *     The treasury caveat this note used to carry is GONE (2026-07-26):
 *     `checkPlatformPayPalBalance` (lib/escrow/treasury.ts) no longer returns
 *     UNVERIFIABLE by construction — it performs a REAL
 *     `GET /v1/reporting/balances` read against the platform PayPal app and
 *     returns `ok: true` with the spendable USD figure once a balance is
 *     actually read. UNVERIFIABLE survives only as a DETECTED outcome, for the
 *     one case it was coined for: the REST app authenticates but PayPal refuses
 *     the balance read because the "Transaction Search" feature is not enabled.
 *     So a PayPal hold today is a real treasury/permission condition, never a
 *     structural one — and it is still not a launch-gate concern.
 *   • WISE / MANUAL_WISE — governed by the two Wise SiteSettings switches (the automatic
 *     -batch switch + the `wiseAllSendsEnabled` emergency stop). The per-brand launch
 *     allowlist (`SiteSettings.payoutLaunchAllowlist`) is an OPTIONAL restriction layered
 *     on top: an EMPTY allowlist (the default) allows EVERY brand — owner decision
 *     2026-07-22, "there should not be an allow list; the switches apply for all brands" —
 *     while a NON-EMPTY allowlist restricts the rails to the listed brand ids only (a
 *     canary tool). A brand outside a non-empty list is NOT_ALLOWLISTED.
 *   • CONNECT — NOT gated here. Stripe Connect is a pre-existing production rail with
 *     its own master switch (`SiteSettings.stripeConnectEnabled`); folding it behind the
 *     launch allowlist would regress every live Connect brand.
 *
 * FRESHNESS: the allowlist is a money/config kill-switch, so reads default to
 * `{ fresh: true }` (worker/web split-cache caveat — see lib/site-settings.ts). A
 * caller may pass `{ fresh: false }` for a non-authoritative UI display read.
 */
import { getPayoutLaunchAllowlist } from "@/lib/site-settings";

/**
 * The payout rails the launch gate arbitrates. `MANUAL_WISE` is the manual Wise
 * "Pay Now" path — a distinct entry point from the automatic `WISE` batch lane, but
 * subject to the SAME allowlist requirement (both move Wise money).
 */
export type PayoutRail = "WISE" | "CONNECT" | "PAYPAL" | "MANUAL_WISE";

/**
 * Why the gate allowed or blocked a rail — surfaced to routes and UI.
 *
 * `PAYPAL_BLOCKED` is RETAINED but is no longer produced by any path in this
 * file: the blanket PayPal rail ban was removed (see the header). It is kept as
 * a stable machine-readable code so an operator kill-switch can reintroduce a
 * rail-level stop without inventing a new contract, and so the routes that map
 * a block to an HTTP status keep a rail-scoped code to map. A PayPal refusal
 * today is `NOT_ALLOWLISTED`, identical to Wise.
 */
export type PayoutGateReason = "ALLOWED" | "PAYPAL_BLOCKED" | "NOT_ALLOWLISTED";

/**
 * Thrown by `assertPayoutLaunchAllowed` when a rail is blocked. Carries the rail and a
 * machine-readable `reason` so a route can map it to a 403 with a stable code instead
 * of parsing a message string.
 */
export class PayoutLaunchBlockedError extends Error {
  readonly rail: PayoutRail;
  readonly reason: Exclude<PayoutGateReason, "ALLOWED">;

  constructor(rail: PayoutRail, reason: Exclude<PayoutGateReason, "ALLOWED">) {
    super(
      reason === "PAYPAL_BLOCKED"
        ? "PayPal payouts are not available in this launch."
        : `This brand is not enabled for ${rail} payouts.`,
    );
    this.name = "PayoutLaunchBlockedError";
    this.rail = rail;
    this.reason = reason;
    // Preserve the prototype chain across the TS→ES5 transpile so `instanceof` works.
    Object.setPrototypeOf(this, PayoutLaunchBlockedError.prototype);
  }
}

/** True for the two rails that move Wise money and therefore require allowlisting. */
function isWiseRail(rail: PayoutRail): rail is "WISE" | "MANUAL_WISE" {
  return rail === "WISE" || rail === "MANUAL_WISE";
}

/**
 * Pure policy decision for a single rail given whether the brand PASSES the launch
 * allowlist. No I/O — the single source of truth shared by both
 * `assertPayoutLaunchAllowed` and `resolveEffectivePayoutGate`, so the throwing gate and
 * the UI descriptor can never disagree.
 */
function decideRail(
  rail: PayoutRail,
  passesAllowlist: boolean,
): { allowed: boolean; reason: PayoutGateReason } {
  if (rail === "CONNECT") return { allowed: true, reason: "ALLOWED" };
  // WISE + MANUAL_WISE + PAYPAL — allowed when the brand passes the launch
  // allowlist. An EMPTY allowlist passes EVERY brand (see
  // brandPassesLaunchAllowlist); a non-empty list restricts to its members, so a
  // non-member is NOT_ALLOWLISTED. PayPal joined this lane when its blanket ban
  // was removed, so the one canary/kill control covers every non-Connect rail.
  return passesAllowlist
    ? { allowed: true, reason: "ALLOWED" }
    : { allowed: false, reason: "NOT_ALLOWLISTED" };
}

/**
 * Fail-closed assertion. Throws `PayoutLaunchBlockedError` when `rail` is not allowed
 * for `brandId`; returns void when allowed. Call this at the TOP of every money/config
 * route, before any credential decrypt or provider call.
 *
 * WISE / MANUAL_WISE / PAYPAL read the allowlist FRESH by default (money seam); an EMPTY
 * allowlist passes every brand, a non-empty one restricts to its members. CONNECT is a
 * no-op pass.
 */
export async function assertPayoutLaunchAllowed(
  brandId: string,
  rail: PayoutRail,
  opts?: { fresh?: boolean },
): Promise<void> {
  // CONNECT is not launch-gated — no read needed.
  if (rail === "CONNECT") return;

  const passesAllowlist = await brandPassesLaunchAllowlist(brandId, opts);
  const decision = decideRail(rail, passesAllowlist);
  if (!decision.allowed) {
    throw new PayoutLaunchBlockedError(
      rail,
      decision.reason as Exclude<PayoutGateReason, "ALLOWED">,
    );
  }
}

/**
 * The effective, per-brand launch gate for UI/route consumption (non-throwing). Returns
 * the allow/deny for every rail plus the `allowlisted` flag — true when the brand PASSES
 * the launch allowlist, which is ALWAYS true while the allowlist is empty (empty = all
 * brands allowed) and, for a non-empty list, true only for a listed brand — so a card can
 * render the correct connected/disabled/"not enabled for this brand" state from server
 * truth. Reads the allowlist FRESH by default (pass `{ fresh: false }` for a cache-tolerant
 * UI read).
 */
export async function resolveEffectivePayoutGate(
  brandId: string,
  opts?: { fresh?: boolean },
): Promise<{
  brandId: string;
  allowlisted: boolean;
  wiseAllowed: boolean;
  manualWiseAllowed: boolean;
  connectAllowed: boolean;
  paypalAllowed: boolean;
}> {
  const passesAllowlist = await brandPassesLaunchAllowlist(brandId, opts);
  return {
    brandId,
    allowlisted: passesAllowlist,
    wiseAllowed: decideRail("WISE", passesAllowlist).allowed,
    manualWiseAllowed: decideRail("MANUAL_WISE", passesAllowlist).allowed,
    connectAllowed: decideRail("CONNECT", passesAllowlist).allowed,
    paypalAllowed: decideRail("PAYPAL", passesAllowlist).allowed,
  };
}

/**
 * Whether `brandId` passes the Wise launch allowlist.
 *
 * Owner decision (2026-07-22): the allowlist is an OPTIONAL canary restriction, NOT a
 * required opt-in list. An EMPTY allowlist passes EVERY brand (the two Wise switches are
 * then the only gate); a NON-EMPTY allowlist restricts the Wise rails to the listed brand
 * ids only, so a non-member does not pass. Reads FRESH by default (money/config seam) — a
 * caller may opt into the cached read for a non-authoritative UI display.
 */
async function brandPassesLaunchAllowlist(
  brandId: string,
  opts?: { fresh?: boolean },
): Promise<boolean> {
  const allowlist = await getPayoutLaunchAllowlist({ fresh: opts?.fresh ?? true });
  // Empty allowlist ⇒ no per-brand restriction: every brand passes.
  if (allowlist.length === 0) return true;
  return allowlist.includes(brandId);
}
