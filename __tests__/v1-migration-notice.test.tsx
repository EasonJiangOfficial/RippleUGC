// @vitest-environment jsdom
/**
 * The RENDERED half of the V1 → V2 legacy user notice. The predicate, the
 * dismiss route and the email are proven in `__tests__/v1-migration-comms.test.ts`;
 * here we prove the component says what the predicate says, stays silent for
 * everyone else, and never comes back once dismissed.
 *
 * ⚠️ THE COPY-HONESTY TEST AT THE BOTTOM IS LOAD-BEARING. It asserts on the text
 * a creator actually sees, so a later edit that quietly drops "what you lost"
 * and keeps "what you keep" fails the suite instead of shipping.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";

import {
  V1MigrationNotice,
  V1MigrationNoticePanel,
} from "@/components/plan/V1MigrationNotice";
import type { V1MigrationNoticeUser } from "@/lib/plan/v1-migration-notice";

const MIGRATED = new Date("2026-08-14T10:00:00Z");
const GRANTED = new Date("2026-08-14T10:05:00Z");
const DISMISSED = new Date("2026-08-15T09:00:00Z");

function trialUser(
  over: Partial<V1MigrationNoticeUser> = {},
): V1MigrationNoticeUser {
  return {
    migratedFromV1At: MIGRATED,
    v1NoticeDismissedAt: null,
    creatorTrialGrantedAt: GRANTED,
    ...over,
  };
}

function payerUser(
  over: Partial<V1MigrationNoticeUser> = {},
): V1MigrationNoticeUser {
  return {
    migratedFromV1At: MIGRATED,
    v1NoticeDismissedAt: null,
    creatorTrialGrantedAt: null,
    ...over,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ─── (2) RENDERS FOR A MIGRATED, NON-DISMISSED USER ────────────────────────

describe("V1MigrationNoticePanel · migrated, not dismissed", () => {
  it("renders the notice", () => {
    render(<V1MigrationNoticePanel user={trialUser()} />);
    expect(screen.getByTestId("v1-migration-notice")).toBeTruthy();
    expect(screen.getByTestId("v1-migration-notice").getAttribute("data-cohort")).toBe(
      "trial",
    );
    expect(screen.getByText("Your account moved to Ripple V2")).toBeTruthy();
  });

  it("renders the payer deck for a granted user who later subscribed", () => {
    render(
      <V1MigrationNoticePanel
        user={trialUser({ hasPaidSubscription: true })}
      />,
    );
    expect(screen.getByTestId("v1-migration-notice").getAttribute("data-cohort")).toBe(
      "payer",
    );
    expect(
      screen.getByText(
        "We rebuilt Ripple. Your account moved automatically. Your subscription and your price are unchanged. Nothing about your plan moved.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("A 7 day trial")).toBeNull();
  });

  it("renders the payer deck for a migrated user who was never granted a trial", () => {
    render(<V1MigrationNoticePanel user={payerUser()} />);
    expect(screen.getByTestId("v1-migration-notice").getAttribute("data-cohort")).toBe(
      "payer",
    );
    expect(
      screen.getByText(
        "We rebuilt Ripple. Your account moved automatically. Your subscription and your price are unchanged. Nothing about your plan moved.",
      ),
    ).toBeTruthy();
  });

  it("points See plans at the real pricing route", () => {
    render(<V1MigrationNoticePanel user={trialUser()} />);
    const link = screen
      .getByTestId("v1-migration-notice-see-plans")
      .closest("a");
    expect(link?.getAttribute("href")).toBe("/pricing");
  });
});

// ─── (3) DOES NOT RENDER FOR A NON-LEGACY USER ─────────────────────────────

describe("V1MigrationNoticePanel · non-legacy user", () => {
  it("renders nothing when migratedFromV1At is null", () => {
    const { container } = render(
      <V1MigrationNoticePanel
        user={trialUser({ migratedFromV1At: null })}
      />,
    );
    expect(screen.queryByTestId("v1-migration-notice")).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing while the profile is still unknown", () => {
    const { container } = render(<V1MigrationNoticePanel user={null} />);
    expect(container.innerHTML).toBe("");
  });
});

// ─── (4) DOES NOT RENDER FOR A MIGRATED USER WHO ALREADY DISMISSED ─────────

describe("V1MigrationNoticePanel · already dismissed", () => {
  it("renders nothing when v1NoticeDismissedAt is set", () => {
    const { container } = render(
      <V1MigrationNoticePanel
        user={trialUser({ v1NoticeDismissedAt: DISMISSED })}
      />,
    );
    expect(screen.queryByTestId("v1-migration-notice")).toBeNull();
    expect(container.innerHTML).toBe("");
  });
});

// ─── (5b) DISMISSAL PERSISTS ───────────────────────────────────────────────

describe("V1MigrationNotice · dismissal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("PATCHes the flag (never a timestamp) and hides the notice", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return { ok: true, json: async () => ({ ok: true }) };
      }
      return {
        ok: true,
        json: async () => ({
          migratedFromV1At: MIGRATED.toISOString(),
          v1NoticeDismissedAt: null,
          creatorTrialGrantedAt: GRANTED.toISOString(),
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<V1MigrationNotice />);
    await waitFor(() =>
      expect(screen.getByTestId("v1-migration-notice")).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() =>
      expect(screen.queryByTestId("v1-migration-notice")).toBeNull(),
    );

    const patch = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patch).toBeDefined();
    expect(patch![0]).toBe("/api/user/profile");
    // The client sends a FLAG. The server owns the clock.
    expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
      v1NoticeDismissed: true,
    });
  });

  it("stays hidden on a fresh mount once the column is stamped", async () => {
    // This is the "full reload, new session" case: the server now returns a
    // stamped v1NoticeDismissedAt, and the notice must never come back.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          migratedFromV1At: MIGRATED.toISOString(),
          v1NoticeDismissedAt: DISMISSED.toISOString(),
          creatorTrialGrantedAt: GRANTED.toISOString(),
        }),
      })),
    );

    const { container } = render(<V1MigrationNotice />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
    expect(screen.queryByTestId("v1-migration-notice")).toBeNull();
  });

  it("renders nothing for a non-legacy user even after a full profile load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          migratedFromV1At: null,
          v1NoticeDismissedAt: null,
          creatorTrialGrantedAt: null,
        }),
      })),
    );

    const { container } = render(<V1MigrationNotice />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });
});

// ─── (7) COPY HONESTY, ON SCREEN ───────────────────────────────────────────

describe("V1 migration notice copy honesty · trial cohort", () => {
  function renderNotice() {
    return render(<V1MigrationNoticePanel user={trialUser()} />)
      .container.textContent!;
  }

  it("names the remaining true loss on screen", () => {
    const text = renderNotice();
    expect(text).toContain("What you lost");
    expect(text).toContain("Editing is now Pro and Max only.");
    expect(text).not.toContain("Credits are now Pro and Max only.");
    expect(text).not.toContain(
      "The editing tools you had are no longer part of your plan.",
    );
    expect(text).not.toContain("Refreshes are gone.");
  });

  it("still names the gains", () => {
    const text = renderNotice();
    expect(text).toContain("What you keep");
    expect(text).toContain("Your account, your UGC deals and your posts.");
  });

  it("frames the trial as the 7 day trial", () => {
    const text = renderNotice();
    expect(text).toContain("What you have now");
    expect(text).toContain("A 7 day trial");
  });

  it("puts the losses before the gains", () => {
    const text = renderNotice();
    expect(text.indexOf("What you lost")).toBeGreaterThan(-1);
    expect(text.indexOf("What you lost")).toBeLessThan(
      text.indexOf("What you keep"),
    );
  });

  it("quotes every sold plan price with both terms, and no credits footnote", async () => {
    const text = renderNotice();
    const { PRICING, SOLD_TIERS, TIER_SHORT_NAME } = await import("@/lib/pricing-display");
    for (const t of SOLD_TIERS) {
      expect(text).toContain(
        `${TIER_SHORT_NAME[t]}: $${PRICING[t].monthly} per month, or $${PRICING[t].yearlyTotal} per year.`,
      );
    }
    // Lite is quoted exactly when it is a sold tier (it returns through SOLD_TIERS).
    expect(text.includes("Lite:")).toBe((SOLD_TIERS as readonly string[]).includes("lite"));
    expect(text).not.toContain("Credits come with Pro and Max only.");
  });

  it("uses no em dashes or en dashes on screen", () => {
    expect(renderNotice()).not.toMatch(/[–—]/);
  });
});

describe("V1 migration notice copy honesty · payer cohort", () => {
  function renderNotice() {
    return render(<V1MigrationNoticePanel user={payerUser()} />)
      .container.textContent!;
  }

  it("is a reassurance, not a loss notice", () => {
    const text = renderNotice();
    expect(text).toContain("Your subscription and your price are unchanged.");
    expect(text).toContain("Nothing about your plan moved.");
    expect(text).toContain("Your paid subscription, at the price you already pay.");
    expect(text).toContain("What changed around you");
    expect(text).not.toContain("What you lost");
    expect(text).not.toContain("What you have now");
    expect(text).not.toContain("A 7 day trial");
    expect(text).not.toContain("Your account, your UGC deals and your posts.");
  });

  it("still quotes the plan lineup", () => {
    const text = renderNotice();
    // 2026-10-23 ruling: Lite is on sale again, so the lineup names it.
    expect(text).toContain("Lite:");
    expect(text).toContain(
      "These are the plans if you ever want to move. Your current plan and price stay as they are.",
    );
  });

  it("uses no em dashes or en dashes on screen", () => {
    expect(renderNotice()).not.toMatch(/[–—]/);
  });
});
