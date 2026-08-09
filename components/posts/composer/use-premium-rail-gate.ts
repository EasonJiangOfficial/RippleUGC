"use client";

/**
 * The ONE client-side reader of `GET /api/posts/premium-rail`.
 *
 * Two surfaces mount the rail control — `NewVideoComposer`'s schedule step and
 * `PlannerSlideout`'s compose form — and a second copy of "fetch, and on
 * failure do NOT offer the rail" is exactly the kind of duplicate that drifts
 * apart. `components/credits/use-credit-balance.ts` exists for the same reason
 * and is the shape this follows.
 *
 * ⚠️ FAIL CLOSED, NOT FAIL ZERO — AND THAT IS THE OPPOSITE OF THE BALANCE HOOK.
 * `useCreditBalance` fails QUIET because the worst case there is a missing
 * number on a card. Here the worst case is offering a creator a paid rail we
 * could not confirm they are eligible for, on a deployment we could not confirm
 * can deliver it. So a failed fetch leaves `gate` at `null`, which
 * `evaluatePremiumRailOffer` reports as `LOADING` — hidden. Nobody is ever
 * offered the premium rail on the strength of a request that did not answer.
 *
 * ⚠️ LAZY, NEVER ON MOUNT. `enabled` gates the fetch so the planner slideout
 * does not probe the gate every time a row is opened for a caption edit. The
 * caller turns it on when the control is about to be rendered — the same
 * discipline `NewVideoComposer` already applies to the editing gate ("most
 * composer sessions are the Post path and never need it").
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { PremiumRailGate } from "@/lib/plan/premium-rail";

export interface PremiumRailGateState {
  /** `null` until a fetch has SUCCEEDED. A failure leaves it null — see above. */
  gate: PremiumRailGate | null;
  loading: boolean;
  /** Distinct from `gate === null` so a caller could retry. Never coerced. */
  failed: boolean;
  reload: () => Promise<void>;
}

/**
 * @param enabled fetch when true. Flipping it false does NOT discard a gate
 *                already in hand — closing and reopening a slideout should not
 *                re-probe.
 * @param provided Pre-fetched gate. Supply it to render synchronously (a test,
 *                 the visual harness); pass `undefined` and the hook fetches.
 */
export function usePremiumRailGate(
  enabled: boolean,
  provided?: PremiumRailGate | null,
): PremiumRailGateState {
  const [gate, setGate] = useState<PremiumRailGate | null>(provided ?? null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // The REF is the real once-only lock: two renders in the same tick both pass
  // a state-only guard. Same pattern as the composer's `gateFetchedRef`.
  const fetchedRef = useRef(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch("/api/posts/premium-rail");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setGate((await res.json()) as PremiumRailGate);
    } catch {
      // Deliberately does NOT clear a previously-good gate: a transient network
      // blip mid-session should not yank a control the creator is looking at.
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (provided !== undefined) return;
    if (!enabled || fetchedRef.current) return;
    fetchedRef.current = true;
    void reload();
  }, [enabled, provided, reload]);

  useEffect(() => {
    if (provided !== undefined) setGate(provided);
  }, [provided]);

  return { gate, loading, failed, reload };
}
