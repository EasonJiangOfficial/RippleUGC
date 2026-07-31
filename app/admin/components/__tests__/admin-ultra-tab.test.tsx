// @vitest-environment jsdom
/**
 * Round-3 HIGH fix — AdminUltraTab application-queue action buttons.
 *
 * WAITLISTED applications must stay decidable: the API claims approve/reject
 * from BOTH pre-decision statuses, and this tab must SURFACE those actions
 * for WAITLISTED rows (previously hidden — parking an app on the waitlist
 * made it terminally un-approvable from the UI). Waitlist stays PENDING-only
 * (the API 409s a waitlist-of-waitlisted). Decided rows show no actions.
 *
 * Fetch is stubbed at the network boundary (real lib/admin/api-fetch
 * parsing); the ops panel + shift card children are mocked out so this file
 * pins ONLY the queue behavior.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";

// Strip framer-motion to plain elements — animation props must not leak to
// the DOM and timing must not flake the assertions.
vi.mock("framer-motion", () => {
  const passthrough =
    (tag: string) =>
    (props: Record<string, unknown>) => {
      const {
        children,
        initial: _initial,
        animate: _animate,
        exit: _exit,
        transition: _transition,
        ...rest
      } = props;
      return createElement(tag, rest, children as ReactNode);
    };
  return {
    motion: new Proxy({} as Record<string, unknown>, {
      get: (_target, tag) => passthrough(String(tag)),
    }),
  };
});

// Children outside this file's scope — rendered as inert placeholders.
vi.mock("@/app/admin/components/AdminUltraOpsPanel", () => ({
  AdminUltraOpsPanel: () => null,
}));
vi.mock("@/app/admin/components/AdminVaShiftCard", () => ({
  AdminVaShiftCard: () => null,
}));

import AdminUltraTab from "@/app/admin/components/AdminUltraTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function application(
  id: string,
  status: string,
  email: string,
  name: string,
): Record<string, unknown> {
  return {
    id,
    userId: `u-${id}`,
    status,
    notes: null,
    appliedAt: "2026-07-01T10:00:00.000Z",
    reviewedAt: null,
    user: {
      id: `u-${id}`,
      email,
      // A real name so the email renders exactly once per row (the name span
      // falls back to the email when name is null, which would double it).
      name,
      plan: "MAX",
      role: "CREATOR",
      brandId: null,
    },
  };
}

const APPLICATIONS = [
  application("app-pending", "PENDING", "pending@x.com", "Pending Pete"),
  application("app-waitlisted", "WAITLISTED", "waitlisted@x.com", "Waitlisted Wanda"),
  application("app-approved", "APPROVED", "approved@x.com", "Approved Anna"),
  application("app-rejected", "REJECTED", "rejected@x.com", "Rejected Ray"),
];

/** The queue row container for the application with this email. */
function rowFor(email: string): HTMLElement {
  const row = screen.getByText(email).closest("div.rounded-lg");
  if (!row) throw new Error(`queue row for ${email} not found`);
  return row as HTMLElement;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/admin/ultra/applications/")) {
      return jsonResponse({ ok: true, status: "APPROVED" });
    }
    if (url === "/api/admin/ultra/applications") {
      return jsonResponse({
        applications: APPLICATIONS,
        capacityRemaining: 2,
        // Spec Q17 renamed this payload field with the tier it was named for.
        managedCreators: [],
        brands: [],
      });
    }
    if (url === "/api/admin/ultra/va-assignments") {
      return jsonResponse({ vas: [], creators: [], assignments: [] });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminUltraTab — application queue actions per status", () => {
  it("PENDING row shows Approve, Waitlist, AND Reject", async () => {
    render(<AdminUltraTab />);
    await waitFor(() => {
      expect(screen.getByText("pending@x.com")).toBeInTheDocument();
    });

    const row = within(rowFor("pending@x.com"));
    expect(row.getByRole("button", { name: /approve/i })).toBeInTheDocument();
    expect(row.getByRole("button", { name: /waitlist/i })).toBeInTheDocument();
    expect(row.getByRole("button", { name: /reject/i })).toBeInTheDocument();
  });

  it("WAITLISTED row shows Approve + Reject but NOT Waitlist (round-3 HIGH fix)", async () => {
    render(<AdminUltraTab />);
    await waitFor(() => {
      expect(screen.getByText("waitlisted@x.com")).toBeInTheDocument();
    });

    const row = within(rowFor("waitlisted@x.com"));
    // Previously hidden entirely — a waitlisted app was un-approvable from
    // the UI even though the API is the only plan:"ULTRA" write path.
    expect(row.getByRole("button", { name: /approve/i })).toBeInTheDocument();
    expect(row.getByRole("button", { name: /reject/i })).toBeInTheDocument();
    // Waitlisting a waitlisted app would 409 — the button must not render.
    expect(row.queryByRole("button", { name: /waitlist/i })).toBeNull();
  });

  it("decided rows (APPROVED / REJECTED) show NO action buttons", async () => {
    render(<AdminUltraTab />);
    await waitFor(() => {
      expect(screen.getByText("approved@x.com")).toBeInTheDocument();
    });

    for (const email of ["approved@x.com", "rejected@x.com"]) {
      const row = within(rowFor(email));
      expect(row.queryByRole("button", { name: /approve/i })).toBeNull();
      expect(row.queryByRole("button", { name: /waitlist/i })).toBeNull();
      expect(row.queryByRole("button", { name: /reject/i })).toBeNull();
    }
  });

  it("clicking Approve on a WAITLISTED row PATCHes that application with action approve", async () => {
    render(<AdminUltraTab />);
    await waitFor(() => {
      expect(screen.getByText("waitlisted@x.com")).toBeInTheDocument();
    });

    fireEvent.click(
      within(rowFor("waitlisted@x.com")).getByRole("button", {
        name: /approve/i,
      }),
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/ultra/applications/app-waitlisted",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ action: "approve" }),
        }),
      );
    });
  });

  it("does NOT render the in-house staff card (creation moved to the Manage tab)", async () => {
    render(<AdminUltraTab />);
    await waitFor(() => {
      expect(screen.getByText("pending@x.com")).toBeInTheDocument();
    });
    // Staff creation now lives on Manage — the Ultra tab must not show it.
    expect(
      screen.queryByRole("button", { name: /create staff account/i }),
    ).toBeNull();
    expect(screen.queryByText(/In-house/i)).toBeNull();
  });
});
