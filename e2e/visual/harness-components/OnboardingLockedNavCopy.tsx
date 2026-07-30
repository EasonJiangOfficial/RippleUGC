"use client";

/**
 * Visual harness for the REAL `components/layout/Sidebar.tsx` — proving the
 * reworded "plan" step title reads correctly inside `navLockReason`'s
 * `Locked — ${step.title} to unlock` sentence, on the real locked nav item
 * (Analytics → /dashboard, gated by "plan" per NAV_RULES).
 *
 * Same technique as OrgResourcesSidebarNav.tsx: a CREATOR-role SessionProvider
 * (avoids the /api/auth/session round-trip) + a stub `fetch` for
 * `/api/creator/onboarding-roadmap` (built from the REAL
 * `buildCreatorOnboardingRoadmap`, so the locked copy can never drift from
 * the shipped strings) plus benign answers for the plan/profile/alert probes.
 *
 * The `title` attribute (hover tooltip) and the `sr-only` span both carry the
 * lock reason, but neither paints on screen — a native tooltip isn't part of
 * the page's DOM/screenshot, and sr-only is visually hidden by design. The
 * ONE on-screen rendering of the sentence is the toast Sidebar fires on
 * click (`toast.info(...)`), so `ToastContainer` is mounted here too — the
 * capture script drives a real click to reveal it (same "prove the real
 * control produces the state" pattern as capture.ts's other click-driven
 * surfaces).
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";
import { Sidebar } from "@/components/layout/Sidebar";
import { PLAN_STEP_CURRENT_ROADMAP } from "@/e2e/visual/fixtures/onboarding-roadmap-copy";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch() {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/creator/onboarding-roadmap")) {
      return jsonResponse(PLAN_STEP_CURRENT_ROADMAP);
    }
    if (url.includes("/api/user/plan")) return jsonResponse({ plan: "FREE" });
    if (url.includes("/api/user/profile")) return jsonResponse({ image: null });
    if (url.includes("/api/")) return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function OnboardingLockedNavCopy() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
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
        </div>
        <ToastContainer />
      </ToastProvider>
    </SessionProvider>
  );
}
