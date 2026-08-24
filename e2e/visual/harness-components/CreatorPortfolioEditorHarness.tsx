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
      <div className="mx-auto w-full max-w-3xl">
        <header className="mb-6">
          <h1 className="text-heading-3 text-themed">Portfolio</h1>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            Edit how brands see you, and copy your share link.
          </p>
        </header>
        <ProfileEditor />
      </div>
    </div>
  );
}
