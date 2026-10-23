"use client";

/**
 * ⛳ THE TO-DOS / WEEKLY-GOALS PANEL, ON AND OFF — the two states the owner
 * asked for, side by side with nothing else changed.
 *
 * Owner, 2026-08-31, verbatim: *"For this have it hidden by default"* …
 * *"Unless they're in an org"* … *"once they join turn it on"*.
 *
 * ⚠️ THE ONLY DIFFERENCE BETWEEN THE TWO WORLDS IS `todos` ON THE VISIBILITY
 * ENDPOINT, which is the ONE field lib/creator/dashboard-block-visibility.ts
 * resolves from the creator's BrandMembership rows. Same component, same
 * fixture data, same counts. If a capture of `solo` shows the panel, the gate
 * is not doing its job; if `org` does not, joining does nothing.
 *
 *   ?world=solo  no org membership → the panel is GONE, only Roadmap is left
 *   ?world=org   one membership     → To-dos and Weekly goals are there
 *
 * The Roadmap block is deliberately left VISIBLE in both, so the "hidden"
 * capture is a hub with a block missing rather than an empty screen — a blank
 * page is not evidence that the right thing was hidden.
 *
 * Real component, stubbed transport. The route 404s in production.
 */
import { useSearchParams } from "next/navigation";
import { SessionProvider } from "next-auth/react";

import { ToastProvider } from "@/lib/toast-context";
import { CreatorWorkspaceHub } from "@/components/creator/CreatorWorkspaceHub";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

const WEEK_START = (() => {
  const d = new Date();
  const day = d.getUTCDay();
  const back = day === 0 ? 6 : day - 1;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back))
    .toISOString()
    .slice(0, 10);
})();

function installStubs(inOrg: boolean): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __todosVisStubbed?: string };
  const key = inOrg ? "org" : "solo";
  if (w.__todosVisStubbed === key) return;
  w.__todosVisStubbed = key;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    // ⛳ THE ONE FIELD UNDER TEST.
    if (url.includes("/api/creator/dashboard-block-visibility")) {
      return jsonResponse({ roadmap: true, todos: inOrg });
    }
    if (url.includes("/api/creator/onboarding-roadmap")) {
      // `done === total` keeps the hub out of onboarding focus mode, which
      // would suppress the very self-hide affordance the panel carries.
      return jsonResponse({ roadmap: { total: 4, done: 4, steps: [] } });
    }
    if (url.includes("/api/community/member/roadmap-summaries")) {
      return jsonResponse({
        summaries: [
          {
            communityId: "org-1",
            communityName: "Ripple Creators",
            title: "Creator onboarding",
            total: 6,
            done: 2,
            pct: 33,
            trail: [],
            nextSteps: [
              {
                id: "step-3",
                title: "Post your first boosted video",
                dueDate: "2030-06-09T00:00:00.000Z",
              },
            ],
          },
        ],
      });
    }
    if (url.includes("/api/community/member/todos")) {
      return jsonResponse({
        summaries: [
          {
            communityId: "org-1",
            communityName: "Ripple Creators",
            total: 3,
            done: 1,
            upcoming: [
              {
                id: "t-1",
                title: "Send three clips for review",
                status: "OPEN",
                startDate: null,
                dueDate: "2030-06-09T00:00:00.000Z",
                completedAt: null,
              },
              {
                id: "t-2",
                title: "Reshoot the hook",
                status: "OPEN",
                startDate: null,
                dueDate: "2030-06-11T00:00:00.000Z",
                completedAt: null,
              },
            ],
          },
        ],
      });
    }
    if (url.includes("/api/community/member/progress-log")) {
      return jsonResponse({
        entries: [
          {
            id: "p-1",
            body: "Filmed two hooks and cut the first one.",
            createdAt: "2030-06-08T09:00:00.000Z",
          },
        ],
      });
    }
    if (url.includes("/api/community/self-todos")) {
      return jsonResponse({
        todos: [
          {
            id: "s-1",
            title: "Batch film Saturday",
            description: null,
            status: "OPEN",
            startDate: null,
            dueDate: "2030-06-10T00:00:00.000Z",
            completedAt: null,
          },
        ],
      });
    }
    if (url.includes("/api/community/member/weekly-goals")) {
      return jsonResponse({ summaries: [] });
    }
    if (url.includes("/api/community/weekly-goals")) {
      return jsonResponse({
        goals: [
          {
            id: "g-1",
            title: "Post 5 videos",
            weekStartDate: `${WEEK_START}T00:00:00.000Z`,
            completedAt: null,
          },
        ],
      });
    }
    return jsonResponse({});
  }) as typeof window.fetch;
}

export function CreatorTodosVisibility() {
  const inOrg = (useSearchParams().get("world") ?? "solo") === "org";
  installStubs(inOrg);

  return (
    <SessionProvider
      session={
        {
          user: { id: "user-1", email: "creator@example.com" },
          expires: "2999-01-01T00:00:00.000Z",
        } as unknown as React.ComponentProps<typeof SessionProvider>["session"]
      }
    >
      <ToastProvider>
        <main data-testid="todos-visibility-harness" className="mx-auto max-w-3xl space-y-4">
          <p className="text-body-sm text-themed-muted">
            {inOrg
              ? "world=org — one BrandMembership. To-dos and Weekly goals are on."
              : "world=solo — no BrandMembership. To-dos and Weekly goals are off."}
          </p>
          <CreatorWorkspaceHub />
        </main>
      </ToastProvider>
    </SessionProvider>
  );
}
