"use client";

/**
 * Visual harness for the four new segment-level `error.tsx` boundaries
 * (hardening #57) — imported directly, not copied, so this can never drift
 * from the shipped components. Each one is a plain `(error, reset)` props
 * component; the only side effect is the `reportClientError` telemetry call
 * every mount fires, which beacons/keepalive-fetches to the REAL
 * `/api/client-errors` route. That route writes a SystemAlert row, and this
 * repo's `.env.local` (loaded under `next dev`) points at the PRODUCTION
 * database — so this wrapper stubs `navigator.sendBeacon` and `window.fetch`
 * for that one endpoint before any boundary mounts, exactly like
 * InlineVideoPlayerStates stubs its component's probe fetch. Every other
 * `fetch` call (there are none here) would pass through untouched.
 *
 * `variant`: "normal" renders each boundary's generic-failure copy; "chunk"
 * feeds a ChunkLoadError-shaped Error so the "A new version is available" /
 * Reload copy renders instead. `reset` is a no-op — clicking "Try Again" in
 * the harness does nothing observable, which is expected (there is no real
 * Next.js segment to re-render here).
 */
import { useState } from "react";
import FinancesError from "@/app/finances/error";
import CampaignDetailError from "@/app/campaigns/[id]/error";
import PostsCreateError from "@/app/posts/create/error";
import BrandPaymentsError from "@/app/brand/payments/error";

function stubTelemetryTransport() {
  if (typeof navigator !== "undefined") {
    navigator.sendBeacon = (() => true) as typeof navigator.sendBeacon;
  }
  if (typeof window !== "undefined") {
    const realFetch = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
      if (url.includes("/api/client-errors")) {
        return { ok: true, status: 204, json: async () => ({}) } as unknown as Response;
      }
      return realFetch(input, init);
    }) as typeof fetch;
  }
}

const NORMAL_ERROR = Object.assign(
  new Error("Cannot read properties of undefined (reading 'map')"),
  { digest: "harness-demo" },
);
const CHUNK_ERROR = Object.assign(new Error("Loading chunk 12 failed"), {
  name: "ChunkLoadError",
});

const BOUNDARIES = [
  { label: "/finances", Component: FinancesError },
  { label: "/campaigns/[id]", Component: CampaignDetailError },
  { label: "/posts/create", Component: PostsCreateError },
  { label: "/brand/payments", Component: BrandPaymentsError },
] as const;

export function ErrorBoundaryStates({ variant }: { variant: "normal" | "chunk" }) {
  // Runs exactly once, during this component's first render — before any
  // boundary child mounts and fires its telemetry effect.
  useState(() => {
    stubTelemetryTransport();
    return null;
  });

  const error = variant === "chunk" ? CHUNK_ERROR : NORMAL_ERROR;
  const noop = () => {};

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {BOUNDARIES.map(({ label, Component }) => (
        <div key={label} className="space-y-2">
          <div className="text-xs font-medium text-themed">{label}</div>
          <div className="rounded-xl border border-themed/10 overflow-hidden">
            <Component error={error} reset={noop} />
          </div>
        </div>
      ))}
    </div>
  );
}
