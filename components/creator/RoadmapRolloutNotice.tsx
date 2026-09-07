"use client";
import { useCallback, useEffect, useState } from "react";
import { notifyOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

/** Mount is the presentation event; server renders/prefetches never consume it. */
export function RoadmapRolloutNotice({ version }: { version: string }) {
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const acknowledge = useCallback(async () => {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/creator/onboarding-roadmap/rollout-seen", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      if (!res.ok) throw new Error("Visit was not saved.");
      notifyOnboardingDisplayChanged();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }, [version]);
  useEffect(() => { void acknowledge(); }, [acknowledge]);
  return <div role="status" className="mb-6 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
    <p>Your setup guide is here again for the new rollout. Your completed steps are saved.</p>
    {failed && <p className="mt-2">We couldn&apos;t save this visit. <button type="button" disabled={busy} onClick={() => void acknowledge()} className="underline underline-offset-2 disabled:opacity-50">Try again</button></p>}
  </div>;
}
