// @vitest-environment jsdom
/**
 * Regression test for the stale-capability publish race.
 *
 * `isTikTokSettingsValid` is a pure function over the PERSISTED settings, and
 * those retain whatever `privacyLevelOptions` a past SUCCESSFUL creator_info
 * wrote. So a post whose account has since broken — or whose capabilities have
 * simply not been re-confirmed yet — still validates against data that may no
 * longer hold.
 *
 * Only this component knows whether the data is fresh: it made the request and
 * watched it resolve. It therefore has to REPORT that, and the report has to
 * cover the whole not-fresh window:
 *
 *   loading  -> `error` is still null. Keying on the error alone left a race:
 *               submit fast enough, before the fetch resolves, and stale
 *               persisted options validated. THIS is what the test below pins.
 *   failed   -> capabilities unknown.
 *   loaded   -> fresh, and only then may submit proceed.
 *
 * Hence `capabilityUnavailable: !info` — one condition with no gap between the
 * states to fall through.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { TikTokPostSettings, DEFAULT_TIKTOK_SETTINGS } from "@/components/posts/TikTokPostSettings";

const CREATOR_INFO = {
  creatorAvatarUrl: null,
  creatorUsername: "writingwitheason",
  creatorNickname: "Eason",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
  commentDisabled: false,
  duetDisabled: false,
  stitchDisabled: false,
  maxVideoPostDurationSec: null,
};

/** A post carrying options from an EARLIER successful fetch — the stale case. */
const persisted = { ...DEFAULT_TIKTOK_SETTINGS, privacyLevelOptions: ["PUBLIC_TO_EVERYONE"] };

function renderWith(fetchImpl: () => Promise<unknown>) {
  const reports: { tooLong: boolean; capabilityUnavailable: boolean }[] = [];
  vi.stubGlobal("fetch", vi.fn(fetchImpl));
  render(
    <TikTokPostSettings
      accountId="acc-1"
      username="writingwitheason"
      settings={persisted}
      onChange={() => {}}
      onValidityChange={(v) => reports.push(v)}
    />,
  );
  return reports;
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("capabilityUnavailable covers the whole not-fresh window", () => {
  it("reports UNAVAILABLE on the very first render, while the fetch is still in flight", async () => {
    // The race: stale persisted options are already present and `error` is
    // null, so an error-only signal would have said "fine, publish".
    const reports = renderWith(() => new Promise(() => {})); // never resolves
    await waitFor(() => expect(reports.length).toBeGreaterThan(0));
    expect(reports[0].capabilityUnavailable).toBe(true);
    // …and it never flips to available while still loading.
    expect(reports.every((r) => r.capabilityUnavailable)).toBe(true);
  });

  it("reports AVAILABLE only once creator_info actually resolves", async () => {
    const reports = renderWith(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(CREATOR_INFO) } as unknown as Response),
    );
    await waitFor(() =>
      expect(reports[reports.length - 1].capabilityUnavailable).toBe(false),
    );
    // The FIRST report is still unavailable — availability is earned, not assumed.
    expect(reports[0].capabilityUnavailable).toBe(true);
  });

  it("stays UNAVAILABLE when the fetch fails", async () => {
    const reports = renderWith(() =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: "Account is not authenticated, please reconnect" }),
      } as unknown as Response),
    );
    await waitFor(() => expect(reports.length).toBeGreaterThan(0));
    expect(reports.every((r) => r.capabilityUnavailable)).toBe(true);
  });
});
