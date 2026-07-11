// @vitest-environment jsdom
/**
 * AdminRevisionStatsCard render tests (owner directive 2026-07-10; amended
 * same day for a byCreator table). Real lib/admin/api-fetch parsing, fetch
 * stubbed at the network boundary.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { AdminRevisionStatsCard } from "@/app/admin/components/AdminRevisionStatsCard";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminRevisionStatsCard", () => {
  it("renders both rollup tables with rows", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        byBrand: [
          {
            id: "brand-1",
            name: "Acme Cosmetics",
            totalIterations: 5,
            distinctPosts: 3,
            avgIterationsPerPost: 1.67,
            lastIterationAt: "2026-07-05T00:00:00.000Z",
          },
        ],
        byCreator: [
          {
            id: "creator-1",
            name: "Alex",
            totalIterations: 2,
            distinctPosts: 1,
            avgIterationsPerPost: 2,
            lastIterationAt: "2026-07-06T00:00:00.000Z",
          },
        ],
      }),
    );

    render(<AdminRevisionStatsCard />);

    await waitFor(() => {
      expect(screen.getByText("Acme Cosmetics")).toBeInTheDocument();
    });
    expect(screen.getByText("Alex")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/ultra/revision-stats");
    // Card copy never bakes "brand" into the title (amendment item 4).
    expect(screen.queryByText(/revision.*brand/i)).not.toBeInTheDocument();
  });

  it("renders friendly empty states for both tables, not a crash", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ byBrand: [], byCreator: [] }));

    render(<AdminRevisionStatsCard />);

    await waitFor(() => {
      expect(
        screen.getByText("No brand-driven revisions recorded yet."),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("No revisions recorded yet.")).toBeInTheDocument();
  });

  it("surfaces the server error message on a non-2xx response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Forbidden" }, 403));

    render(<AdminRevisionStatsCard />);

    await waitFor(() => {
      expect(screen.getByText("Forbidden")).toBeInTheDocument();
    });
  });
});
