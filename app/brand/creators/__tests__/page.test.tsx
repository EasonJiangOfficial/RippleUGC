// @vitest-environment jsdom
/**
 * Component tests for the brand creators page — the "Failed to load creators"
 * retry loop regression.
 *
 * Root cause pinned here: the toast CONTEXT object changes identity whenever a
 * toast fires (its value carries the toasts array), so a load callback that
 * depended on the whole `toast` object re-armed its fetch effect after every
 * error toast → infinite refetch/toast loop. The fix depends only on the
 * STABLE toast method and surfaces failures as ONE toast + a Retry button.
 *
 * The REAL ToastProvider is used (not a mock) so the loop would genuinely
 * reproduce if the dependency regressed; a probe consumer counts toasts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { ToastProvider, useToastList } from "@/lib/toast-context";
import { pickOption } from "@/__tests__/helpers/select-field";

// framer-motion → plain elements, CACHED per tag (an uncached Proxy mock
// returns a new component per render and remounts the whole subtree).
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const { readOnly } = vi.hoisted(() => ({ readOnly: { value: false } }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: readOnly.value }),
}));

// Children irrelevant to the load/retry mechanics — render markers only.
// The shared invite card (components/org/OrgInviteCreatorsCard) owns the
// campaign invite-code fetch now, so the marker also reports a code up the
// way the real card does: the empty-state "Copy Invite Code" CTA reads it.
vi.mock("@/components/org/OrgInviteCreatorsCard", () => ({
  OrgInviteCreatorsCard: ({
    orgKind,
    onCodeChange,
  }: {
    orgKind: string;
    onCodeChange?: (code: string | null) => void;
  }) => {
    const React = require("react");
    React.useEffect(() => {
      onCodeChange?.("CODE1234");
    }, [onCodeChange]);
    return <div data-testid="invite-card">{orgKind}</div>;
  },
}));
// The SHARED roster (components/org/OrgCreatorsRoster) — the exact component
// /community/creators renders. Irrelevant to this file's load/retry mechanics,
// so it renders as a marker that still exposes the two callbacks the page owns.
// `showEarnings` is echoed so the brand lens's money opt-in stays visible here.
vi.mock("@/components/org/OrgCreatorsRoster", () => ({
  OrgCreatorsRoster: ({
    creators,
    onRemove,
    onStatusChange,
    showEarnings,
  }: {
    creators: Array<{ id: string }>;
    onRemove?: (id: string) => void;
    onStatusChange?: (id: string, statusId: string | null) => void;
    showEarnings?: boolean;
  }) => (
    <div data-testid="roster" data-show-earnings={String(showEarnings ?? false)}>
      {creators.length}
      {creators.map((c) => (
        <div key={c.id}>
          <button onClick={() => onRemove?.(c.id)}>{`remove-${c.id}`}</button>
          <button onClick={() => onStatusChange?.(c.id, "s1")}>
            {`status-${c.id}`}
          </button>
        </div>
      ))}
    </div>
  ),
}));
vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: ({
    open,
    onConfirm,
  }: {
    open: boolean;
    onConfirm: () => void;
  }) => (open ? <button onClick={onConfirm}>confirm-remove</button> : null),
}));
vi.mock("@/components/brand/BrandSection", () => ({
  BrandSectionHeading: () => null,
  BrandKpiRow: () => null,
}));
vi.mock("@/app/community/dashboard/charts/chart-kit", () => ({
  ACCENT: { members: "#111", videos: "#222", views: "#333", earnings: "#444" },
  fmtCompact: (n: number) => String(n),
  fmtCurrency: (n: number) => `$${n}`,
}));

import BrandCreatorsPage from "@/app/brand/creators/page";

/** Counts live toasts straight from the real toast context. */
function ToastProbe() {
  const toasts = useToastList();
  return <div data-testid="toast-count">{toasts.length}</div>;
}

function renderPage() {
  return render(
    <ToastProvider>
      <ToastProbe />
      <BrandCreatorsPage />
    </ToastProvider>,
  );
}

/** fetch mock: campaign always ok; creators behavior injectable per call. */
function mockFetch(
  creatorsImpl: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>,
) {
  const fn = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("/api/brand/campaign")) {
      return { ok: true, json: async () => ({ inviteCode: "CODE1234" }) };
    }
    if (u.includes("/api/brand/creators")) {
      return creatorsImpl();
    }
    throw new Error(`unexpected fetch: ${u}`);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function creatorsCalls(fn: ReturnType<typeof vi.fn>): number {
  return fn.mock.calls.filter((c) => String(c[0]).includes("/api/brand/creators"))
    .length;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  readOnly.value = false;
});

/**
 * The invite surface is OWNER-ONLY in effect: /api/brand/invites and
 * /api/brand/campaign/regenerate-code are guarded for the org, and a
 * "view as" session acts as the MEMBER. The brand roster used to render its
 * invite card unconditionally (only the community roster gated it), so an
 * impersonating leader saw controls whose API would reject them. Both
 * rosters honour the gate now — the community half is pinned in
 * app/community/creators/__tests__/page.test.tsx.
 */
describe("BrandCreatorsPage · the invite card is hidden in a view-as session", () => {
  it("renders the invite card in a normal session", async () => {
    mockFetch(async () => ({ ok: true, json: async () => ({ creators: [] }) }));
    renderPage();
    expect(await screen.findByTestId("invite-card")).toBeInTheDocument();
  });

  it("hides it while impersonating (read-only)", async () => {
    readOnly.value = true;
    mockFetch(async () => ({ ok: true, json: async () => ({ creators: [] }) }));
    renderPage();
    // The page itself still renders (the empty state proves the load ran).
    expect(await screen.findByText(/no creators yet/i)).toBeInTheDocument();
    expect(screen.queryByTestId("invite-card")).toBeNull();
    readOnly.value = false;
  });
});

describe("BrandCreatorsPage · member status tenant context", () => {
  it("uses brand-scoped URLs for definitions and assignment", async () => {
    // The status control moved off the roster card and into the Tracker
    // view's Notes dropdown (owner, 2026-08-14). CreatorTracker renders for
    // real here (it is NOT mocked in this file), so the fixture needs a
    // `tracker` field or the real component crashes reading `c.tracker`.
    const creator = {
      id: "c1",
      name: "Casey",
      email: "casey@example.com",
      image: null,
      username: null,
      totalViews: 0,
      videoCount: 0,
      connectedAccountCount: 0,
      platforms: [],
      totalPaid: 0,
      joinedAt: new Date().toISOString(),
      publicProfileUrl: null,
      status: null,
      latestEntry: null,
      tracker: {
        light: null,
        startDate: null,
        milestone: null,
        notes: null,
        phase: null,
      },
    };
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/brand/campaign")) {
        return { ok: true, json: async () => ({ inviteCode: "CODE1234" }) };
      }
      if (u.includes("/api/brand/creators/c1/info")) {
        return { ok: true, json: async () => ({ info: {}, email: null }) };
      }
      if (u.includes("/api/brand/creators")) {
        return { ok: true, json: async () => ({ creators: [creator] }) };
      }
      if (u.startsWith("/api/org/tracker-phases")) {
        return { ok: true, json: async () => ({ phases: [] }) };
      }
      if (u.startsWith("/api/org/member-statuses")) {
        return {
          ok: true,
          json: async () => ({
            statuses: [{ id: "s1", label: "Active", color: "#112233" }],
          }),
        };
      }
      if (u.startsWith("/api/org/members/") && init?.method === "PATCH") {
        return { ok: true, json: async () => ({ status: null }) };
      }
      throw new Error(`unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fn);

    renderPage();

    // Switch to the Tracker view, then open Casey's Notes dropdown — the
    // status control now lives there instead of on the roster card.
    fireEvent.click(await screen.findByRole("tab", { name: /tracker/i }));
    const notesSummary = (await screen.findByText("Add notes")).closest(
      "summary",
    )!;
    fireEvent.click(notesSummary);

    const statusSelect = await screen.findByRole("combobox", {
      name: /set status for casey/i,
    });
    await pickOption(statusSelect, "Active"); // s1

    await waitFor(() => {
      expect(
        fn.mock.calls.some(
          (call) =>
            String(call[0]) ===
              "/api/org/members/c1/status?orgKind=brand" &&
            (call[1] as RequestInit | undefined)?.method === "PATCH",
        ),
      ).toBe(true);
    });
    expect(
      fn.mock.calls.some(
        (call) =>
          String(call[0]) === "/api/org/member-statuses?orgKind=brand",
      ),
    ).toBe(true);
  });
});

describe("BrandCreatorsPage · load failure", () => {
  it("one failure = ONE toast + ONE fetch + a Retry button — no loop", async () => {
    const fetchMock = mockFetch(async () => ({
      ok: false,
      json: async () => ({ error: "Forbidden" }),
    }));

    renderPage();

    // The failure surfaces: error card with Retry.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    });

    // Let any (buggy) re-armed effects run — flush a few macrotask rounds.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // Exactly ONE creators fetch and ONE toast — the old code re-armed the
    // fetch effect off the changing toast context and looped indefinitely.
    expect(creatorsCalls(fetchMock)).toBe(1);
    expect(screen.getByTestId("toast-count").textContent).toBe("1");
  });

  it("Retry refetches and recovers (empty roster renders, no extra failure toast)", async () => {
    let fail = true;
    const fetchMock = mockFetch(async () =>
      fail
        ? { ok: false, json: async () => ({ error: "Forbidden" }) }
        : { ok: true, json: async () => ({ creators: [] }) },
    );

    renderPage();

    const retry = await screen.findByRole("button", { name: /retry/i });
    fail = false;
    fireEvent.click(retry);

    // Recovered: genuine empty state replaces the error card.
    await waitFor(() => {
      expect(screen.getByText(/no creators yet/i)).toBeInTheDocument();
    });
    expect(creatorsCalls(fetchMock)).toBe(2);
    // Still just the single toast from the original failure.
    expect(screen.getByTestId("toast-count").textContent).toBe("1");
  });
});

describe("BrandCreatorsPage · silent reconcile after removal", () => {
  it("a failed refetch after a successful DELETE never shows the error card", async () => {
    const creator = {
      id: "c1",
      name: "Casey",
      email: "x",
      image: null,
      accounts: [],
      videoCount: 0,
      totalViews: 0,
      totalEarned: 0,
      joinedAt: new Date().toISOString(),
    };
    let creatorsGets = 0;
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/brand/campaign")) {
        return { ok: true, json: async () => ({ inviteCode: "CODE1234" }) };
      }
      if (u.includes("/api/brand/creators/c1") && init?.method === "DELETE") {
        return { ok: true, json: async () => ({}) };
      }
      if (u.includes("/api/brand/creators")) {
        creatorsGets += 1;
        // Initial load succeeds with one creator; the post-delete
        // reconcile fails.
        if (creatorsGets === 1) {
          return { ok: true, json: async () => ({ creators: [creator] }) };
        }
        return { ok: false, json: async () => ({}) };
      }
      throw new Error(`unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fn);

    renderPage();
    fireEvent.click(await screen.findByText("remove-c1"));
    fireEvent.click(await screen.findByText("confirm-remove"));

    await waitFor(() => expect(creatorsGets).toBeGreaterThan(1));
    // The DELETE landed: the optimistic roster (now empty) renders the
    // normal empty state, and the full-page failure card never appears
    // (Bugbot, PR #344 round 2).
    expect(screen.queryByText(/failed to load creators/i)).not.toBeInTheDocument();
    expect(
      await screen.findByText(/no creators yet/i),
    ).toBeInTheDocument();
  });
});
