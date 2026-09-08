import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { canonicalSwelloRequest, swelloRecoveryPolicy, SWELLO_REPLAY_WINDOW_MS } from "../operation-journal";
const now = new Date("2026-09-07T12:00:00Z");
describe("immutable Swello request identity", () => {
  it("canonicalizes key order without changing target order or values", () => {
    expect(canonicalSwelloRequest({ b: 2, a: { y: 2, x: 1 } })).toBe(canonicalSwelloRequest({ a: { x: 1, y: 2 }, b: 2 }));
    expect(canonicalSwelloRequest({ accounts: [1, 2] })).not.toBe(canonicalSwelloRequest({ accounts: [2, 1] }));
  });
  it.each([undefined, NaN, Infinity, new Date(), { omitted: undefined }, [,,], { bigint: BigInt(1) }])("rejects lossy request %s", value => {
    expect(() => canonicalSwelloRequest(value)).toThrow("INVALID_INPUT");
  });
  it("rejects circular and oversized bodies", () => {
    const body: Record<string, unknown> = {}; body.self = body;
    expect(() => canonicalSwelloRequest(body)).toThrow("INVALID_INPUT");
    expect(() => canonicalSwelloRequest({ text: "x".repeat(65_536) })).toThrow("INVALID_INPUT");
  });
});
describe("attempt certainty and the exact 30-day boundary", () => {
  it("allows only the first durable intent to dispatch", () => {
    expect(swelloRecoveryPolicy({ state: "INTENT", firstAttemptAt: null, leaseExpiresAt: null }, now)).toBe("FIRST_ATTEMPT");
    expect(swelloRecoveryPolicy({ state: "ATTEMPTING", firstAttemptAt: now, leaseExpiresAt: new Date(+now + 1) }, now)).toBe("IN_FLIGHT");
    expect(swelloRecoveryPolicy({ state: "ATTEMPTING", firstAttemptAt: now, leaseExpiresAt: now }, now)).toBe("RECONCILE");
  });
  it("never re-posts unknown work even before key expiry", () => {
    const operation = { state: "UNKNOWN", firstAttemptAt: now, leaseExpiresAt: now };
    expect(swelloRecoveryPolicy(operation, new Date(+now + SWELLO_REPLAY_WINDOW_MS - 1))).toBe("RECONCILE");
    expect(swelloRecoveryPolicy(operation, new Date(+now + SWELLO_REPLAY_WINDOW_MS))).toBe("RECONCILE_EXPIRED");
    expect(swelloRecoveryPolicy({ ...operation, firstAttemptAt: null }, now)).toBe("RECONCILE_EXPIRED");
  });
  it.each(["REFUSED", "RECEIPT_CONFIRMED", "CONFIRMATION_REQUIRED"])("keeps %s terminal", state => {
    expect(swelloRecoveryPolicy({ state, firstAttemptAt: now, leaseExpiresAt: now }, now)).toBe("TERMINAL");
  });
});
