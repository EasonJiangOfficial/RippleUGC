// @vitest-environment jsdom
/**
 * AdminUltraTab — card-title emphasis rendering regression test.
 *
 * BUG: the "VA assignments" and "Assign brand" card titles were passed to
 * `AdminSectionHeader` as raw markup STRINGS (`"VA <em>assignments</em>"`),
 * so React escaped the angle brackets and the literal text `<em>` rendered
 * on screen instead of an italicized word. The adjacent "In-house staff"
 * card (and every other admin/inspiration section header) passes JSX
 * (`<>In-house <em>staff</em></>`), which is why only these two cards broke.
 *
 * This test mounts the real <AdminUltraTab /> + real <AdminSectionHeader />
 * so the assertion exercises the actual title prop, not a re-implementation.
 * Sibling data-heavy cards (Ops panel, In-house staff, VA shift) are stubbed
 * since their own data-fetching lifecycle is out of scope here and owned by
 * other in-flight work.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import AdminUltraTab from "@/app/admin/components/AdminUltraTab";

// framer-motion: render plain elements so animations don't interfere.
vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
  };
});

// Sibling cards do their own data fetching — stub them so this test only
// exercises AdminUltraTab's own two card titles.
vi.mock("@/app/admin/components/AdminUltraOpsPanel", () => ({
  AdminUltraOpsPanel: () => null,
}));
vi.mock("@/app/admin/components/AdminInHouseStaffCard", () => ({
  AdminInHouseStaffCard: () => null,
}));
vi.mock("@/app/admin/components/AdminVaShiftCard", () => ({
  AdminVaShiftCard: () => null,
}));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/admin/ultra/applications")) {
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            applications: [],
            capacityRemaining: 0,
            // Spec Q17 renamed this payload field with the tier it was named for.
            managedCreators: [],
            brands: [],
          }),
      };
    }
    if (url.includes("/api/admin/ultra/va-assignments")) {
      return {
        ok: true,
        text: async () =>
          JSON.stringify({ vas: [], creators: [], assignments: [] }),
      };
    }
    return { ok: true, text: async () => "{}" };
  });
});

describe("<AdminUltraTab /> — card title emphasis rendering", () => {
  it('renders the "VA assignments" title as real JSX (an <em> element), not the literal string "<em>"', async () => {
    const { container } = render(<AdminUltraTab />);

    await waitFor(() => {
      expect(screen.getByText("assignments")).toBeInTheDocument();
    });

    const emAssignments = screen.getByText("assignments");
    expect(emAssignments.tagName).toBe("EM");
    expect(emAssignments.closest("h2")).toHaveTextContent("VA assignments");

    // The literal markup string must never reach the DOM as text.
    expect(container.textContent).not.toContain("<em>");
    expect(container.textContent).not.toContain("</em>");
  });

  it('renders the "Assign brand" title as real JSX (an <em> element), not the literal string "<em>"', async () => {
    render(<AdminUltraTab />);

    await waitFor(() => {
      expect(screen.getByText("brand")).toBeInTheDocument();
    });

    const emBrand = screen.getByText("brand");
    expect(emBrand.tagName).toBe("EM");
    expect(emBrand.closest("h2")).toHaveTextContent("Assign brand");
  });
});
