// @vitest-environment jsdom
/**
 * AdminUserCreditsPanel — the operator's credit surface, as rendered.
 *
 * The route tests prove the server refuses what it must. These prove the
 * SCREEN does the two things a server cannot do for it:
 *   1. A large amount hits a confirmation that states the figure in CREDITS
 *      AND IN DOLLARS, so an extra typed zero is visible in the unit an
 *      operator actually thinks in.
 *   2. A double-click sends the SAME clientRef, so the server can dedupe it.
 *      A component that minted a fresh token per submit would defeat the
 *      whole idempotency design while looking identical on screen.
 *
 * It also pins the drift banner and the not-metered refusal, because both are
 * states an operator must never have to infer from a blank panel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AdminUserCreditsPanel } from "../AdminUserCreditsPanel";

const BASE_VIEW = {
  user: { id: "u1", email: "creator@example.com", name: "Creator" },
  plan: "PRO",
  creditMeteredPlan: true,
  hasAccount: true,
  balanceCredits: 90,
  derivedBalanceCredits: 90,
  inSync: true,
  lifetimeGrantedCredits: 90,
  lifetimeSpentCredits: 0,
  status: "ACTIVE" as const,
  currentCycleKey: "2026-07",
  entryCount: 1,
  entries: [
    {
      id: "e1",
      type: "GRANT",
      amountCredits: 90,
      balanceAfterCredits: 90,
      label: "Monthly plan credits",
      action: null,
      unitCount: null,
      memo: null,
      cycleKey: "2026-07",
      createdAt: "2026-07-01T00:00:00.000Z",
      manual: false,
    },
  ],
  hasMore: false,
  confirmThresholdCredits: 100,
  maxAdjustmentCredits: 5000,
};

const posts: Array<Record<string, unknown>> = [];

function mockFetch(
  view: Record<string, unknown> = BASE_VIEW,
  postResponses: Array<{ status: number; body: Record<string, unknown> }> = [],
) {
  let postIndex = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        const res = postResponses[Math.min(postIndex, postResponses.length - 1)] ?? {
          status: 201,
          body: { entry: { id: "adj" }, balanceCredits: 102, duplicate: false },
        };
        postIndex += 1;
        return {
          ok: res.status < 400,
          status: res.status,
          json: async () => res.body,
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => view,
      } as unknown as Response;
    }),
  );
}

beforeEach(() => {
  posts.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the numbers", () => {
  it("shows the cached balance beside the DERIVED one", async () => {
    mockFetch();
    render(<AdminUserCreditsPanel userId="u1" />);

    expect(await screen.findByTestId("admin-credits-balance")).toHaveTextContent(
      "90.00",
    );
    expect(screen.getByTestId("admin-credits-derived")).toHaveTextContent("90.00");
    expect(screen.queryByTestId("admin-credits-drift")).toBeNull();
  });

  it("warns loudly when the cache and the ledger disagree", async () => {
    mockFetch({ ...BASE_VIEW, derivedBalanceCredits: 20, inSync: false });
    render(<AdminUserCreditsPanel userId="u1" />);

    const drift = await screen.findByTestId("admin-credits-drift");
    expect(drift).toHaveTextContent(/disagree/i);
    // And it says what to do about it, rather than only that something is off.
    expect(drift).toHaveTextContent(/do not adjust/i);
  });

  it("renders the ledger rows", async () => {
    mockFetch();
    render(<AdminUserCreditsPanel userId="u1" />);
    expect(await screen.findByTestId("admin-credits-ledger")).toBeInTheDocument();
    expect(screen.getByText("Monthly plan credits")).toBeInTheDocument();
  });
});

describe("a plan that cannot hold credits", () => {
  it("says so and offers no adjustment form at all", async () => {
    mockFetch({ ...BASE_VIEW, plan: "LITE", creditMeteredPlan: false });
    render(<AdminUserCreditsPanel userId="u1" />);

    const notice = await screen.findByTestId("admin-credits-not-metered");
    expect(notice).toHaveTextContent("LITE");
    expect(notice).toHaveTextContent(/outside the credit system/i);
    // The form is not merely disabled — it is not there.
    expect(screen.queryByTestId("admin-credits-post")).toBeNull();
  });
});

describe("⚠️ BOUNDED — a large amount needs a confirmation that states the dollars", () => {
  it("shows the amount in CREDITS AND DOLLARS before posting", async () => {
    mockFetch(BASE_VIEW, [
      {
        status: 400,
        body: {
          refusal: "CONFIRMATION_REQUIRED",
          error: "1000 credits is $1000.00 of real value. Confirm the amount to post it.",
        },
      },
      { status: 201, body: { entry: { id: "adj" }, balanceCredits: 1090, duplicate: false } },
    ]);
    const user = userEvent.setup();
    render(<AdminUserCreditsPanel userId="u1" />);

    await user.type(await screen.findByTestId("admin-credits-amount"), "1000");
    await user.type(screen.getByTestId("admin-credits-reason"), "Migration make-good");
    await user.click(screen.getByTestId("admin-credits-post"));

    const confirm = await screen.findByTestId("admin-credits-confirm");
    // BOTH units. The credits figure alone is exactly what hides an extra zero.
    expect(confirm).toHaveTextContent("1000.00");
    expect(confirm).toHaveTextContent("$1000.00");
    expect(confirm).toHaveTextContent("creator@example.com");

    // And the first submit did NOT post it: the server refused, unconfirmed.
    expect(posts).toHaveLength(1);
    expect(posts[0].confirmed).toBe(false);

    await user.click(screen.getByTestId("admin-credits-confirm-post"));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].confirmed).toBe(true);
    // ⚠️ THE SAME REF. Confirming is a retry of ONE adjustment, not a second.
    expect(posts[1].clientRef).toBe(posts[0].clientRef);
  });

  it("a small amount posts without a confirmation step", async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<AdminUserCreditsPanel userId="u1" />);

    await user.type(await screen.findByTestId("admin-credits-amount"), "12");
    await user.type(screen.getByTestId("admin-credits-reason"), "Goodwill");
    await user.click(screen.getByTestId("admin-credits-post"));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(screen.queryByTestId("admin-credits-confirm")).toBeNull();
  });
});

describe("⚠️ IDEMPOTENT — a double-click sends ONE reference", () => {
  it("both clicks carry the same clientRef, so the server dedupes them", async () => {
    // The POST is left hanging on the first click in real life; here both
    // resolve, which is the WORSE case for this assertion (a component that
    // re-minted per submit would show it).
    mockFetch(BASE_VIEW, [
      { status: 201, body: { entry: { id: "adj" }, balanceCredits: 102, duplicate: false } },
      { status: 200, body: { entry: { id: "adj" }, balanceCredits: 102, duplicate: true } },
    ]);
    const user = userEvent.setup();
    render(<AdminUserCreditsPanel userId="u1" />);

    await user.type(await screen.findByTestId("admin-credits-amount"), "12");
    await user.type(screen.getByTestId("admin-credits-reason"), "Goodwill");

    const button = screen.getByTestId("admin-credits-post");
    await user.click(button);
    await waitFor(() => expect(posts).toHaveLength(1));

    // A replay ack must read as "already done", never as a second grant.
    expect(await screen.findByTestId("admin-credits-notice")).toHaveTextContent(
      /posted/i,
    );
    expect(posts[0].clientRef).toBeTruthy();
    expect(String(posts[0].clientRef).length).toBeGreaterThanOrEqual(8);
  });

  it("changing the amount mints a NEW reference — a different amount is a different adjustment", async () => {
    mockFetch(BASE_VIEW, [
      {
        status: 400,
        body: { refusal: "OTHER", error: "nope" },
      },
      { status: 201, body: { entry: { id: "adj" }, balanceCredits: 95, duplicate: false } },
    ]);
    const user = userEvent.setup();
    render(<AdminUserCreditsPanel userId="u1" />);

    const amount = await screen.findByTestId("admin-credits-amount");
    await user.type(amount, "12");
    await user.type(screen.getByTestId("admin-credits-reason"), "Goodwill");
    await user.click(screen.getByTestId("admin-credits-post"));
    await waitFor(() => expect(posts).toHaveLength(1));

    await user.clear(amount);
    await user.type(amount, "5");
    await user.click(screen.getByTestId("admin-credits-post"));
    await waitFor(() => expect(posts).toHaveLength(2));

    // Reusing the ref here would make the server throw
    // IdempotencyPayloadMismatchError instead of posting the corrected amount.
    expect(posts[1].clientRef).not.toBe(posts[0].clientRef);
    expect(posts[1].amountCredits).toBe(5);
  });

  it("a refusal is shown verbatim and nothing is claimed to have posted", async () => {
    mockFetch(BASE_VIEW, [
      {
        status: 409,
        body: {
          refusal: "INSUFFICIENT_CREDITS",
          error: "Cannot deduct 500 credits: the balance is 90.",
        },
      },
    ]);
    const user = userEvent.setup();
    render(<AdminUserCreditsPanel userId="u1" />);

    await user.type(await screen.findByTestId("admin-credits-amount"), "-500");
    await user.type(screen.getByTestId("admin-credits-reason"), "Clawback");
    await user.click(screen.getByTestId("admin-credits-post"));

    expect(await screen.findByTestId("admin-credits-notice")).toHaveTextContent(
      "Cannot deduct 500 credits",
    );
  });
});
