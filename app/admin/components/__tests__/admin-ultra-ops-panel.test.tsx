// @vitest-environment jsdom
/**
 * Inc 9 — AdminUltraOpsPanel render tests (real lib/admin/api-fetch parsing,
 * fetch stubbed at the network boundary). Covers the loaded roster, the
 * warning badges (incl. "READY folder not configured"), the empty state, and
 * the non-2xx error path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { AdminUltraOpsPanel } from "@/app/admin/components/AdminUltraOpsPanel";
import type { OpsCreatorRow } from "@/lib/ultra/ops-panel";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ROW: OpsCreatorRow = {
  creatorId: "creator-1",
  creatorName: "Alice",
  creatorEmail: "alice@x.com",
  nextPostAt: "2026-07-08T15:00:00.000Z",
  va: { name: "Vera", email: "vera@va.com" },
  todayTasks: [
    { kind: "PRE", status: "DONE", windowStart: "2026-07-08T14:50:00.000Z" },
    { kind: "POST", status: "MISSED", windowStart: "2026-07-08T15:00:00.000Z" },
  ],
  missedCount: 2,
  warnings: ["Brand Push: READY folder not configured"],
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminUltraOpsPanel", () => {
  it("loads and renders one row per creator with VA, chips, missed badge, and warnings", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ generatedAt: new Date().toISOString(), creators: [ROW] }),
    );

    render(<AdminUltraOpsPanel />);

    await waitFor(() => {
      expect(screen.getByText("Alice")).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/ultra/operations");
    expect(screen.getByText("alice@x.com")).toBeInTheDocument();
    expect(screen.getByText("Vera")).toBeInTheDocument();
    expect(screen.getByText("PRE · DONE")).toBeInTheDocument();
    expect(screen.getByText("POST · MISSED")).toBeInTheDocument();
    expect(screen.getByText("2 missed")).toBeInTheDocument();
    expect(
      screen.getByText("Brand Push: READY folder not configured"),
    ).toBeInTheDocument();
  });

  it("shows the em-dash placeholders when nothing is scheduled and no VA is assigned", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        generatedAt: new Date().toISOString(),
        creators: [
          {
            ...ROW,
            nextPostAt: null,
            va: null,
            todayTasks: [],
            missedCount: 0,
            warnings: ["No VA assigned"],
          },
        ],
      }),
    );

    render(<AdminUltraOpsPanel />);

    await waitFor(() => {
      expect(screen.getByText("Alice")).toBeInTheDocument();
    });
    // Next post "—" AND VA "—"
    expect(screen.getAllByText("—")).toHaveLength(2);
    expect(screen.getByText("No VA assigned")).toBeInTheDocument();
    expect(screen.queryByText(/missed$/)).not.toBeInTheDocument();
  });

  it("renders the empty state when there are no managed creators", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ generatedAt: new Date().toISOString(), creators: [] }),
    );

    render(<AdminUltraOpsPanel />);

    await waitFor(() => {
      expect(screen.getByText("No managed creators yet.")).toBeInTheDocument();
    });
  });

  it("surfaces the server error message on a non-2xx response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Forbidden" }, 403));

    render(<AdminUltraOpsPanel />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Forbidden");
    });
  });

  it("renders IDENTICAL warnings (same-named campaigns) as separate badges without a React key collision", async () => {
    // Two campaigns both named "Summer" both missing the READY folder emit
    // the exact same warning string — key={warning} alone would collide
    // (round-3 LOW (d)). React reports duplicate keys via console.error.
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const dupWarning = "Summer: READY folder not configured";
    fetchMock.mockResolvedValue(
      jsonResponse({
        generatedAt: new Date().toISOString(),
        creators: [{ ...ROW, warnings: [dupWarning, dupWarning] }],
      }),
    );

    render(<AdminUltraOpsPanel />);

    await waitFor(() => {
      expect(screen.getAllByText(dupWarning)).toHaveLength(2);
    });
    const keyCollisions = consoleErrorSpy.mock.calls.filter((args) =>
      args.some(
        (a) => typeof a === "string" && a.includes("same key"),
      ),
    );
    expect(keyCollisions).toEqual([]);
    consoleErrorSpy.mockRestore();
  });
});
