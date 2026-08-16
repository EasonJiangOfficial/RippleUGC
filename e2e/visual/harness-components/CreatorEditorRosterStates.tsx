"use client";

/**
 * Visual harness for the REAL `components/editor/CreatorEditorRoster.tsx`
 * — imported, not copied. The card owns its own transport
 * (`GET /api/creator/editors?period=30d`), so the only way to render it
 * without hitting production is to stub `window.fetch` before mount.
 *
 * The stub is installed in a `useState` initialiser, not an effect: the
 * roster's own `useEffect` fires its GET immediately on mount.
 *
 * Layout matches /settings (`max-w-3xl`) so wrapping at 390px is the same
 * wrap the settings page would produce.
 */
import { useState } from "react";
import { CreatorEditorRoster } from "@/components/editor/CreatorEditorRoster";
import { POPULATED_ROSTER } from "@/e2e/visual/fixtures/creator-editor-roster";

function installFetchStub(): void {
  if (typeof window === "undefined") return;

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.startsWith("/api/creator/editors")) {
      return new Response(JSON.stringify(POPULATED_ROSTER), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    throw new Error(`[creator-editor-roster harness] unstubbed request: ${url}`);
  }) as typeof window.fetch;
}

export function CreatorEditorRosterStates() {
  useState(() => {
    installFetchStub();
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="max-w-3xl space-y-8">
        <div>
          <h1 className="text-2xl font-bold text-themed">Settings</h1>
          <p className="mt-2 text-themed-muted">
            Manage your account and workspace settings.
          </p>
        </div>
        <CreatorEditorRoster />
      </div>
    </div>
  );
}
