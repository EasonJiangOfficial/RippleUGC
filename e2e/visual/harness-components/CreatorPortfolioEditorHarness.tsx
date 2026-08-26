"use client";

/**
 * Visual harness for the REAL ProfileEditor. Stub fetch is installed during
 * render so it is in place before the child's mount-time GET.
 */
import { useState } from "react";
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";
import { HARNESS_EDITOR_DATA } from "@/e2e/visual/fixtures/creator-portfolio";

function installStubFetch() {
  if (typeof window === "undefined") return;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/portfolio/profile")) {
      return {
        ok: true,
        status: 200,
        json: async () => HARNESS_EDITOR_DATA,
      } as unknown as Response;
    }
    if (url.includes("/api/campaigns/joinable")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          campaigns: [
            {
              id: "master-folk",
              name: "Folk",
              color: "#111111",
              logoUrl: null,
              brandLabel: "Folk",
              niche: null,
              brandId: "folk-brand",
            },
            {
              id: "master-lovable",
              name: "Lovable",
              color: "#222222",
              logoUrl: null,
              brandLabel: "Lovable",
              niche: null,
              brandId: "lovable-brand",
            },
          ],
        }),
      } as unknown as Response;
    }
    return {
      ok: false,
      status: 404,
      json: async () => ({}),
    } as unknown as Response;
  }) as typeof fetch;
}

export function CreatorPortfolioEditorHarness() {
  useState(() => {
    installStubFetch();
    return true;
  });

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-8 sm:px-6">
      <div className="mx-auto w-full max-w-6xl">
        <ProfileEditor />
      </div>
    </div>
  );
}
