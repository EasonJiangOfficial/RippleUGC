/**
 * Codex G6(F6): the Wise webhook route must AWAIT the handler and map its outcome —
 * a business no-op returns 200, an infra/DB failure returns 500 (so Wise redelivers),
 * and signature failures keep their 401.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerify = vi.hoisted(() => vi.fn());
const mockHandle = vi.hoisted(() => vi.fn());

vi.mock("@/lib/payout/wise-webhook", () => ({
  verifyWiseSignatureAsync: (...a: unknown[]) => mockVerify(...a),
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
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("invalid signature → 401, handler never runs", async () => {
    mockVerify.mockResolvedValue(false);
    const res = await POST(req(validBody));
    expect(res.status).toBe(401);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("valid signature + malformed JSON → 400, handler never runs", async () => {
    mockVerify.mockResolvedValue(true);
    const res = await POST(req("not-json"));
    expect(res.status).toBe(400);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it("valid signature + handler resolves (success / business no-op) → 200", async () => {
    mockVerify.mockResolvedValue(true);
    mockHandle.mockResolvedValue(undefined);
    const res = await POST(req(validBody));
    expect(res.status).toBe(200);
    // The handler is AWAITED (not fire-and-forget) before responding.
    expect(mockHandle).toHaveBeenCalledTimes(1);
  });

  it("valid signature + handler THROWS (infra/DB failure) → 500 so Wise redelivers", async () => {
    mockVerify.mockResolvedValue(true);
    mockHandle.mockRejectedValue(new Error("db down"));
    const res = await POST(req(validBody));
    expect(res.status).toBe(500);
  });
});
