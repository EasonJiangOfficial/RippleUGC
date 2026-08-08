// @vitest-environment jsdom
/**
 * Route-level test for the brand team page.
 *
 * The page used to carry a 434-line INLINE fork of the community leadership
 * card; the member-row / preview-role assertions that used to live here now
 * live ONCE, parameterised over orgKind, in
 * components/org/__tests__/OrgTeamCard.test.tsx. What is still this page's own
 * responsibility — and what this file now pins — is the WIRING: it mounts the
 * shared card for the BRAND org, and the staff-assignment managers point at the
 * brand team API.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "owner-1", role: "BRAND" } },
  }),
}));

vi.mock("@/components/team/ShareableInviteLink", () => ({
  ShareableInviteLink: () => null,
}));
vi.mock("@/components/editor/EditorManager", () => ({
  EditorManager: ({ inviteEndpoint }: { inviteEndpoint: string }) => (
    <div data-testid="editor-manager">{inviteEndpoint}</div>
  ),
}));
vi.mock("@/components/va/VaManager", () => ({
  VaManager: ({ inviteEndpoint }: { inviteEndpoint: string }) => (
    <div data-testid="va-manager">{inviteEndpoint}</div>
  ),
}));

import BrandTeamPage from "@/app/brand/team/page";

const BODY = {
  team: [
    {
      id: "m1",
      userId: "owner-1",
      name: "Owner Person",
      email: "owner@example.com",
      image: null,
      role: "OWNER",
      isOwner: true,
      emailOnCreatorAlerts: false,
    },
    {
      id: "m2",
      userId: "u2",
      name: "Manager Person",
      email: "manager@example.com",
      image: null,
      role: "MANAGER",
      isOwner: false,
      emailOnCreatorAlerts: true,
    },
  ],
  viewerRole: "OWNER",
  viewerMembershipRole: "OWNER",
};

/**
 * Stub `fetch` with the brand team payload. The parameters are declared even
 * though the stub ignores them: that is what gives `fetchMock.mock.calls` a
 * `[input, init?]` tuple type, so the URL assertion below type-checks against
 * the real call shape instead of an empty tuple.
 */
function mockFetch() {
  const fetchMock = vi.fn(async (_input: string | URL, _init?: RequestInit) => ({
    ok: true,
    json: async () => BODY,
    // safeJson (lib/safe-json.ts) reads the body via `.text()` first.
    text: async () => JSON.stringify(BODY),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BrandTeamPage · renders the SHARED org team card", () => {
  it("mounts the shared card against the BRAND team API", async () => {
    const fetchMock = mockFetch();
    render(
      <ToastProvider>
        <BrandTeamPage />
      </ToastProvider>,
    );

    expect(await screen.findByText("manager@example.com")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/brand/team");
    // Same card heading the community team page renders — one component.
    expect(screen.getByText("Leadership team")).toBeInTheDocument();
  });

  it("points the editor/VA assignment managers at the brand team API", async () => {
    mockFetch();
    render(
      <ToastProvider>
        <BrandTeamPage />
      </ToastProvider>,
    );

    expect(screen.getByTestId("editor-manager").textContent).toBe(
      "/api/brand/team",
    );
    expect(screen.getByTestId("va-manager").textContent).toBe(
      "/api/brand/team",
    );
  });

  it("points creators at the Creators tab (both sides say so now)", async () => {
    mockFetch();
    render(
      <ToastProvider>
        <BrandTeamPage />
      </ToastProvider>,
    );
    expect(
      screen.getByText(/To invite creators, head to the Creators tab\./i),
    ).toBeInTheDocument();
  });
});
