/**
 * The guard and the stub must agree on ONE list of service names.
 *
 * They did not. The guard rewrote `oauth2.googleapis.com`/`accounts.google.com`
 * onto `/google-oauth`, `www.googleapis.com` onto `/googleapis` and
 * `email*.amazonaws.com` onto `/ses`; the stub served `/oauth` and had neither
 * of the other two. Every Google access-token refresh (the Sheets handoff
 * writer, the Drive paths), every Drive/YouTube Data API call and the SES email
 * failover answered:
 *
 *   404 {"error":"QA stub has no service \"google-oauth\" — …"}
 *
 * Loud, but a whole lane could not be exercised end to end. This test boots the
 * REAL stub and proves every host the guard is willing to rewrite lands on a
 * real answer, so the two lists cannot drift apart again silently.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { createQaStubServer, QA_STUB_SERVICES } from "../server.mjs";

process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = "1";
const require_ = createRequire(import.meta.url);
const guard = require_("../../guard/qa-preflight.cjs") as typeof import("../../guard/qa-preflight.cjs");

let server: ReturnType<typeof createQaStubServer>;
let base = "";

beforeAll(async () => {
  server = createQaStubServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  // node's fetch keeps connections alive; without this close() never resolves.
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
});

describe("every host the guard rewrites reaches a stubbed service", () => {
  it("the guard's service list is a subset of the stub's", () => {
    expect(guard.KNOWN_SERVICES.length).toBeGreaterThan(0);
    const missing = ([...guard.KNOWN_SERVICES] as string[]).filter(
      (s) => !QA_STUB_SERVICES.includes(s),
    );
    expect(missing).toEqual([]);
  });

  it.each([...guard.KNOWN_SERVICES] as string[])('"%s" does not answer the stub\'s "no service" 404', async (service) => {
    const res = await fetch(`${base}/${service}/`, { method: "POST" });
    const text = await res.text();
    expect(text).not.toMatch(/QA stub has no service/);
  });

  // The three that were actually broken, at the paths the app really calls.
  it.each([
    ["POST", "/google-oauth/token"],
    ["GET", "/googleapis/drive/v3/files"],
    ["GET", "/googleapis/youtube/v3/videos?id=x"],
    ["POST", "/ses/"],
  ])("%s %s answers", async (method, p) => {
    const res = await fetch(`${base}${p}`, { method });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toMatch(/QA stub has no service/);
  });

  it("rewrites the real hosts onto names the stub serves", () => {
    for (const host of [
      "oauth2.googleapis.com",
      "accounts.google.com",
      "www.googleapis.com",
      "email.us-east-1.amazonaws.com",
      "sheets.googleapis.com",
      "api.stripe.com",
    ]) {
      const service = guard.stubServiceFor(host);
      expect(service, `${host} must rewrite somewhere`).toBeTruthy();
      expect(QA_STUB_SERVICES, `${host} -> ${service}`).toContain(service as string);
    }
  });
});
