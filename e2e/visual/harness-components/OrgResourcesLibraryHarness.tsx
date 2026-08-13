"use client";

/**
 * Visual harness for the REAL `components/org/OrgResourcesPage.tsx` (#1165) —
 * imported, not copied, so this can never drift from the shipped leader UI.
 *
 * The only thing between the real component and a screenshot is that it drives
 * itself entirely off `fetch("/api/org/resources...")`, which requires
 * `requireOrgLeader()` (and a database). So this wrapper installs a
 * deterministic stub `fetch` served from `e2e/visual/fixtures/org-resources.ts`.
 * The stub is installed DURING RENDER — React runs a parent's render body
 * before any child effect, which is exactly when OrgResourcesPage fires its
 * first list request — the same technique as InlineVideoPlayerStates.tsx.
 *
 * Folder navigation is served too (the stub keys off `?folderId=`), so clicking
 * into a folder exercises the real state transition rather than a second page.
 */
import { useState } from "react";
import OrgResourcesPage from "@/components/org/OrgResourcesPage";
import {
  EMPTY_ROOT_CONTENTS,
  LIBRARY_TREE,
  type LibraryContents,
} from "@/e2e/visual/fixtures/org-resources";

export type LibraryCase = "populated" | "empty" | "error";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function installStubFetch(kase: LibraryCase) {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (!url.includes("/api/org/resources")) return real(input as RequestInfo, init);

    if (kase === "error") {
      return jsonResponse({ error: "Resources are unavailable right now (stubbed 500)." }, false, 500);
    }

    const folderId = new URL(url, window.location.origin).searchParams.get("folderId");
    if (kase === "empty") {
      return jsonResponse(EMPTY_ROOT_CONTENTS);
    }
    const contents: LibraryContents | undefined =
      folderId ? LIBRARY_TREE[folderId] : LIBRARY_TREE.root;
    if (!contents) return jsonResponse({ error: "Folder not found" }, false, 404);
    return jsonResponse(contents);
  }) as typeof fetch;
}

export function OrgResourcesLibraryHarness({ kase }: { kase: LibraryCase }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(kase);
    return null;
  });

  return <OrgResourcesPage />;
}
