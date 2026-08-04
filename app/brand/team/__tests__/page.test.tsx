// @vitest-environment jsdom
/**
 * Component tests for the brand team page — ui-card-overflow hardening, and
 * the org wiring of the shared roster card.
 *
 * This page USED to carry its own inline duplicate of the CommunityLeadersCard
 * member row; redesign unit 4.3 collapsed the two onto one component rendered
 * with `org="brand"`. Both guards below still earn their keep through that
 * seam: the overflow fix (the row packs a role select + trash cluster next to
 * a min-w-0 flex-1 identity block, so it must wrap — jsdom cannot measure
 * layout, so this locks the CLASS CONTRACT) and the preview-role start, which
 * proves the brand page really does pass org="brand" through to the shared
 * card (`?orgKind=brand`, not the component's community default).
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
    data: { user: { id: "owner-1", role: "BRAND" } },
  }),
}));

vi.mock("@/components/team/ShareableInviteLink", () => ({
  ShareableInviteLink: () => null,
}));
vi.mock("@/components/editor/EditorManager", () => ({
  EditorManager: () => null,
}));
vi.mock("@/components/va/VaManager", () => ({
  VaManager: () => null,
}));

import BrandTeamPage from "@/app/brand/team/page";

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
      // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
      // not `.json()` — a real Response supports both, the mock must too.
      text: async () => JSON.stringify(body),
    })),
  );
}

describe("BrandTeamPage · overflow hardening", () => {
  it("member row carries flex-wrap", async () => {
    mockFetch();
    render(<BrandTeamPage />);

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

describe("BrandTeamPage · Preview as a role (owner-only entry point)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows a 'View as this role' button on a non-owner row and POSTs the start route", async () => {
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      value: { assign: assignMock },
      writable: true,
    });

    const team = {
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
        return { ok: true, json: async () => ({ ok: true, redirect: "/brand/dashboard" }) };
      }
      return {
        ok: true,
        json: async () => team,
        text: async () => JSON.stringify(team),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<BrandTeamPage />);
    const btn = await screen.findByRole("button", { name: /view as this role/i });

    fireEvent.click(btn);

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u).includes("/api/org/preview-role") &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(String(call![0])).toContain("orgKind=brand");
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        targetUserId: "u2",
      });
    });
    await waitFor(() => expect(assignMock).toHaveBeenCalledWith("/brand/dashboard"));
  });
});
