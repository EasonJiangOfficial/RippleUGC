"use client";

/**
 * Visual harness for the read-only "View as" sidebar — the REAL
 * `components/layout/Sidebar.tsx`, imported, so what is judged is the shipped
 * nav and not a mock-up.
 *
 * WHY IT EXISTS. A community leader viewing one of their own members saw four
 * nav items (Auto Poster, Inspiration, Analytics, Finances) and nothing else:
 * no Creator Catalyst surface, no editing surface, and no route back to the
 * organisation side (owner, 2026-08-23 — *"he cant see editor side for student
 * and cant see the organziation side from the creator"*). All three came from
 * the sidebar zeroing itself out on `impersonating`. This harness renders the
 * three cases side by side so the fix is verified by eye rather than asserted.
 *
 * What has to be supplied for it to render outside the authenticated shell:
 *  - a `SessionProvider` seeded with the LEADER's session (community orgs are
 *    BRAND accounts with `orgType === "COMMUNITY"`) — the leader's own identity
 *    is exactly what the org section is drawn from during a preview;
 *  - a `ToastProvider` (`useToast` throws outside one);
 *  - a stub `fetch` for `/api/community/impersonate/status` (the preview's
 *    identity: name, image, bound org, and the member's editor seat) and for
 *    `/api/creator/programs` (the member's community rows, already fenced to
 *    the bound org server-side).
 *
 * Cases (`?case=`):
 *   creator  — previewing a plain member: creator nav + the leader's org section
 *   editor   — previewing a member who holds an EDITOR seat in the bound org,
 *              so the "Editing" row is offered
 *   stripped — the OLD behaviour, for comparison: no programs, no editing seat
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { Sidebar } from "@/components/layout/Sidebar";

export type ImpersonatedSidebarCase = "creator" | "editor" | "stripped";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

const BOUND_ORG = "community-fixture";

function installStubFetch(kase: ImpersonatedSidebarCase) {
  const real = window.fetch;
  const status = {
    impersonating: true,
    creatorId: "member-fixture",
    name: "Eason Jiang",
    image: null,
    orgId: BOUND_ORG,
    // The member's editor seat IN THE BOUND ORG, as the server resolved it.
    // null for a member who holds no seat here — including one whose seat is in
    // ANOTHER org, which the status route deliberately never reports.
    editorRole: kase === "editor" ? "EDITOR" : null,
  };
  const programs =
    kase === "stripped"
      ? []
      : [
          {
            id: BOUND_ORG,
            name: "Creator Catalyst",
            orgType: "COMMUNITY",
            roadmapEnabled: true,
            opportunitiesEnabled: true,
            courseEnabled: true,
            recordedCallsEnabled: true,
            todosAndWeeklyGoalsEnabled: true,
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
            dashboardEnabled: true,
            resourcesEnabled: true,
            relation: "MEMBER",
            relations: ["MEMBER"],
          },
        ];

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/community/impersonate/status")) {
      return jsonResponse(status);
    }
    if (url.includes("/api/creator/programs")) return jsonResponse({ programs });
    if (url.includes("/api/brand/settings") || url.includes("/api/community/settings")) {
      return jsonResponse({
        roadmapEnabled: true,
        alertsEnabled: true,
        opportunitiesEnabled: true,
        hiddenNavItems: [],
      });
    }
    if (url.includes("/api/user/plan")) return jsonResponse({ plan: "PRO" });
    if (url.includes("/api/user/profile")) return jsonResponse({ image: null });
    if (url.includes("/api/")) return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

const BLURB: Record<ImpersonatedSidebarCase, string> = {
  creator:
    "Previewing a plain member. The creator nav must be followed by an 'Organisation' section — the leader's own workspace, which is the route back.",
  editor:
    "Previewing a member who holds an EDITOR seat in this org. An 'Editing' row must appear in the creator nav, alongside the Organisation section.",
  stripped:
    "Comparison: the member has no programs and no editor seat. The creator nav stands alone — this is what EVERY preview used to look like.",
};

export function ImpersonatedSidebar({ kase }: { kase: ImpersonatedSidebarCase }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(kase);
    return null;
  });

  // The LEADER's own session. Nothing about the member is in it — that is the
  // whole point: the member's surfaces arrive from the status endpoint, and the
  // org section is drawn from this session, which the cookie never touches.
  const session = {
    user: {
      id: BOUND_ORG,
      name: "Ripple Community",
      email: "leader@example.invalid",
      role: "BRAND",
      orgType: "COMMUNITY",
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="flex min-h-screen">
          <div className="h-screen shrink-0">
            <Sidebar />
          </div>
          <div className="min-w-0 flex-1 p-6">
            <h1 className="text-lg font-semibold text-themed">
              Harness: read-only &quot;View as&quot; sidebar — {kase}
            </h1>
            <p className="mt-2 max-w-xl text-sm text-themed-muted">{BLURB[kase]}</p>
          </div>
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
