import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const check = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/legacy-paid-migration", () => ({ legacyResubscribeDirectEligibility: check }));
import { POST } from "../route";
import { signLegacyEligibility } from "@/lib/auth/legacy-resubscribe-request";
const input = { messageKey: "legacy-resubscribe:user1:sub_old:2000", to: "payer@example.test" };
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("NEXTAUTH_SECRET", "test-shared-secret-for-worker"); check.mockResolvedValue(true); });
afterEach(() => vi.unstubAllEnvs());
function request(body = JSON.stringify(input), timestamp = String(Math.floor(Date.now() / 1000)), signed = true) {
 return new NextRequest("https://www.rippleugc.com/api/internal/legacy-resubscribe-eligibility", { method: "POST", body, headers: signed ? { "content-type": "application/json", "x-ripple-timestamp": timestamp, "x-ripple-signature": signLegacyEligibility(body, timestamp) } : { cookie: "next-auth.session-token=not-service-auth" } });
}
describe("read-only worker eligibility endpoint", () => {
 it("rejects missing auth, cookie-only auth, wrong signature and expired timestamp before eligibility/network", async () => {
  expect((await POST(request(undefined, undefined, false))).status).toBe(401);
  const wrong = request(); wrong.headers.set("x-ripple-signature", "0".repeat(64));
  expect((await POST(wrong)).status).toBe(401);
  expect((await POST(request(undefined, String(Math.floor(Date.now() / 1000) - 301)))).status).toBe(401);
  expect(check).not.toHaveBeenCalled();
 });
 it("returns only the boolean, read-only and uncached", async () => {
  const response = await POST(request());
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ eligible: true });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(check).toHaveBeenCalledWith(input.messageKey, input.to);
 });
 it("rejects extra fields, malformed keys, malformed JSON and oversized signed payloads", async () => {
  for (const body of [JSON.stringify({ ...input, userId: "other" }), JSON.stringify({ ...input, messageKey: "other" }), "{", "x".repeat(2049)]) expect((await POST(request(body))).status).toBe(400);
  expect(check).not.toHaveBeenCalled();
 });
 it("does not turn transient Stripe errors into ineligible verdicts", async () => {
  check.mockRejectedValue(new Error("do not expose customer details"));
  const response = await POST(request()); expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("customer");
 });
});
