"use client";

/**
 * Visual proof for the two view-as leftovers that are defects of PLACEMENT and
 * COPY, neither of which a unit test can photograph:
 *
 *  1. the read-only refusal notice must not cover the banner's Exit control;
 *  2. an org name must not be followed by a word it already ends with.
 *
 * Both live behind auth on org surfaces, and (1) only appears for ~4s after a
 * write is refused by middleware, so the real page cannot be captured
 * headlessly. This route mounts the SHIPPED components — PreviewRoleBanner,
 * ReadOnlyPreviewNotice, BannerRow — and feeds them through the ONE seam they
 * both read: `window.fetch`. Nothing here re-implements them.
 */

import { useState } from "react";
import { PreviewRoleBanner } from "@/components/PreviewRoleBanner";
import { ReadOnlyPreviewNotice } from "@/components/ReadOnlyPreviewNotice";
import { headingSuffix } from "@/lib/org/heading";

/**
 * Installed at MODULE scope, i.e. before ReadOnlyPreviewNotice's mount effect
 * wraps `fetch` in turn, so the real interceptor sits on top of this stub
 * exactly as it sits on top of the network in the app.
 */
const STUB_FLAG = "__viewAsLeftoversHarnessFetch";
if (typeof window !== "undefined" && !(window as unknown as Record<string, unknown>)[STUB_FLAG]) {
  (window as unknown as Record<string, unknown>)[STUB_FLAG] = true;
  const original = window.fetch;
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const url = String(args[0]);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/api/org/preview-role/status")) {
      return json(200, {
        previewing: true,
        role: "MANAGER",
        name: "Ava Chen",
        home: "/brand/dashboard",
      });
    }
    if (url.includes("__refuse-write")) {
      return json(403, { code: "read_only_session" });
    }
    return original(...args);
  };
}

/** The composition under test, rendered exactly as the dashboards render it. */
function Heading({ orgName, noun }: { orgName: string; noun: string }) {
  return (
    <h1 className="text-heading-2 text-themed">
      {orgName}
      {headingSuffix(orgName, noun) && (
        <>
          {" "}
          <span className="text-themed-muted">{noun}</span>
        </>
      )}
    </h1>
  );
}

export function ViewAsLeftoversHarness() {
  const [fired, setFired] = useState(0);

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <PreviewRoleBanner />
      <ReadOnlyPreviewNotice />

      <div className="mx-auto max-w-[1600px] space-y-8 p-6">
        <div>
          <p className="text-micro uppercase text-themed-dim">Harness</p>
          <h2 className="text-heading-3 text-themed">View-as leftovers</h2>
        </div>

        <section className="space-y-3 rounded-lg border border-themed p-4">
          <p className="text-body-sm text-themed-muted">
            Press this, then look at the top-right Exit preview control: the
            refusal notice used to sit on top of it for four seconds.
          </p>
          <button
            type="button"
            data-testid="refuse-write"
            onClick={() => {
              setFired((n) => n + 1);
              void fetch("/__refuse-write", { method: "POST" });
            }}
            className="rounded-md border border-themed-strong bg-[var(--surface-secondary)] px-3 py-1.5 text-control text-themed"
          >
            Attempt a write ({fired})
          </button>
        </section>

        <section className="space-y-3 rounded-lg border border-themed p-4">
          <p className="text-body-sm text-themed-muted">
            Dashboard headings. The first two are the real org names; the last
            two show the word is still added when it is not already there.
          </p>
          <Heading orgName="Ripple Community" noun="community" />
          <Heading orgName="Northwind Analytics" noun="analytics" />
          <Heading orgName="Ripple" noun="community" />
          <Heading orgName="Northwind" noun="analytics" />
        </section>
      </div>
    </div>
  );
}
