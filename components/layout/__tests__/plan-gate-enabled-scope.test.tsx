// @vitest-environment jsdom
/**
 * Plan-gate scope (2026-10-12).
 *
 * Bug 1: a confined EDITOR/VA opening /team-invite/[token] (a second org's
 * seat) hit TrialGate's GET /api/user/plan, which the edge 403s for confined
 * staff, so the page was replaced by the "couldn't verify your plan" card.
 * Side defect: wherever TrialGate skipped the fetch (/brand, /community,
 * /admin, /community-view), ReconcileGate still waited on a payload that was
 * never coming and showed a spinner forever.
 *
 * Fix: /team-invite/ is a public page, TrialGate never enables for confined
 * staff, and ReconcileGate gates on the provider's `enabled`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { Suspense } from "react";

const mockReplace = vi.fn();
let currentPathname = "/dashboard";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => currentPathname,
}));

let currentUser: Record<string, unknown> | undefined;
let currentStatus: "authenticated" | "unauthenticated" = "authenticated";
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: currentUser ? { user: currentUser } : null,
    status: currentStatus,
  }),
  signIn: vi.fn(),
}));

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div data-testid="spinner" />,
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

import { TrialGate } from "@/components/layout/TrialGate";
import { ReconcileGate } from "@/components/layout/ReconcileGate";
import { classifyRoute } from "@/lib/route-classification";
import TeamInviteAcceptPage from "@/app/team-invite/[token]/page";

const EDITOR_TEAM = [{ role: "EDITOR", orgType: "BRAND" }];
const VA_TEAM = [{ role: "VA", orgType: "BRAND" }];

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderTree(child: React.ReactNode = <div>gated content</div>) {
  return render(
    <TrialGate>
      <ReconcileGate>{child}</ReconcileGate>
    </TrialGate>,
  );
}

function planFetches(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/user/plan"));
}

describe("plan gates — scope of the /api/user/plan fetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    currentPathname = "/dashboard";
    currentStatus = "authenticated";
    currentUser = { role: "CREATOR" };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("classifyRoute: /team-invite/[token] is a public page", () => {
    expect(classifyRoute("/team-invite/abc").isPublicPage).toBe(true);
  });

  it("confined EDITOR on /team-invite/tok renders the page with NO plan fetch", async () => {
    currentPathname = "/team-invite/tok";
    currentUser = { role: "CREATOR", teamMemberships: EDITOR_TEAM };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderTree(<div>invite page</div>);
    await flush(0);

    expect(screen.getByText("invite page")).toBeInTheDocument();
    expect(screen.queryByTestId("spinner")).not.toBeInTheDocument();
    expect(planFetches(fetchMock)).toHaveLength(0);
  });

  it("confined EDITOR and VA never fetch the plan, even on a creator route", async () => {
    for (const teamMemberships of [EDITOR_TEAM, VA_TEAM]) {
      currentPathname = "/dashboard";
      currentUser = { role: "CREATOR", teamMemberships };
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const { unmount } = renderTree();
      await flush(0);

      expect(screen.getByText("gated content")).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("a creator-enabled EDITOR on /dashboard STILL fetches the plan", async () => {
    currentUser = { role: "CREATOR", isCreatorEnabled: true, teamMemberships: EDITOR_TEAM };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(ok({ needsDecision: false, needsReconcile: false }));
    vi.stubGlobal("fetch", fetchMock);

    renderTree();
    await flush(0);

    expect(planFetches(fetchMock)).toHaveLength(1);
    expect(screen.getByText("gated content")).toBeInTheDocument();
  });

  it("role-CREATOR hard-loading non-plan routes renders children with no spinner and no fetch", async () => {
    for (const path of [
      "/community/dashboard",
      "/brand/dashboard",
      "/admin/users",
      "/community-view/c1",
    ]) {
      currentPathname = path;
      currentUser = { role: "CREATOR" };
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const { unmount } = renderTree();
      await flush(0);

      expect(screen.getByText("gated content"), path).toBeInTheDocument();
      expect(screen.queryByTestId("spinner"), path).not.toBeInTheDocument();
      expect(fetchMock, path).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("the real team-invite page renders its register form LOGGED OUT (no /login bounce, no plan fetch)", async () => {
    vi.useRealTimers();
    currentPathname = "/team-invite/tok";
    currentStatus = "unauthenticated";
    currentUser = undefined;
    const fetchMock = vi.fn().mockResolvedValue(
      ok({ valid: true, reason: null, role: "EDITOR", orgName: "Acme", orgKind: "BRAND" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const params = Promise.resolve({ token: "tok" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <TeamInviteAcceptPage params={params} />
        </Suspense>,
      );
    });

    expect(await screen.findByPlaceholderText("you@email.com")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Choose a password (min 8 chars)")).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(planFetches(fetchMock)).toHaveLength(0);
  });
});
