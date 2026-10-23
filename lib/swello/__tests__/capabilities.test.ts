import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAPABILITIES_RETRY_MS, CAPABILITIES_TTL_MS, getBoostedLimits, parseBoostedLimits, resetBoostedLimitsCache } from "../capabilities";
import { LAST_KNOWN_BOOSTED_LIMITS } from "@/lib/scheduling/boosted-window";

// The shape Swello returned on 2026-10-05, trimmed to the limits block.
const live = (limits: Record<string, unknown> = {}) => ({
  data: { object: "capabilities", version: "2026-09-10", limits: {
    accounts_per_call: 10, min_lead_hours: 2, max_days_out: 120, lock_hours: 2, jitter_minutes: 60,
    spacing_warning_hours: 6, posting_window_et: { open: "08:00", close: "02:00" }, timezone: "America/New_York", ...limits,
  } },
});
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => { resetBoostedLimitsCache(); vi.stubEnv("SWELLO_API_KEY", "synthetic-key"); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("Swello capabilities", () => {
  it("reads the live limits from GET /v1/capabilities", async () => {
    const fetch = vi.fn(async () => ok(live({ spacing_warning_hours: 4, posting_window_et: { open: "09:00", close: "01:00" } })));
    const limits = await getBoostedLimits({ fetch, now: () => 0 });
    expect(fetch).toHaveBeenCalledWith("https://api.swello.ai/v1/capabilities", expect.objectContaining({ method: "GET" }));
    expect(limits).toEqual({ spacingHours: 4, windowOpen: "09:00", windowClose: "01:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 120, staleAfterHours: 24, source: "live" });
  });

  it("reads stale_after_hours (the Snapchat not-landed window), 24 when absent", async () => {
    expect(parseBoostedLimits(live({ stale_after_hours: 36 }))?.staleAfterHours).toBe(36);
    expect(parseBoostedLimits(live())?.staleAfterHours).toBe(24);
    // A malformed stale window falls back alone; the other limits still read live.
    for (const bad of [-1, 721, "24"]) expect(parseBoostedLimits(live({ stale_after_hours: bad, spacing_warning_hours: 4 }))).toMatchObject({ staleAfterHours: 24, spacingHours: 4, source: "live" });
  });

  it("caches for the TTL, then reads again", async () => {
    const fetch = vi.fn(async () => ok(live()));
    await getBoostedLimits({ fetch, now: () => 0 });
    await getBoostedLimits({ fetch, now: () => CAPABILITIES_TTL_MS - 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    await getBoostedLimits({ fetch, now: () => CAPABILITIES_TTL_MS });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a failed read falls back to the last good read, and does not retry on every request", async () => {
    const good = vi.fn(async () => ok(live({ spacing_warning_hours: 5 })));
    await getBoostedLimits({ fetch: good, now: () => 0 });
    const down = vi.fn(async () => new Response("{}", { status: 503 }));
    const limits = await getBoostedLimits({ fetch: down, now: () => CAPABILITIES_TTL_MS });
    expect(limits).toMatchObject({ spacingHours: 5, source: "cached" });
    await getBoostedLimits({ fetch: down, now: () => CAPABILITIES_TTL_MS + CAPABILITIES_RETRY_MS - 1 });
    expect(down).toHaveBeenCalledTimes(1);
  });

  it("with no earlier read, a failure falls back to the last-known values", async () => {
    const limits = await getBoostedLimits({ fetch: vi.fn(async () => { throw new Error("offline"); }), now: () => 0 });
    expect(limits).toEqual(LAST_KNOWN_BOOSTED_LIMITS);
    expect(limits).toMatchObject({ spacingHours: 6, windowOpen: "08:00", windowClose: "02:00", timezone: "America/New_York" });
  });

  it("no API key: last-known values, no request", async () => {
    vi.stubEnv("SWELLO_API_KEY", "");
    const fetch = vi.fn();
    expect(await getBoostedLimits({ fetch, now: () => 0 })).toEqual(LAST_KNOWN_BOOSTED_LIMITS);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a malformed limit is rejected whole; an absent one keeps the last-known value", () => {
    expect(parseBoostedLimits(live({ posting_window_et: { open: "8am", close: "02:00" } }))).toBeNull();
    expect(parseBoostedLimits({ data: { limits: {} } })).toMatchObject({ spacingHours: 6, windowOpen: "08:00", source: "live" });
    expect(parseBoostedLimits(live({ timezone: "Not/AZone" }))?.timezone).toBe("America/New_York");
  });
});
