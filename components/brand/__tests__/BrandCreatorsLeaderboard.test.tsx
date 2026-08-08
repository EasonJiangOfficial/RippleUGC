// @vitest-environment jsdom
/**
 * Component tests for BrandCreatorsLeaderboard — the SINGLE combined creators
 * table that merged the old "Program performance" leaderboard and the separate
 * "View as a creator" card on /brand/creators. Covers:
 *   - one row per creator with the full metric columns (rank, accounts, videos,
 *     views, avg/video, total paid).
 *   - canonical ranking by total views (desc), ties broken by videoCount then
 *     earlier join-date — the rank badge reflects that ordering.
 *   - the per-row "View as" action delegates to onViewAs with the creatorId
 *     (the page keeps the POST /api/brand/impersonate/[creatorId] flow).
 *   - the active View-as button shows a spinner and the others are disabled.
 *   - column sorting re-orders the rows (e.g. by Total Paid) while the rank
 *     badge stays on the canonical views ranking.
 *
 * framer-motion is mocked to plain elements so the real component logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import {
  BrandCreatorsLeaderboard,
  type BrandLeaderboardCreator,
} from "@/components/brand/BrandCreatorsLeaderboard";

// next/navigation router stub — the component calls useRouter() for the
// whole-row click navigation. `routerPush` is hoisted/shared so tests can
// assert which path a row click navigated to.
const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, prefetch: vi.fn(), replace: vi.fn() }),
}));

// framer-motion → plain elements (motion.* are passthrough tags).
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

function creator(
  over: Partial<BrandLeaderboardCreator> & { id: string },
): BrandLeaderboardCreator {
  return {
    name: over.id,
    email: `${over.id}@ex.com`,
    image: null,
    username: null,
    totalViews: 0,
    videoCount: 0,
    connectedAccountCount: 0,
    platforms: [],
    totalPaid: 0,
    joinedAt: "2024-01-01T00:00:00.000Z",
    ...over,
  };
}

/**
 * Alice: most views (10k). Bob: 5k. Carol: 1k but the most $ paid ($900).
 * Canonical rank = views desc → Alice #1, Bob #2, Carol #3.
 */
function sample(): BrandLeaderboardCreator[] {
  return [
    creator({
      id: "alice",
      name: "Alice",
      totalViews: 10000,
      videoCount: 2,
      connectedAccountCount: 3,
      totalPaid: 100,
      username: "alice_ig",
    }),
    creator({
      id: "bob",
      name: "Bob",
      totalViews: 5000,
      videoCount: 1,
      connectedAccountCount: 1,
      totalPaid: 50,
    }),
    creator({
      id: "carol",
      name: "Carol",
      totalViews: 1000,
      videoCount: 4,
      connectedAccountCount: 2,
      totalPaid: 900,
    }),
  ];
}

/** The data rows of the table, in DOM order (skips the header row). */
function bodyRows(): HTMLElement[] {
  const table = screen.getByRole("table");
  return within(table)
    .getAllByRole("row")
    .filter((r) => within(r).queryAllByRole("columnheader").length === 0);
}

/** Ordered creator names as they appear in the rendered table body. */
function renderedOrder(): string[] {
  return bodyRows().map(
    (r) => within(r).getByText(/Alice|Bob|Carol/).textContent ?? "",
  );
}

describe("BrandCreatorsLeaderboard", () => {
  const onViewAs = vi.fn();
  beforeEach(() => vi.clearAllMocks());

  it("renders one row per creator with the metric columns", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );

    expect(bodyRows()).toHaveLength(3);
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(screen.getByText("Carol")).toBeTruthy();

    // Metric column headers all present (rank + the added columns).
    for (const col of [
      "Rank",
      "Creator",
      "Accounts",
      "Videos",
      "Views",
      "Avg / Video",
      "Total Paid",
      "Actions",
    ]) {
      expect(
        screen.getByText(col, { selector: "th, th *" }),
      ).toBeTruthy();
    }
  });

  it("ranks creators by total views (desc) — Alice #1, Bob #2, Carol #3", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );

    // Default render order follows the canonical views ranking.
    expect(renderedOrder()).toEqual(["Alice", "Bob", "Carol"]);

    // Rank badge: ranks 1-3 render medal emojis with aria-labels.
    const rows = bodyRows();
    expect(within(rows[0]).getByLabelText("rank 1")).toBeTruthy();
    expect(within(rows[1]).getByLabelText("rank 2")).toBeTruthy();
    expect(within(rows[2]).getByLabelText("rank 3")).toBeTruthy();
  });

  it("breaks view ties by videoCount then earlier join-date", () => {
    const tie = [
      creator({
        id: "older",
        name: "Older",
        totalViews: 500,
        videoCount: 2,
        joinedAt: "2024-01-01T00:00:00.000Z",
      }),
      creator({
        id: "newer",
        name: "Newer",
        totalViews: 500,
        videoCount: 2,
        joinedAt: "2024-06-01T00:00:00.000Z",
      }),
      creator({
        id: "morevids",
        name: "MoreVids",
        totalViews: 500,
        videoCount: 5,
        joinedAt: "2024-09-01T00:00:00.000Z",
      }),
    ];
    render(
      <BrandCreatorsLeaderboard
        creators={tie}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    // Equal views → more videos first, then earlier join-date.
    const order = bodyRows().map(
      (r) => within(r).getByText(/Older|Newer|MoreVids/).textContent,
    );
    expect(order).toEqual(["MoreVids", "Older", "Newer"]);
  });

  it("shows avg views per video (views / videoCount)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={[
          creator({
            id: "a",
            name: "Solo",
            totalViews: 9000,
            videoCount: 3,
          }),
        ]}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    // 9000 / 3 = 3000 → "3.0K" via fmtCompact.
    expect(screen.getByText("3.0K")).toBeTruthy();
  });

  it("fires onViewAs with the creatorId when 'View as' is clicked", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );

    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"));
    expect(bobRow).toBeTruthy();
    fireEvent.click(within(bobRow!).getByRole("button", { name: /view as/i }));

    expect(onViewAs).toHaveBeenCalledTimes(1);
    expect(onViewAs).toHaveBeenCalledWith("bob");
  });

  it("disables every View-as button (and spins the active one) during impersonation", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs="alice"
        onViewAs={onViewAs}
      />,
    );
    const viewAsButtons = screen.getAllByRole("button", { name: /view as/i });
    expect(viewAsButtons).toHaveLength(3);
    // All disabled while a session is starting.
    for (const b of viewAsButtons) expect(b).toBeDisabled();
  });

  it("re-sorts rows when a column header is clicked (Total Paid)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );

    // Click the "Total Paid" header → sort by paid desc.
    fireEvent.click(screen.getByRole("button", { name: /total paid/i }));

    // Carol ($900) now leads, Alice ($100), Bob ($50) last.
    expect(renderedOrder()).toEqual(["Carol", "Alice", "Bob"]);

    // But the rank badge stays on the canonical views ranking: Carol is still
    // rank #3 even though she's now the first row.
    const firstRow = bodyRows()[0];
    expect(within(firstRow).getByText("Carol")).toBeTruthy();
    expect(within(firstRow).getByLabelText("rank 3")).toBeTruthy();
  });

  it("toggles sort direction when the same header is clicked twice", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    // Re-query before each click — React re-renders the header between clicks,
    // and a cached node reference can become stale.
    fireEvent.click(screen.getByRole("button", { name: /total paid/i })); // desc
    expect(renderedOrder()).toEqual(["Carol", "Alice", "Bob"]);
    fireEvent.click(screen.getByRole("button", { name: /total paid/i })); // asc
    expect(renderedOrder()).toEqual(["Bob", "Alice", "Carol"]);
  });

  it("hides the Total Paid column when showEarnings is false", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
        showEarnings={false}
      />,
    );
    expect(screen.queryByText("Total Paid", { selector: "th, th *" })).toBeNull();
    // The other columns still render.
    expect(screen.getByText("Views", { selector: "th, th *" })).toBeTruthy();
  });

  // ───────────────────────────── CPM column ──────────────────────────────

  it("renders a CPM column with paid ÷ views × 1000 per creator", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    // Header present.
    expect(screen.getByText("CPM", { selector: "th, th *" })).toBeTruthy();
    // Alice: $100 / 10,000 × 1000 = $10.00.
    const aliceRow = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    expect(within(aliceRow).getByText("$10.00")).toBeTruthy();
    // Bob: $50 / 5,000 × 1000 = $10.00 (also).
    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"))!;
    expect(within(bobRow).getByText("$10.00")).toBeTruthy();
    // Carol: $900 / 1,000 × 1000 = $900.00.
    const carolRow = bodyRows().find((r) => within(r).queryByText("Carol"))!;
    expect(within(carolRow).getByText("$900.00")).toBeTruthy();
  });

  it("renders '-' for a creator with no views (no divide-by-zero)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={[
          creator({ id: "noviews", name: "NoViews", totalViews: 0, totalPaid: 40 }),
        ]}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const row = bodyRows()[0];
    expect(within(row).getByText("-")).toBeTruthy();
  });

  it("sorts by CPM with no-views rows sinking to the bottom (both directions)", () => {
    const rows = [
      creator({ id: "cheap", name: "Cheap", totalViews: 100000, totalPaid: 100 }), // $1.00
      creator({ id: "pricey", name: "Pricey", totalViews: 1000, totalPaid: 100 }), // $100.00
      creator({ id: "nov", name: "Nov", totalViews: 0, totalPaid: 50 }), // null → last
    ];
    render(
      <BrandCreatorsLeaderboard
        creators={rows}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const order = () =>
      bodyRows().map(
        (r) => within(r).getByText(/Cheap|Pricey|Nov/).textContent,
      );
    // First CPM click → descending (metric columns default desc, like the
    // others): priciest first, no-views last.
    fireEvent.click(screen.getByRole("button", { name: /cpm/i }));
    expect(order()).toEqual(["Pricey", "Cheap", "Nov"]);
    // Toggle → ascending: cheapest first, no-views STILL last (nulls always sink).
    fireEvent.click(screen.getByRole("button", { name: /cpm/i }));
    expect(order()).toEqual(["Cheap", "Pricey", "Nov"]);
  });

  it("hides the CPM column too when showEarnings is false", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
        showEarnings={false}
      />,
    );
    expect(screen.queryByText("CPM", { selector: "th, th *" })).toBeNull();
  });

  // ── Remove action ─────────────────────────────────────────────────────────

  it("does NOT render any Remove button by default (canRemove defaults false)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    expect(screen.queryAllByRole("button", { name: /^remove/i })).toHaveLength(0);
  });

  it("renders a Remove button per row and fires onRemove with the creatorId when canRemove", () => {
    const onRemove = vi.fn();
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
        canRemove
        onRemove={onRemove}
        removingId={null}
      />,
    );
    const removeButtons = screen.getAllByRole("button", { name: /^remove/i });
    expect(removeButtons).toHaveLength(3);

    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"));
    fireEvent.click(within(bobRow!).getByRole("button", { name: /^remove/i }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith("bob");
    // Remove opens a dialog — it never starts a view-as session.
    expect(onViewAs).not.toHaveBeenCalled();
  });

  it("disables both actions on every row while a removal is in flight", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
        canRemove
        onRemove={vi.fn()}
        removingId="alice"
      />,
    );
    for (const b of screen.getAllByRole("button", { name: /view as/i })) {
      expect(b).toBeDisabled();
    }
    for (const b of screen.getAllByRole("button", { name: /^remove/i })) {
      expect(b).toBeDisabled();
    }
  });

  // ── Whole-row click → creator detail ──────────────────────────────────────

  it("navigates to the creator detail page when the row is clicked", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"))!;
    // Click a non-interactive metric cell, as a user would. ("5.0K" appears
    // twice in Bob's row — views and avg/video — either one works.)
    fireEvent.click(within(bobRow).getAllByText("5.0K")[0]);
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/bob");
  });

  it("ignores modifier clicks on the row (cmd/ctrl/shift/alt = new-tab intent)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"))!;
    const cell = within(bobRow).getAllByText("5.0K")[0];
    fireEvent.click(cell, { metaKey: true });
    fireEvent.click(cell, { ctrlKey: true });
    fireEvent.click(cell, { shiftKey: true });
    fireEvent.click(cell, { altKey: true });
    // A modifier click must never hijack into a same-tab router.push — the
    // name <Link> is the open-in-new-tab path.
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("ignores a press-drag-release on the row (text selection, not navigation)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"))!;
    const cell = within(bobRow).getAllByText("5.0K")[0];
    // Press at x=10, release/click at x=60 — a 50px drag (selecting metrics).
    fireEvent.mouseDown(cell, { clientX: 10, clientY: 10 });
    fireEvent.click(cell, { clientX: 60, clientY: 10 });
    expect(routerPush).not.toHaveBeenCalled();
    // A stationary press-release on the same spot still navigates.
    fireEvent.mouseDown(cell, { clientX: 10, clientY: 10 });
    fireEvent.click(cell, { clientX: 12, clientY: 11 });
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/bob");
  });

  it("keeps the name as a real link to the same detail page (no double-nav)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const aliceLink = screen.getByRole("link", { name: "Alice" });
    expect(aliceLink.getAttribute("href")).toBe("/brand/creators/alice");
    // This is a REAL <a href> (next/link, unmocked in this file) and jsdom
    // doesn't implement navigation — clicking it schedules a "Not
    // implemented: navigation" error via a setTimeout that fires after this
    // test ends. preventDefault only cancels the browser's own default
    // action, not other listeners, so the app's click handling (propagation
    // stop, asserted below) is unaffected.
    aliceLink.addEventListener("click", (e) => e.preventDefault());
    // The link handles its own navigation (href) and stops propagation, so the
    // row's router.push must NOT also fire — no double navigation.
    fireEvent.click(aliceLink);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("does NOT navigate when 'View as' is clicked (action wins over row nav)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const bobRow = bodyRows().find((r) => within(r).queryByText("Bob"))!;
    fireEvent.click(within(bobRow).getByRole("button", { name: /view as/i }));
    expect(onViewAs).toHaveBeenCalledWith("bob");
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("does NOT navigate when 'Remove' is clicked (action wins over row nav)", () => {
    const onRemove = vi.fn();
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
        canRemove
        onRemove={onRemove}
        removingId={null}
      />,
    );
    const carolRow = bodyRows().find((r) => within(r).queryByText("Carol"))!;
    fireEvent.click(within(carolRow).getByRole("button", { name: /^remove/i }));
    expect(onRemove).toHaveBeenCalledWith("carol");
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("keeps the Actions cell whitespace-nowrap (stable rendering inside the horizontally-scrollable table wrapper)", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const aliceRow = bodyRows().find((r) => within(r).queryByText("Alice"))!;
    const actionsCell = within(aliceRow).getByRole("button", {
      name: /view as/i,
    }).closest("td")!;
    expect(actionsCell.className).toMatch(/whitespace-nowrap/);
  });

  describe("Status column (org-assigned member status)", () => {
    const ONBOARDING = { id: "s1", label: "Onboarding", color: "#112233" };
    const ACTIVE = { id: "s2", label: "Active", color: "#22c55e" };

    it("renders a Status header and a per-row dropdown with the org's definitions + 'No status'", () => {
      const onStatusChange = vi.fn();
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "alice" ? { ...c, status: ONBOARDING } : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
          statusOptions={[ONBOARDING, ACTIVE]}
          onStatusChange={onStatusChange}
        />,
      );

      expect(screen.getByText("Status", { selector: "th, th *" })).toBeTruthy();

      const select = screen.getByRole("combobox", {
        name: /set status for alice/i,
      }) as HTMLSelectElement;
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
        "No status",
        "Onboarding",
        "Active",
      ]);
      expect(select.value).toBe("s1");
      // Alice's current status also renders as the colored pill.
      expect(screen.getByTitle("Onboarding")).toBeTruthy();
    });

    it("delegates a change to onStatusChange(creatorId, statusId) and 'No status' → null, without row navigation", () => {
      const onStatusChange = vi.fn();
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "bob" ? { ...c, status: ACTIVE } : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
          statusOptions={[ONBOARDING, ACTIVE]}
          onStatusChange={onStatusChange}
        />,
      );

      const aliceSelect = screen.getByRole("combobox", {
        name: /set status for alice/i,
      });
      fireEvent.change(aliceSelect, { target: { value: "s2" } });
      expect(onStatusChange).toHaveBeenCalledWith("alice", "s2");

      const bobSelect = screen.getByRole("combobox", {
        name: /set status for bob/i,
      });
      fireEvent.change(bobSelect, { target: { value: "" } });
      expect(onStatusChange).toHaveBeenCalledWith("bob", null);

      // Interacting with the status control never triggers the row click-nav.
      fireEvent.click(aliceSelect);
      expect(routerPush).not.toHaveBeenCalled();
    });

    it("without onStatusChange (read-only view-as) renders the pill but NO dropdown", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "alice" ? { ...c, status: ONBOARDING } : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
          statusOptions={[ONBOARDING, ACTIVE]}
        />,
      );
      expect(screen.getByTitle("Onboarding")).toBeTruthy();
      expect(
        screen.queryByRole("combobox", { name: /set status for alice/i }),
      ).toBeNull();
    });

    it("org with NO definitions: each row offers the 'Set up statuses…' settings link", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample()}
          viewingAs={null}
          onViewAs={onViewAs}
          statusOptions={[]}
          onStatusChange={vi.fn()}
        />,
      );
      const links = screen.getAllByRole("link", { name: /set up statuses/i });
      expect(links).toHaveLength(3);
      expect(links[0].getAttribute("href")).toBe("/settings");
    });
  });

  // ── Accounts column — collapsed platform summary ───────────────────────────
  //
  // Unlike the community roster cards, BrandLeaderboardCreator only ever
  // carries the AGGREGATE distinct-platform set + total connectedAccountCount
  // (GET /api/brand/creators dedupes per-platform, no per-account handles) —
  // there was never a chip WALL here, just a bare count. This collapses to a
  // platform-icon + count summary and, on click, reveals each platform's full
  // name (the fullest detail this data actually supports).
  describe("Accounts column — collapsed platform summary", () => {
    it("shows a collapsed summary with platform icons + count, aria-expanded false", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "alice"
              ? { ...c, platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] }
              : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
        />,
      );
      const toggle = screen.getByRole("button", {
        name: /show connected platforms for alice/i,
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      // Collapsed: no full platform names rendered yet.
      expect(screen.queryByText(/Instagram · TikTok · YouTube/)).toBeNull();
    });

    it("reveals the full platform names on click and flips to Hide / aria-expanded true", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "alice"
              ? { ...c, platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] }
              : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
        />,
      );
      // Re-query after the click — React re-renders the row between clicks,
      // and a cached node reference can become stale (same convention as the
      // sort-header tests above).
      fireEvent.click(
        screen.getByRole("button", { name: /show connected platforms for alice/i }),
      );
      const toggle = screen.getByRole("button", {
        name: /hide connected platforms for alice/i,
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByText("Instagram · TikTok · YouTube")).toBeTruthy();
    });

    it("does not navigate the row when the accounts toggle is clicked", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "bob" ? { ...c, platforms: ["TIKTOK"] } : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
        />,
      );
      const toggle = screen.getByRole("button", {
        name: /show connected platforms for bob/i,
      });
      fireEvent.click(toggle);
      expect(routerPush).not.toHaveBeenCalled();
    });

    it("expands rows independently — Alice open does not open Bob", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "alice" || c.id === "bob"
              ? { ...c, platforms: ["TIKTOK"] }
              : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /show connected platforms for alice/i }),
      );
      expect(
        screen
          .getByRole("button", { name: /hide connected platforms for alice/i })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        screen
          .getByRole("button", { name: /show connected platforms for bob/i })
          .getAttribute("aria-expanded"),
      ).toBe("false");
    });

    it("renders no toggle for a creator with zero connected platforms", () => {
      render(
        <BrandCreatorsLeaderboard
          creators={sample().map((c) =>
            c.id === "alice" ? { ...c, platforms: [], connectedAccountCount: 0 } : c,
          )}
          viewingAs={null}
          onViewAs={onViewAs}
        />,
      );
      expect(
        screen.queryByRole("button", { name: /connected platforms for alice/i }),
      ).toBeNull();
    });
  });
});

/**
 * Progress-log freshness indicator — sourced from the roster embed's
 * `latestEntry` (no extra fetch per row). Three states per the spec: today
 * (green dot), stale ≥3d (amber), and never (dim, no icon).
 */
describe("BrandCreatorsLeaderboard · progress-log freshness", () => {
  const onViewAs = vi.fn();
  beforeEach(() => vi.clearAllMocks());

  it("shows 'Logged today' when the latest entry is today's UTC day", () => {
    const today = new Date().toISOString().slice(0, 10);
    render(
      <BrandCreatorsLeaderboard
        creators={sample().map((c) =>
          c.id === "alice"
            ? {
                ...c,
                latestEntry: {
                  authorRole: "MEMBER" as const,
                  entryDate: `${today}T00:00:00.000Z`,
                  bodyPreview: "Posted a reel",
                },
              }
            : c,
        )}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    expect(screen.getByText("Logged today")).toBeInTheDocument();
  });

  it("shows an amber 'Last update Nd ago' once stale (≥3 days)", () => {
    const stale = new Date(Date.now() - 4 * 86_400_000).toISOString();
    render(
      <BrandCreatorsLeaderboard
        creators={sample().map((c) =>
          c.id === "alice"
            ? {
                ...c,
                latestEntry: {
                  authorRole: "LEADER" as const,
                  entryDate: stale,
                  bodyPreview: "Checked in",
                },
              }
            : c,
        )}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );
    const chip = screen.getByText(/Last update 4d ago/i);
    expect(chip.className).toMatch(/amber/);
  });

  it("shows 'No updates yet' when the creator has never posted (latestEntry absent)", () => {
    render(
      <BrandCreatorsLeaderboard creators={sample()} viewingAs={null} onViewAs={onViewAs} />,
    );
    expect(screen.getAllByText("No updates yet").length).toBe(sample().length);
  });
});


/**
 * Palette discipline on the roster table (creator-list parity round).
 *
 * The creator-name link carried `hover:text-emerald-600` — the ONE emerald
 * hover on a non-money element. Emerald is this table's money accent (the
 * Total Paid cell's DollarSign, the earnings KPI), so hovering a creator's
 * name read as a money affordance, and the community roster's equivalent
 * identity target uses the app's blue link accent. Derived from the RENDERED
 * tree rather than the source string, so a comment mentioning emerald can
 * never satisfy (or trip) it.
 */
describe("BrandCreatorsLeaderboard · emerald is the money accent, not a link accent", () => {
  const onViewAs = vi.fn();
  beforeEach(() => vi.clearAllMocks());

  it("the creator-name link uses the shared blue link hover, never emerald", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );

    const nameLink = screen.getByRole("link", { name: "Alice" });
    expect(nameLink.getAttribute("href")).toBe("/brand/creators/alice");
    expect(nameLink.className).toMatch(/hover:text-blue-600/);
    expect(nameLink.className).not.toMatch(/emerald/);
  });

  it("NO anchor anywhere in the table carries an emerald class", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={sample()}
        viewingAs={null}
        onViewAs={onViewAs}
      />,
    );

    const table = screen.getByRole("table");
    const emeraldLinks = Array.from(table.querySelectorAll("a"))
      .filter((a) => /emerald/.test(a.className))
      .map((a) => a.getAttribute("href") ?? a.textContent ?? "?");
    expect(emeraldLinks).toEqual([]);
    // The walker itself must not be vacuous — there ARE anchors to check.
    expect(table.querySelectorAll("a").length).toBeGreaterThan(0);
  });
});
