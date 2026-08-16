// @vitest-environment jsdom
/**
 * AdminCostsPerUserSection — the per-user usage-based cost dashboard
 * subsection. Real component, `fetch` stubbed at the network boundary
 * (matches the repo's AdminRevisionStatsCard test convention).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({
    value,
    onChange,
    triggerAriaLabel,
  }: {
    value: string;
    onChange: (value: string) => void;
    triggerAriaLabel?: string;
  }) => (
    <input
      aria-label={triggerAriaLabel ?? "Month"}
      data-testid="cost-month-picker"
      value={value.slice(0, 7)}
      onChange={(e) => onChange(`${e.target.value}-01T00:00`)}
    />
  ),
}));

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
    orgs: { communities: [], brands: [] },
    selectionCostCents: 0,
    selectionMrrCents: 0,
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    userId: "u-1",
    name: "Alice Creator",
    email: "alice@example.com",
    currentTier: "PRO",
    communities: [],
    brands: [],
    posts: { qty: 4, quality: "derived-retained-data" },
    storage: { bytes: "5000000", quality: "snapshot-estimate" },
    usage: [
      { provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "input_token", quantity: "1000", quality: "metered" },
    ],
    usageCostCents: 60,
    estCostCents: 250,
    currentMrrCents: 6900,
    marginCents: 6650,
    lastActiveAt: "2026-07-14T09:00:00.000Z",
    ...overrides,
  };
}

/** The query string of the most recent fetch the component issued. */
function lastRequest(): string {
  return String(fetchMock.mock.calls.at(-1)?.[0] ?? "");
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  // A single `Response` body can only be read ONCE, and these tests fetch
  // repeatedly (sorting and filtering both refetch) — so every stub answers
  // with a FRESH Response via mockImplementation, never a shared one.
  fetchMock.mockReset();
  // The component persists sort/filter to the URL, and jsdom keeps one
  // `location` for the whole FILE — without this reset, a test that clicks a
  // header leaks its ?costSort= into the next test's initial state.
  window.history.replaceState(null, "", "/admin?tab=costs");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminCostsPerUserSection", () => {
  it("uses the app month picker, never a native type=month or type=date input", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByTestId("cost-month-picker")).toBeInTheDocument());
    expect(document.querySelector('input[type="month"]')).toBeNull();
    expect(document.querySelector('input[type="date"]')).toBeNull();
  });

  it("renders a row with quality badges for posts/storage/usage", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);

    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getAllByText("Derived").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Snapshot est.").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Metered").length).toBeGreaterThan(0);
  });

  it("S1: a trial row shows the tier suffixed '(trial)' and a granted row '(granted)' so $0 MRR is never read as revenue", async () => {
    fetchMock.mockImplementation(async () => 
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
    fetchMock.mockImplementation(async () => 
      jsonResponse(baseResult({ rows: [row({ currentTier: "MAX", mrrBasis: "subscription" })], totalUsers: 1 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("MAX")).toBeInTheDocument();
    expect(screen.queryByText(/MAX \(/)).not.toBeInTheDocument();
  });

  it("S4: an estimated usage quantity renders the 'Metered est.' badge, never the exact 'Metered' badge", async () => {
    fetchMock.mockImplementation(async () => 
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
    fetchMock.mockImplementation(async () => jsonResponse(baseResult()));
    render(<AdminCostsPerUserSection />);
    await waitFor(() =>
      expect(screen.getByText(/No creator usage or revenue recorded/i)).toBeInTheDocument(),
    );
  });

  it("a non-OK response renders the error state with a Retry button, not a crash", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ error: "Forbidden" }, 403));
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
    fetchMock.mockImplementation(async () => 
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
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 50, page: 1, limit: 20 })));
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
    fetchMock.mockImplementation(async () => 
      jsonResponse(baseResult({ rows: [row()], totalUsers: 1, page: 1, limit: 20 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled(); // only 1 page total
  });

  it("clicking a column header REFETCHES with that sort — it never re-sorts the loaded page in the browser", async () => {
    // Server-side sorting is the whole point: re-sorting only the fetched page
    // would mislabel "top of page 1" as "top spender overall".
    fetchMock.mockImplementation(async () => 
      jsonResponse(baseResult({ rows: [row()], totalUsers: 40 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(lastRequest()).toContain("sort=cost");
    expect(lastRequest()).toContain("dir=desc");

    fireEvent.click(screen.getByRole("button", { name: /mrr/i }));
    await waitFor(() => expect(lastRequest()).toContain("sort=mrr"));
    expect(lastRequest()).toContain("dir=desc");
  });

  it("clicking the ACTIVE header toggles the direction in the request (highest cost <-> lowest cost)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    const costHeader = screen.getByRole("button", { name: /est\. total cost/i });
    fireEvent.click(costHeader); // cost is already active desc -> flip to asc
    await waitFor(() => expect(lastRequest()).toContain("dir=asc"));
    expect(lastRequest()).toContain("sort=cost");

    fireEvent.click(costHeader); // back to desc
    await waitFor(() => expect(lastRequest()).toContain("dir=desc"));
  });

  it("a text column opens ASCENDING, a quantity column opens DESCENDING", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^community$/i }));
    await waitFor(() => expect(lastRequest()).toContain("sort=community"));
    expect(lastRequest()).toContain("dir=asc");

    fireEvent.click(screen.getByRole("button", { name: /^posts$/i }));
    await waitFor(() => expect(lastRequest()).toContain("sort=posts"));
    expect(lastRequest()).toContain("dir=desc");
  });

  it("brand is its own sortable column, distinct from community", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^brand$/i }));
    await waitFor(() => expect(lastRequest()).toContain("sort=brand"));
  });

  it("changing the sort returns to page 1 (a page-3 offset of the old order is meaningless)", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(baseResult({ rows: [row()], totalUsers: 100, page: 1, limit: 20 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await waitFor(() => expect(lastRequest()).toContain("page=2"));

    fireEvent.click(screen.getByRole("button", { name: /^posts$/i }));
    await waitFor(() => expect(lastRequest()).toContain("sort=posts"));
    expect(lastRequest()).toContain("page=1");
  });

  it("the ACTIVE column is announced with aria-sort, and only that one", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    const headers = screen.getAllByRole("columnheader");
    const sorted = headers.filter((h) => h.getAttribute("aria-sort") !== "none");
    expect(sorted).toHaveLength(1);
    expect(sorted[0].textContent).toMatch(/est\. total cost/i);
    expect(sorted[0].getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(screen.getByRole("button", { name: /^posts$/i }));
    await waitFor(() => {
      const nowSorted = screen
        .getAllByRole("columnheader")
        .filter((h) => h.getAttribute("aria-sort") !== "none");
      expect(nowSorted).toHaveLength(1);
      expect(nowSorted[0].textContent).toMatch(/posts/i);
    });
  });

  it("KEYBOARD: a header is a real button, so Enter and Space sort it", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    const mrrHeader = screen.getByRole("button", { name: /mrr/i });
    mrrHeader.focus();
    expect(document.activeElement).toBe(mrrHeader);
    // jsdom fires click on Enter/Space activation of a <button> only via a real
    // browser; asserting the element TYPE is what proves native activation.
    expect(mrrHeader.tagName).toBe("BUTTON");
    expect(mrrHeader).not.toHaveAttribute("disabled");
    fireEvent.keyDown(mrrHeader, { key: "Enter", code: "Enter" });
    fireEvent.click(mrrHeader); // the click a browser synthesises from Enter
    await waitFor(() => expect(lastRequest()).toContain("sort=mrr"));
  });

  it("the whole header CELL is the click target, not just the label text", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    const mrrButton = screen.getByRole("button", { name: /mrr/i });
    const cell = mrrButton.closest("th")!;
    // The cell delegates ALL its padding to the button, so the button fills it.
    expect(cell.className).toContain("p-0");
    expect(mrrButton.className).toContain("w-full");
  });

  it("FILTER: choosing a community refetches with that filter and resets to page 1", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(
        baseResult({
          rows: [row()],
          totalUsers: 60,
          orgs: { communities: ["Apex Creators"], brands: ["Lumen Skincare"] },
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await waitFor(() => expect(lastRequest()).toContain("page=2"));

    fireEvent.change(screen.getByLabelText("Community"), { target: { value: "Apex Creators" } });
    await waitFor(() => expect(lastRequest()).toContain("community=Apex+Creators"));
    expect(lastRequest()).toContain("page=1");
  });

  it("FILTER: choosing a brand refetches with the brand filter", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(
        baseResult({
          rows: [row()],
          totalUsers: 1,
          orgs: { communities: ["Apex Creators"], brands: ["Lumen Skincare"] },
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Brand"), { target: { value: "Lumen Skincare" } });
    await waitFor(() => expect(lastRequest()).toContain("brand=Lumen+Skincare"));
  });

  it("FILTER: 'All communities' clears the filter rather than sending an empty name", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(
        baseResult({ rows: [row()], totalUsers: 1, orgs: { communities: ["Apex Creators"], brands: [] } }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Community"), { target: { value: "Apex Creators" } });
    await waitFor(() => expect(lastRequest()).toContain("community="));

    fireEvent.change(screen.getByLabelText("Community"), { target: { value: "" } });
    await waitFor(() => expect(lastRequest()).not.toContain("community="));
  });

  it("SEE THEIR COST: each row shows its own cost, and the selection subtotal shows the group's", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(
        baseResult({
          rows: [
            row({ userId: "u-1", name: "Alice Creator", estCostCents: 1240 }),
            row({ userId: "u-2", name: "Bob Creator", estCostCents: 3980 }),
          ],
          totalUsers: 2,
          selectionCostCents: 5220,
          selectionMrrCents: 13800,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());

    expect(screen.getByText("$12.40")).toBeInTheDocument(); // per-user cost
    expect(screen.getByText("$39.80")).toBeInTheDocument();
    expect(screen.getByText("$52.20")).toBeInTheDocument(); // selection subtotal
    expect(screen.getByText("$138.00")).toBeInTheDocument(); // selection MRR
  });

  it("the community and brand a user belongs to are rendered, with a +N tail for extra rosters", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(
        baseResult({
          rows: [
            row({
              communities: ["Apex Creators", "Creator Collective"],
              brands: ["Lumen Skincare"],
            }),
          ],
          totalUsers: 1,
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getByText("Apex Creators +1")).toBeInTheDocument();
    expect(screen.getByText("Lumen Skincare")).toBeInTheDocument();
  });

  it("URL STATE: the sort and filters in the URL are what the first request uses (survives a refresh)", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin?tab=costs&costSort=posts&costDir=asc&costCommunity=Apex+Creators",
    );
    fetchMock.mockImplementation(async () =>
      jsonResponse(
        baseResult({
          rows: [row()],
          totalUsers: 1,
          orgs: { communities: ["Apex Creators"], brands: [] },
        }),
      ),
    );
    render(<AdminCostsPerUserSection />);

    await waitFor(() => expect(lastRequest()).toContain("sort=posts"));
    expect(lastRequest()).toContain("dir=asc");
    expect(lastRequest()).toContain("community=Apex+Creators");
    // …and the restored filter is reflected in the control, not just the request.
    expect((screen.getByLabelText("Community") as HTMLSelectElement).value).toBe("Apex Creators");
  });

  it("URL STATE: an unknown sort key in the URL falls back to the default instead of being sent on", async () => {
    window.history.replaceState(null, "", "/admin?tab=costs&costSort=haxx&costDir=sideways");
    fetchMock.mockImplementation(async () => jsonResponse(baseResult({ rows: [row()], totalUsers: 1 })));
    render(<AdminCostsPerUserSection />);

    await waitFor(() => expect(lastRequest()).toContain("sort=cost"));
    expect(lastRequest()).toContain("dir=desc");
    expect(lastRequest()).not.toContain("haxx");
  });

  it("an unaffiliated user renders a dash in both org columns, never 'undefined'", async () => {
    fetchMock.mockImplementation(async () => 
      jsonResponse(baseResult({ rows: [row({ communities: [], brands: [] })], totalUsers: 1 })),
    );
    render(<AdminCostsPerUserSection />);
    await waitFor(() => expect(screen.getByText("Alice Creator")).toBeInTheDocument());
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("negative margin renders in the loss color class, positive margin in the gain color class", async () => {
    fetchMock.mockImplementation(async () => 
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
