"use client";
import { useCallback, useEffect, useState } from "react";
import type { BoostPreviewWire } from "./BoostCampaignPanel";
import { INCLUDED_FOR_ADMINS } from "@/components/credits/admin-copy";

/** Loading is never interpreted as an included deal. No quote, no purchase. */
export function useBoostQuote(enabled: boolean, campaignId?: string, retryKey?: string | null) {
  const [quote, setQuote] = useState<BoostPreviewWire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setQuote(null); setError(null);
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      if (live) setError("Couldn't check the boost price. Try again before finishing.");
    }, 15_000);
    void (async () => {
      try {
        const res = await fetch(campaignId ? `/api/campaigns/${campaignId}/boost` : "/api/campaigns/boost-quote", { cache: "no-store", signal: controller.signal });
        const data = await res.json() as BoostPreviewWire;
        if (!res.ok || !data.available || !Number.isFinite(data.chargeCredits)) throw new Error("quote unavailable");
        if (live && !controller.signal.aborted) setQuote(data);
      } catch { if (live) setError("Couldn't check the boost price. Try again before finishing."); }
      finally { clearTimeout(timer); }
    })();
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [enabled, campaignId, retryKey, attempt]);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  const blocked = enabled && (!quote || !quote.eligible || (!!quote.blockedReason && !quote.boosted));
  // `cost` stays the server's price: it is the maximum the POST accepts. A
  // full admin is never debited, so only the words change for them.
  const cost = quote?.boosted ? 0 : quote?.chargeCredits;
  const unlimited = quote?.unlimited === true;
  const label = !enabled ? "Go to UGC deal" : cost === undefined ? (error ? "Finish setup" : "Checking boost price…") : cost > 0 && !unlimited ? `Finish setup: ${cost} credits` : "Finish setup: included";
  const description = !enabled || !quote ? null : quote.boosted ? "This UGC Deal is already boosted. No new charge." : !quote.eligible || quote.blockedReason ? "This UGC Deal cannot be boosted on your current allowance. Choose normal or review your plan." : unlimited ? `${INCLUDED_FOR_ADMINS}.` : cost! > 0 ? `${cost} credits are charged when you finish setup, then ${quote.recurringCredits} credits each billing period. Boosting cannot be switched back to normal yourself; contact the team for changes.` : "This UGC Deal uses an included boosted allowance. No credits are charged when you finish setup.";
  return { quote, error, retry, blocked, label, description, cost };
}
