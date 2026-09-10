// @vitest-environment jsdom
/**
 * The three creator-facing "reconnect your TikTok" prompts.
 *
 * The load-bearing assertions:
 *  1. ONLY accounts that actually need it. A creator with no TikTok, one on a
 *     healthy Business connection, or one whose account the server did not
 *     flag, sees nothing anywhere. The server owns that decision, so the client
 *     must never re-derive it or widen it.
 *  2. The copy tells the truth and never blames the creator. No "restricted",
 *     no "suspended", no "violation". It says what changed, why, and that
 *     posts keep failing until they reconnect.
 *  3. Dismissal of the banner is PERMANENT and per user (owner 2026-08-23),
 *     and it is its OWN flag — a creator who already dismissed the
 *     dead-credential notice must still see this announcement.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { TikTokBusinessReconnectBanner } from "@/components/TikTokBusinessReconnectBanner";
import {
  DashboardTikTokBusinessNotice,
  TikTokBusinessReconnectNotice,
} from "@/components/accounts/TikTokBusinessReconnectNotice";
import { needsTikTokBusinessReconnect } from "@/lib/providers/pfm-tiktok-business";

let userRow: Record<string, boolean>;
let accounts: unknown[];

beforeEach(() => {
  window.localStorage.clear();
  userRow = {};
  accounts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: { method?: string; body?: string }) => {
      if (String(url).startsWith("/api/accounts"))
        return Promise.resolve({ ok: true, json: async () => accounts });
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

const LEGACY = {
  id: "a1",
  platform: "TIKTOK",
  username: "creator",
  needsTikTokBusinessReconnect: true,
};
const MIGRATED = {
  id: "a2",
  platform: "TIKTOK",
  username: "already",
  needsTikTokBusinessReconnect: false,
};
const INSTAGRAM = { id: "a3", platform: "INSTAGRAM", username: "ig" };

const BANNER = "tiktok-business-reconnect-banner";
const NOTICE = "tiktok-business-reconnect-notice";

describe("TikTokBusinessReconnectBanner", () => {
  it("shows nothing for a creator with no accounts at all", async () => {
    render(<TikTokBusinessReconnectBanner />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(BANNER)).toBeNull();
  });

  it("shows nothing when no TikTok account is flagged (already on the Business rail)", async () => {
    accounts = [MIGRATED, INSTAGRAM];
    render(<TikTokBusinessReconnectBanner />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(BANNER)).toBeNull();
  });

  it("shows for a flagged account, and says what changed and what happens if they ignore it", async () => {
    accounts = [LEGACY, MIGRATED, INSTAGRAM];
    render(<TikTokBusinessReconnectBanner />);
    const row = await screen.findByTestId(BANNER);
    const text = row.textContent ?? "";
    expect(text).toMatch(/Reconnect your TikTok account/i);
    expect(text).toMatch(/higher limits/i);
    expect(text).toMatch(/keep hitting that limit until you reconnect/i);
    // Calm, not alarming: it also says what is NOT at risk.
    expect(text).toMatch(/stays connected/i);
    // Never blames the creator, never claims their account is in trouble.
    expect(text).not.toMatch(/restricted|suspended|banned|violation/i);
    // House copy rules: "UGC deal", never "campaign"; no em dashes.
    expect(text).not.toMatch(/campaign/i);
    expect(text).not.toContain("—");
  });

  it("counts the accounts when more than one is affected", async () => {
    accounts = [LEGACY, { ...LEGACY, id: "a9", username: "second" }];
    render(<TikTokBusinessReconnectBanner />);
    const row = await screen.findByTestId(BANNER);
    expect(row.textContent).toMatch(/Reconnect your 2 TikTok accounts/i);
  });

  it("dismissal is permanent, and writes its OWN flag not the reconnect one", async () => {
    accounts = [LEGACY];
    const first = render(<TikTokBusinessReconnectBanner />);
    await screen.findByTestId(BANNER);
    fireEvent.click(screen.getByLabelText("Dismiss TikTok reconnect notice"));
    expect(screen.queryByTestId(BANNER)).toBeNull();
    await waitFor(() =>
      expect(userRow.tiktokBusinessBannerDismissed).toBe(true),
    );
    // Must not piggyback on the dead-credential banner's flag: a creator who
    // dismissed that one has to still see this announcement.
    expect(userRow.reconnectBannerDismissed).toBeUndefined();

    first.unmount();
    render(<TikTokBusinessReconnectBanner />);
    await waitFor(() => expect(screen.queryByTestId(BANNER)).toBeNull());
  });
});

/**
 * The chain, end to end: a stored row → the server's real predicate → the
 * flag on /api/accounts → what the creator actually sees.
 *
 * These do NOT hand-write `needsTikTokBusinessReconnect`. The owner's report
 * (2026-09-03) was that a creator who had just connected saw the banner, and
 * the break was in the STORED slug, one layer below the boolean the other
 * tests above assert on. Wiring the real predicate in is what makes that
 * layer visible from here.
 */
describe("banner ← the real server predicate ← the stored row", () => {
  function apiRow(
    id: string,
    username: string,
    providerPlatformSlug: string | null,
  ) {
    return {
      id,
      platform: "TIKTOK",
      username,
      needsTikTokBusinessReconnect: needsTikTokBusinessReconnect({
        platform: "TIKTOK",
        provider: "POST_FOR_ME",
        providerPlatformSlug,
      }),
    };
  }

  it("a creator who just connected on the Business rail sees NOTHING", async () => {
    accounts = [apiRow("fresh", "brand_new", "tiktok_business")];
    render(<TikTokBusinessReconnectBanner />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(BANNER)).toBeNull();
  });

  it("a legacy row (slug written before the column existed) still sees it", async () => {
    accounts = [apiRow("legacy", "old_hand", null)];
    render(<TikTokBusinessReconnectBanner />);
    expect(await screen.findByTestId(BANNER)).toBeTruthy();
  });

  it("a row explicitly stored as the old `tiktok` slug still sees it", async () => {
    accounts = [apiRow("legacy2", "old_hand2", "tiktok")];
    render(<TikTokBusinessReconnectBanner />);
    expect(await screen.findByTestId(BANNER)).toBeTruthy();
  });
});

describe("DashboardTikTokBusinessNotice", () => {
  it("renders nothing for a creator with no flagged TikTok account", async () => {
    accounts = [MIGRATED, INSTAGRAM];
    render(<DashboardTikTokBusinessNotice />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("names the affected handle when there is one", async () => {
    accounts = [LEGACY];
    render(<DashboardTikTokBusinessNotice />);
    const row = await screen.findByTestId(NOTICE);
    expect(row.textContent).toMatch(/@creator/);
  });
});

describe("TikTokBusinessReconnectNotice (the deal-page / accounts inline form)", () => {
  it("dismisses only the migration notice and persists through a fresh mount", async () => {
    const first = render(<TikTokBusinessReconnectNotice handles={["creator", "second"]} />);
    const dismiss = screen.getByRole("button", { name: "Dismiss TikTok reconnect notice" });
    expect(dismiss.getAttribute("type")).toBe("button");
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("link", { name: "Reconnect TikTok" })).toBe(document.activeElement);
    await user.tab();
    expect(document.activeElement).toBe(dismiss);
    await user.keyboard("{Enter}");
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    await waitFor(() => expect(userRow.tiktokBusinessBannerDismissed).toBe(true));
    expect(userRow.reconnectBannerDismissed).toBeUndefined();
    expect(window.localStorage.length).toBe(0);
    first.unmount();
    render(<TikTokBusinessReconnectNotice handles={["creator", "second"]} />);
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull());
  });

  it("does not inherit an unrelated user's browser dismissal", async () => {
    window.localStorage.setItem("ripple:bannerDismissed:tiktokBusiness", "1");
    render(<TikTokBusinessReconnectNotice handles={["creator"]} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/user/profile"));
    expect(screen.getByTestId(NOTICE)).toBeTruthy();
  });

  it("shows the notice for the next signed-in user after remount", async () => {
    userRow.tiktokBusinessBannerDismissed = true;
    const first = render(<TikTokBusinessReconnectNotice handles={["creator"]} />);
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull());
    first.unmount();
    userRow = {};
    render(<TikTokBusinessReconnectNotice handles={["other"]} />);
    await waitFor(() => expect(screen.getByTestId(NOTICE)).toBeTruthy());
    expect(screen.getByText(/Reconnect your TikTok for @other/)).toBeTruthy();
  });

  it("offers an in-place reconnect when the host owns a connect flow", () => {
    const onReconnect = vi.fn();
    render(
      <TikTokBusinessReconnectNotice
        handles={["creator"]}
        onReconnect={onReconnect}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Reconnect TikTok/i }));
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it("links to the accounts surface when the host has no connect flow", () => {
    render(<TikTokBusinessReconnectNotice handles={["creator"]} />);
    expect(
      screen.getByRole("link", { name: /Reconnect TikTok/i }),
    ).toHaveAttribute("href", ACCOUNTS_SURFACE_PATH);
  });
});
