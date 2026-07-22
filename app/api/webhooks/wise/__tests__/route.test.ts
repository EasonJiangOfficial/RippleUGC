/**
 * Route contract for POST /api/webhooks/wise.
 *
 * - missing / genuinely-invalid signature            → 401 (handler never runs)
 * - key-fetch INFRA failure (verifyWiseWebhook infra) → 503 (retryable; handler never runs)
 * - valid signature + malformed JSON                  → 400 (handler never runs)
 * - valid signature + handler resolves                → 200
 * - valid signature + handler THROWS (infra/DB)       → 500 (Wise redelivers)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerify = vi.hoisted(() => vi.fn());
const mockHandle = vi.hoisted(() => vi.fn());

vi.mock("@/lib/payout/wise-webhook", () => ({
  verifyWiseWebhook: (...a: unknown[]) => mockVerify(...a),
  handleWiseWebhookEvent: (...a: unknown[]) => mockHandle(...a),
}));

import { POST } from "@/app/api/webhooks/wise/route";

function req(body: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/webhooks/wise", {
    method: "POST",
    headers: { "x-signature-sha256": "sig", "x-delivery-id": "d-1", ...headers },
    body,
  });
}

const validBody = JSON.stringify({
  event_type: "transfers#state-change",
  data: { resource: { id: 1 }, current_state: "outgoing_payment_sent" },
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/webhooks/wise", () => {
  it("missing signature → 401, handler never runs", async () => {
    const res = await POST(req(validBody, { "x-signature-sha256": "" }));
    expect(res.status).toBe(401);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("invalid signature → 401, handler never runs", async () => {
    mockVerify.mockResolvedValue({ status: "invalid" });
    const res = await POST(req(validBody));
    expect(res.status).toBe(401);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("G9(3): key-fetch INFRA failure → 503 (retryable), handler never runs", async () => {
    mockVerify.mockResolvedValue({
      status: "infra_error",
      detail: "unexpected status 429",
    });
    const res = await POST(req(validBody));
    // 5xx — Wise redelivers. A 401 here would LOSE the event to a transient outage.
    expect(res.status).toBe(503);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("valid signature + malformed JSON → 400, handler never runs", async () => {
    mockVerify.mockResolvedValue({ status: "valid" });
    const res = await POST(req("not-json"));
    expect(res.status).toBe(400);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("valid signature + non-object payload → 400, handler never runs", async () => {
    mockVerify.mockResolvedValue({ status: "valid" });
    const res = await POST(req(JSON.stringify({ nope: true })));
    expect(res.status).toBe(400);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("valid signature + handler resolves (success / business no-op) → 200", async () => {
    mockVerify.mockResolvedValue({ status: "valid" });
    mockHandle.mockResolvedValue(undefined);
    const res = await POST(req(validBody));
    expect(res.status).toBe(200);
    // The handler is AWAITED (not fire-and-forget) before responding.
    expect(mockHandle).toHaveBeenCalledTimes(1);
  });

  it("valid signature + handler THROWS (infra/DB failure) → 500 so Wise redelivers", async () => {
    mockVerify.mockResolvedValue({ status: "valid" });
    mockHandle.mockRejectedValue(new Error("db down"));
    const res = await POST(req(validBody));
    expect(res.status).toBe(500);
  });
});
