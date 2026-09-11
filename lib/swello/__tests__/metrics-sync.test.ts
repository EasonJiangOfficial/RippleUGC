import { afterEach, beforeEach, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
const m = vi.hoisted(() => ({ findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), config: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { swelloOperation: { findFirst: m.findFirst, findMany: m.findMany, updateMany: m.updateMany } } }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): one admin kill switch
// (`SiteSettings.swelloEnabled`) replaced `SWELLO_METRICS_SYNC_ENABLED`. The
// sweep asks `swelloSweepConfig()`/`swelloSweepEnabled()` — switch AND
// credential — so "disabled" and "unconfigured" are still two separate states
// and this file still exercises both.
vi.mock("../config", () => ({
  swelloSweepConfig: async () => (swelloSwitch.enabled ? m.config() : null),
  swelloSweepEnabled: async () => swelloSwitch.enabled && m.config() !== null,
}));
vi.mock("../metrics-read", () => ({ readSwelloMetrics: m.read }));
vi.mock("../client", () => ({ SwelloClient: class {} }));
import { syncSwelloMetrics } from "../metrics-sync";
import { SwelloError } from "../errors";
const budget = { maxOperations: 2, maxRequests: 3, maxDurationMs: 1000 };
const candidate = { id: "op", version: 1, clientReference: "ref", remotePostId: "post", remoteAccountId: 1, remoteContentId: 2, scheduledPost: { userId: "owner" }, accountMapping: { platform: "INSTAGRAM" } };
beforeEach(() => {
  vi.clearAllMocks(); swelloSwitch.enabled = true;
  m.config.mockReturnValue({ apiKey: "synthetic", baseUrl: "https://synthetic.invalid" });
  m.findFirst.mockResolvedValue(null); m.findMany.mockResolvedValue([candidate]); m.updateMany.mockResolvedValue({ count: 1 });
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post" }, metricsAsOf: "2026-09-08T01:00:00Z" }; });
});
afterEach(() => vi.unstubAllEnvs());
it("imports with exact candidate binding and rotates polling state", async () => {
  const importMetrics = vi.fn().mockResolvedValue({ status: "APPLIED" });
  expect(await syncSwelloMetrics({ importMetrics }, budget)).toMatchObject({ checked: 1, applied: 1, requests: 1 });
  expect(importMetrics).toHaveBeenCalledWith(expect.objectContaining({ operationId: "op", userId: "owner", expectedVersion: 1, metricsAsOf: "2026-09-08T01:00:00Z" }));
  expect(m.updateMany).toHaveBeenCalled();
});
it("does nothing when disabled or missing credentials", async () => {
  const importMetrics = vi.fn(); swelloSwitch.enabled = false;
  await syncSwelloMetrics({ importMetrics }, budget); swelloSwitch.enabled = true; m.config.mockReturnValue(null);
  await syncSwelloMetrics({ importMetrics }, budget); expect(m.findMany).not.toHaveBeenCalled();
});
it("honors the shared provider cooldown before starting HTTP", async () => {
  m.findFirst.mockResolvedValue({ id: "cooldown" });
  await syncSwelloMetrics({ importMetrics: vi.fn() }, budget); expect(m.read).not.toHaveBeenCalled();
});
it("does not import incomplete evidence but rotates the candidate", async () => {
  m.read.mockResolvedValue({ observation: null, complete: false, requests: 0 }); const importMetrics = vi.fn();
  await syncSwelloMetrics({ importMetrics }, budget); expect(importMetrics).not.toHaveBeenCalled(); expect(m.updateMany).toHaveBeenCalled();
});
it("propagates database failures instead of recording a successful poll", async () => {
  const importMetrics = vi.fn().mockRejectedValue(new Error("database failed"));
  await expect(syncSwelloMetrics({ importMetrics }, budget)).rejects.toThrow("database failed"); expect(m.updateMany).not.toHaveBeenCalled();
});
it("persists rate limit cooldown and stops later candidates", async () => {
  m.findMany.mockResolvedValue([candidate, { ...candidate, id: "other" }]);
  m.read.mockImplementation(async input => { input.onRequest(); throw new SwelloError("HTTP", "READ_FAILED", 429, 60000); });
  const before = Date.now(); const result = await syncSwelloMetrics({ importMetrics: vi.fn() }, budget);
  expect(result).toMatchObject({ requests: 1, checked: 1, capped: true }); expect(m.read).toHaveBeenCalledTimes(1);
  expect(m.updateMany.mock.calls[0][0].data.statusCheckedAt.getTime()).toBeGreaterThanOrEqual(before + 60000);
  expect(m.updateMany.mock.calls[0][0].where).not.toHaveProperty("version");
});
it("reports non-rate-limit provider failures without rotating them as successful polls", async () => {
  const error = new SwelloError("HTTP", "READ_FAILED", 500); m.read.mockRejectedValue(error);
  await expect(syncSwelloMetrics({ importMetrics: vi.fn() }, budget)).rejects.toBe(error);
  expect(m.updateMany).not.toHaveBeenCalled();
});
it("never exceeds remaining HTTP budget across candidates", async () => {
  m.findMany.mockResolvedValue([candidate, { ...candidate, id: "other" }]);
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "STALE" }) }, { ...budget, maxRequests: 1 });
  expect(m.read).toHaveBeenCalledTimes(1);
});
it("refuses a new scan when shutdown happens after discovery", async () => {
  let active = true; m.findMany.mockImplementation(async () => { active = false; return [candidate]; });
  await syncSwelloMetrics({ importMetrics: vi.fn(), shouldContinue: () => active }, budget);
  expect(m.read).not.toHaveBeenCalled();
});
it("rechecks global cooldown between candidates", async () => {
  m.findMany.mockResolvedValue([candidate, { ...candidate, id: "other" }]);
  m.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "new-cooldown" });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "STALE" }) }, budget);
  expect(m.read).toHaveBeenCalledTimes(1);
});

// ── Degraded metrics paths (contract correction 2026-09-10) ─────────────────
// A candidate that produced no measurement used to rotate exactly like one that
// produced a measurement, so "the provider sent us an unknown counter" and
// "there was nothing to do" were indistinguishable. The reason now says which.
// The unknown-vs-zero verdict itself stays in lib/swello/metrics-policy.ts,
// which preserves a measured zero and refuses an unknown one; nothing here
// substitutes a value for an absent one.
const reasonOf = () => m.updateMany.mock.calls.at(-1)![0].data.syncReason;
it("records the applied path on the row", async () => {
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "APPLIED" }) }, budget);
  expect(reasonOf()).toBe("METRICS:APPLIED");
});
it("names an absent measurement time instead of a bare refusal", async () => {
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post", stats: { views: 0, likes: 0, comments: 0 } }, metricsAsOf: null }; });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "REFUSED" }) }, budget);
  // Zeros with no envelope timestamp are an UNCONFIRMED source: metrics-policy
  // refuses them, and the row says why rather than implying a measured zero.
  expect(reasonOf()).toBe("METRICS:MEASUREMENT_TIME_ABSENT");
});
it.each([
  ["METRICS:STATS_ABSENT", null],
  ["METRICS:STATS_UNKNOWN", { views: null, likes: null, comments: null }],
])("names %s so an unknown counter is not read as nothing to do", async (reason, stats) => {
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post", stats }, metricsAsOf: "2026-09-08T01:00:00Z" }; });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "REFUSED" }) }, budget);
  expect(reasonOf()).toBe(reason);
});
it("keeps a timestamped zero as an applied measurement, not an unknown", async () => {
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post", stats: { views: 0, likes: null, comments: 2 } }, metricsAsOf: "2026-09-08T01:00:00Z" }; });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "APPLIED" }) }, budget);
  expect(reasonOf()).toBe("METRICS:APPLIED");
});
it("distinguishes an incomplete scan and a lost CAS race from an empty feed", async () => {
  m.read.mockResolvedValue({ observation: null, complete: false, requests: 0 });
  await syncSwelloMetrics({ importMetrics: vi.fn() }, budget);
  expect(reasonOf()).toBe("METRICS:SCAN_INCOMPLETE");
  m.read.mockResolvedValue({ observation: null, complete: true, requests: 0 });
  await syncSwelloMetrics({ importMetrics: vi.fn() }, budget);
  expect(reasonOf()).toBe("METRICS:NO_MATCH");
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post", stats: { views: 1, likes: 1, comments: 1 } }, metricsAsOf: "2026-09-08T01:00:00Z" }; });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "STALE" }) }, budget);
  expect(reasonOf()).toBe("METRICS:STALE");
});
it("marks the provider cooldown on the row it stopped at", async () => {
  m.read.mockImplementation(async input => { input.onRequest(); throw new SwelloError("HTTP", "READ_FAILED", 429, 60000); });
  await syncSwelloMetrics({ importMetrics: vi.fn() }, budget);
  expect(m.updateMany.mock.calls[0][0].data.syncReason).toBe("METRICS:PROVIDER_COOLDOWN");
});

// ── The reason must name what actually happened ─────────────────────────────
it("records a lost CAS race as STALE, never as a provider shape problem", async () => {
  // The comment above the precedence says a REFUSAL keeps the shape reason,
  // because "refused" alone hides whether the provider sent an unknown counter
  // or we lost a CAS race. The code did the opposite: `shape ?? imported.status`
  // let the shape win over BOTH, so a lost race was filed as the provider's
  // fault. `STALE` is a fact about us; the shape codes are facts about them.
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post", stats: { views: null, likes: null, comments: null } }, metricsAsOf: null }; });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "STALE" }) }, budget);
  expect(reasonOf()).toBe("METRICS:STALE");
  // ...and a refusal with nothing wrong in the shape still says REFUSED.
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: { id: "post", stats: { views: 1, likes: 1, comments: 1 } }, metricsAsOf: "2026-09-08T01:00:00Z" }; });
  await syncSwelloMetrics({ importMetrics: vi.fn().mockResolvedValue({ status: "REFUSED" }) }, budget);
  expect(reasonOf()).toBe("METRICS:REFUSED");
});

it("says STOPPED, not NO_MATCH, when the tick was switched off mid-flight", async () => {
  // NO_MATCH is a claim about the FEED ("the post is not in it"). A tick that
  // was shut down, or ran past its deadline, before it observed anything made
  // no such observation — and the row must not read as "nothing to do".
  let live = true;
  m.read.mockImplementation(async input => { input.onRequest(); live = false; return { requests: 1, complete: true, observation: null, metricsAsOf: null }; });
  await syncSwelloMetrics({ importMetrics: vi.fn(), shouldContinue: () => live }, budget);
  expect(reasonOf()).toBe("METRICS:STOPPED");
});

it("keeps NO_MATCH for a complete scan of a live lane that simply has no such post", async () => {
  m.read.mockImplementation(async input => { input.onRequest(); return { requests: 1, complete: true, observation: null, metricsAsOf: null }; });
  await syncSwelloMetrics({ importMetrics: vi.fn() }, budget);
  expect(reasonOf()).toBe("METRICS:NO_MATCH");
});
