"use client";

/**
 * Visual harness for the 2026-08-18 owner-nav report — the REAL
 * `components/layout/Sidebar.tsx`, so the merged program sections are judged
 * against their real siblings rather than a mock-up.
 *
 * The account under test is role CREATOR holding a staff SEAT on a COMMUNITY
 * org, plus a membership in that same community — the shape that lost Team /
 * Editors / VAs and got a second nav block underneath the first.
 *
 * What has to be supplied for the sidebar to render outside the authed shell:
 *  - a `SessionProvider` seeded with the session (no /api/auth/session hop);
 *  - a `ToastProvider` (`useToast` throws outside one);
 *  - a stub `fetch` for the org-settings hide list, the program list, and
 *    benign answers for the plan/profile/alert probes.
 *
 * Query params:
 *   ?seat=OWNER|EDITOR|NONE   which seat the session holds (NONE = plain creator)
 *   ?theme=light|dark
 *   ?collapsed=1              the icon rail
 */
import { useEffect, useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { useTheme } from "@/lib/theme-context";
import { Sidebar } from "@/components/layout/Sidebar";

export type OwnerNavSeat = "OWNER" | "EDITOR" | "NONE";
export interface OwnerNavCase {
  seat: OwnerNavSeat;
  theme: "light" | "dark";
  collapsed: boolean;
}

const COMMUNITY_ID = "community-fixture";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch(kase: OwnerNavCase) {
  const real = window.fetch;
  const settings = {
    roadmapEnabled: true,
    alertsEnabled: true,
    opportunitiesEnabled: true,
    hiddenNavItems: [],
  };
  // The reported row: they are a STUDENT of the community they also run, and
  // /api/creator/programs ranks a live membership above ownership.
  const programs =
    kase.seat === "NONE"
      ? []
      : [
          {
            id: COMMUNITY_ID,
            name: "User Generated Money",
            orgType: "COMMUNITY",
            roadmapEnabled: true,
            opportunitiesEnabled: true,
            courseEnabled: true,
            todosAndWeeklyGoalsEnabled: true,
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
            dashboardEnabled: true,
            resourcesEnabled: true,
            relation: "MEMBER",
          },
        ];
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/creator/programs")) return jsonResponse({ programs });
    if (url.includes("/api/brand/settings") || url.includes("/api/community/settings")) {
      return jsonResponse(settings);
    }
    if (url.includes("/api/user/plan")) return jsonResponse({ plan: "PRO" });
    if (url.includes("/api/user/profile")) return jsonResponse({ image: null });
    if (url.includes("/api/")) return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function OwnerNavSidebar({ kase }: { kase: OwnerNavCase }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(kase);
    return null;
  });
  const { setTheme } = useTheme();
  useEffect(() => {
    setTheme(kase.theme);
  }, [kase.theme, setTheme]);

  const session = {
    user: {
      id: "owner-fixture",
      name: "Eason Jiang",
      email: "owner@example.invalid",
      role: "CREATOR",
      isCoachingAccount: false,
      teamMemberships:
        kase.seat === "NONE"
          ? []
          : [
              {
                brandId: COMMUNITY_ID,
                role: kase.seat,
                brandName: "User Generated Money",
                orgType: "COMMUNITY",
              },
            ],
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="flex min-h-screen bg-[var(--background)]">
          <div className="h-screen shrink-0">
            <Sidebar collapsed={kase.collapsed} />
          </div>
          <div className="min-w-0 flex-1 p-6">
            <h1 className="text-lg font-semibold text-themed">
              Harness: owner nav — seat {kase.seat}, {kase.theme},{" "}
              {kase.collapsed ? "icon rail" : "expanded"}
            </h1>
            <ul className="mt-2 space-y-1 text-sm text-themed-muted">
              <li>
                OWNER / EDITOR must show Team, Editors and VAs. NONE must show
                none of them and no community section at all.
              </li>
              <li>
                The student block is a labelled section of the SAME list
                (&ldquo;Student · User Generated Money&rdquo;), not a second nav.
              </li>
              <li>The community section carries a Settings row.</li>
            </ul>
          </div>
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
