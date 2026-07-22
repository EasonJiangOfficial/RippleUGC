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
 * Policy (fail-closed, spec 3.1):
 *   • PAYPAL  — ALWAYS blocked. PayPal payouts do not ship this launch; the OAuth /
 *     reconciliation fixes are a separate deferred workstream (spec §2 non-goals, 6.8).
 *     Blocked WITHOUT any settings read, so a blocked call makes zero provider work.
 *   • WISE / MANUAL_WISE — allowed ONLY when the brand id is in the per-brand launch
 *     allowlist (`SiteSettings.payoutLaunchAllowlist`). The allowlist defaults EMPTY,
 *     so the gate is OFF for everyone until an admin adds a brand (empty = nobody).
 *   • CONNECT — NOT gated here. Stripe Connect is a pre-existing production rail with
 *     its own master switch (`SiteSettings.stripeConnectEnabled`); folding it behind
 *     the empty Wise allowlist would regress every live Connect brand. This gate only
 *     governs the NEW launch surface (Wise + the always-blocked PayPal).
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

/** Why the gate allowed or blocked a rail — surfaced to routes (403 mapping) and UI. */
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
 * Pure policy decision for a single rail given whether the brand is allowlisted. No
 * I/O — the single source of truth shared by both `assertPayoutLaunchAllowed` and
 * `resolveEffectivePayoutGate`, so the throwing gate and the UI descriptor can never
 * disagree.
 */
function decideRail(
  rail: PayoutRail,
  allowlisted: boolean,
): { allowed: boolean; reason: PayoutGateReason } {
  if (rail === "PAYPAL") return { allowed: false, reason: "PAYPAL_BLOCKED" };
  if (rail === "CONNECT") return { allowed: true, reason: "ALLOWED" };
  // WISE + MANUAL_WISE
  return allowlisted
    ? { allowed: true, reason: "ALLOWED" }
    : { allowed: false, reason: "NOT_ALLOWLISTED" };
}

/**
 * Fail-closed assertion. Throws `PayoutLaunchBlockedError` when `rail` is not allowed
 * for `brandId`; returns void when allowed. Call this at the TOP of every money/config
 * route, before any credential decrypt or provider call.
 *
 * PayPal is rejected WITHOUT reading settings (always blocked → zero DB/provider work).
 * Wise rails read the allowlist FRESH by default (money seam). CONNECT is a no-op pass.
 */
export async function assertPayoutLaunchAllowed(
  brandId: string,
  rail: PayoutRail,
  opts?: { fresh?: boolean },
): Promise<void> {
  // PayPal is unconditionally blocked — short-circuit before any settings read.
  if (rail === "PAYPAL") {
    throw new PayoutLaunchBlockedError("PAYPAL", "PAYPAL_BLOCKED");
  }
  // CONNECT is not launch-gated — no read needed.
  if (rail === "CONNECT") return;

  const allowlisted = await isBrandAllowlisted(brandId, opts);
  const decision = decideRail(rail, allowlisted);
  if (!decision.allowed) {
    throw new PayoutLaunchBlockedError(
      rail,
      decision.reason as Exclude<PayoutGateReason, "ALLOWED">,
    );
  }
}

/**
 * The effective, per-brand launch gate for UI/route consumption (non-throwing). Returns
 * the allow/deny for every rail plus the raw `allowlisted` flag so a card can render the
 * correct connected/disabled/"not enabled for this brand" state from server truth. Reads
 * the allowlist FRESH by default (pass `{ fresh: false }` for a cache-tolerant UI read).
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
  const allowlisted = await isBrandAllowlisted(brandId, opts);
  return {
    brandId,
    allowlisted,
    wiseAllowed: decideRail("WISE", allowlisted).allowed,
    manualWiseAllowed: decideRail("MANUAL_WISE", allowlisted).allowed,
    connectAllowed: decideRail("CONNECT", allowlisted).allowed,
    paypalAllowed: decideRail("PAYPAL", allowlisted).allowed,
  };
}

/**
 * Membership test against the launch allowlist. Reads FRESH by default (money/config
 * seam) — a caller may opt into the cached read for a non-authoritative UI display.
 */
async function isBrandAllowlisted(
  brandId: string,
  opts?: { fresh?: boolean },
): Promise<boolean> {
  const allowlist = await getPayoutLaunchAllowlist({ fresh: opts?.fresh ?? true });
  return allowlist.includes(brandId);
}
