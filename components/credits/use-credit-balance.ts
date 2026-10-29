"use client";

/**
 * The one client-side reader of `GET /api/credits/balance`.
 *
 * Extracted from `CreditBalanceCard` when the sidebar grew its own compact
 * credit block (owner: *"in the nav bar add the credits bar and also getting
 * more credits"*). Two surfaces, one fetch/parse/branch path — a second copy
 * of "fetch, and on failure do NOT render a zero" is exactly the kind of
 * duplicate that drifts apart and starts telling one of the two surfaces that
 * a creator with a full balance is broke.
 *
 * ⚠️ FAIL QUIET, NOT FAIL ZERO. `failed` is a distinct state from
 * `balance === null`; neither is ever coerced to 0. Callers decide how loud to
 * be about it (the card offers Retry, the sidebar renders nothing) but neither
 * may invent a number.
 */
import { useCallback, useEffect, useState } from "react";
import { CREDITS_CHANGED_EVENT } from "./credits-changed";

/** Mirrors `CreditBalanceResponse` in app/api/credits/balance/route.ts. */
export type CreditBalanceView =
  /** Owner spec Q8 — outside the credit system. No numbers, on purpose. */
  | { metered: false; plan: string }
  /**
   * ADMIN — never charged. Deliberately carries NO numeric field: "Unlimited"
   * is a word, not a balance, and there is no `balanceCredits: Infinity` to
   * render. Distinguished from the Q8 case by the presence of this key.
   */
  | { metered: false; unlimited: true; plan: string }
  | {
      metered: true;
      plan: string;
      balanceCredits: number;
      monthlyAllotmentCredits: number;
      /** Retired 2026-10-21, always 0: posting costs no credits. Never render it. */
      postCostCredits: number;
      editCostCredits: number;
      accountStatus: "ACTIVE" | "FROZEN";
      currentCycleKey: string | null;
      /** The next edit spends purchased credits (the plan no longer covers it). */
      nextEditNeedsCredits?: boolean;
      /** An admin paused editing on this plan. Absent on an older server = not paused. */
      editingPaused?: boolean;
      lowBalance: boolean;
    };

/** `1 credit` / `4 credits`. A hard-coded plural reads as a bug to the person
 *  who has exactly one left — the same helper the edit-request board uses. */
export function credits(n: number): string {
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/**
 * Is this account never charged (ADMIN)? The ONE predicate every credit
 * surface reads, so "Unlimited" cannot disagree between the sidebar pill, the
 * balance card, the credits page and the cost notes.
 *
 * `planFlag` is `creditUnlimited` off `GET /api/user/plan` — the surfaces that
 * only hold the plan payload (the sidebar's mount gate) pass it; the wire
 * balance's own `unlimited: true` is the other, equal source. Either is enough.
 */
export function isUnlimitedCredits(
  balance: CreditBalanceView | null | undefined,
  planFlag?: boolean,
): boolean {
  if (planFlag === true) return true;
  return !!balance && !balance.metered && "unlimited" in balance && balance.unlimited === true;
}

export { INCLUDED_FOR_ADMINS } from "./admin-copy";

export interface CreditBalanceState {
  balance: CreditBalanceView | null;
  loading: boolean;
  failed: boolean;
  reload: () => Promise<void>;
}

/**
 * @param provided Pre-fetched balance. Supply it to render synchronously (a
 * server component that already has the data, a test, the visual harness);
 * pass `undefined` and the hook fetches `/api/credits/balance` itself.
 */
export function useCreditBalance(
  provided?: CreditBalanceView | null,
): CreditBalanceState {
  const [balance, setBalance] = useState<CreditBalanceView | null>(provided ?? null);
  const [loading, setLoading] = useState(provided === undefined);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      // ⛔ NEVER CACHED. This is the money readout, and the top-up return
      // polls it precisely to watch the number move.
      const res = await fetch("/api/credits/balance", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setBalance((await res.json()) as CreditBalanceView);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (provided === undefined) void reload();
  }, [provided, reload]);

  useEffect(() => {
    if (provided !== undefined) setBalance(provided);
  }, [provided]);

  /**
   * Catch up when something else in the app moves the balance. Every
   * self-fetching surface listens, so the sidebar readout cannot sit on a
   * stale number while another surface on the same page names a new one. A
   * `provided` balance is owned by its caller and is left alone.
   *
   * ⚠️ SPENDS FIRE THIS TOO, SINCE 2026-09-06. This used to be a
   * top-up-only channel — `TopupReturnCelebration` polling until the Stripe
   * webhook landed was the ONE dispatcher — so a DEBIT never reached any
   * readout at all. The owner scheduled a boosted post, was charged 2 credits,
   * and the sidebar kept reading 500 until a hard reload. See
   * `components/credits/credits-changed.ts` for the door and its callers.
   */
  useEffect(() => {
    if (provided !== undefined) return;
    const onChanged = () => void reload();
    window.addEventListener(CREDITS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CREDITS_CHANGED_EVENT, onChanged);
  }, [provided, reload]);

  return { balance, loading, failed, reload };
}
