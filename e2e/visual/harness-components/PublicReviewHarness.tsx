"use client";

/**
 * Visual harness for the REAL `app/review/[token]/page.tsx` — imported, not
 * copied, so it cannot drift from the shipped page.
 *
 * The page drives itself entirely off `fetch("/api/public/review/{token}")`, so
 * the only thing between it and a screenshot is that transport. This wrapper
 * installs a deterministic stub `fetch` keyed on the `?state=` param.
 *
 * The stub is installed DURING RENDER (a `useState` initializer, which React
 * runs exactly once before any child effect), because the page fires its load
 * from a mount effect. Installing it in an effect here would race.
 *
 * ACTIONS ARE STUBBED TOO. Clicking Approve or Deny in the harness POSTs to the
 * same stubbed fetch, which answers with the decided state — so the
 * post-decision screens can be captured by driving the real buttons rather than
 * by hand-feeding a different fixture. Nothing reaches a route, a queue, or a
 * database: a real approve publishes irreversibly to a live social account, and
 * that must never be reachable from a screenshot script.
 */
import { useState } from "react";
import PublicReviewPage from "@/app/review/[token]/page";
import { HARNESS_REVIEW_STATES } from "@/e2e/visual/fixtures/public-review";

/** What a POST /approve, /deny or /feedback resolves to, per starting state. */
const DECISION_RESULT: Record<string, string> = {
  approve: "approved",
  deny: "denied",
  feedback: "changes-requested",
};

function installStubFetch(initialState: string) {
  let current = initialState;

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const method = (init?.method ?? "GET").toUpperCase();

    if (method === "POST") {
      const action = /\/(approve|deny|feedback)$/.exec(url)?.[1];
      if (action) current = DECISION_RESULT[action] ?? current;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, status: "OK", applied: true }),
      } as unknown as Response;
    }

    const entry = HARNESS_REVIEW_STATES[current] ?? HARNESS_REVIEW_STATES.pending;
    return {
      ok: (entry.status ?? 200) < 400,
      status: entry.status ?? 200,
      json: async () => entry.response,
    } as unknown as Response;
  }) as typeof fetch;
}

export function PublicReviewHarness({ state }: { state: string }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });

  // A fixed token: the page only uses it to build the fetch URL, which is
  // stubbed. It is NOT a real capability token and resolves to nothing.
  return <PublicReviewPage params={Promise.resolve({ token: "f".repeat(32) })} />;
}
