"use client";

/**
 * Visual-verification harness — the Outstand retirement, as a creator sees it.
 *
 * Fidelity level 3 from `e2e/visual/README.md` ("real import"): the REAL
 * `ReconnectAccountsBanner` and the REAL `AccountsContent` are rendered.
 * Both fetch `/api/accounts` themselves, so the ONLY thing stubbed is the
 * network — a fixture payload shaped exactly like the route's output. Nothing
 * about the components can drift from production.
 *
 * The stub is installed in the RENDER BODY, not in an effect: children mount
 * (and fire their own fetches) after this component renders but before any
 * effect of ours would run, so an effect would install it too late and the
 * first paint would be the empty state.
 */
import { Suspense } from "react";
import { ReconnectAccountsBanner } from "@/components/ReconnectAccountsBanner";
import { AccountsContent } from "@/components/accounts/AccountsContent";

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
    if (url.startsWith("/api/user/plan")) return json({ isPro: false });
    if (url.startsWith("/api/accounts/sync-from-pfm")) return json({});
    if (url.startsWith("/api/accounts")) return json(accounts);
    if (url.startsWith("/api/campaigns")) return json([]);
    return new Response("{}", { status: 404 });
  }) as typeof window.fetch;
}

export function OutstandReconnectStates({
  accounts,
  showAccountsCard = false,
}: {
  accounts: readonly unknown[];
  showAccountsCard?: boolean;
}) {
  installFetchStub(accounts);

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-themed/50">
          Site-wide reconnect banner (in-app shell only)
        </p>
        {/* A dashed frame so an ABSENT banner is visibly absent rather than
            indistinguishable from a failed render. */}
        <div className="rounded-lg border border-dashed border-themed/20">
          <ReconnectAccountsBanner />
        </div>
      </div>

      {showAccountsCard && (
        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-themed/50">
            Accounts card — &quot;Needs Reconnect&quot; badge and Reconnect
            button
          </p>
          <Suspense fallback={null}>
            <AccountsContent hideHeading />
          </Suspense>
        </div>
      )}
    </div>
  );
}
