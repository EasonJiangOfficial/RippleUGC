// @vitest-environment jsdom
/**
 * Component test — the VA per-creator warmup view (/va/[creatorId]/warmup).
 *
 * Verifies the new page's real wiring: it calls the ASSIGNMENT-SCOPED endpoint
 * for the routed creatorId, reuses the shared WarmupTaskRow (Claim control),
 * renders the empty state when there is nothing to warm up, and surfaces the
 * "not assigned" message on a 404 (IDOR guard rejection). These are the failure
 * modes that matter — a wrong URL, a swallowed 404, or a missing claim control
 * would each break the feature and are each asserted here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

// Route param — the creator being viewed.
vi.mock("next/navigation", () => ({
  useParams: () => ({ creatorId: "cA" }),
}));

// next/link → a plain anchor (no Next router context needed in tests).
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

import VaCreatorWarmupPage from "../page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const PENDING_TASK = {
  id: "t1",
  status: "PENDING" as const,
  claimedAt: null,
  completedAt: null,
  notes: null,
  creator: { id: "cA", name: "Creator A", email: "a@example.com" },
  account: {
    id: "acc1",
    platform: "INSTAGRAM" as const,
    username: "creator_a",
    followersCount: 4200,
  },
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VaCreatorWarmupPage", () => {
  it("fetches the assignment-scoped endpoint for the routed creatorId", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        creator: { id: "cA", name: "Creator A", email: "a@example.com" },
        day: 20272,
        tasks: [],
      }),
    );

    render(<VaCreatorWarmupPage />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/va/creators/cA/warmup"),
    );
  });

  it("renders the creator + a claimable warmup task row (reuses WarmupTaskRow)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        creator: { id: "cA", name: "Creator A", email: "a@example.com" },
        day: 20272,
        tasks: [PENDING_TASK],
      }),
    );

    render(<VaCreatorWarmupPage />);

    expect(await screen.findByText("Creator A")).toBeInTheDocument();
    // Shared row surfaces the handle + the Claim action.
    expect(await screen.findByText("@creator_a")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /claim/i }),
    ).toBeInTheDocument();
    // One task still to do today.
    expect(screen.getByText(/1 task left today/i)).toBeInTheDocument();
  });

  it("shows the empty state when the creator has no warmups today", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        creator: { id: "cA", name: "Creator A", email: "a@example.com" },
        day: 20272,
        tasks: [],
      }),
    );

    render(<VaCreatorWarmupPage />);

    expect(
      await screen.findByText(/nothing to warm up today/i),
    ).toBeInTheDocument();
    // No claim control when there are no tasks.
    expect(screen.queryByRole("button", { name: /claim/i })).toBeNull();
  });

  it("surfaces the 'not assigned' message on a 404 (IDOR guard rejection)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, { error: "Creator not found" }),
    );

    render(<VaCreatorWarmupPage />);

    expect(
      await screen.findByText(/isn't assigned to you/i),
    ).toBeInTheDocument();
    // The unauthorized creator's data must never render.
    expect(screen.queryByText("@creator_a")).toBeNull();
  });
});
