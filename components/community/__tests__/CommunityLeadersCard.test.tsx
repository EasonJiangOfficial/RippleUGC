// @vitest-environment jsdom
/**
 * Component tests for CommunityLeadersCard — ui-card-overflow hardening.
 *
 * The member row (`flex items-center gap-4`) packs a role pill + role select
 * + trash button (~200px rigid) next to a min-w-0 flex-1 identity block; on
 * narrow widths (this card renders only on /community/team) the rigid
 * cluster could overflow. Locks the CLASS CONTRACT (jsdom cannot measure
 * layout): the member row carries flex-wrap.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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
      "div.rounded-lg.surface-secondary",
    ) as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.className).toMatch(/flex-wrap/);

    await waitFor(() => {
      expect(screen.getByText("MANAGER")).toBeInTheDocument();
    });
  });
});
