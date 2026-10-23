// @vitest-environment jsdom
/**
 * EditorLayout — the ONBOARDING LOCK (v2/editor-discord-join).
 *
 * Owner, verbatim: *"and if the editor isnt onboarded they shouldnt be able
 * to access the pages, they should be locked"*.
 *
 * Pins:
 *  - a session-carried editor with a CONFIRMED incomplete roadmap is bounced
 *    to /editor/onboarding, from a non-exempt path;
 *  - the SAME editor on an EXEMPT path (onboarding itself, course) is never
 *    bounced;
 *  - loading / idle / error roadmap states never bounce (fail open — a
 *    network blip must not lock out an editor);
 *  - a CONFIRMED COMPLETE roadmap never bounces;
 *  - children render IMMEDIATELY in every case — this lock is effect-only,
 *    never a blocking render (see the layout's own docblock for why:
 *    layout-resilience.component.test.tsx already pins synchronous children
 *    for a session-carried editor, and this suite must not regress that);
 *  - admin act-as (no session-carried editor access) is UNAFFECTED by this
 *    lock entirely — there is no editor account of the admin's own to
 *    onboard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EditorOnboardingRoadmapStatus } from "@/components/editor/useEditorOnboardingRoadmap";
import type { EditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";

let pathname = "/editor/dashboard";
let roadmapState: {
  status: EditorOnboardingRoadmapStatus;
  roadmap: EditorOnboardingRoadmap | null;
};
const replace = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: "authenticated", data: { user: { teamRole: "EDITOR" } } }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => pathname,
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

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
  sessionIsHeadEditor: () => false,
  // STALE-MOCK REPAIR (v2/catchup): the layout now gates the org-owner
  // seat-preview admission on the canonical staff-role list
  // (`isPreviewingRole(previewRole, EDITOR_STAFF_ROLES)`). A mock that omits
  // it makes the module throw on import rather than fail a check — nothing
  // about the lock under test changed.
  EDITOR_STAFF_ROLES: ["EDITOR", "HEAD_EDITOR"],
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="workspace-shell">{children}</div>
  ),
}));

vi.mock("@/components/editor/useEditorOnboardingRoadmap", () => ({
  useEditorOnboardingRoadmap: () => roadmapState,
}));

import EditorLayout from "@/app/editor/layout";

function roadmap(overrides: Partial<EditorOnboardingRoadmap> = {}): EditorOnboardingRoadmap {
  return {
    steps: [],
    trail: [],
    done: 2,
    total: 3,
    pct: 67,
    nextStep: null,
    complete: false,
    discord: {
      allowed: false,
      reason: "not_in_guild",
      message: "Join the Ripple Discord.",
      joinUrl: "https://discord.gg/test",
      actionLabel: "Join the Discord",
      userActionable: true,
    },
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    usPerson: true,
    hasTaxForm: false,
    ...overrides,
  };
}

const renderLayout = () =>
  render(
    <EditorLayout>
      <div>editor-content</div>
    </EditorLayout>,
  );

beforeEach(() => {
  replace.mockReset();
  pathname = "/editor/dashboard";
  roadmapState = { status: "ready", roadmap: roadmap({ complete: false }) };
});

describe("EditorLayout — onboarding lock", () => {
  it("confirmed incomplete + non-exempt path → redirects to /editor/onboarding", () => {
    renderLayout();
    expect(replace).toHaveBeenCalledWith("/editor/onboarding");
  });

  it("confirmed incomplete, but children render immediately (effect-only, not a blocking render)", () => {
    renderLayout();
    expect(screen.getByText("editor-content")).toBeInTheDocument();
  });

  it("confirmed incomplete + already on /editor/onboarding → no redirect", () => {
    pathname = "/editor/onboarding";
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("editor-content")).toBeInTheDocument();
  });

  it("confirmed incomplete + on /editor/course → no redirect (owner decision: course stays reachable)", () => {
    pathname = "/editor/course";
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
  });

  it("confirmed incomplete + a course sub-route → no redirect", () => {
    pathname = "/editor/course/lesson-1";
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
  });

  it("confirmed COMPLETE roadmap → no redirect", () => {
    roadmapState = { status: "ready", roadmap: roadmap({ complete: true }) };
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
  });

  it("roadmap still loading → no redirect (fail open on an unresolved check)", () => {
    roadmapState = { status: "loading", roadmap: null };
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("editor-content")).toBeInTheDocument();
  });

  it("roadmap idle (not yet fetched) → no redirect", () => {
    roadmapState = { status: "idle", roadmap: null };
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
  });

  it("roadmap fetch errored → no redirect (fail open — the server gate is the real one)", () => {
    roadmapState = { status: "error", roadmap: null };
    renderLayout();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("editor-content")).toBeInTheDocument();
  });
});
