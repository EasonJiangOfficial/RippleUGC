/**
 * Dynamic label for the brand "Close Cycle" button.
 *
 * The button should promise "and Pay" ONLY when closing the cycle will
 * actually trigger automatic payouts — Stripe Connect auto-debit or a Wise
 * batch send from the brand's Wise balance. Both are covered by
 * `routeAutoPays` below (Codex F7).
 *
 * When neither applies, the brand still pays each creator manually (PayPal/
 * Wise via Pay Now afterward), so the button must read the plain
 * "Close Cycle".
 *
 * The per-brand signal is derived from the GET /api/stripe/connect/funding-source
 * probe: a non-OK response means the global toggle is OFF (the endpoint 404s),
 * and a `status` other than "ACTIVE" means the brand has no live Connect bank.
 */
export interface FundingSourceProbe {
  /** Whether the funding-source GET responded OK (global toggle ON). */
  ok: boolean;
  /** The funding source status from the response body, when OK. */
  status?: string | null;
}

/** True only when closing a cycle will auto-pay creators via Stripe Connect. */
export function deriveConnectAutoPay(probe: FundingSourceProbe): boolean {
  return probe.ok && probe.status === "ACTIVE";
}

/**
 * WISE-DESIGN-SPEC 4.1 / 7.1 (CTA copy contract, Codex G2 fix): the
 * close-cycle button label for the given auto-pay readiness.
 *
 * MUST be exactly "Close and Pay Cycle" when `willAutoPay` is true, and
 * exactly "Close Cycle" otherwise. The old "Close Cycle + Pay Creators"
 * string is retired everywhere.
 */
export function closeCycleButtonLabel(willAutoPay: boolean): string {
  return willAutoPay ? "Close and Pay Cycle" : "Close Cycle";
}

/**
 * The route a closing cycle resolves to (single source of truth: the
 * server-side `resolvePayoutRoute` in lib/pay-cycle-service.ts), mirrored to the
 * client via the funding-preview response.
 */
export type ResolvedPayoutRoute =
  | "CONNECT"
  | "WISE_BATCH"
  | "LEGACY_MANUAL"
  // Per-creator payout rails: BOTH auto lanes active in one close (some creators
  // pay via Stripe Connect, others via Wise).
  | "MIXED";

/**
 * Codex F7: does the RESOLVED route auto-pay creators at close? BOTH Connect
 * (bank auto-debit) and the Wise batch (from the brand's Wise balance) do; the
 * legacy/manual fallback does not. The close-cycle button label must reflect
 * this — a WISE_BATCH-routed brand must see "Close and Pay Cycle", not the
 * plain "Close Cycle" the Connect-only signal produced.
 */
export function routeAutoPays(route: ResolvedPayoutRoute): boolean {
  return route === "CONNECT" || route === "WISE_BATCH" || route === "MIXED";
}

/**
 * §4.1 row 5 (wave-2.5 addendum item 9): the button-label auto-pay signal must also account
 * for the previewed AMOUNTS. `routeAutoPays` alone keys purely on the route TYPE, so a
 * zero-eligible WISE_BATCH close (no creator is Wise-payable) or a zero-debit CONNECT close
 * (no fundable creator ⇒ no ACH debit) would still render "Close and Pay Cycle" ENABLED even
 * though NOBODY is paid — the exact truthfulness bug this closes. A close only auto-pays when
 * money will actually move: WISE_BATCH needs ≥1 eligible creator; CONNECT needs a positive
 * total debit. This mirrors the zero-eligible / zero-debit "Close Cycle" row of
 * {@link resolveCloseCycleState}, so the modal label agrees with the full state resolver.
 */
export function routeAutoPaysWithAmounts(
  route: ResolvedPayoutRoute,
  amounts: { eligibleCount: number; totalDebitCents: number },
): boolean {
  if (!routeAutoPays(route)) return false;
  if (route === "WISE_BATCH") return amounts.eligibleCount > 0;
  // MIXED — auto-pays when ANY lane will actually pay someone (the caller passes
  // the combined auto-paid creator count + combined moving cents).
  if (route === "MIXED")
    return amounts.eligibleCount > 0 && amounts.totalDebitCents > 0;
  // CONNECT — only auto-pays when the ACH debit is positive.
  return amounts.totalDebitCents > 0;
}

/**
 * Codex F8: the one-line note the close-confirm modal shows under a WISE_BATCH
 * preview when some of the cycle's creators are NOT Wise-payable (a different
 * payout method / no Wise email). Those creators are left PENDING for the manual
 * lane rather than paid by the batch, so the modal must say so instead of
 * implying everyone is paid automatically. Returns null when nobody is left
 * behind (every creator is Wise-eligible), so the caller renders nothing.
 */
export function manualPayoutRemainderLine(
  ineligibleCount: number,
): string | null {
  if (!Number.isFinite(ineligibleCount) || ineligibleCount <= 0) return null;
  const noun = ineligibleCount === 1 ? "creator" : "creators";
  return `${ineligibleCount} ${noun} using other payout methods will remain for manual payout.`;
}

/**
 * Per-creator payout rails: the counts of the per-rail SPLIT the funding preview
 * resolved for this close. wise/stripe = creators the lanes WILL actually pay;
 * manual = everyone else with positive pay (unset rail, prerequisites unmet,
 * lane-ineligible, auto-payout-off). unsetCount/autoOffCount are the honest,
 * DISJOINT sub-reasons within manual (reported separately so a brand sees WHY
 * nobody pays — "no payout method set" vs "auto payout off" vs an unready lane).
 */
export interface RailSplitSummary {
  wiseCount: number;
  stripeCount: number;
  manualCount: number;
  autoOffCount?: number;
  /** Creators with NO payout rail set at all (owner ruling, 2026-07-23: rail +
   *  auto payout are per-creator only, so "unset" is its own honest reason,
   *  distinct from "auto payout off"). */
  unsetCount?: number;
}

/**
 * The one-line per-rail split summary the close-confirm modal renders, e.g.
 *   "Paying 3 creators via Wise and 2 via Stripe; 1 remains for manual payout."
 *   "Paying 2 creators via Stripe; 3 remain for manual payout (auto payout off)."
 *   "3 manual (no payout method set)."
 * Returns null when there is nothing to summarize (all counts zero) so the
 * caller renders nothing.
 */
export function railSplitSummaryLine(
  summary: RailSplitSummary | null | undefined,
): string | null {
  if (!summary) return null;
  const wise = Math.max(0, Math.floor(summary.wiseCount || 0));
  const stripe = Math.max(0, Math.floor(summary.stripeCount || 0));
  const manual = Math.max(0, Math.floor(summary.manualCount || 0));
  const autoOff = Math.max(0, Math.floor(summary.autoOffCount || 0));
  const unset = Math.max(0, Math.floor(summary.unsetCount || 0));
  if (wise === 0 && stripe === 0 && manual === 0) return null;

  const creatorNoun = (n: number) => (n === 1 ? "creator" : "creators");
  const paying: string[] = [];
  if (wise > 0) paying.push(`${wise} ${creatorNoun(wise)} via Wise`);
  if (stripe > 0)
    paying.push(
      paying.length > 0 ? `${stripe} via Stripe` : `${stripe} ${creatorNoun(stripe)} via Stripe`,
    );

  // Honest reason(s) behind the manual bucket. unset (no rail chosen at all)
  // and autoOff (a rail chosen, toggle off) are disjoint — a reason names
  // itself ALONE when it accounts for the ENTIRE manual count; otherwise each
  // nonzero reason is itemized (a residual, unnamed remainder is a chosen
  // rail whose lane isn't ready — the pre-existing unlabeled case).
  const reasons: string[] = [];
  if (unset > 0) {
    reasons.push(
      unset >= manual ? "no payout method set" : `${unset} with no payout method set`,
    );
  }
  if (autoOff > 0) {
    reasons.push(
      autoOff >= manual ? "auto payout off" : `${autoOff} with auto payout off`,
    );
  }
  const manualSuffix = reasons.length > 0 ? ` (${reasons.join(", ")})` : "";
  const manualPart =
    manual > 0
      ? `${manual} ${manual === 1 ? "remains" : "remain"} for manual payout${manualSuffix}`
      : null;

  if (paying.length === 0) {
    // Nobody auto-pays — the whole cycle is manual.
    return `${manual} ${creatorNoun(manual)} ${manual === 1 ? "remains" : "remain"} for manual payout${manualSuffix}.`;
  }
  const payingLine = `Paying ${paying.join(" and ")}`;
  return manualPart ? `${payingLine}; ${manualPart}.` : `${payingLine}.`;
}

/**
 * WISE-DESIGN-SPEC 4.1: the balance readiness of a WISE_BATCH preview.
 * `sufficient` is the only state that may enable the "Close and Pay Cycle"
 * CTA; `insufficient` and `unknown` must both disable it.
 */
export type WiseBalanceState = "sufficient" | "insufficient" | "unknown";

/**
 * Which body-copy template the close-confirm modal should render for a
 * resolved close-cycle state. The modal owns the actual copy strings; this
 * key is a stable, testable seam between the resolver and the presentation
 * layer so tests can assert *which* message applies without duplicating the
 * literal body text here.
 */
export type CloseCycleBodyCopyKey =
  | "legacyManual"
  | "connectReady"
  | "wiseSufficient"
  | "wiseInsufficientOrUnknown"
  | "zeroEligible"
  | "previewError"
  // Per-creator rails: both lanes pay in one close (split summary rendered).
  | "mixedReady";

/** Input to `resolveCloseCycleState` — the server-resolved preview facts. */
export interface CloseCycleStateInput {
  /** The server-resolved payout route, or null when unresolved (e.g. still loading / never previewed). */
  route: ResolvedPayoutRoute | null;
  /** Count of creators eligible for automatic payout in this cycle. */
  eligibleCount: number;
  /** Total amount (in cents) that would be auto-debited/sent at close. */
  totalDebitCents: number;
  /** WISE_BATCH/MIXED Wise-lane balance readiness; irrelevant for other routes. */
  balanceState?: WiseBalanceState;
  /** True when the funding preview failed to load/resolve. */
  previewError: boolean;
  /**
   * Per-creator rails: the per-lane amounts of a MIXED preview. Required for a
   * MIXED route (the balance gate applies ONLY when the Wise lane actually
   * moves money — a mixed cycle whose Wise lane is empty must not be blocked by
   * an unknown balance).
   */
  mixed?: {
    connectDebitCents: number;
    connectFundableCount: number;
    wiseEligibleTotalCents: number;
    wiseEligibleCount: number;
  };
}

/** The resolved close-cycle button + body-copy state for the confirm modal. */
export interface CloseCycleState {
  label: string;
  enabled: boolean;
  bodyCopyKey: CloseCycleBodyCopyKey;
}

/**
 * WISE-DESIGN-SPEC 4.1: the full close-confirm modal state resolver.
 *
 * Copy and enablement are chosen from the **server-resolved route +
 * balanceState**, never from the brand's chosen rail, and a payable preview
 * is never silently downgraded to close-only. Table (spec 4.1):
 *
 *  - `LEGACY_MANUAL`                              -> "Close Cycle", enabled
 *  - `CONNECT`, totalDebitCents > 0                -> "Close and Pay Cycle", enabled
 *  - `WISE_BATCH`, eligibleCount > 0, sufficient    -> "Close and Pay Cycle", enabled
 *  - `WISE_BATCH`, insufficient/unknown balance     -> "Close and Pay Cycle", DISABLED
 *  - `WISE_BATCH`/`CONNECT`, eligibleCount=0
 *      or totalDebitCents=0                         -> "Close Cycle", enabled
 *  - preview error / unresolved route (null)        -> "Close and Pay Cycle", DISABLED
 *      (never auto-pay copy)
 */
export function resolveCloseCycleState(
  input: CloseCycleStateInput,
): CloseCycleState {
  const { route, eligibleCount, totalDebitCents, balanceState, previewError } =
    input;

  if (previewError || route === null) {
    return {
      label: "Close and Pay Cycle",
      enabled: false,
      bodyCopyKey: "previewError",
    };
  }

  if (route === "LEGACY_MANUAL") {
    return { label: "Close Cycle", enabled: true, bodyCopyKey: "legacyManual" };
  }

  if (route === "MIXED") {
    // Per-creator rails: enablement follows the LANES that actually move money.
    // Missing per-lane amounts fail CLOSED (never enable an auto-pay CTA on
    // unconfirmed numbers — same posture as previewError).
    const mixed = input.mixed;
    if (!mixed) {
      return {
        label: "Close and Pay Cycle",
        enabled: false,
        bodyCopyKey: "previewError",
      };
    }
    const wiseMoves =
      mixed.wiseEligibleCount > 0 && mixed.wiseEligibleTotalCents > 0;
    const connectMoves =
      mixed.connectFundableCount > 0 && mixed.connectDebitCents > 0;
    if (!wiseMoves && !connectMoves) {
      return { label: "Close Cycle", enabled: true, bodyCopyKey: "zeroEligible" };
    }
    // The Wise balance gate applies ONLY when the Wise lane moves money —
    // insufficient/unknown then fails closed exactly as the pure Wise route.
    if (wiseMoves && balanceState !== "sufficient") {
      return {
        label: "Close and Pay Cycle",
        enabled: false,
        bodyCopyKey: "wiseInsufficientOrUnknown",
      };
    }
    return {
      label: "Close and Pay Cycle",
      enabled: true,
      bodyCopyKey: "mixedReady",
    };
  }

  // route is CONNECT or WISE_BATCH from here on.
  const zeroEligible = eligibleCount <= 0 || totalDebitCents <= 0;
  if (zeroEligible) {
    return { label: "Close Cycle", enabled: true, bodyCopyKey: "zeroEligible" };
  }

  if (route === "WISE_BATCH") {
    if (balanceState === "sufficient") {
      return {
        label: "Close and Pay Cycle",
        enabled: true,
        bodyCopyKey: "wiseSufficient",
      };
    }
    // insufficient, unknown, or unspecified -> fail closed, never auto-pay.
    return {
      label: "Close and Pay Cycle",
      enabled: false,
      bodyCopyKey: "wiseInsufficientOrUnknown",
    };
  }

  // route === "CONNECT"
  return {
    label: "Close and Pay Cycle",
    enabled: true,
    bodyCopyKey: "connectReady",
  };
}
