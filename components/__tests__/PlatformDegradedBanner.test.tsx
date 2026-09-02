// @vitest-environment jsdom
/**
 * The advisory "TikTok and YouTube posts may fail" notice.
 *
 * Three things are load-bearing and are asserted here:
 *  1. UNSET MEANS HIDDEN. `PLATFORM_DEGRADED` is threaded down as a prop, and
 *     shipping the code must change nothing until somebody sets the var.
 *  2. It is NOT confusable with PostingPausedBanner. That one says posting is
 *     OFF; this one says posting is on and two platforms are unreliable. If
 *     this copy ever says "maintenance" or "paused", a creator seeing one row
 *     can no longer tell which situation they are in.
 *  3. It never implies the creator's own account is restricted — the wrong
 *     conclusion for them to draw, and pure support load.
 * Plus the house rule: dismissal is PERMANENT (owner 2026-08-23).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { PlatformDegradedBanner } from "@/components/PlatformDegradedBanner";

let userRow: Record<string, boolean>;

beforeEach(() => {
  window.localStorage.clear();
  userRow = {};
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PATCH")
        Object.assign(userRow, JSON.parse(String(init.body)));
      return Promise.resolve({ ok: true, json: async () => ({ ...userRow }) });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const MESSAGE = "platform-degraded-banner-message";

describe("PlatformDegradedBanner", () => {
  it("renders nothing when the flag is not set", () => {
    render(<PlatformDegradedBanner degraded={false} />);
    expect(screen.queryByTestId("platform-degraded-banner")).toBeNull();
  });

  it("names both affected platforms and clears the creator's account", () => {
    render(<PlatformDegradedBanner degraded />);
    const text = screen.getByTestId(MESSAGE).textContent ?? "";
    expect(text).toMatch(/TikTok/);
    expect(text).toMatch(/YouTube/);
    // Says whose limit it is, and that the other platforms still work.
    expect(text).toMatch(/publishing provider/i);
    expect(text).toMatch(/Instagram and Facebook/);
    expect(text).toMatch(/retried automatically/i);
  });

  it("never reads as the posting-paused kill switch", () => {
    render(<PlatformDegradedBanner degraded />);
    const text = screen.getByTestId(MESSAGE).textContent ?? "";
    expect(text).not.toMatch(/maintenance/i);
    expect(text).not.toMatch(/paused/i);
    // Never implies the creator is the one restricted.
    expect(text).not.toMatch(/your account (is|has been) (restricted|banned|suspended)/i);
    // User-facing copy says "UGC Deal", never "campaign".
    expect(text).not.toMatch(/campaign/i);
  });

  it("stays dismissed across a remount and on a fresh browser", async () => {
    const first = render(<PlatformDegradedBanner degraded />);
    fireEvent.click(screen.getByLabelText("Dismiss TikTok and YouTube notice"));
    expect(screen.queryByTestId("platform-degraded-banner")).toBeNull();
    await waitFor(() =>
      expect(userRow.platformDegradedBannerDismissed).toBe(true),
    );

    first.unmount();
    render(<PlatformDegradedBanner degraded />);
    expect(screen.queryByTestId("platform-degraded-banner")).toBeNull();

    // Fresh browser: no local echo, the column is the source of truth.
    window.localStorage.clear();
    const fresh = render(<PlatformDegradedBanner degraded />);
    await waitFor(() =>
      expect(screen.queryByTestId("platform-degraded-banner")).toBeNull(),
    );
    fresh.unmount();
  });
});
