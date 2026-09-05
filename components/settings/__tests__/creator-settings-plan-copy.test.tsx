// @vitest-environment jsdom
/**
 * Settings · Plan & Billing — the sentence beside the plan badge.
 *
 * PRO used to share MAX's "You have full access to all features.", which is
 * false (/pricing crosses the research agent, AI video feedback and Discord/
 * Slack auto-feedback off the Creator Pro card) and, since the sidebar now
 * offers a PRO creator an "Upgrade", self-contradicting in one viewport.
 *
 * The split is four branches deep and the whole point is that ONE of them
 * moved, so this asserts the whole mapping in one test: moving PRO must not
 * take MAX, ADMIN or the FREE fallback with it. It renders the real component
 * — only its heavy children and the network are stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next-auth/react", () => ({ useSession: () => ({ update: vi.fn(), data: null }) }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));
// Children with networks/contexts of their own — each has its own suite.
vi.mock("@/components/settings/PasswordSection", () => ({ PasswordSection: () => <div /> }));
vi.mock("@/components/settings/EmailNotificationsCard", () => ({
  EmailNotificationsCard: () => <div />,
}));
vi.mock("@/components/settings/MyDashboardVisibilityCard", () => ({
  MyDashboardVisibilityCard: () => <div />,
}));
vi.mock("@/components/settings/AutoEditingCard", () => ({ AutoEditingCard: () => <div /> }));
vi.mock("@/components/creator/ConnectPayoutsCard", () => ({ ConnectPayoutsCard: () => <div /> }));

import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";

const MAX_COPY = /you have full access to all features/i;
const PRO_COPY = /ripple max adds the research agent/i;
const ADMIN_COPY = /admin: unlimited access to all features/i;
const SELL_COPY = /upgrade to PRO for unlimited features/i;

/** Mount the real card group for a creator on `plan`. */
async function renderOnPlan(plan: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: RequestInfo | URL) => {
      const href = String(url);
      const body = href.includes("/api/accounts")
        ? []
        : {
            id: "u1",
            name: "Cami",
            email: "cami@example.com",
            plan,
            createdAt: new Date("2026-01-02").toISOString(),
            _count: { campaigns: 0, scheduledPosts: 0 },
          };
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(JSON.stringify(body)),
      });
    }),
  );
  render(<CreatorSettingsSections />);
  // The group renders a loader until BOTH fetches land.
  await waitFor(() => expect(screen.getByText(/plan & billing/i)).toBeTruthy());
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Settings · Plan & Billing copy per plan", () => {
  it("tells PRO what Max adds, and keeps every other tier's sentence unchanged", async () => {
    // ── PRO: the branch that moved. No longer 'you have everything'. ──
    await renderOnPlan("PRO");
    expect(screen.getByText(PRO_COPY)).toBeTruthy();
    expect(screen.queryByText(MAX_COPY)).toBeNull();
    expect(screen.queryByText(SELL_COPY)).toBeNull();
    cleanup();

    // ── MAX really does have everything, and is never shown the Max upsell. ──
    await renderOnPlan("MAX");
    expect(screen.getByText(MAX_COPY)).toBeTruthy();
    expect(screen.queryByText(PRO_COPY)).toBeNull();
    cleanup();

    // ── ADMIN keeps its own sentence (not a billing tier). ──
    await renderOnPlan("ADMIN");
    expect(screen.getByText(ADMIN_COPY)).toBeTruthy();
    expect(screen.queryByText(PRO_COPY)).toBeNull();
    cleanup();

    // ── FREE is still sold PRO: the fallback did not swallow a paying tier. ──
    await renderOnPlan("FREE");
    expect(screen.getByText(SELL_COPY)).toBeTruthy();
    expect(screen.queryByText(PRO_COPY)).toBeNull();
  });
});
