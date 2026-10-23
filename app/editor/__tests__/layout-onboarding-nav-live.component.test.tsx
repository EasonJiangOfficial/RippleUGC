// @vitest-environment jsdom
/**
 * THE EDITOR NAV ROW GOES AWAY ON THE PRESS, NOT ON THE RELOAD.
 *
 * Owner, 2026-08-29: *"when I hit put onboarding away the nav bar item remains
 * until i reload the page fix that for editor and creator side"*.
 *
 * `app/editor/layout.tsx` is a client component that FETCHES its own roadmap,
 * and `putAway` navigates client-side — which remounts nothing. The row
 * therefore survived on the stale fetch until a hard reload.
 *
 * ⚠️ THIS FILE USES THE REAL HOOK AND A REAL PATCH, ON PURPOSE. The existing
 * layout-onboarding-nav test mocks `useEditorOnboardingRoadmap`, so it can pin
 * WHICH state renders the row but structurally cannot see whether the state
 * ever changes. The layout and the dismiss control are rendered in ONE tree
 * with no remount between the press and the assertion, which is exactly the
 * thing that was broken.
 *
 * Pins:
 *  1. dismiss → the row is gone, no remount, no reload;
 *  2. un-dismiss (the Settings undo) → the row is back, same way;
 *  3. a REFUSED write leaves the row exactly where it was. The dismissal is
 *     best effort — a failed write costs a repeated press, never a wrong
 *     answer — so nothing may hide the row optimistically.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import type { EditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";

let serverDismissed = false;
let patchOk = true;
const patchBodies: unknown[] = [];

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { teamRole: "EDITOR" } },
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/editor/onboarding",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({
    impersonating: false,
    target: null,
    loading: false,
    status: "not-impersonating",
    retry: vi.fn(),
  }),
}));

vi.mock("@/lib/org/use-preview-role", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    usePreviewRoleStatus: () => ({
      previewing: false,
      role: null,
      status: "not-previewing" as const,
      retry: vi.fn(),
    }),
  };
});

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
  sessionIsHeadEditor: () => false,
  EDITOR_STAFF_ROLES: ["EDITOR", "HEAD_EDITOR"],
  HEAD_EDITOR_TEAM_ROLE: "HEAD_EDITOR",
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({
    navItems,
    children,
  }: {
    navItems: { name: string; href: string }[];
    children: React.ReactNode;
  }) => (
    <div>
      <nav>
        {navItems.map((item) => (
          <a key={item.href} href={item.href}>
            {item.name}
          </a>
        ))}
      </nav>
      {children}
    </div>
  ),
}));

import EditorLayout from "@/app/editor/layout";
import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";
import { EditorOnboardingBringBackCard } from "@/components/editor/EditorOnboardingBringBackCard";

function roadmap(): EditorOnboardingRoadmap & { display: { dismissed: boolean } } {
  return {
    steps: [
      { id: "discord", title: "Join the Ripple Discord", description: "", completed: true, skipped: false },
      { id: "paypal", title: "Add your PayPal payout email", description: "", completed: true, skipped: false },
      { id: "tax", title: "Sign and upload your tax form", description: "", completed: true, skipped: false },
    ],
    trail: [
      { status: "done", completed: true },
      { status: "done", completed: true },
      { status: "done", completed: true },
    ],
    done: 3,
    total: 3,
    pct: 100,
    nextStep: null,
    complete: true,
    // The brief's acknowledgement — the second half of the workspace lock
    // since QA editing-assignment-09 (`editorWorkspaceOnboarded`), and a field
    // `useEditorOnboardingRoadmap`'s shape guard now requires. This file is
    // about the NAV ROW's liveness, so the editor here is fully onboarded.
    acknowledged: true,
    discord: {
      allowed: true,
      reason: "ok",
      message: "You're in.",
      joinUrl: "https://discord.gg/real-invite",
      actionLabel: "Join the Discord",
      userActionable: false,
    },
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    usPerson: true,
    hasTaxForm: true,
    display: { dismissed: serverDismissed },
  };
}

const onboardingLink = () => screen.queryByRole("link", { name: "Onboarding" });

beforeEach(() => {
  serverDismissed = false;
  patchOk = true;
  patchBodies.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input.toString();
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { dismissed: boolean };
      patchBodies.push(body);
      if (!patchOk) return new Response("nope", { status: 500 });
      serverDismissed = body.dismissed;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (href.includes("/api/editor/onboarding")) {
      return new Response(JSON.stringify(roadmap()), { status: 200 });
    }
    if (href.includes("/api/editor/withdrawals")) {
      return new Response(
        JSON.stringify({ hasDestination: true, paypalEmailMasked: "ed****@example.com" }),
        { status: 200 },
      );
    }
    if (href.includes("/api/editor/tax-form")) {
      return new Response(
        JSON.stringify({
          usPerson: true,
          requiredFormType: "W9",
          allowedFormTypes: [],
          forms: [],
          onFile: true,
          filedFormType: "W9",
          filedLabel: "W-9",
          filedAt: null,
          satisfied: true,
          filedFormMismatch: false,
          maxBytes: 10_000_000,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
});

describe("editor onboarding nav row — live, no reload", () => {
  it("disappears the moment the dismissal is accepted", async () => {
    render(
      <EditorLayout>
        <EditorOnboardingView />
      </EditorLayout>,
    );
    await waitFor(() => expect(onboardingLink()).not.toBeNull());

    fireEvent.click(await screen.findByTestId("editor-onboarding-dismiss"));

    await waitFor(() => expect(patchBodies).toEqual([{ dismissed: true }]));
    // Same mounted tree — nothing re-rendered this layout from scratch.
    await waitFor(() => expect(onboardingLink()).toBeNull());
  });

  it("comes back the moment the Settings undo is accepted", async () => {
    serverDismissed = true;
    render(
      <EditorLayout>
        <EditorOnboardingBringBackCard />
      </EditorLayout>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-bring-back")).toBeInTheDocument(),
    );
    expect(onboardingLink()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /bring/i }));

    await waitFor(() => expect(patchBodies).toEqual([{ dismissed: false }]));
    await waitFor(() => expect(onboardingLink()).not.toBeNull());
  });

  it("⛔ a REFUSED write leaves the row visible — nothing hides it optimistically", async () => {
    patchOk = false;
    render(
      <EditorLayout>
        <EditorOnboardingView />
      </EditorLayout>,
    );
    await waitFor(() => expect(onboardingLink()).not.toBeNull());

    fireEvent.click(await screen.findByTestId("editor-onboarding-dismiss"));

    await waitFor(() => expect(patchBodies).toEqual([{ dismissed: true }]));
    // The button re-enables and the row is still there: the stamp never landed.
    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-dismiss")).not.toBeDisabled(),
    );
    expect(onboardingLink()).not.toBeNull();
  });
});
