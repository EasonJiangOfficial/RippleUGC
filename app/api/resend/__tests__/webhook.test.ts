/**
 * Tests for app/api/resend/webhook/route.ts — Resend delivery webhook
 * (post-mortem #13).
 *
 * Covers:
 *   - email.bounced → User.emailDeliveryStatus = "bounced" + outbox row
 *     flipped to FAILED
 *   - email.complained → emailDeliveryStatus = "complained"
 *   - invalid signature → 401, no DB writes
 *   - unknown event type → 200, no DB writes (Resend may add new events)
 *   - User not found → 200 (no crash; updateMany returns 0 rows silently)
 *   - codex revision: lowercased email lookup
 *   - #35: stale svix-timestamp (outside the 5 min Svix tolerance window) →
 *     401 replay-protection rejection; a fresh one is still accepted
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHmac } from "crypto";

const TEST_SECRET = "whsec_dGVzdC1zZWNyZXQtZm9yLXJlc2VuZA=="; // base64("test-secret-for-resend")

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    emailOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn().mockResolvedValue(undefined),
  }),
);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_WEBHOOK_SECRET = TEST_SECRET;
});

interface BuildOpts {
  id?: string;
  timestamp?: string;
  /** Override the secret used for signing (to simulate a wrong-key sender). */
  signingSecret?: string;
}

function buildSignedRequest(
  payload: unknown,
  opts: BuildOpts = {},
): Request {
  const body = JSON.stringify(payload);
  const id = opts.id ?? "msg_test_1";
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const secret = opts.signingSecret ?? TEST_SECRET;

  const secretBuf = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf-8");
  const signedPayload = `${id}.${timestamp}.${body}`;
  const sig = createHmac("sha256", secretBuf)
    .update(signedPayload)
    .digest("base64");

  return new Request("http://localhost/api/resend/webhook", {
    method: "POST",
    headers: {
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${sig}`,
      "content-type": "application/json",
    },
    body,
  });
}

// Importing the route module after the mocks above.
async function postWebhook(req: Request): Promise<Response> {
  const { POST } = await import("../webhook/route");
  // Cast to NextRequest signature — Next's NextRequest extends Request.
  return POST(req as unknown as import("next/server").NextRequest);
}

describe("Resend webhook route", () => {
  it("bounce event → user marked emailDeliveryStatus='bounced'", async () => {
    const req = buildSignedRequest({
      type: "email.bounced",
      data: { email_id: "resend-id-1", to: "bouncer@example.com" },
    });

    const res = await postWebhook(req);

    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { email: "bouncer@example.com" },
      data: expect.objectContaining({
        emailDeliveryStatus: "bounced",
      }),
    });
    expect(prismaMock.emailOutbox.updateMany).toHaveBeenCalledWith({
      where: { providerMessageId: "resend-id-1" },
      data: expect.objectContaining({ status: "FAILED" }),
    });
  });

  it("complaint event → user marked emailDeliveryStatus='complained'", async () => {
    const req = buildSignedRequest({
      type: "email.complained",
      data: { email_id: "resend-id-2", to: "spammer@example.com" },
    });

    const res = await postWebhook(req);

    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { email: "spammer@example.com" },
      data: expect.objectContaining({
        emailDeliveryStatus: "complained",
      }),
    });
  });

  it("invalid signature → 401, no DB writes", async () => {
    const req = buildSignedRequest(
      { type: "email.bounced", data: { email_id: "x", to: "u@example.com" } },
      { signingSecret: "whsec_d3Jvbmctc2VjcmV0LWZvci10ZXN0aW5n" }, // base64 "wrong-secret-for-testing"
    );

    const res = await postWebhook(req);

    expect(res.status).toBe(401);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.updateMany).not.toHaveBeenCalled();
  });

  it("missing signature headers → 401", async () => {
    const body = JSON.stringify({
      type: "email.bounced",
      data: { email_id: "x", to: "u@example.com" },
    });
    const req = new Request("http://localhost/api/resend/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });

    const res = await postWebhook(req);

    expect(res.status).toBe(401);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });

  it("unknown event type → 200 (no DB writes)", async () => {
    const req = buildSignedRequest({
      type: "email.unknown.future_event",
      data: { email_id: "z", to: "u@example.com" },
    });

    const res = await postWebhook(req);

    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.updateMany).not.toHaveBeenCalled();
  });

  it("user not found → 200 (updateMany silently no-ops)", async () => {
    // updateMany never throws when 0 rows match — it returns { count: 0 }.
    prismaMock.user.updateMany.mockResolvedValueOnce({ count: 0 });

    const req = buildSignedRequest({
      type: "email.bounced",
      data: { email_id: "x", to: "ghost@example.com" },
    });

    const res = await postWebhook(req);
    expect(res.status).toBe(200);
  });

  it("lowercases recipient before User lookup (codex revision of #13)", async () => {
    const req = buildSignedRequest({
      type: "email.bounced",
      data: { email_id: "id", to: "Mixed.Case@Example.COM" },
    });

    const res = await postWebhook(req);

    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { email: "mixed.case@example.com" },
      data: expect.objectContaining({
        emailDeliveryStatus: "bounced",
      }),
    });
  });

  it("stale svix-timestamp (10 min old) → 401, no DB writes (replay protection, #35)", async () => {
    const staleTimestamp = (Math.floor(Date.now() / 1000) - 10 * 60).toString();
    const req = buildSignedRequest(
      { type: "email.bounced", data: { email_id: "x", to: "u@example.com" } },
      { timestamp: staleTimestamp },
    );

    const res = await postWebhook(req);

    expect(res.status).toBe(401);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.updateMany).not.toHaveBeenCalled();
  });

  it("fresh svix-timestamp (well within the 5 min window) → 200, processes normally", async () => {
    const freshTimestamp = (Math.floor(Date.now() / 1000) - 60).toString();
    const req = buildSignedRequest(
      { type: "email.bounced", data: { email_id: "x", to: "u@example.com" } },
      { timestamp: freshTimestamp },
    );

    const res = await postWebhook(req);

    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { email: "u@example.com" },
      data: expect.objectContaining({ emailDeliveryStatus: "bounced" }),
    });
  });

  it("delivered event → 200, no DB writes (no-op success)", async () => {
    const req = buildSignedRequest({
      type: "email.delivered",
      data: { email_id: "z", to: "u@example.com" },
    });

    const res = await postWebhook(req);

    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });
});
