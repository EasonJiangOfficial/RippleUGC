// @vitest-environment jsdom
/**
 * THE NEW-USER DEAD LOOP — the journey, end to end, with no exit missing.
 *
 * ═══ WHAT WAS BROKEN ══════════════════════════════════════════════════════
 * The Auto Poster's first-run checklist gates on `hasLinkedAccountCampaign` —
 * an account that is live AND bound to a campaign, the exact predicate the
 * server enforces in `lib/posts/require-linked-account-campaign.ts`. But the
 * checklist's own "Connect account" step opened the accounts surface, and that
 * surface launched `/api/oauth/<platform>` with NO campaignId. So the account
 * the checklist told the creator to connect could never satisfy the checklist,
 * and creating a video then 403'd with "Set one up at /campaigns" — pointing at
 * a campaign they had already made.
 *
 * ═══ WHAT IS NOT ALLOWED AS A FIX ═════════════════════════════════════════
 * Weakening the gate. It exists because 1,334 overdue `ScheduledPost` rows in
 * production have no video and no target at all — planner rows generated for
 * campaigns nothing was ever connected to. These tests therefore assert the
 * JOURNEY, never a relaxed predicate: `hasLinkedAccountCampaign` still means
 * linked, and an unbound account still does not tick step 2.
 *
 * The OAuth invariant is equally protected. `lib/oauth-pfm-pending-attach.ts`
 * says the ACCOUNT-LEVEL flow (started with no campaign) "must never write a
 * campaignId", and it still does not — the last test in the connect block pins
 * that an explicit "No campaign" launches the bare URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

vi.mock("framer-motion", () => {
  const React = require("react");
  const stableTags: Record<string, unknown> = {};
  const makeTag = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_t, tag: string) => (stableTags[tag] ??= makeTag(tag)) },
    ),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

/** Every URL the (faked) OAuth launcher was asked to open. */
const launchCalls: string[] = [];
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: (url: string) => {
    launchCalls.push(url);
    return { mode: "popup" as const, window: { closed: false } as Window };
  },
  isPopupDefinitelyOpen: () => true,
  // Added with the popup-cancel watchdog: AccountsContent now subscribes to
  // the popup closing. No-op unsubscribe; this suite is not its subject.
  watchPopupClosed: () => () => {},
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";
import { FirstRunChecklist } from "@/components/posts/PlannerEmptyState";

const CONFIRM = "I understand, continue";

type Campaign = { id: string; name: string; color: string | null };

function installFetch(campaigns: Campaign[]) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/user/plan")) {
      return { ok: true, json: async () => ({ proFeaturesAvailable: false }) } as Response;
    }
    if (url.startsWith("/api/accounts/sync-from-pfm")) {
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.startsWith("/api/accounts")) {
      return { ok: true, json: async () => [] } as Response;
    }
    if (url.startsWith("/api/campaigns")) {
      return { ok: true, json: async () => campaigns } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  launchCalls.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Open the connect dropdown, pick a platform, clear the warmup warning. */
async function connect(user: ReturnType<typeof userEvent.setup>, platform: RegExp) {
  await user.click(await screen.findByTestId("connect-account-trigger"));
  await user.click(await screen.findByRole("menuitem", { name: platform }));
  await user.click(screen.getByRole("button", { name: CONFIRM }));
  await waitFor(() => expect(launchCalls).toHaveLength(1));
}

// ─── STEP 3 of the journey: connect, from the surface the checklist opens ────

describe("the accounts surface binds the account it connects", () => {
  it("threads the creator's campaign into the OAuth start — the dead loop's root cause", async () => {
    installFetch([{ id: "camp-1", name: "Study Content", color: null }]);
    const user = userEvent.setup();
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("connect-campaign-target");

    await connect(user, /Instagram/i);

    // The SAME shape `/campaigns/[id]` already launched. Without the query the
    // account lands orphaned and the checklist can never tick.
    expect(launchCalls[0]).toBe("/api/oauth/instagram?campaignId=camp-1");
  });

  it("defaults to the first campaign, so the common one-campaign case needs no decision", async () => {
    installFetch([
      { id: "camp-1", name: "Study Content", color: null },
      { id: "camp-2", name: "Productivity", color: null },
    ]);
    render(<AccountsContent hideHeading />);
    // The standard dropdown (owner 2026-10-29) has no `.value`; the closed
    // trigger shows the selected deal's row instead.
    const select = await screen.findByTestId("connect-campaign-target");
    expect(selectedText(select)).toMatch(/Study Content/);
    expect(selectedText(select)).not.toMatch(/Productivity/);
    expect(select.querySelector('[data-testid="deal-option-camp-1"]')).not.toBeNull();
  });

  it("lets the creator retarget the connect at a different campaign", async () => {
    installFetch([
      { id: "camp-1", name: "Study Content", color: null },
      { id: "camp-2", name: "Productivity", color: null },
    ]);
    const user = userEvent.setup();
    render(<AccountsContent hideHeading />);
    await pickOption(
      await screen.findByTestId("connect-campaign-target"),
      /Productivity/,
    );

    await connect(user, /TikTok/i);
    expect(launchCalls[0]).toBe("/api/oauth/tiktok?campaignId=camp-2");
  });

  it("⛳ INVARIANT: an explicit 'No campaign' still launches the bare account-level URL", async () => {
    // `lib/oauth-pfm-pending-attach.ts` — the account-level flow must never
    // write a campaignId, and a null campaign is exactly how it does not.
    installFetch([{ id: "camp-1", name: "Study Content", color: null }]);
    const user = userEvent.setup();
    render(<AccountsContent hideHeading />);
    // "" is a real choice here (account-level connect), offered last.
    const target = await screen.findByTestId("connect-campaign-target");
    await pickOption(target, "No UGC deal");
    expect(selectedText(target)).toBe("No UGC deal");

    await connect(user, /Instagram/i);
    expect(launchCalls[0]).toBe("/api/oauth/instagram");
  });
});

// ─── The no-campaign-yet case: "connect an account" is meaningless first ─────

describe("a creator with NO campaign is not left at a dead end", () => {
  it("says what to do and links to /campaigns instead of silently orphaning the connect", async () => {
    installFetch([]);
    render(<AccountsContent hideHeading />);

    const notice = await screen.findByTestId("accounts-no-campaign-notice");
    expect(notice).toBeInTheDocument();
    const action = screen.getByTestId("accounts-no-campaign-notice-action");
    expect(action).toHaveAttribute("href", "/campaigns");
  });

  it("hides the campaign target entirely — an empty picker would be its own dead end", async () => {
    installFetch([]);
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("accounts-no-campaign-notice");
    expect(
      screen.queryByTestId("connect-campaign-target"),
    ).not.toBeInTheDocument();
  });

  it("does NOT disable connect — that would trade one dead end for another", async () => {
    installFetch([]);
    render(<AccountsContent hideHeading />);
    expect(await screen.findByTestId("connect-account-trigger")).toBeEnabled();
  });

  it("stays SILENT when /api/campaigns fails — unknown is not 'you have none'", async () => {
    // Otherwise a 500 tells a creator with three campaigns to go make one.
    // Same failure the Auto Poster's own setup gate is documented against.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/campaigns")) {
          return { ok: false, json: async () => ({}) } as Response;
        }
        if (url.startsWith("/api/user/plan")) {
          return { ok: true, json: async () => ({}) } as Response;
        }
        return { ok: true, json: async () => [] } as Response;
      }),
    );
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("connect-account-trigger");
    expect(
      screen.queryByTestId("accounts-no-campaign-notice"),
    ).not.toBeInTheDocument();
  });

  it("drops the notice once a campaign exists", async () => {
    installFetch([{ id: "camp-1", name: "Study Content", color: null }]);
    render(<AccountsContent hideHeading />);
    await screen.findByTestId("connect-campaign-target");
    expect(
      screen.queryByTestId("accounts-no-campaign-notice"),
    ).not.toBeInTheDocument();
  });
});

// ─── The checklist itself: one honest CTA at every stage ─────────────────────

describe("the first-run checklist never asks for something that cannot be done", () => {
  const noop = () => {};

  it("STEP 1 — with nothing set up, the only CTA is the campaign, which comes first", () => {
    render(
      <FirstRunChecklist
        hasCampaign={false}
        hasAccount={false}
        onConnectAccounts={noop}
        onStartVideo={noop}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Set up a UGC deal/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Connect account/i }),
    ).not.toBeInTheDocument();
  });

  it("STEP 2 — with a campaign and nothing connected, the CTA is Connect account", () => {
    render(
      <FirstRunChecklist
        hasCampaign
        hasAccount={false}
        onConnectAccounts={noop}
        onStartVideo={noop}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Connect account/i }),
    ).toBeInTheDocument();
  });

  it("STEP 2b — a CONNECTED but UNBOUND account names the real blocker, not a second connect", () => {
    // The second dead end: the gate is deliberate and still unticked here, but
    // asking for another account would be a lie about what is missing.
    render(
      <FirstRunChecklist
        hasCampaign
        hasAccount={false}
        hasUnlinkedAccount
        onConnectAccounts={noop}
        onStartVideo={noop}
      />,
    );
    expect(
      screen.getByText(/Put your connected account on a campaign/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Choose a campaign/i }),
    ).toBeInTheDocument();
  });

  it("STEP 3 — once an account is LINKED, the CTA is the first video", () => {
    render(
      <FirstRunChecklist
        hasCampaign
        hasAccount
        onConnectAccounts={noop}
        onStartVideo={noop}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Add your first video/i }),
    ).toBeInTheDocument();
  });

  it("⛳ THE GATE IS NOT WEAKENED — an unbound account does not tick step 2", () => {
    render(
      <FirstRunChecklist
        hasCampaign
        hasAccount={false}
        hasUnlinkedAccount
        onConnectAccounts={noop}
        onStartVideo={noop}
      />,
    );
    // Step 3's CTA must NOT be reachable: nothing can publish yet.
    expect(
      screen.queryByRole("button", { name: /Add your first video/i }),
    ).not.toBeInTheDocument();
  });
});
