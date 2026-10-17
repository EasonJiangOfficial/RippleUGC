"use client";

/**
 * Visual-verification harness — the YouTube "own limit" reconnect prompt.
 *
 * Fidelity level 3 from `e2e/visual/README.md` ("real import"): the REAL
 * `YouTubeDirectReconnectBanner`, which fetches `/api/accounts` itself, so the
 * only thing stubbed is the network. Installed in the RENDER BODY so the first
 * child fetch already sees it (see OutstandReconnectStates).
 */
import { YouTubeDirectReconnectBanner } from "@/components/YouTubeDirectReconnectBanner";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

let installed = false;

function installFetchStub(accounts: readonly unknown[]) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/accounts")) return json(accounts);
    // The dismissal column (useBannerDismissal): not dismissed, so it shows.
    if (url.startsWith("/api/user/profile")) return json({ youtubeDirectBannerDismissed: false });
    return new Response("{}", { status: 404 });
  }) as typeof window.fetch;
}

export function YouTubeDirectReconnectStates({
  accounts,
}: {
  accounts: readonly unknown[];
}) {
  installFetchStub(accounts);
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium uppercase tracking-wide text-themed/50">
        App-shell banner row (rollout on, one flagged channel)
      </p>
      <div className="rounded-lg border border-dashed border-themed/20">
        <YouTubeDirectReconnectBanner enabled />
      </div>
    </div>
  );
}
