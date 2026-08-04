// @vitest-environment jsdom
/**
 * Component tests for CommunityLeadersCard — ui-card-overflow hardening.
 *
 * The member row packs a role tag + role select + trash button (~200px
 * rigid) next to a min-w-0 flex-1 identity block; on narrow widths the rigid
 * cluster could overflow. Locks the CLASS CONTRACT (jsdom cannot measure
 * layout): the member row carries flex-wrap.
 *
 * Since redesign unit 4.3 this card serves BOTH team surfaces (the brand page
 * renders it with org="brand"), so these two guards cover /brand/team as well
 * — app/brand/team/__tests__/page.test.tsx keeps its own copies to prove the
 * page passes the org through.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "owner-1" } },
  }),
}));

vi.mock("@/components/team/ShareableInviteLink", () => ({
  ShareableInviteLink: () => null,
}));

import { CommunityLeadersCard } from "@/components/community/CommunityLeadersCard";

function mockFetch() {
  const body = {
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => body,
      text: async () => JSON.stringify(body),
    })),
  );
}

describe("CommunityLeadersCard · overflow hardening", () => {
  it("member row carries flex-wrap", async () => {
    mockFetch();
    render(<CommunityLeadersCard />);

    const managerEmail = await screen.findByText("manager@example.com");
    const row = managerEmail.closest(
      "[data-testid='team-member-row']",
    ) as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.className).toMatch(/flex-wrap/);

    await waitFor(() => {
      expect(screen.getByText("MANAGER")).toBeInTheDocument();
    });
  });
});

describe("CommunityLeadersCard · Preview as a role (owner-only entry point)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows 'View as this role' on a non-owner row and POSTs the start route (orgKind=community)", async () => {
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      value: { assign: assignMock },
      writable: true,
    });

    const body = {
      team: [
        {
          id: "m1",
          userId: "owner-1",
          name: "Owner",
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
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && String(url).includes("/api/org/preview-role")) {
        return {
          ok: true,
          json: async () => ({ ok: true, redirect: "/community/dashboard" }),
        };
      }
      return {
        ok: true,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CommunityLeadersCard />);
    const btn = await screen.findByRole("button", { name: /view as this role/i });

    fireEvent.click(btn);

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u).includes("/api/org/preview-role") &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(String(call![0])).toContain("orgKind=community");
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        targetUserId: "u2",
      });
    });
    await waitFor(() =>
      expect(assignMock).toHaveBeenCalledWith("/community/dashboard"),
    );
  });
});
