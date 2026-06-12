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
import { ToastProvider, useToast } from "@/lib/toast-context";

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

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

// Children irrelevant to the load/retry mechanics — render markers only.
vi.mock("@/components/brand/InviteCreatorsCard", () => ({
  InviteCreatorsCard: () => <div data-testid="invite-card" />,
}));
vi.mock("@/components/brand/BrandCreatorsLeaderboard", () => ({
  BrandCreatorsLeaderboard: ({ creators }: { creators: unknown[] }) => (
    <div data-testid="leaderboard">{creators.length}</div>
  ),
}));
vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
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
  const { toasts } = useToast();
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
