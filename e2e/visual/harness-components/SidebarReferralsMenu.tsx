"use client";

/**
 * Visual harness for the Referrals item's new home — the account dropdown at
 * the bottom of the sidebar (owner: "move the referrals item from the nav
 * bar into this modal"). Renders the REAL `components/layout/Sidebar.tsx`
 * `Sidebar` for a CREATOR-role session, so the moved item's icon, label,
 * spacing, and (when locked) grey-out treatment are judged against its real
 * neighbours (Settings / Manage Subscription / Dark Mode / Log Out) rather
 * than a mock-up.
 *
 * `kase.locked` drives the SAME onboarding-roadmap gate the old nav item
 * carried (NAV_RULES["/referrals"] === "plan" —
 * `lib/creator/onboarding-roadmap-shared.ts`): `false` stubs the "plan" step
 * completed (Referrals renders as a normal link), `true` stubs it incomplete
 * (Referrals renders greyed, with the lock icon, exactly like the sidebar's
 * other onboarding-locked items).
 *
 * What has to be supplied for it to render outside the authenticated shell:
 *  - a `SessionProvider` seeded with a CREATOR-role session — passing
 *    `session` avoids any `/api/auth/session` round-trip;
 *  - a `ToastProvider` (`useToast` throws outside one);
 *  - a stub `fetch` for every probe the sidebar (and its mounted children,
 *    CreatorProgramNav + JoinDiscordCard) fire on mount: `/api/user/plan`,
 *    `/api/user/profile`, `/api/creator/onboarding-roadmap`, and a `{}`
 *    catch-all for everything else (`/api/creator/programs` etc. all treat
 *    a missing/empty payload as "nothing to show", never an error).
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { Sidebar } from "@/components/layout/Sidebar";
import type { CreatorOnboardingStep } from "@/lib/creator/onboarding-roadmap-shared";

export type SidebarReferralsMenuCase = { locked: boolean };

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function buildRoadmapSteps(locked: boolean): CreatorOnboardingStep[] {
  // Every step besides "plan" completed — only the "plan" step (the one
  // Referrals is gated on) varies with `locked`.
  return [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
    // The "drive" step was removed 2026-08-08 with the Google Drive onboarding
    // requirement. It never gated Referrals (that is the "plan" step).
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: true, skipped: false },
    { id: "plan", title: "Plan your first week", description: "d", href: "/posts/create", completed: !locked, skipped: false },
    { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create", completed: true, skipped: false },
  ];
}

function installStubFetch(kase: SidebarReferralsMenuCase) {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/user/plan")) {
      return jsonResponse({
        plan: "PRO",
        trialUser: false,
        trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
      });
    }
    if (url.includes("/api/user/profile")) return jsonResponse({ image: null });
    if (url.includes("/api/creator/onboarding-roadmap")) {
      return jsonResponse({ steps: buildRoadmapSteps(kase.locked), nextStep: null });
    }
    if (url.includes("/api/")) return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function SidebarReferralsMenu({ kase }: { kase: SidebarReferralsMenuCase }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(kase);
    return null;
  });

  const session = {
    user: {
      id: "creator-fixture",
      name: "Jamie Creator",
      email: "jamie@example.invalid",
      role: "CREATOR",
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
              Harness: Referrals in the account dropdown —{" "}
              {kase.locked ? "LOCKED (onboarding plan step incomplete)" : "unlocked"}
            </h1>
            <p className="mt-2 text-sm text-themed-muted">
              Click the profile button (bottom of the sidebar) to open the
              dropdown. Referrals must sit above the divider, alongside
              Settings / Manage Subscription / Dark Mode — never below Log
              Out — and the sidebar nav itself must have no gap where the old
              Referrals entry used to be.
            </p>
          </div>
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
