"use client";

/**
 * Visual harness for the REAL `components/auto-edit/AutoEditPageView.tsx`.
 *
 * ⚠️ A DIFFERENT SEAM FROM `PostEditRequestPanelHarness`. That component takes
 * every input as a prop and owns no transport; `AutoEditPageView` owns its
 * OWN fetch (the same shape `PostEditRequestSection.tsx` uses) because this
 * page has no natural "owning" transport component the way one planner row
 * does. So the harness stubs `window.fetch` for the one GET this page makes
 * (`/api/editing/requests`) and mounts the SHIPPED component unmodified —
 * still the real component, still nothing hand-copied, just a different seam
 * than a props-only one.
 *
 * Mutating calls (download, add-to-planner, send) are left UNSTUBBED and will
 * fail against a real fetch to a dev server with no session — which is fine:
 * this harness exists to photograph the READ states, not to drive a live
 * write.
 */
import { useEffect, useState } from "react";
import { AutoEditPageView } from "@/components/auto-edit/AutoEditPageView";
import {
  CAMPAIGNS,
  DELIVERIES_REQUESTS,
  FUNDED_GATE,
  LITE_GATE,
} from "@/e2e/visual/fixtures/auto-edit";

export type AutoEditPageCase = "deliveries" | "empty" | "upload" | "lite" | "bulk-partial";

/** Bulk trays send `ref: <the tray's client key>` — opaque to the stub, so it
 *  is read back off each item rather than guessed, exactly like the real
 *  `POST /api/posts/batch-plan` route does. */
function bulkPartialFailureResponse(items: Array<{ ref: string }>) {
  // Two-tray fixture: the FIRST tray never plans (ROW_FAILED — nothing
  // committed, must survive in the form with its upload intact); the SECOND
  // plans but its editor handoff fails (editFailure — committed, retry lives
  // on the planner row, not here). One of each partial-failure shape in one
  // screenshot.
  const outcomes = items.map((item, i) =>
    i === 0
      ? {
          ref: item.ref,
          status: "failed" as const,
          phase: "plan" as const,
          code: "ROW_FAILED" as const,
          message: "Couldn't create this row. Retry it.",
        }
      : {
          ref: item.ref,
          status: "planned" as const,
          postId: `post-${item.ref}`,
          editFailure:
            "The row was planned, but handing the clip to the editors failed. Send it from the planner row.",
        },
  );
  return { outcomes, planned: 1, failed: 1 };
}

export function AutoEditPageHarness({ kase }: { kase: AutoEditPageCase }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const gate = kase === "lite" ? LITE_GATE : FUNDED_GATE;
    const requests =
      kase === "empty" || kase === "upload" || kase === "bulk-partial"
        ? []
        : DELIVERIES_REQUESTS;
    const originalFetch = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/editing/requests") && (!init || init.method === undefined)) {
        return new Response(
          JSON.stringify({ gate, requests, campaigns: CAMPAIGNS }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (kase === "bulk-partial") {
        // ── The presign the bulk tray's file input drives on upload ────────
        if (url.includes("/api/editing/requests/upload-url") && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body ?? "{}")) as { filename?: string };
          return new Response(
            JSON.stringify({
              uploadUrl: "https://harness.invalid/upload",
              storagePath: `edit-requests/harness/${parsed.filename ?? "file"}`,
              filename: parsed.filename ?? "file",
              kind: "VIDEO",
              contentType: "video/mp4",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        // The PUT to the (fake) presigned URL.
        if (url === "https://harness.invalid/upload") {
          return new Response(null, { status: 200 });
        }
        // ── The bulk submit itself ──────────────────────────────────────────
        if (url.includes("/api/posts/batch-plan") && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body ?? "{}")) as {
            items: Array<{ ref: string }>;
          };
          return new Response(
            JSON.stringify(bulkPartialFailureResponse(parsed.items)),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
      }
      return originalFetch(input, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = originalFetch;
    };
  }, [kase]);

  if (!ready) return null;
  return (
    <AutoEditPageView
      initialTab={kase === "upload" || kase === "bulk-partial" ? "send" : "deliveries"}
    />
  );
}
