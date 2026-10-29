import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signLegacyEligibility, verifyLegacyEligibility, fetchLegacyEligibility } from "../legacy-resubscribe-request";
beforeEach(() => { vi.stubEnv("NEXTAUTH_SECRET", "test-shared-secret-for-worker"); vi.stubEnv("NEXTAUTH_URL", "https://www.rippleugc.com"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("signed read-only worker request", () => {
 it("authenticates exact body/domain and bounded timestamp", () => {
  const signature = signLegacyEligibility("{}", "1000");
  expect(verifyLegacyEligibility("{}", "1000", signature, 1000)).toBe(true);
  expect(verifyLegacyEligibility('{"changed":true}', "1000", signature, 1000)).toBe(false);
  expect(verifyLegacyEligibility("{}", "1000", signature, 1301)).toBe(false);
  expect(verifyLegacyEligibility("{}", "1000", signature, 699)).toBe(false);
  expect(verifyLegacyEligibility("{}", "1000", "short", 1000)).toBe(false);
  vi.stubEnv("NEXTAUTH_SECRET", "other-secret");
  expect(verifyLegacyEligibility("{}", "1000", signature, 1000)).toBe(false);
 });
 it("does not call network without configured auth or secure origin", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); vi.stubEnv("NEXTAUTH_SECRET", "");
  await expect(fetchLegacyEligibility("key", "payer@example.test")).rejects.toThrow();
  vi.stubEnv("NEXTAUTH_SECRET", "shared-secret"); vi.stubEnv("NEXTAUTH_URL", "http://evil.example");
  await expect(fetchLegacyEligibility("key", "payer@example.test")).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
 });
 it("allows HTTP only for a guarded QA loopback origin", async () => {
  vi.stubEnv("NEXTAUTH_URL", "http://127.0.0.1:3100");
  const fetch = vi.fn().mockResolvedValue(new Response('{"eligible":false}', { status: 200 })); vi.stubGlobal("fetch", fetch);
  expect(await fetchLegacyEligibility("key", "payer@example.test")).toBe(false);
  expect(fetch.mock.calls[0][0]).toContain("http://127.0.0.1:3100/");
 });
 it("signs POST and accepts only strict successful boolean response", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('{"eligible":true}', { status: 200 })); vi.stubGlobal("fetch", fetch);
  expect(await fetchLegacyEligibility("legacy-resubscribe:u:sub_old:2000", "payer@example.test")).toBe(true);
  expect(fetch.mock.calls[0][0]).toBe("https://www.rippleugc.com/api/internal/legacy-resubscribe-eligibility");
  const request = fetch.mock.calls[0][1]; expect(request.method).toBe("POST"); expect(request.redirect).toBe("error");
  expect(verifyLegacyEligibility(request.body, request.headers["x-ripple-timestamp"], request.headers["x-ripple-signature"])).toBe(true);
  fetch.mockResolvedValue(new Response('{"eligible":"yes"}', { status: 200 }));
  await expect(fetchLegacyEligibility("key", "payer@example.test")).rejects.toThrow();
  fetch.mockResolvedValue(new Response("failure", { status: 503 }));
  await expect(fetchLegacyEligibility("key", "payer@example.test")).rejects.toThrow();
 });
});
