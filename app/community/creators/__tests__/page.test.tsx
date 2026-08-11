// @vitest-environment jsdom
/**
 * Component tests for the community creators page CreatorCard footer — the
 * ui-card-overflow hardening. The footer action row (Analytics + View as +
 * Remove) previously used a non-wrapping flex row that could overflow past
 * the card border on narrow grid columns (see docs/plans + investigator
 * findings for this unit). Locks the CLASS CONTRACT (jsdom cannot measure
 * layout): the footer carries `flex-wrap` and still renders all three
 * actions, with Remove hidden while impersonating (read-only).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

// The REAL useToast() returns a memoized actions object whose members keep a
// stable identity for the life of the provider (lib/toast-context.tsx) — the
// page depends on `toast.error` in a useCallback, so the mock must be stable
// too. A fresh `{ error: vi.fn() }` per render lies about that contract and
// re-arms the page's load effect on every render.
const { stableToast } = vi.hoisted(() => ({
  stableToast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => stableToast,
}));

const { readOnly } = vi.hoisted(() => ({ readOnly: { value: false } }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: readOnly.value }),
}));

// The shared invite card (components/org/OrgInviteCreatorsCard) — the SAME
// component /brand/creators renders. A marker that also reports a code up the
// way the real card does: the empty-state "Copy Invite Code" CTA reads it.
vi.mock("@/components/org/OrgInviteCreatorsCard", () => ({
  OrgInviteCreatorsCard: ({
    orgKind,
    onCodeChange,
    onInvited,
  }: {
    orgKind: string;
    onCodeChange?: (code: string | null) => void;
    onInvited?: () => void;
  }) => {
    const React = require("react");
    React.useEffect(() => {
      onCodeChange?.("CODE1234");
    }, [onCodeChange]);
    return (
      <div data-testid="invite-card">
        {orgKind}
        {/* The real card calls onInvited after a successful email invite,
            which triggers a NON-silent roster refetch. Exposed as a testid-only
            button (no accessible name that could collide with a page control)
            so that refetch can be driven from a test. */}
        <button data-testid="invite-refetch" onClick={() => onInvited?.()} />
      </div>
    );
  },
}));

// The shared confirm dialog — a bare confirm button when open, so the
// removal → SILENT reconcile path below can be driven end to end.
vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: ({
    open,
    onConfirm,
  }: {
    open: boolean;
    onConfirm: () => void;
  }) => (open ? <button onClick={onConfirm}>confirm-remove</button> : null),
}));

import CommunityCreatorsPage from "@/app/community/creators/page";

/**
 * A row in the SHARED roster contract (lib/org/roster-row.ts) — the same shape
 * GET /api/brand/creators returns, money aside. `id` and `creatorId` carry the
 * same value: both roster routes emit both, and the shared roster reads `id`.
 */
function creatorRow(over: Record<string, unknown> = {}) {
  return {
    id: "c1",
    creatorId: "c1",
    name: "Alice",
    email: null,
    image: null,
    username: null,
    totalViews: 1000,
    videoCount: 3,
    platforms: ["tiktok"],
    connectedAccountCount: 1,
    about: { headline: null, bio: null },
    accounts: [],
    portfolioUrl: null,
    publicProfileUrl: null,
    deals: [],
    joinedAt: "2024-01-01T00:00:00.000Z",
    status: null,
    latestEntry: null,
    ...over,
  };
}

function mockFetch(creators: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ creators }),
    })),
  );
}

describe("CommunityCreatorsPage · CreatorCard footer overflow hardening", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("footer row carries flex-wrap and renders Analytics + View as + Remove", async () => {
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const analyticsBtn = await screen.findByRole("button", {
      name: /analytics/i,
    });
    const viewAsBtn = screen.getByRole("button", { name: /view as/i });
    const removeBtn = screen.getByRole("button", { name: /remove alice/i });

    const footer = analyticsBtn.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(footer.contains(viewAsBtn)).toBe(true);
    expect(footer.contains(removeBtn)).toBe(true);
  });

  it("hides Remove while impersonating (read-only) but keeps Analytics + View as, still flex-wrap", async () => {
    readOnly.value = true;
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const analyticsBtn = await screen.findByRole("button", {
      name: /analytics/i,
    });
    const footer = analyticsBtn.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(screen.getByRole("button", { name: /view as/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /remove alice/i }),
    ).not.toBeInTheDocument();
    readOnly.value = false;
  });
});

/**
 * Connected-account chips — collapse behind a click. Owner + community
 * leader Jomar report: a creator with 20+ accounts rendered every chip
 * (huge wall). Collapsed by default the card shows a compact platform-icon
 * + count summary; clicking the summary (a real <button aria-expanded>)
 * reveals the full @handle chip list. The toggle lives inside the card's
 * existing "role=link" onClick-to-navigate wrapper, so it must
 * stopPropagation like the other inner controls (status picker, portfolio
 * link, footer actions) — asserted below via the hoisted routerPush mock.
 */
describe("CommunityCreatorsPage · connected-account chips collapse", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    routerPush.mockClear();
    readOnly.value = false;
  });

  function manyAccounts() {
    const ig = Array.from({ length: 5 }, (_, i) => ({
      platform: "INSTAGRAM",
      username: `ig${i + 1}`,
      profileUrl: null,
    }));
    const tt = Array.from({ length: 6 }, (_, i) => ({
      platform: "TIKTOK",
      username: `tt${i + 1}`,
      profileUrl: null,
    }));
    const yt = Array.from({ length: 3 }, (_, i) => ({
      platform: "YOUTUBE",
      username: `yt${i + 1}`,
      profileUrl: null,
    }));
    return [...ig, ...tt, ...yt];
  }

  it("collapses to a platform-icon + count summary and hides individual handles", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    const toggle = await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Compact summary text is visible…
    expect(screen.getByText(/IG ×5/)).toBeTruthy();
    expect(screen.getByText(/TT ×6/)).toBeTruthy();
    expect(screen.getByText(/YT ×3/)).toBeTruthy();
    expect(screen.getByText(/14 accounts/)).toBeTruthy();

    // …but none of the 14 individual @handle chips render yet.
    expect(screen.queryByText("@ig1")).toBeNull();
    expect(screen.queryByText("@tt1")).toBeNull();
    expect(screen.queryByText("@yt1")).toBeNull();
  });

  it("reveals every handle chip on click, and the toggle label flips to Hide", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    const toggle = await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });
    fireEvent.click(toggle);

    // ⚠️ findBy*, not a synchronous read. The click's state update is not
    // guaranteed to have flushed by the time fireEvent returns, so
    // `expect(toggle.getAttribute("aria-expanded")).toBe("true")` on the next
    // line was a race: it passed on most orderings and failed on others. Wave 1
    // deleted a test FILE, which reshuffled the run order and made it fail —
    // the deletion did not break this, it only exposed it. React was already
    // warning about the unwrapped update in the same run.
    const flipped = await screen.findByRole("button", {
      name: /hide connected accounts for alice/i,
    });
    expect(flipped).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    for (const handle of [
      "@ig1", "@ig2", "@ig3", "@ig4", "@ig5",
      "@tt1", "@tt2", "@tt3", "@tt4", "@tt5", "@tt6",
      "@yt1", "@yt2", "@yt3",
    ]) {
      expect(screen.getByText(handle)).toBeTruthy();
    }

    // Clicking again collapses it back.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("@ig1")).toBeNull();
  });

  it("does not navigate to the analytics page when the toggle is clicked (stopPropagation)", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    const toggle = await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });
    fireEvent.click(toggle);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("keeps status picker, footer Analytics/View as/Remove all working with accounts present", async () => {
    mockFetch([creatorRow({ accounts: manyAccounts() })]);
    render(<CommunityCreatorsPage />);

    await screen.findByRole("button", {
      name: /show connected accounts for alice/i,
    });

    expect(screen.getByRole("button", { name: /analytics/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /view as/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /remove alice/i })).toBeTruthy();

    // The footer's own actions still stopPropagation and never fire the
    // toggle or the card nav.
    fireEvent.click(screen.getByRole("button", { name: /analytics/i }));
    expect(routerPush).toHaveBeenCalledWith("/community/creators/c1");
  });

  it("renders no toggle at all for a creator with zero connected accounts", async () => {
    mockFetch([creatorRow({ accounts: [] })]);
    render(<CommunityCreatorsPage />);

    await screen.findByRole("button", { name: /analytics/i });
    expect(
      screen.queryByRole("button", { name: /connected accounts for alice/i }),
    ).toBeNull();
  });
});

/**
 * Progress-log freshness indicator — sourced from the roster embed's
 * `latestEntry` (no extra fetch per card). Three states per the spec: today
 * (green dot), stale ≥3d (amber), and never (dim, no icon).
 */
describe("CommunityCreatorsPage · CreatorCard progress-log freshness", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
  });

  it("shows 'Logged today' when the latest entry is today's UTC day", async () => {
    const today = new Date().toISOString().slice(0, 10);
    mockFetch([
      creatorRow({
        latestEntry: {
          authorRole: "MEMBER",
          entryDate: `${today}T00:00:00.000Z`,
          bodyPreview: "Posted a reel",
        },
      }),
    ]);
    render(<CommunityCreatorsPage />);
    expect(await screen.findByText("Logged today")).toBeInTheDocument();
  });

  it("shows an amber 'Last update Nd ago' once stale (≥3 days)", async () => {
    const stale = new Date(Date.now() - 5 * 86_400_000).toISOString();
    mockFetch([
      creatorRow({
        latestEntry: {
          authorRole: "LEADER",
          entryDate: stale,
          bodyPreview: "Checked in",
        },
      }),
    ]);
    render(<CommunityCreatorsPage />);
    const chip = await screen.findByText(/Last update 5d ago/i);
    // Stale = the warning token (theme-flipping), not a literal amber.
    expect(chip.className).toContain("--color-warning");
  });

  it("renders no freshness chip when the member has never posted", async () => {
    mockFetch([creatorRow({ latestEntry: null })]);
    render(<CommunityCreatorsPage />);
    // Hidden entirely, not a "No updates yet" placeholder (Jomar/Discord,
    // 2026-08-10). Wait for the roster to actually render first (an
    // immediate queryByText would just pass on the loading skeleton).
    await screen.findByText("Alice");
    expect(screen.queryByText("No updates yet")).toBeNull();
  });
});

/**
 * Load failure, SILENT post-removal reconcile, and the empty-state CTA — the
 * three behaviours /brand/creators already had and this page did not. The
 * community roster used to toast on failure and then render its "No creators
 * yet" empty state, which reads as "you have no creators" when the truth is
 * "we could not load them"; and its post-removal refetch went through the
 * NORMAL path, so a failed reconcile threw the whole page back to the
 * full-screen loader even though the DELETE had succeeded.
 */
describe("CommunityCreatorsPage · load failure, silent reconcile, empty-state CTA", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
    stableToast.error.mockClear();
    stableToast.success.mockClear();
  });

  /** fetch mock: the roster GET behaviour is injectable per call. */
  function mockRoster(
    impl: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>,
  ) {
    const fn = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("/api/community/creators")) return impl();
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  function rosterCalls(fn: ReturnType<typeof vi.fn>): number {
    return fn.mock.calls.filter((c) =>
      String(c[0]).includes("/api/community/creators"),
    ).length;
  }

  it("a failed load shows the Retry card — ONE toast, ONE fetch, no loop", async () => {
    const fn = mockRoster(async () => ({
      ok: false,
      json: async () => ({ error: "Forbidden" }),
    }));
    render(<CommunityCreatorsPage />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    });
    // The failure must NOT masquerade as an empty roster.
    expect(screen.queryByText("No creators yet")).toBeNull();

    // Let any (buggy) re-armed effect run.
    await new Promise((r) => setTimeout(r, 50));
    expect(rosterCalls(fn)).toBe(1);
    expect(stableToast.error).toHaveBeenCalledTimes(1);
  });

  it("Retry refetches and recovers into the empty state", async () => {
    let fail = true;
    const fn = mockRoster(async () =>
      fail
        ? { ok: false, json: async () => ({ error: "Forbidden" }) }
        : { ok: true, json: async () => ({ creators: [] }) },
    );
    render(<CommunityCreatorsPage />);

    const retry = await screen.findByRole("button", { name: /retry/i });
    fail = false;
    fireEvent.click(retry);

    expect(await screen.findByText("No creators yet")).toBeInTheDocument();
    expect(rosterCalls(fn)).toBe(2);
    expect(stableToast.error).toHaveBeenCalledTimes(1);
  });

  it("a failed refetch AFTER a successful removal never shows the error card", async () => {
    let gets = 0;
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/community/creators/c1") && init?.method === "DELETE") {
        return { ok: true, json: async () => ({}) };
      }
      if (u.includes("/api/community/creators")) {
        gets += 1;
        // Initial load succeeds with one member; the reconcile fails.
        if (gets === 1) {
          return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
        }
        return { ok: false, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fn);

    render(<CommunityCreatorsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /remove alice/i }));
    fireEvent.click(await screen.findByText("confirm-remove"));

    await waitFor(() => expect(gets).toBeGreaterThan(1));
    expect(screen.queryByText("Failed to load creators")).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    expect(await screen.findByText("No creators yet")).toBeInTheDocument();
  });

  it("the empty state offers a Copy Invite Code CTA wired to the shared invite card's code", async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    mockRoster(async () => ({ ok: true, json: async () => ({ creators: [] }) }));
    render(<CommunityCreatorsPage />);

    expect(await screen.findByText("No creators yet")).toBeInTheDocument();
    // The old copy told the leader creators "appear here automatically, no
    // approval needed" — directly under an invite card telling them to share
    // a code. One instruction now, and a button that performs it.
    expect(screen.queryByText(/appear here automatically/i)).toBeNull();
    const cta = screen.getByRole("button", { name: /copy invite code/i });
    expect(cta).not.toBeDisabled();

    fireEvent.click(cta);
    expect(writeText).toHaveBeenCalledWith("CODE1234");
  });
});

/**
 * The two sort dimensions this grid gained from the shared contract
 * (lib/org/creator-sort.ts): accounts and avg views / video. Option-set parity
 * with the brand table is pinned in
 * __tests__/components/CreatorsRosterParity.component.test.tsx; what is pinned
 * HERE is that selecting them actually re-orders the grid.
 */
describe("CommunityCreatorsPage · the shared sort dimensions re-order the grid", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
  });

  /** Card names in DOM order (each card is a role="link" wrapper). */
  function order(): string[] {
    return screen
      .getAllByRole("link")
      .map((card) => card.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("View "));
  }

  const rows = [
    // Alice: 1 account, 10 videos, 100 views  → avg 10
    creatorRow({
      creatorId: "c1",
      name: "Alice",
      connectedAccountCount: 1,
      videoCount: 10,
      totalViews: 100,
    }),
    // Bob: 4 accounts, 2 videos, 80 views     → avg 40
    creatorRow({
      creatorId: "c2",
      name: "Bob",
      connectedAccountCount: 4,
      videoCount: 2,
      totalViews: 80,
    }),
  ];

  it("sorts by connected accounts", async () => {
    mockFetch(rows);
    render(<CommunityCreatorsPage />);
    const select = (await screen.findByLabelText("Sort by")) as HTMLSelectElement;

    fireEvent.change(select, { target: { value: "accounts:desc" } });
    expect(order()).toEqual(["View Bob analytics", "View Alice analytics"]);
    fireEvent.change(select, { target: { value: "accounts:asc" } });
    expect(order()).toEqual(["View Alice analytics", "View Bob analytics"]);
  });

  it("sorts by average views per video (not by raw views)", async () => {
    mockFetch(rows);
    render(<CommunityCreatorsPage />);
    const select = (await screen.findByLabelText("Sort by")) as HTMLSelectElement;

    // Alice has MORE total views but a LOWER average — the two orders differ,
    // which is the whole point of offering both dimensions.
    fireEvent.change(select, { target: { value: "views:desc" } });
    expect(order()).toEqual(["View Alice analytics", "View Bob analytics"]);
    fireEvent.change(select, { target: { value: "avgViews:desc" } });
    expect(order()).toEqual(["View Bob analytics", "View Alice analytics"]);
  });
});


/**
 * The route no longer blanks itself to a full-screen loader.
 *
 * This page opened with `if (loading) return <full-screen loader/>`, so EVERY
 * non-silent load — the first one, a Retry, the refetch after an email invite
 * — replaced the entire route (header, invite card, summary bar and roster)
 * with a centred spinner and then rebuilt it. /brand/creators never did that:
 * it renders its chrome immediately and keeps the roster mounted whenever
 * creators exist. Both sides now behave the same way.
 */
describe("CommunityCreatorsPage · the page chrome survives a load", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
    stableToast.error.mockClear();
  });

  it("renders the header, invite card and summary bar while the roster is still in flight", () => {
    // A roster GET that never settles → the page stays in its loading state.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(<CommunityCreatorsPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(
      /creators/i,
    );
    expect(screen.getByTestId("invite-card")).toBeInTheDocument();
    expect(screen.getByText("Total Views")).toBeInTheDocument();

    // …and nothing asserts a conclusion we have not reached yet.
    expect(screen.queryByText("No creators yet")).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("a refetch keeps the existing roster on screen instead of blanking the page", async () => {
    // A gate the second roster GET awaits, so the assertions below run while
    // that refetch is genuinely in flight. The no-op default (a real
    // one-parameter function) keeps `release` callable without a
    // definite-assignment assertion — the Promise executor runs synchronously
    // and overwrites it immediately.
    let release: (value: unknown) => void = (_value: unknown) => undefined;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        if (!String(url).includes("/api/community/creators")) {
          return { ok: true, json: async () => ({}) };
        }
        gets += 1;
        if (gets === 1) {
          return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
        }
        // Second (and later) roster GETs hang until the test releases them.
        await gate;
        return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
      }),
    );

    render(<CommunityCreatorsPage />);
    expect(await screen.findByText("Alice")).toBeInTheDocument();

    // Drive the non-silent refetch the real invite card triggers on send.
    fireEvent.click(screen.getByTestId("invite-refetch"));
    await waitFor(() => expect(gets).toBe(2));

    // Mid-refetch: the roster, the invite card and the summary bar are all
    // still mounted (this is what the full-screen loader used to destroy).
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByTestId("invite-card")).toBeInTheDocument();
    expect(screen.getByText("Total Views")).toBeInTheDocument();

    release(null);
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());
  });
});


/**
 * The invite surface stays gated on the read-only (view-as) session.
 *
 * A leader "viewing as" a member is ACTING as that member, so the
 * leader-guarded /api/community/invites endpoints are not theirs to call.
 * The community roster already gated the card; the brand roster did not, and
 * the unification onto the shared card kept the gate on BOTH sides rather
 * than loosening it. The brand half is pinned in
 * app/brand/creators/__tests__/page.test.tsx.
 */
describe("CommunityCreatorsPage · the invite card is hidden in a view-as session", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
  });

  it("renders the invite card in a normal session", async () => {
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);
    expect(await screen.findByTestId("invite-card")).toBeInTheDocument();
  });

  it("hides it while impersonating (read-only)", async () => {
    readOnly.value = true;
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);
    // The roster itself still renders — only the invite surface is gone.
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(screen.queryByTestId("invite-card")).toBeNull();
    readOnly.value = false;
  });
});

/**
 * Load failure, SILENT post-removal reconcile, and the empty-state CTA — the
 * three behaviours /brand/creators already had and this page did not. The
 * community roster used to toast on failure and then render its "No creators
 * yet" empty state, which reads as "you have no creators" when the truth is
 * "we could not load them"; and its post-removal refetch went through the
 * NORMAL path, so a failed reconcile threw the whole page back to the
 * full-screen loader even though the DELETE had succeeded.
 */
describe("CommunityCreatorsPage · load failure, silent reconcile, empty-state CTA", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
    stableToast.error.mockClear();
    stableToast.success.mockClear();
  });

  /** fetch mock: the roster GET behaviour is injectable per call. */
  function mockRoster(
    impl: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>,
  ) {
    const fn = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("/api/community/creators")) return impl();
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  function rosterCalls(fn: ReturnType<typeof vi.fn>): number {
    return fn.mock.calls.filter((c) =>
      String(c[0]).includes("/api/community/creators"),
    ).length;
  }

  it("a failed load shows the Retry card — ONE toast, ONE fetch, no loop", async () => {
    const fn = mockRoster(async () => ({
      ok: false,
      json: async () => ({ error: "Forbidden" }),
    }));
    render(<CommunityCreatorsPage />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    });
    // The failure must NOT masquerade as an empty roster.
    expect(screen.queryByText("No creators yet")).toBeNull();

    // Let any (buggy) re-armed effect run.
    await new Promise((r) => setTimeout(r, 50));
    expect(rosterCalls(fn)).toBe(1);
    expect(stableToast.error).toHaveBeenCalledTimes(1);
  });

  it("Retry refetches and recovers into the empty state", async () => {
    let fail = true;
    const fn = mockRoster(async () =>
      fail
        ? { ok: false, json: async () => ({ error: "Forbidden" }) }
        : { ok: true, json: async () => ({ creators: [] }) },
    );
    render(<CommunityCreatorsPage />);

    const retry = await screen.findByRole("button", { name: /retry/i });
    fail = false;
    fireEvent.click(retry);

    expect(await screen.findByText("No creators yet")).toBeInTheDocument();
    expect(rosterCalls(fn)).toBe(2);
    expect(stableToast.error).toHaveBeenCalledTimes(1);
  });

  it("a failed refetch AFTER a successful removal never shows the error card", async () => {
    let gets = 0;
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/community/creators/c1") && init?.method === "DELETE") {
        return { ok: true, json: async () => ({}) };
      }
      if (u.includes("/api/community/creators")) {
        gets += 1;
        // Initial load succeeds with one member; the reconcile fails.
        if (gets === 1) {
          return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
        }
        return { ok: false, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fn);

    render(<CommunityCreatorsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /remove alice/i }));
    fireEvent.click(await screen.findByText("confirm-remove"));

    await waitFor(() => expect(gets).toBeGreaterThan(1));
    expect(screen.queryByText("Failed to load creators")).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    expect(await screen.findByText("No creators yet")).toBeInTheDocument();
  });

  it("the empty state offers a Copy Invite Code CTA wired to the shared invite card's code", async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    mockRoster(async () => ({ ok: true, json: async () => ({ creators: [] }) }));
    render(<CommunityCreatorsPage />);

    expect(await screen.findByText("No creators yet")).toBeInTheDocument();
    // The old copy told the leader creators "appear here automatically, no
    // approval needed" — directly under an invite card telling them to share
    // a code. One instruction now, and a button that performs it.
    expect(screen.queryByText(/appear here automatically/i)).toBeNull();
    const cta = screen.getByRole("button", { name: /copy invite code/i });
    expect(cta).not.toBeDisabled();

    fireEvent.click(cta);
    expect(writeText).toHaveBeenCalledWith("CODE1234");
  });
});

/**
 * The two sort dimensions this grid gained from the shared contract
 * (lib/org/creator-sort.ts): accounts and avg views / video. Option-set parity
 * with the brand table is pinned in
 * __tests__/components/CreatorsRosterParity.component.test.tsx; what is pinned
 * HERE is that selecting them actually re-orders the grid.
 */
describe("CommunityCreatorsPage · the shared sort dimensions re-order the grid", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
  });

  /** Card names in DOM order (each card is a role="link" wrapper). */
  function order(): string[] {
    return screen
      .getAllByRole("link")
      .map((card) => card.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("View "));
  }

  const rows = [
    // Alice: 1 account, 10 videos, 100 views  → avg 10
    creatorRow({
      creatorId: "c1",
      name: "Alice",
      connectedAccountCount: 1,
      videoCount: 10,
      totalViews: 100,
    }),
    // Bob: 4 accounts, 2 videos, 80 views     → avg 40
    creatorRow({
      creatorId: "c2",
      name: "Bob",
      connectedAccountCount: 4,
      videoCount: 2,
      totalViews: 80,
    }),
  ];

  it("sorts by connected accounts", async () => {
    mockFetch(rows);
    render(<CommunityCreatorsPage />);
    const select = (await screen.findByLabelText("Sort by")) as HTMLSelectElement;

    fireEvent.change(select, { target: { value: "accounts:desc" } });
    expect(order()).toEqual(["View Bob analytics", "View Alice analytics"]);
    fireEvent.change(select, { target: { value: "accounts:asc" } });
    expect(order()).toEqual(["View Alice analytics", "View Bob analytics"]);
  });

  it("sorts by average views per video (not by raw views)", async () => {
    mockFetch(rows);
    render(<CommunityCreatorsPage />);
    const select = (await screen.findByLabelText("Sort by")) as HTMLSelectElement;

    // Alice has MORE total views but a LOWER average — the two orders differ,
    // which is the whole point of offering both dimensions.
    fireEvent.change(select, { target: { value: "views:desc" } });
    expect(order()).toEqual(["View Alice analytics", "View Bob analytics"]);
    fireEvent.change(select, { target: { value: "avgViews:desc" } });
    expect(order()).toEqual(["View Bob analytics", "View Alice analytics"]);
  });
});


/**
 * The route no longer blanks itself to a full-screen loader.
 *
 * This page opened with `if (loading) return <full-screen loader/>`, so EVERY
 * non-silent load — the first one, a Retry, the refetch after an email invite
 * — replaced the entire route (header, invite card, summary bar and roster)
 * with a centred spinner and then rebuilt it. /brand/creators never did that:
 * it renders its chrome immediately and keeps the roster mounted whenever
 * creators exist. Both sides now behave the same way.
 */
describe("CommunityCreatorsPage · the page chrome survives a load", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
    stableToast.error.mockClear();
  });

  it("renders the header, invite card and summary bar while the roster is still in flight", () => {
    // A roster GET that never settles → the page stays in its loading state.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(<CommunityCreatorsPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(
      /creators/i,
    );
    expect(screen.getByTestId("invite-card")).toBeInTheDocument();
    expect(screen.getByText("Total Views")).toBeInTheDocument();

    // …and nothing asserts a conclusion we have not reached yet.
    expect(screen.queryByText("No creators yet")).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("a refetch keeps the existing roster on screen instead of blanking the page", async () => {
    // A gate the second roster GET awaits, so the assertions below run while
    // that refetch is genuinely in flight. The no-op default (a real
    // one-parameter function) keeps `release` callable without a
    // definite-assignment assertion — the Promise executor runs synchronously
    // and overwrites it immediately.
    let release: (value: unknown) => void = (_value: unknown) => undefined;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        if (!String(url).includes("/api/community/creators")) {
          return { ok: true, json: async () => ({}) };
        }
        gets += 1;
        if (gets === 1) {
          return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
        }
        // Second (and later) roster GETs hang until the test releases them.
        await gate;
        return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
      }),
    );

    render(<CommunityCreatorsPage />);
    expect(await screen.findByText("Alice")).toBeInTheDocument();

    // Drive the non-silent refetch the real invite card triggers on send.
    fireEvent.click(screen.getByTestId("invite-refetch"));
    await waitFor(() => expect(gets).toBe(2));

    // Mid-refetch: the roster, the invite card and the summary bar are all
    // still mounted (this is what the full-screen loader used to destroy).
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByTestId("invite-card")).toBeInTheDocument();
    expect(screen.getByText("Total Views")).toBeInTheDocument();

    release(null);
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());
  });
});


/**
 * The invite surface stays gated on the read-only (view-as) session.
 *
 * A leader "viewing as" a member is ACTING as that member, so the
 * leader-guarded /api/community/invites endpoints are not theirs to call.
 * The community roster already gated the card; the brand roster did not, and
 * the unification onto the shared card kept the gate on BOTH sides rather
 * than loosening it. The brand half is pinned in
 * app/brand/creators/__tests__/page.test.tsx.
 */
describe("CommunityCreatorsPage · the invite card is hidden in a view-as session", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
  });

  it("renders the invite card in a normal session", async () => {
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);
    expect(await screen.findByTestId("invite-card")).toBeInTheDocument();
  });

  it("hides it while impersonating (read-only)", async () => {
    readOnly.value = true;
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);
    // The roster itself still renders — only the invite surface is gone.
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(screen.queryByTestId("invite-card")).toBeNull();
    readOnly.value = false;
  });
});
