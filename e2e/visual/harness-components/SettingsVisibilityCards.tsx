"use client";

/**
 * Visual harness for the REAL `components/settings/AudienceVisibilityCard.tsx`
 * (Settings -> "What people see"), imported rather than copied so it cannot
 * drift from the shipped card.
 *
 * Why it needs a harness: the card is behind org-owner auth, and the state
 * this branch is actually about — the initial GET FAILING — is unreachable by
 * hand. That failed-load state is where the data-loss bug lived: the card
 * booted with empty defaults, the GET's `.catch` left them empty, and a
 * routine Save PATCHed `hiddenNavItems: []` over every `staff:<role>:*` key.
 *
 * Both columns render the real card. The only difference is what the stubbed
 * transport answers, so the screenshots compare like with like:
 *   left  — the GET succeeds, Save is live.
 *   right — the GET 500s, Save is locked and the reason is on screen.
 *
 * The stub is installed DURING RENDER (not in an effect) because React runs a
 * parent's render body before any child's effect — which is exactly when the
 * cards fire their mount-time GET. Same pattern as InlineVideoPlayerStates.
 */
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import { AudienceVisibilityCard } from "@/components/settings/AudienceVisibilityCard";
import { SETTINGS_VISIBILITY_FIXTURE } from "@/e2e/visual/fixtures/settings-visibility";

/** Distinct endpoints so one stub can answer differently per column. */
export const OK_ENDPOINT = "/api/community/settings?harness=ok";
export const FAIL_ENDPOINT = "/api/community/settings?harness=fail";

function installStubFetch() {
  const passthrough = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("harness=fail")) {
      // A non-ok response is the same class of failure as a rejected fetch:
      // the card must treat BOTH as "we do not know what is stored".
      return {
        ok: false,
        status: 500,
        text: async () => "",
        json: async () => ({ error: "Request failed" }),
      } as unknown as Response;
    }
    if (url.includes("harness=ok")) {
      const body =
        init?.method === "PATCH"
          ? { ...SETTINGS_VISIBILITY_FIXTURE, ...JSON.parse(String(init.body)) }
          : SETTINGS_VISIBILITY_FIXTURE;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      } as unknown as Response;
    }
    return passthrough(input, init);
  }) as typeof fetch;
}

export function SettingsVisibilityCards() {
  // useState's initializer runs exactly once, during this parent's first
  // render — before either card mounts and fires its GET.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <ToastProvider>
      <div className="min-h-screen bg-[var(--background)] p-4">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-themed">
              Settings loaded — Save is live
            </h2>
            <AudienceVisibilityCard endpoint={OK_ENDPOINT} items={[]} />
          </section>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-themed">
              Load failed — Save stays locked
            </h2>
            <AudienceVisibilityCard endpoint={FAIL_ENDPOINT} items={[]} />
          </section>
        </div>
      </div>
    </ToastProvider>
  );
}
