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
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { CREATOR_SORT_OPTION_LABEL as SORT_LABEL } from "@/lib/org/creator-sort";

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
  stableToast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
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
 * The connected-account platform summary is GONE from the card (owner,
 * 2026-08-20: "get rid of attached accounts replace with ugc deals theyre in
 * … and also their phase thats changeable and set by the staff of the org").
 * What took its place is the org-set PHASE, sharing one wrapping row with the
 * member's UGC deal chips.
 *
 * These run through the PAGE, not the roster component alone, because the page
 * is what loads /api/org/tracker-phases and decides `canEditPhase` from the
 * impersonation state. The write itself is guarded server-side on
 * PATCH /api/org/members/[creatorId]/tracker (requireOrgSession) — see
 * app/api/org/members/[creatorId]/tracker/__tests__/route.test.ts.
 */
const PAGE_PHASES = [
  { id: "ph1", label: "Onboarding", sortOrder: 0 },
  { id: "ph2", label: "Scaling", sortOrder: 1 },
];

/** URL-aware fetch: the roster, the phase list, and the tracker PATCH. */
function mockFetchWithPhases(
  creators: unknown[],
  patch: { ok: boolean; status?: number } = { ok: true },
) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/org/tracker-phases")) {
      return { ok: true, json: async () => ({ phases: PAGE_PHASES }) };
    }
    if (url.includes("/tracker?")) {
      const body = JSON.parse((init?.body as string) ?? "{}");
      return {
        ok: patch.ok,
        status: patch.status ?? (patch.ok ? 200 : 403),
        json: async () => ({
          tracker: {
            light: null,
            startDate: null,
            milestone: null,
            notes: null,
            phase: PAGE_PHASES.find((p) => p.id === body.phaseId) ?? null,
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ creators }) };
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("CommunityCreatorsPage · phase replaces the attached-accounts row", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    routerPush.mockClear();
    readOnly.value = false;
  });

  it("renders NO account summary, count or handle chips", async () => {
    mockFetchWithPhases([
      creatorRow({
        accounts: [
          { platform: "INSTAGRAM", username: "ig1", profileUrl: null },
          { platform: "TIKTOK", username: "tt1", profileUrl: null },
        ],
        connectedAccountCount: 2,
      }),
    ]);
    render(<CommunityCreatorsPage />);

    await screen.findByRole("button", { name: /analytics/i });
    expect(
      screen.queryByRole("button", { name: /connected accounts for alice/i }),
    ).toBeNull();
    expect(screen.queryByText(/IG ×/)).toBeNull();
    expect(screen.queryByText(/\d+ accounts?/)).toBeNull();
    expect(screen.queryByText("@ig1")).toBeNull();
  });

  it("a staff leader sets a phase, and it PATCHes the guarded tracker route", async () => {
    const fn = mockFetchWithPhases([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const select = await screen.findByLabelText("Set phase for Alice");
    expect(selectedText(select)).toBe("No phase"); // ""

    await pickOption(select, "Scaling"); // ph2

    await waitFor(() =>
      expect(
        fn.mock.calls.some(
          ([u]) =>
            u === "/api/org/members/c1/tracker?orgKind=community",
        ),
      ).toBe(true),
    );
    const call = fn.mock.calls.find(([u]) => (u as string).includes("/tracker?"))!;
    const init = call[1] as RequestInit;
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ phaseId: "ph2" });
    await waitFor(() =>
      expect(selectedText(screen.getByLabelText("Set phase for Alice"))).toBe("Scaling"),
    );
  });

  it("a refused (403) phase write rolls the picker back", async () => {
    mockFetchWithPhases([creatorRow()], { ok: false, status: 403 });
    render(<CommunityCreatorsPage />);

    const select = await screen.findByLabelText("Set phase for Alice");
    await pickOption(select, "Scaling"); // ph2

    await waitFor(() =>
      expect(selectedText(screen.getByLabelText("Set phase for Alice"))).toBe("No phase"),
    );
  });

  it("a read-only (view-as) session gets no picker at all", async () => {
    readOnly.value = true;
    mockFetchWithPhases([creatorRow()]);
    render(<CommunityCreatorsPage />);

    await screen.findByRole("button", { name: /analytics/i });
    expect(screen.queryByLabelText("Set phase for Alice")).toBeNull();
    readOnly.value = false;
  });

  it("puts the phase and the member's UGC deals on ONE row", async () => {
    mockFetchWithPhases([
      creatorRow({ deals: [{ campaignName: "Spring Drop", brandName: "Acme" }] }),
    ]);
    render(<CommunityCreatorsPage />);

    const row = await screen.findByLabelText("Phase and UGC deals for Alice");
    expect(within(row).getByLabelText("Set phase for Alice")).toBeTruthy();
    // Parenthesised separator, per the copy guard (d4c5faf74). Unchanged
    // property: phase control and deal chip share ONE labelled row.
    expect(within(row).getByText("Spring Drop (Acme)")).toBeTruthy();
  });

  it("does not navigate the card when the phase picker is clicked", async () => {
    mockFetchWithPhases([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const select = await screen.findByLabelText("Set phase for Alice");
    fireEvent.click(select);
    expect(routerPush).not.toHaveBeenCalled();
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
    // RIPPLE x LINEAR redesign: the stale tone is --color-warning now.
    expect(chip.className).toMatch(/color-warning/);
  });

  it("renders no freshness chip when the member has never posted", async () => {
    mockFetch([creatorRow({ latestEntry: null })]);
    render(<CommunityCreatorsPage />);
    // Hidden entirely, not a "No updates yet" placeholder (Jomar/Discord,
    // 2026-08-10). Wait for the roster to actually render first (an
    // immediate queryByText would just pass on the loading skeleton).
    await screen.findByText("Alice");
    expect(screen.queryByText(/no updates yet/i)).toBeNull();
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
    const select = await screen.findByLabelText("Sort by");

    await pickOption(select, SORT_LABEL.accounts.desc);
    expect(order()).toEqual(["View Bob analytics", "View Alice analytics"]);
    await pickOption(select, SORT_LABEL.accounts.asc);
    expect(order()).toEqual(["View Alice analytics", "View Bob analytics"]);
  });

  it("sorts by average views per video (not by raw views)", async () => {
    mockFetch(rows);
    render(<CommunityCreatorsPage />);
    const select = await screen.findByLabelText("Sort by");

    // Alice has MORE total views but a LOWER average — the two orders differ,
    // which is the whole point of offering both dimensions.
    await pickOption(select, SORT_LABEL.views.desc);
    expect(order()).toEqual(["View Alice analytics", "View Bob analytics"]);
    await pickOption(select, SORT_LABEL.avgViews.desc);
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

describe("CommunityCreatorsPage · View as lands on Analytics", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    readOnly.value = false;
    routerPush.mockClear();
    stableToast.error.mockClear();
  });

  it("POSTs impersonate and navigates to /dashboard", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/community/impersonate/") && init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({ redirect: "/dashboard" }),
        };
      }
      if (u.includes("/api/community/creators")) {
        return { ok: true, json: async () => ({ creators: [creatorRow()] }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CommunityCreatorsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /view as/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/impersonate/c1",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() =>
      expect(routerPush).toHaveBeenCalledWith("/dashboard"),
    );
  });
});

/**
 * "Refresh all" (owner, 2026-11-12: "also add a refresh all creators on my
 * creators page for community"): each creator's own coach refresh, then a
 * silent roster reload and one summary toast. Hidden under View-as.
 */
describe("CommunityCreatorsPage · Refresh all", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    readOnly.value = false;
  });

  function refreshFetch(answer: (creatorId: string) => { status: number; body: unknown }) {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        const m = url.match(/^\/api\/org\/members\/([^/]+)\/refresh\?orgKind=community$/);
        if (m && method === "POST") {
          const { status, body } = answer(decodeURIComponent(m[1]));
          return { ok: status < 400, status, json: async () => body };
        }
        if (url === "/api/community/creators") {
          return { ok: true, status: 200, json: async () => ({ creators: [creatorRow(), creatorRow({ id: "c2", creatorId: "c2", name: "Bea" })] }) };
        }
        return { ok: true, status: 200, json: async () => ({ statuses: [], phases: [] }) };
      }),
    );
    return calls;
  }

  it("refreshes every creator through its own refresh, then reloads the roster silently and says how it went", async () => {
    const calls = refreshFetch(() => ({
      status: 200,
      body: { synced: 4, accounts: 2, refreshedAt: "2026-11-12T00:00:00.000Z", remainingToday: 4, matched: true },
    }));
    render(<CommunityCreatorsPage />);
    const button = await screen.findByTestId("refresh-all-creators");
    expect(button).toHaveTextContent("Refresh all students");
    fireEvent.click(button);
    await waitFor(() => expect(stableToast.success).toHaveBeenCalledWith("Refreshed 2 students."));
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url).sort()).toEqual([
      "/api/org/members/c1/refresh?orgKind=community",
      "/api/org/members/c2/refresh?orgKind=community",
    ]);
    // The initial load plus the silent reload after the run.
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/community/creators")).toHaveLength(2));
    expect(screen.getByTestId("refresh-all-creators")).toHaveTextContent("Refresh all students");
  });

  it("a creator refreshed minutes ago is counted, not an error", async () => {
    refreshFetch((id) =>
      id === "c2"
        ? { status: 429, body: { error: "This student was refreshed a moment ago.", retryAfterSec: 300, remainingToday: 3 } }
        : { status: 200, body: { synced: 1, accounts: 1, refreshedAt: "2026-11-12T00:00:00.000Z", remainingToday: 4 } },
    );
    render(<CommunityCreatorsPage />);
    fireEvent.click(await screen.findByTestId("refresh-all-creators"));
    await waitFor(() =>
      expect(stableToast.warning).toHaveBeenCalledWith(
        "Refreshed 1 student. 1 student was refreshed recently. Try them again later.",
      ),
    );
  });

  it("says how far it is while it runs, and a second click sends nothing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") {
          calls.push(url);
          await gate;
          return { ok: true, status: 200, json: async () => ({ synced: 0, accounts: 0, refreshedAt: "x", remainingToday: 5 }) };
        }
        if (url === "/api/community/creators") return { ok: true, status: 200, json: async () => ({ creators: [creatorRow()] }) };
        return { ok: true, status: 200, json: async () => ({ statuses: [], phases: [] }) };
      }),
    );
    render(<CommunityCreatorsPage />);
    fireEvent.click(await screen.findByTestId("refresh-all-creators"));
    const running = await screen.findByText("Refreshing 0 of 1…");
    fireEvent.click(running.closest("button")!);
    expect(calls).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.getByTestId("refresh-all-creators")).toHaveTextContent("Refresh all students"));
  });

  // Owner, 2026-11-16: "when I reload it doesnt autoatmically match the vids
  // for some reason instantly, it should do that, I shouldnt have to refresh".
  it("waits for every student still matching, says so, then reloads the roster once they settle", async () => {
    let state = "pending";
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (method === "POST") {
          const c1 = url.includes("/c1/");
          return {
            ok: true,
            status: 200,
            json: async () => ({
              synced: 1,
              accounts: 1,
              refreshedAt: "2026-11-16T00:00:00.000Z",
              remainingToday: 4,
              matched: !c1,
              ...(c1 ? { matchJobId: "match-refresh-c1-1-0a1b2c3d" } : {}),
            }),
          };
        }
        if (url === "/api/org/members/c1/refresh?orgKind=community&match=match-refresh-c1-1-0a1b2c3d") {
          return { ok: true, status: 200, json: async () => ({ match: state }) };
        }
        if (url === "/api/community/creators") {
          return { ok: true, status: 200, json: async () => ({ creators: [creatorRow(), creatorRow({ id: "c2", creatorId: "c2", name: "Bea" })] }) };
        }
        return { ok: true, status: 200, json: async () => ({ statuses: [], phases: [] }) };
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<CommunityCreatorsPage />);
      fireEvent.click(await screen.findByTestId("refresh-all-creators"));
      await waitFor(() => expect(stableToast.success).toHaveBeenCalledWith("Refreshed 2 students."));
      const button = screen.getByTestId("refresh-all-creators");
      await waitFor(() => expect(button).toHaveTextContent("Matching videos…"));
      expect(button).toBeDisabled();
      const rosterReads = () => calls.filter((c) => c.url === "/api/community/creators").length;
      const before = rosterReads();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(rosterReads()).toBe(before);
      expect(button).toHaveTextContent("Matching videos…");
      state = "done";
      await vi.advanceTimersByTimeAsync(3_000);
      await waitFor(() => expect(rosterReads()).toBe(before + 1));
      await waitFor(() => expect(screen.getByTestId("refresh-all-creators")).toHaveTextContent("Refresh all students"));
      expect(calls.some((c) => c.url.includes("/c2/refresh?orgKind=community&match="))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is hidden under View-as, and with no creators", async () => {
    readOnly.value = true;
    refreshFetch(() => ({ status: 200, body: {} }));
    const { unmount } = render(<CommunityCreatorsPage />);
    await screen.findAllByRole("button", { name: /analytics/i });
    expect(screen.queryByTestId("refresh-all-creators")).toBeNull();
    unmount();
    readOnly.value = false;
    mockFetch([]);
    render(<CommunityCreatorsPage />);
    await waitFor(() => expect(screen.queryByText(/Failed/)).toBeNull());
    expect(screen.queryByTestId("refresh-all-creators")).toBeNull();
  });
});
