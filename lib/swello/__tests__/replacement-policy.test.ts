/**
 * lib/swello/__tests__/replacement-policy.test.ts
 *
 * The pure halves of this lane's two gates, decidable without a database:
 * when a replacement grant is worth nothing, when a revision ended torn, and
 * which post statuses put every remote mutation out of reach.
 *
 * ⚠️ These functions are NEW in this commit, so "prove it fails against the
 * pre-fix code" can only mean "it did not exist". The BEHAVIOURAL proofs against
 * the old files are in `replacement-gate.test.ts` and
 * `mutation-revision-and-divergence.test.ts`, which call only pre-existing
 * entry points.
 */
import { describe, expect, it } from "vitest";
import {
  evaluateSwelloReplacementGrant,
  evaluateSwelloRevisionOutcome,
  SWELLO_REPLACEMENT_AUTHORIZATION_TTL_MS,
  SWELLO_REMOTE_CLOSED_POST_STATUSES,
  swelloRemoteMutationClosed,
} from "../post-mutation-policy";
import { parseSwelloReplacementGrantBody, swelloReplacementFingerprint, swelloExpiredLeaseState } from "../operation-journal";

const now = new Date("2026-09-10T12:00:00.000Z");
const live = { state: "REPLACE_AUTHORIZED", fingerprint: "abc", expiresAt: new Date(+now + 60_000) };

describe("a replacement grant is usable in exactly one shape", () => {
  it("is usable when it is live, unspent and still describes the journal", () => {
    expect(evaluateSwelloReplacementGrant({ grant: live, fingerprint: "abc", now })).toEqual({ usable: true });
  });
  it.each([
    { name: "there is no grant at all", grant: null, reason: "NOT_AUTHORIZED" },
    { name: "the grant was already spent", grant: { ...live, state: "REPLACE_CONSUMED" }, reason: "CONSUMED" },
    { name: "the grant was swept as expired", grant: { ...live, state: "REPLACE_EXPIRED" }, reason: "NOT_AUTHORIZED" },
    { name: "the expiry has passed", grant: { ...live, expiresAt: new Date(+now - 1) }, reason: "EXPIRED" },
    { name: "the expiry is exactly now", grant: { ...live, expiresAt: now }, reason: "EXPIRED" },
    { name: "there is NO expiry stamp", grant: { ...live, expiresAt: null }, reason: "EXPIRED" },
    { name: "the journal moved under it", grant: { ...live, fingerprint: "other" }, reason: "STATE_MOVED" },
  ])("refuses when $name", ({ grant, reason }) => {
    expect(evaluateSwelloReplacementGrant({ grant, fingerprint: "abc", now })).toEqual({ usable: false, reason });
  });
  it("refuses a caller that cannot even name the state it is claiming against", () => {
    expect(() => evaluateSwelloReplacementGrant({ grant: live, fingerprint: "  ", now })).toThrow("INVALID_INPUT");
    expect(() => evaluateSwelloReplacementGrant({ grant: live, fingerprint: "abc", now: new Date("nope") })).toThrow("INVALID_INPUT");
  });
  it("expires in minutes, not hours — a stale readback is not evidence", () => {
    expect(SWELLO_REPLACEMENT_AUTHORIZATION_TTL_MS).toBe(5 * 60 * 1000);
  });
});

describe("the fingerprint is the state the readbacks were taken against", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: "op-1", action: "SCHEDULE", revision: 1, state: "RECEIPT_CONFIRMED", version: 3,
    remoteContentId: 9001, remotePostId: "instagram_9001", ...over,
  });
  it("is stable under row ORDER, because a query's order is not state", () => {
    const rows = [row(), row({ id: "op-2", remotePostId: "tiktok_9002" })];
    expect(swelloReplacementFingerprint(rows)).toBe(swelloReplacementFingerprint([...rows].reverse()));
  });
  it.each(["state", "version", "remoteContentId", "remotePostId", "revision"])("changes when %s moves", field => {
    expect(swelloReplacementFingerprint([row({ [field]: field === "state" ? "UNKNOWN" : 99 })]))
      .not.toBe(swelloReplacementFingerprint([row()]));
  });
  it("ignores rows the authorization says nothing about", () => {
    // The grant rows themselves, and any future action, are not part of the
    // claim "every sibling's cancellation is confirmed".
    expect(swelloReplacementFingerprint([row(), row({ id: "grant", action: "REPLACE", state: "REPLACE_AUTHORIZED" })]))
      .toBe(swelloReplacementFingerprint([row()]));
  });
  it("refuses to fingerprint nothing at all", () => {
    expect(() => swelloReplacementFingerprint([])).toThrow("INVALID_INPUT");
    expect(() => swelloReplacementFingerprint([row({ action: "REPLACE" })])).toThrow("INVALID_INPUT");
  });
});

describe("a grant body that is not a grant authorizes nothing", () => {
  const body = { kind: "ripple-swello-replacement-grant-v1", fingerprint: "abc", confirmed: ["instagram_9001"], scheduleOperationId: "op-1" };
  it("reads a well-formed body back", () => {
    expect(parseSwelloReplacementGrantBody(body)).toEqual(body);
  });
  it.each([
    null, undefined, "grant", [body],
    { ...body, kind: "something-else" },
    { ...body, fingerprint: "   " },
    { ...body, confirmed: "instagram_9001" },
    { ...body, confirmed: ["  "] },
    { ...body, scheduleOperationId: "" },
  ])("refuses %j", value => expect(parseSwelloReplacementGrantBody(value)).toBeNull());
});

describe("a revision's outcome", () => {
  const rows = (...states: string[]) => states.map((state, index) => ({ id: `row-${index}`, state }));
  it("is IN_FLIGHT while any sibling has no verdict", () => {
    expect(evaluateSwelloRevisionOutcome(rows("RECEIPT_CONFIRMED", "PATCH_UNKNOWN"))).toBe("IN_FLIGHT");
  });
  it("is APPLIED only when every sibling confirmed", () => {
    expect(evaluateSwelloRevisionOutcome(rows("RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"))).toBe("APPLIED");
  });
  it("is DIVERGED when the siblings reached DIFFERENT verdicts", () => {
    expect(evaluateSwelloRevisionOutcome(rows("RECEIPT_CONFIRMED", "REFUSED"))).toBe("DIVERGED");
    expect(evaluateSwelloRevisionOutcome(rows("REFUSED", "RECEIPT_CONFIRMED"))).toBe("DIVERGED");
  });
  it("is DIVERGED, not APPLIED, when every sibling was refused", () => {
    expect(evaluateSwelloRevisionOutcome(rows("REFUSED", "REFUSED"))).toBe("DIVERGED");
  });
  it("treats an EMPTY set as IN_FLIGHT, never as applied", () => {
    // `[].every(...)` is `true`; a caller that lost its rows must not be told
    // the revision landed.
    expect(evaluateSwelloRevisionOutcome([])).toBe("IN_FLIGHT");
  });
  it("refuses a set that names the same row twice", () => {
    expect(() => evaluateSwelloRevisionOutcome([{ id: "a", state: "REFUSED" }, { id: "a", state: "RECEIPT_CONFIRMED" }])).toThrow("AMBIGUOUS_SIBLINGS");
  });
});

describe("a post the publishing pipeline has taken", () => {
  it.each(["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"])("closes every remote mutation for a %s post", status => {
    expect(swelloRemoteMutationClosed(status)).toBe(true);
  });
  it.each(["SCHEDULED", "CANCELLED", "FAILED", "PENDING_APPROVAL", "REJECTED"])("leaves a %s post reachable", status => {
    // CANCELLED especially: cancellation is idempotent and replays its own
    // refund, so closing it would strand credits.
    expect(swelloRemoteMutationClosed(status)).toBe(false);
  });
  it.each([null, undefined, 3, {}])("treats a non-status %j as open rather than guessing", value => {
    expect(swelloRemoteMutationClosed(value)).toBe(false);
  });
  it("names exactly the three published statuses", () => {
    expect([...SWELLO_REMOTE_CLOSED_POST_STATUSES].sort()).toEqual(["PARTIALLY_PUBLISHED", "PUBLISHED", "PUBLISHING"]);
  });
});

describe("one row, one lease rule", () => {
  it.each([
    ["SCHEDULE", "ATTEMPTING", "UNKNOWN"],
    ["PATCH", "PATCH_ATTEMPTING", "PATCH_UNKNOWN"],
    ["CANCEL", "CANCEL_ATTEMPTING", "CANCEL_UNKNOWN"],
    ["REPLACE", "REPLACE_AUTHORIZED", "REPLACE_EXPIRED"],
  ])("%s in %s expires to %s", (action, state, expired) => {
    expect(swelloExpiredLeaseState(action, state)).toBe(expired);
  });
  it.each([
    ["SCHEDULE", "PATCH_ATTEMPTING"], ["PATCH", "ATTEMPTING"], ["CANCEL", "ATTEMPTING"],
    ["SCHEDULE", "INTENT"], ["REPLACE", "REPLACE_CONSUMED"], ["FUTURE", "ATTEMPTING"],
  ])("%s in %s is not an expirable lease", (action, state) => {
    expect(swelloExpiredLeaseState(action, state)).toBeNull();
  });
});
