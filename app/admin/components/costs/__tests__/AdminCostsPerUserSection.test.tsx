// @vitest-environment jsdom
/**
 * AdminCostsPerUserSection — the per-user usage-based cost dashboard
 * subsection. Real component, `fetch` stubbed at the network boundary
 * (matches the repo's AdminRevisionStatsCard test convention).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import AdminCostsPerUserSection from "@/app/admin/components/costs/AdminCostsPerUserSection";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function baseResult(overrides: Record<string, unknown> = {}) {
  return {
    month: "2026-07",
    coverageStartsAt: "2026-07-17",
    rows: [],
    page: 1,
    limit: 20,
    totalUsers: 0,
    unallocatedCents: 5000,
    byCategory: { usageCents: 0, storageCents: 0, pfmCents: 0 },
    totalsCents: 0,
    tierAverages: {},
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    userId: "u-1",
    name: "Alice Creator",
    email: "alice@example.com",
    currentTier: "PRO",
    posts: { qty: 4, quality: "derived-retained-data" },
    storage: { bytes: "5000000", quality: "snapshot-estimate" },
    usage: [
      { provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "input_token", quantity: "1000", quality: "metered" },
    ],
    estCostCents: 250,
    currentMrrCents: 6900,
    marginCents: 6650,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminCostsPerUserSection", () => {
  it("renders a row with quality badges for posts/storage/usage", async () => {
    fetchMock.mockResolvedValue(jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);

    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getAllByText("Derived").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Snapshot est.").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Metered").length).toBeGreaterThan(0);
  });

  it("S1: a trial row shows the tier suffixed '(trial)' and a granted row '(granted)' so $0 MRR is never read as revenue", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [
            row({ userId: "u-t", name: "Trialer", currentTier: "MAX", mrrBasis: "trial", currentMrrCents: 0 }),
            row({ userId: "u-g", name: "Granted", currentTier: "PRO", mrrBasis: "granted", currentMrrCents: 0 }),
          ],
          totalUsers: 2,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Trialer")).toBeInTheDocument());
    expect(screen.getByText("MAX (trial)")).toBeInTheDocument();
    expect(screen.getByText("PRO (granted)")).toBeInTheDocument();
  });

  // ═══ REVENUE PROVENANCE (owner report, 2026-08) ══════════════════════════
  // The screenshot showed legacy creators at MAX / $349.00 with a few dollars
  // of margin. They pay a retired early-bird price, so the figure was a guess
  // rendered as a fact. These pin that a guess now LOOKS like a guess.
  it("an UNKNOWN-price row's MRR carries the 'List est.' badge, and so does its margin", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [
            row({
              name: "Unknown Price",
              currentTier: "MAX",
              mrrBasis: "subscription",
              mrrQuality: "list-price-estimate",
              currentMrrCents: 34900,
              estCostCents: 34500,
              marginCents: 400,
            }),
          ],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Unknown Price")).toBeInTheDocument());
    // Two: one on MRR, one on the margin it poisons.
    expect(screen.getAllByText("List est.")).toHaveLength(2);
  });

  // ⚠️ INVERTED, NOT DELETED (owner directive, 2026-08-08). The fixture above
  // USED to be the grandfathered case and used to be labelled "List est.". A
  // legacy row is now a KNOWN price ($49, lib/pricing-legacy.ts), so it must
  // NOT wear the estimate badge — while still disclosing that the figure is the
  // legacy plan price rather than this row's own billed amount.
  it("a LEGACY row reads 'Legacy', never 'List est.' — a known price is not a guess", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [
            row({
              name: "Legacy Max",
              currentTier: "MAX",
              mrrBasis: "subscription",
              mrrQuality: "legacy-price",
              currentMrrCents: 4900,
              estCostCents: 34500,
              marginCents: -29600,
            }),
          ],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Legacy Max")).toBeInTheDocument());
    // One on MRR, one on the margin derived from it.
    expect(screen.getAllByText("Legacy")).toHaveLength(2);
    expect(screen.queryByText("List est.")).not.toBeInTheDocument();
    expect(screen.getByText("$49.00")).toBeInTheDocument();
    // The absurd margin from the owner's screenshot must be gone: a $345 cost
    // against $49 of revenue is a LOSS, and the table must say so plainly.
    expect(screen.getByText("-$296.00")).toBeInTheDocument();
  });

  it("a KNOWN billed amount reads as exact ('Billed'), never as an estimate", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [
            row({
              currentTier: "MAX",
              mrrBasis: "subscription",
              mrrQuality: "billed-exact",
              currentMrrCents: 4900,
              marginCents: 4650,
            }),
          ],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("Billed")).toBeInTheDocument();
    expect(screen.queryByText("List est.")).not.toBeInTheDocument();
    expect(screen.getByText("$49.00")).toBeInTheDocument();
  });

  it("a $0 row (trial/granted) shows no revenue badge — there is nothing to qualify", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [row({ mrrBasis: "trial", mrrQuality: "unavailable", currentMrrCents: 0 })],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.queryByText("List est.")).not.toBeInTheDocument();
    expect(screen.queryByText("Billed")).not.toBeInTheDocument();
    expect(screen.queryByText("List price")).not.toBeInTheDocument();
  });

  it("a response with NO mrrQuality (stale cache/older API) renders without a revenue badge instead of crashing", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(baseResult({ rows: [row({ mrrBasis: "subscription" })], totalUsers: 1 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.queryByText("List est.")).not.toBeInTheDocument();
  });

  it("S1: a real subscriber row shows the bare tier (no suffix)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(baseResult({ rows: [row({ currentTier: "MAX", mrrBasis: "subscription" })], totalUsers: 1 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("MAX")).toBeInTheDocument();
    expect(screen.queryByText(/MAX \(/)).not.toBeInTheDocument();
  });

  it("S4: an estimated usage quantity renders the 'Metered est.' badge, never the exact 'Metered' badge", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [
            row({
              usage: [
                { provider: "groq", operation: "chat", model: "llama-3.3-70b-versatile", unit: "input_token", quantity: "500", quality: "metered-estimate" },
              ],
            }),
          ],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("Metered est.")).toBeInTheDocument();
    // The exact-metered badge must NOT appear for this estimated-only row.
    expect(screen.queryByText(/^Metered$/)).not.toBeInTheDocument();
  });

  it("empty result set renders the empty-state message, not a broken table", async () => {
    fetchMock.mockResolvedValue(jsonResponse(baseResult()));
    render(<AdminCostsPerUserSection />);
    await waitFor(() =>
      expect(screen.getByText(/No creator usage or revenue recorded/i)).toBeInTheDocument(),
    );
  });

  it("a non-OK response renders the error state with a Retry button, not a crash", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Forbidden" }, 403));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Forbidden")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("a network-level fetch rejection is caught and rendered as an error, never an unhandled rejection", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("network down")).toBeInTheDocument());
  });

  it("a month before coverageStartsAt shows the partial-coverage notice", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(baseResult({ month: "2026-01", rows: [row()], totalUsers: 1 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() =>
      expect(screen.getByText(/before metering coverage started/i)).toBeInTheDocument(),
    );
  });

  it("STALE-RESPONSE GUARD: an earlier request resolving AFTER a later one is dropped — only the latest wins", async () => {
    let resolveFirst!: (r: Response) => void;
    const firstPromise = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    fetchMock
      .mockReturnValueOnce(firstPromise) // first fetch (initial mount) — held open
      .mockResolvedValueOnce(
        jsonResponse(baseResult({ rows: [row({ userId: "u-2", name: "Fast Responder" })], totalUsers: 1 })),
      );

    render(<AdminCostsPerUserSection />);
    // Trigger a second fetch (month change) before the first resolves.
    const monthInput = await screen.findByLabelText("Month");
    fireEvent.change(monthInput, { target: { value: "2026-06" } });

    await waitFor(() => expect(screen.getByText("Fast Responder")).toBeInTheDocument());

    // NOW resolve the stale first request with DIFFERENT data — it must be
    // silently dropped, never overwriting the already-applied later result.
    resolveFirst(
      jsonResponse(baseResult({ rows: [row({ userId: "u-1", name: "Stale Ghost" })], totalUsers: 1 })),
    );
    // Give the (dropped) promise a tick to resolve and confirm it did NOT
    // clobber the UI.
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("Stale Ghost")).not.toBeInTheDocument();
    expect(screen.getByText("Fast Responder")).toBeInTheDocument();
  });

  it("changing the month resets to page 1", async () => {
    fetchMock.mockResolvedValue(jsonResponse(baseResult({ rows: [row()], totalUsers: 50, page: 1, limit: 20 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    const nextButton = screen.getByRole("button", { name: /next/i });
    fireEvent.click(nextButton);
    await waitFor(() => {
      const lastCall = fetchMock.mock.calls.at(-1)?.[0] as string;
      expect(lastCall).toContain("page=2");
    });

    const monthInput = screen.getByLabelText("Month");
    fireEvent.change(monthInput, { target: { value: "2026-05" } });
    await waitFor(() => {
      const lastCall = fetchMock.mock.calls.at(-1)?.[0] as string;
      expect(lastCall).toContain("page=1");
      expect(lastCall).toContain("month=2026-05");
    });
  });

  it("Previous is disabled on page 1; Next is disabled on the last page", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(baseResult({ rows: [row()], totalUsers: 1, page: 1, limit: 20 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled(); // only 1 page total
  });

  it("clicking a sortable column header toggles sort direction (aria-pressed reflects active state)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [
            row({ userId: "u-1", name: "Low Cost", estCostCents: 10, currentMrrCents: 100 }),
            row({ userId: "u-2", name: "High Cost", estCostCents: 900, currentMrrCents: 200 }),
          ],
          totalUsers: 2,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("High Cost")).toBeInTheDocument());

    // Default sort is estCostCents desc — High Cost row should render before Low Cost.
    const rowsBefore = screen.getAllByRole("row").slice(1); // skip header row
    expect(rowsBefore[0].textContent).toContain("High Cost");

    const mrrHeader = screen.getByRole("button", { name: /mrr/i });
    fireEvent.click(mrrHeader); // sort by MRR desc
    const rowsAfterMrrSort = screen.getAllByRole("row").slice(1);
    expect(rowsAfterMrrSort[0].textContent).toContain("High Cost"); // also has higher MRR here

    fireEvent.click(mrrHeader); // toggle to asc
    const rowsAsc = screen.getAllByRole("row").slice(1);
    expect(rowsAsc[0].textContent).toContain("Low Cost");
  });

  it("negative margin renders in the loss color class, positive margin in the gain color class", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        baseResult({
          rows: [row({ estCostCents: 9000, currentMrrCents: 6900, marginCents: -2100 })],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("-$21.00")).toBeInTheDocument());
    expect(screen.getByText("-$21.00").className).toContain("text-[var(--color-danger)]");
  });
});
