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

const MIGRATED = new Date("2026-08-14T10:00:00Z");
const DISMISSED = new Date("2026-08-15T09:00:00Z");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ─── (2) RENDERS FOR A MIGRATED, NON-DISMISSED USER ────────────────────────

describe("V1MigrationNoticePanel · migrated, not dismissed", () => {
  it("renders the notice", () => {
    render(
      <V1MigrationNoticePanel
        user={{ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: null }}
      />,
    );
    expect(screen.getByTestId("v1-migration-notice")).toBeTruthy();
    expect(screen.getByText("Your account moved to Ripple V2")).toBeTruthy();
  });

  it("points See plans at the real pricing route", () => {
    render(
      <V1MigrationNoticePanel
        user={{ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: null }}
      />,
    );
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
        user={{ migratedFromV1At: null, v1NoticeDismissedAt: null }}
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
        user={{ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: DISMISSED }}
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
        }),
      })),
    );

    const { container } = render(<V1MigrationNotice />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });
});

// ─── (7) COPY HONESTY, ON SCREEN ───────────────────────────────────────────

describe("V1 migration notice copy honesty", () => {
  function renderNotice() {
    return render(
      <V1MigrationNoticePanel
        user={{ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: null }}
      />,
    ).container.textContent!;
  }

  it("names the losses on screen", () => {
    const text = renderNotice();
    expect(text).toContain("What you lost");
    expect(text).toContain(
      "The editing tools you had are no longer part of your plan.",
    );
    expect(text).toContain("Refreshes are gone.");
    expect(text).toContain(
      "Credits are now Pro and Max only. On your current plan you cannot hold or spend credits.",
    );
  });

  it("still names the gains", () => {
    const text = renderNotice();
    expect(text).toContain("What you keep");
    expect(text).toContain("Every Lite feature, at no extra charge for now.");
  });

  it("frames the trial in videos", () => {
    const text = renderNotice();
    expect(text).toContain("What you have now");
    expect(text).toContain("A trial of 5 videos");
  });

  it("puts the losses before the gains", () => {
    const text = renderNotice();
    expect(text.indexOf("What you lost")).toBeGreaterThan(-1);
    expect(text.indexOf("What you lost")).toBeLessThan(
      text.indexOf("What you keep"),
    );
  });

  it("quotes every plan price with both terms", () => {
    const text = renderNotice();
    expect(text).toContain("Lite: $49 per month, or $528 per year.");
    expect(text).toContain("Pro: $149 per month, or $1,428 per year.");
    expect(text).toContain("Max: $349 per month, or $3,108 per year.");
    expect(text).toContain("Credits come with Pro and Max only.");
  });

  it("uses no em dashes or en dashes on screen", () => {
    expect(renderNotice()).not.toMatch(/[–—]/);
  });
});
