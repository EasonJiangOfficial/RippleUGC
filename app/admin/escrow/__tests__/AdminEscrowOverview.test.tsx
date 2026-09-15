// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "admin-1" } } }),
}));

import AdminEscrowOverviewPage from "../page";
import { AdminEscrowOverview } from "../AdminEscrowOverview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AdminEscrowOverview", () => {
  it("the direct route renders the shared overview", () => {
    expect(AdminEscrowOverviewPage().type).toBe(AdminEscrowOverview);
  });

  it("loads in embedded mode and keeps direct brand drill-in links", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        brands: [{
          id: "brand-1",
          email: "finance@example.com",
          brandName: "Acme",
          escrowEnabled: false,
          createdAt: "2026-09-14T00:00:00.000Z",
          account: null,
        }],
        recentActivity: [],
        proposals: [],
        heldCycles: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetch);

    render(<AdminEscrowOverview embedded />);

    expect(await screen.findByRole("link", { name: "Acme" })).toHaveAttribute(
      "href",
      "/admin/escrow/brand-1",
    );
    expect(fetch).toHaveBeenCalledWith("/api/admin/escrow");
    expect(screen.queryByLabelText("Loading")).not.toBeInTheDocument();
  });
});
