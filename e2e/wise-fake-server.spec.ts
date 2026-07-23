/**
 * Self-test for `e2e/fixtures/wise-fake-server.ts` (WISE-DESIGN-SPEC.md §7.9,
 * fixture #1). Verifies the fixture itself is deterministic and shaped like
 * the real Wise endpoints `lib/payout/wise-client.ts` / `wise-payouts.ts` /
 * `wise-webhook.ts` call — WITHOUT a browser, a Next.js dev server, or a
 * database. Every test here uses plain `fetch()` (Node's global fetch) against
 * the fixture's own HTTP listener, so this file genuinely EXECUTES in this
 * environment (no browsers installed, no DB — see the executor brief) and is
 * real, run proof that the fixture behaves, independent of whether the app-side
 * journeys in `e2e/brand/wise-pay-cycle.spec.ts` can be driven end-to-end yet.
 *
 * Gated behind WISE_E2E=1 for consistency with the rest of the Wise E2E
 * surface (see that file's header) — set the flag to actually run this.
 */
import { test, expect } from "@playwright/test";
import {
  FakeWiseServer,
  businessProfile,
  personalProfile,
  usdBalance,
} from "./fixtures/wise-fake-server";
import crypto from "node:crypto";

test.skip(
  process.env.WISE_E2E !== "1",
  "WISE_E2E=1 not set — see e2e/brand/wise-pay-cycle.spec.ts header. Skipping loudly, not silently.",
);

test.describe("wise-fake-server fixture", () => {
  let server: FakeWiseServer;

  test.beforeEach(async () => {
    server = new FakeWiseServer();
    await server.listen();
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("control plane: health + reset respond", async () => {
    const health = await fetch(`${server.url}/__control/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const reset = await fetch(`${server.url}/__control/reset`, { method: "POST" });
    expect(reset.status).toBe(200);
  });

  test("GET /v2/profiles returns the configured multi-BUSINESS profile list for the matching token", async () => {
    server.setProfiles("token-multi-biz", [
      businessProfile(101, "Acme Creators LLC"),
      businessProfile(102, "Acme Studio Inc"),
    ]);

    const res = await fetch(`${server.url}/v2/profiles`, {
      headers: { Authorization: "Bearer token-multi-biz" },
    });
    expect(res.status).toBe(200);
    const profiles = await res.json();
    expect(profiles).toHaveLength(2);
    expect(profiles.map((p: { id: number }) => p.id)).toEqual([101, 102]);
    expect(profiles.every((p: { type: string }) => p.type === "BUSINESS")).toBe(true);
  });

  test("GET /v2/profiles returns a PERSONAL-only profile list distinctly (no BUSINESS profile)", async () => {
    server.setProfiles("token-personal-only", [personalProfile(55, "Jamie", "Rivera")]);

    const res = await fetch(`${server.url}/v2/profiles`, {
      headers: { Authorization: "Bearer token-personal-only" },
    });
    const profiles = await res.json();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].type).toBe("PERSONAL");
    // No BUSINESS profile at all — the exact shape `wiseResolveProfileSelection`
    // (lib/payout/wise-client.ts) rejects with "requires a business profile".
    expect(profiles.some((p: { type: string }) => p.type === "BUSINESS")).toBe(false);
  });

  test("an unrecognized token gets an empty profile list, not an error", async () => {
    const res = await fetch(`${server.url}/v2/profiles`, {
      headers: { Authorization: "Bearer never-configured" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("GET /v4/profiles/:id/balances returns the configured USD balance", async () => {
    server.setBalances(101, [usdBalance(842.5)]);
    const res = await fetch(`${server.url}/v4/profiles/101/balances?types=STANDARD`);
    expect(res.status).toBe(200);
    const balances = await res.json();
    expect(balances).toEqual([{ currency: "USD", amount: { value: 842.5, currency: "USD" } }]);
  });

  test("full happy-path payout flow: recipient -> quote -> transfer -> fund(COMPLETED)", async () => {
    const recipientRes = await fetch(`${server.url}/v1/accounts`, { method: "POST" });
    expect(recipientRes.status).toBe(200);
    const { id: recipientId } = await recipientRes.json();
    expect(typeof recipientId).toBe("number");

    const quoteRes = await fetch(`${server.url}/v3/profiles/101/quotes`, { method: "POST" });
    const quote = await quoteRes.json();
    expect(typeof quote.id).toBe("string");
    const balanceOption = quote.paymentOptions.find(
      (o: { payIn: string; payOut: string }) => o.payIn === "BALANCE" && o.payOut === "BALANCE",
    );
    expect(balanceOption?.disabled).toBe(false);

    const transferRes = await fetch(`${server.url}/v1/transfers`, {
      method: "POST",
      body: JSON.stringify({
        targetAccount: recipientId,
        quoteUuid: quote.id,
        customerTransactionId: "fixed-payment-id-hash",
      }),
    });
    const transfer = await transferRes.json();
    expect(typeof transfer.id).toBe("number");

    server.scriptNextFunding("COMPLETED");
    const fundRes = await fetch(
      `${server.url}/v3/profiles/101/transfers/${transfer.id}/payments`,
      { method: "POST", body: JSON.stringify({ type: "BALANCE" }) },
    );
    expect(fundRes.status).toBe(200);
    expect(await fundRes.json()).toEqual({ type: "BALANCE", status: "COMPLETED" });

    const statusRes = await fetch(`${server.url}/v1/transfers/${transfer.id}`);
    expect((await statusRes.json()).status).toBe("outgoing_payment_sent");
  });

  test("transfer creation is idempotent by customerTransactionId (retry never doubles the transfer)", async () => {
    const first = await fetch(`${server.url}/v1/transfers`, {
      method: "POST",
      body: JSON.stringify({ customerTransactionId: "same-payment-id" }),
    });
    const firstBody = await first.json();

    const retry = await fetch(`${server.url}/v1/transfers`, {
      method: "POST",
      body: JSON.stringify({ customerTransactionId: "same-payment-id" }),
    });
    const retryBody = await retry.json();

    expect(retryBody.id).toBe(firstBody.id);
  });

  test("fund() scripted REJECTED returns a definitive business-status rejection with errorCode", async () => {
    server.scriptNextFunding("REJECTED", "transfer.insufficient_funds");
    const res = await fetch(`${server.url}/v3/profiles/101/transfers/999/payments`, {
      method: "POST",
    });
    expect(res.status).toBe(200); // Real Wise: REJECTED is still HTTP 200 (G3/F4 in wise-payouts.ts).
    expect(await res.json()).toEqual({
      type: "BALANCE",
      status: "REJECTED",
      errorCode: "transfer.insufficient_funds",
    });
  });

  test("fund() scripted AMBIGUOUS returns a non-2xx with no business status (indeterminate, never guessed FAILED)", async () => {
    server.scriptNextFunding("AMBIGUOUS");
    const res = await fetch(`${server.url}/v3/profiles/101/transfers/999/payments`, {
      method: "POST",
    });
    expect(res.ok).toBe(false);
    const body = await res.json();
    expect(body.status).toBeUndefined();
  });

  test("unconsumed funding calls fall back to the default (COMPLETED) so unrelated tests stay green", async () => {
    const res = await fetch(`${server.url}/v3/profiles/101/transfers/1/payments`, {
      method: "POST",
    });
    expect(await res.json()).toMatchObject({ status: "COMPLETED" });
  });

  test("GET /public-keys/notifications/{live,sandbox} serves PEM key material, and signed webhook bodies verify against it", async () => {
    const liveKeyRes = await fetch(`${server.url}/public-keys/notifications/live`);
    const sandboxKeyRes = await fetch(`${server.url}/public-keys/notifications/sandbox`);
    expect(liveKeyRes.status).toBe(200);
    expect(sandboxKeyRes.status).toBe(200);
    const pem = await sandboxKeyRes.text();
    expect(pem).toMatch(/-----BEGIN PUBLIC KEY-----/);
    expect(pem).toMatch(/-----END PUBLIC KEY-----/);

    const rawBody = JSON.stringify({
      data: { resource: { id: 12345, type: "transfer" }, current_state: "outgoing_payment_sent" },
    });
    const signature = server.signWebhookPayload(rawBody);

    // Verify with the SAME algorithm lib/payout/wise-webhook.ts's
    // verifyWiseSignature uses (RSA-SHA256, base64) — proves a real app
    // instance would accept this signed body.
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(rawBody);
    verifier.end();
    expect(verifier.verify(pem, signature, "base64")).toBe(true);

    // A tampered body must NOT verify.
    const tamperedVerifier = crypto.createVerify("RSA-SHA256");
    tamperedVerifier.update(rawBody.replace("outgoing_payment_sent", "funds_refunded"));
    tamperedVerifier.end();
    expect(tamperedVerifier.verify(pem, signature, "base64")).toBe(false);
  });

  test("request log + countRequests track calls for assertions like 'exactly one fund() call'", async () => {
    await fetch(`${server.url}/v1/accounts`, { method: "POST" });
    await fetch(`${server.url}/v1/accounts`, { method: "POST" });
    await fetch(`${server.url}/v2/profiles`);

    expect(server.countRequests("/v1/accounts")).toBe(2);
    expect(server.countRequests("/v2/profiles")).toBe(1);
    expect(server.getRequestLog().length).toBeGreaterThanOrEqual(3);
  });

  test("reset() clears profiles, balances, transfer state, and the request log", async () => {
    server.setProfiles("t", [businessProfile(1, "X")]);
    server.setBalances(1, [usdBalance(10)]);
    await fetch(`${server.url}/v2/profiles`, { headers: { Authorization: "Bearer t" } });

    server.reset();
    // Assert the log is empty immediately after reset() — BEFORE issuing any
    // further requests, since even the verification fetch below adds its own
    // entry (the log records every request, including ones made to verify
    // the reset itself).
    expect(server.getRequestLog()).toHaveLength(0);

    const profilesRes = await fetch(`${server.url}/v2/profiles`, {
      headers: { Authorization: "Bearer t" },
    });
    expect(await profilesRes.json()).toEqual([]);
  });

  test("control-plane HTTP endpoints (for a cross-process configurer) mirror the direct methods", async () => {
    const setProfiles = await fetch(`${server.url}/__control/profiles`, {
      method: "POST",
      body: JSON.stringify({ token: "http-token", profiles: [businessProfile(7, "Via HTTP")] }),
    });
    expect(setProfiles.status).toBe(200);

    const profilesRes = await fetch(`${server.url}/v2/profiles`, {
      headers: { Authorization: "Bearer http-token" },
    });
    expect(await profilesRes.json()).toEqual([businessProfile(7, "Via HTTP")]);

    const setBalances = await fetch(`${server.url}/__control/balances`, {
      method: "POST",
      body: JSON.stringify({ profileId: 7, balances: [usdBalance(300)] }),
    });
    expect(setBalances.status).toBe(200);

    const balancesRes = await fetch(`${server.url}/v4/profiles/7/balances`);
    expect(await balancesRes.json()).toEqual([usdBalance(300)]);

    const scriptFunding = await fetch(`${server.url}/__control/script-funding`, {
      method: "POST",
      body: JSON.stringify({ outcome: "REJECTED", errorCode: "transfer.rejected" }),
    });
    expect(scriptFunding.status).toBe(200);

    const fundRes = await fetch(`${server.url}/v3/profiles/7/transfers/1/payments`, {
      method: "POST",
    });
    expect(await fundRes.json()).toMatchObject({
      status: "REJECTED",
      errorCode: "transfer.rejected",
    });

    const logRes = await fetch(`${server.url}/__control/log`);
    expect(Array.isArray(await logRes.json())).toBe(true);
  });
});
