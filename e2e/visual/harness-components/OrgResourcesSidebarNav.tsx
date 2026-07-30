"use client";

/**
 * Visual harness for the new `resources` sidebar entry (#1165) — the REAL
 * `components/layout/Sidebar.tsx` `Sidebar`, imported, so the new item's icon,
 * label, spacing and active-state are judged against its real siblings rather
 * than a mock-up.
 *
 * What has to be supplied for it to render outside the authenticated shell:
 *  - a `SessionProvider` seeded with a BRAND-role session (community orgs are
 *    BRAND accounts with `orgType === "COMMUNITY"`, see Sidebar's `isCommunity`)
 *    — passing `session` avoids any `/api/auth/session` round-trip;
 *  - a `ToastProvider` (`useToast` throws outside one);
 *  - a stub `fetch` for the org-settings call the nav's hide-list comes from
 *    (`/api/brand/settings` | `/api/community/settings` → `hiddenNavItems`),
 *    plus benign answers for the plan/profile/alert probes.
 *
 * `?hidden=1` puts `"resources"` in `hiddenNavItems`, which is the ONLY
 * evidence that `lib/org/hideable-nav-items.ts` actually removes the entry
 * (asserting the key is in the array proves nothing about the render).
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { Sidebar } from "@/components/layout/Sidebar";

export type SidebarNavCase = { orgType: "COMMUNITY" | "BRAND"; hideResources: boolean };

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch(kase: SidebarNavCase) {
  const real = window.fetch;
  const settings = {
    roadmapEnabled: true,
    alertsEnabled: true,
    opportunitiesEnabled: true,
    hiddenNavItems: kase.hideResources ? ["resources"] : [],
  };
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/brand/settings") || url.includes("/api/community/settings")) {
      return jsonResponse(settings);
    }
    if (url.includes("/api/user/plan")) return jsonResponse({ plan: "PRO" });
    if (url.includes("/api/user/profile")) return jsonResponse({ image: null });
    if (url.includes("/api/")) return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function OrgResourcesSidebarNav({ kase }: { kase: SidebarNavCase }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(kase);
    return null;
  });

  const session = {
    user: {
      id: "leader-fixture",
      name: "Ripple Community",
      email: "leader@example.invalid",
      role: "BRAND",
      orgType: kase.orgType,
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
              Harness: sidebar `resources` entry —{" "}
              {kase.orgType === "COMMUNITY" ? "community" : "brand"} nav,{" "}
              {kase.hideResources ? "HIDDEN via hiddenNavItems" : "visible"}
            </h1>
            <p className="mt-2 text-sm text-themed-muted">
              {kase.hideResources
                ? "There must be NO Resources entry between Course and Roadmap."
                : "Resources must sit between Course and Roadmap and match its siblings."}
            </p>
          </div>
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
