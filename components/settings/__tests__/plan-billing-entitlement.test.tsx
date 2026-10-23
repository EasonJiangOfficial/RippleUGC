// @vitest-environment jsdom
/**
 * Settings · Plan & Billing — THE SEVENTH ENTITLEMENT-DRIFT SURFACE.
 *
 * ═══ THE BUG ══════════════════════════════════════════════════════════════
 * Registration writes `plan: "MAX"` for EVERY signup
 * (app/api/auth/register/route.ts). This card read that RAW column, so every
 * trialing creator — and every creator whose trial had lapsed undecided — was
 * shown a green "MAX · You have full access to all features" badge while
 * `proFeaturesAvailable` correctly said false on the six surfaces fixed in
 * ba532a40. It was the loudest entitlement claim in the product and the only
 * one still lying.
 *
 * The same block offered "Manage Subscription", which POSTs to
 * /api/stripe/portal — a route that answers 404 "No billing account found"
 * without a `stripeCustomerId`. Since every fresh signup stores MAX, the
 * button's only possible outcome for them was an error toast.
 *
 * ═══ WHAT THESE TESTS PIN ═════════════════════════════════════════════════
 * That the card renders the SERVER'S answers (`effectivePlan`,
 * `proFeaturesAvailable`, `hasBillingAccount` from GET /api/user/profile) and
 * never re-derives the rule. Re-deriving it locally is what produced six
 * drifted surfaces before this one.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ update: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));
vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "light", toggle: vi.fn() }),
}));
// Heavy siblings stubbed to markers — this file is about ONE card.
vi.mock("@/components/settings/PasswordSection", () => ({
  PasswordSection: () => <div />,
}));
vi.mock("@/components/settings/EmailNotificationsCard", () => ({
  EmailNotificationsCard: () => <div />,
}));
vi.mock("@/components/settings/MyDashboardVisibilityCard", () => ({
  MyDashboardVisibilityCard: () => <div />,
}));
vi.mock("@/components/creator/ConnectPayoutsCard", () => ({
  ConnectPayoutsCard: () => <div />,
}));

import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";

type ProfileOverrides = Record<string, unknown>;

/**
 * ⚠️ `text()`, NOT JUST `json()`. The component parses through
 * `lib/safe-json.ts`, which reads `res.text()` — a mock that only implements
 * `json()` yields a null parse, the component throws into its catch, and
 * `profile` stays null. Every assertion then silently reads the pre-fetch
 * fallback instead of the case under test, which is a green suite proving
 * nothing.
 */
function ok(body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    text: async () => text,
    json: async () => JSON.parse(text),
  } as Response;
}

function installFetch(profile: ProfileOverrides) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/user/profile")) {
        return ok({
            id: "u1",
            name: "Creator",
            email: "c@example.com",
            image: null,
            role: "CREATOR",
            createdAt: "2026-01-01T00:00:00Z",
            creatorHeadline: null,
            creatorBio: null,
            marketplaceAbout: null,
            emailOnPostSuccess: true,
            emailOnPostFailure: true,
            emailOnPostReminder: true,
            emailOnCreatorAlerts: true,
            emailOnPerformance: true,
            hideDashboardRoadmap: false,
            hideDashboardTodos: false,
            _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
            ...profile,
        });
      }
      return ok([]);
    }),
  );
}

async function renderWith(profile: ProfileOverrides) {
  installFetch(profile);
  render(<CreatorSettingsSections />);
  await screen.findByTestId("settings-plan-mark");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a TRIALING creator (stored plan MAX, no Pro features)", () => {
  // The exact shape every fresh signup has: the column says MAX, the server's
  // feature predicate says no.
  const TRIAL = {
    plan: "MAX",
    effectivePlan: "MAX",
    proFeaturesAvailable: false,
    // 2026-08-15: the "full access" / trial-detection branches now key on
    // `softwareFeaturesAvailable`, not `proFeaturesAvailable` (owner ruling:
    // LITE gets every software feature, so `proFeaturesAvailable` narrowed to
    // the VA-seat gate). An active trial is false on both — unchanged by the
    // ruling, but stubbed explicitly so the fixture states what a real server
    // response for this persona looks like rather than relying on the field
    // being merely absent.
    softwareFeaturesAvailable: false,
    hasBillingAccount: false,
  };

  it("is NOT told they have full access to all features", async () => {
    await renderWith(TRIAL);
    expect(
      screen.queryByText(/You have full access to all features/i),
    ).not.toBeInTheDocument();
  });

  it("is told what the trial actually includes, and what needs a plan", async () => {
    await renderWith(TRIAL);
    expect(screen.getByText(/Free trial:/i)).toBeInTheDocument();
  });

  it("is NOT offered 'Manage subscription' — that route 404s without a customer", async () => {
    await renderWith(TRIAL);
    expect(
      screen.queryByRole("button", { name: /Manage subscription/i }),
    ).not.toBeInTheDocument();
  });

  it("gets the action that DOES work instead: choose a plan", async () => {
    await renderWith(TRIAL);
    expect(screen.getByTestId("settings-choose-plan")).toBeInTheDocument();
  });
});

describe("a LAPSED, undecided trial (column still MAX, effective FREE)", () => {
  it("shows FREE — the plan the server's own gates enforce", async () => {
    await renderWith({
      plan: "MAX",
      effectivePlan: "FREE",
      proFeaturesAvailable: false,
      softwareFeaturesAvailable: false,
      hasBillingAccount: false,
    });
    expect(screen.getByTestId("settings-plan-mark")).toHaveTextContent("FREE");
  });
});

describe("a PAYING MAX subscriber", () => {
  const PAID = {
    plan: "MAX",
    effectivePlan: "MAX",
    proFeaturesAvailable: true,
    // 2026-08-15: REQUIRED, not just documentation — the "full access"
    // sentence this describe block asserts is now driven by
    // `softwareFeaturesAvailable`, and a paying MAX subscriber is true on it
    // exactly like `proFeaturesAvailable` above. Omitting it renders the
    // "Choose a plan…" fallback instead and this describe block's own name
    // ("still reads MAX with full access") stops being true.
    softwareFeaturesAvailable: true,
    hasBillingAccount: true,
  };

  it("still reads MAX with full access — the fix does not under-report a payer", async () => {
    await renderWith(PAID);
    expect(screen.getByTestId("settings-plan-mark")).toHaveTextContent("MAX");
    expect(
      screen.getByText(/You have full access to all features/i),
    ).toBeInTheDocument();
  });

  it("still gets a path to /billing — the gate was not narrowed away from MAX", async () => {
    await renderWith(PAID);
    const link = screen.getByRole("link", { name: /Manage subscription/i });
    expect(link).toHaveAttribute("href", "/billing");
  });
});

it("tells an entitled PRO creator what Max adds instead of claiming full access", async () => {
  await renderWith({
    plan: "PRO",
    effectivePlan: "PRO",
    proFeaturesAvailable: true,
    softwareFeaturesAvailable: true,
    hasBillingAccount: true,
  });
  expect(screen.getByTestId("settings-plan-mark")).toHaveTextContent("PRO");
  expect(screen.getByText(/Ripple Max adds the Inspiration research agent, AI video feedback and higher limits/i)).toBeInTheDocument();
  expect(screen.queryByText(/You have full access to all features/i)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Manage subscription/i })).toHaveAttribute("href", "/billing");
});

describe("the billing button follows the Stripe customer, not the plan", () => {
  it("a PRO account with no Stripe customer does not get a button that 404s", async () => {
    await renderWith({
      plan: "PRO",
      effectivePlan: "PRO",
      proFeaturesAvailable: true,
      softwareFeaturesAvailable: true,
      hasBillingAccount: false,
    });
    expect(
      screen.queryByRole("button", { name: /Manage subscription/i }),
    ).not.toBeInTheDocument();
  });

  it("an ADMIN comp account WITH a customer still reaches /billing", async () => {
    await renderWith({
      plan: "ADMIN",
      effectivePlan: "ADMIN",
      proFeaturesAvailable: true,
      softwareFeaturesAvailable: true,
      hasBillingAccount: true,
    });
    expect(
      screen.getByRole("link", { name: /Manage subscription/i }),
    ).toHaveAttribute("href", "/billing");
  });
});

describe("an older bundle / an in-flight profile fails to the LEAST entitled read", () => {
  it("omitted entitlement fields render FREE, never the raw MAX column", async () => {
    // The fallback is deliberate: claiming access we cannot prove is the bug
    // this whole change exists to end.
    await renderWith({ plan: "MAX" });
    await waitFor(() =>
      expect(screen.getByTestId("settings-plan-mark")).toHaveTextContent("FREE"),
    );
    expect(
      screen.queryByText(/You have full access to all features/i),
    ).not.toBeInTheDocument();
  });
});
