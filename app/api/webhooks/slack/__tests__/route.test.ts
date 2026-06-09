/**
 * Slack webhook route tests.
 *
 * Uses the REAL HMAC verifier (computing a genuine v0= signature) so a tampered
 * signature genuinely 401s. handleApprovalDecision is mocked to assert it's
 * called with (postId, "SLACK", decision, decidedBy, decidedByName).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "crypto";
import { NextRequest } from "next/server";

const handleApprovalDecision = vi.fn();
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...args: unknown[]) => handleApprovalDecision(...args),
}));

import { POST } from "../route";

const SIGNING_SECRET = "test-slack-signing-secret";

function sign(ts: string, body: string): string {
  return "v0=" + createHmac("sha256", SIGNING_SECRET).update(`v0:${ts}:${body}`).digest("hex");
}

function slackRequest(
  body: string,
  opts?: { ts?: string; badSig?: boolean; noSig?: boolean },
): NextRequest {
  const ts = opts?.ts ?? Math.floor(Date.now() / 1000).toString();
  let signature = sign(ts, body);
  if (opts?.badSig) signature = "v0=deadbeef" + signature.slice(10);
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (!opts?.noSig) {
    headers["x-slack-signature"] = signature;
    headers["x-slack-request-timestamp"] = ts;
  }
  return new NextRequest("https://app/api/webhooks/slack", {
    method: "POST",
    headers,
    body,
  });
}

/** A block_actions payload, form-encoded the way Slack sends it. */
function blockActionsBody(
  actionId: string,
  user = { id: "U1", name: "alice" },
  origin: { channel?: { id: string }; team?: { id: string } } = {
    channel: { id: "C-CREATOR-A" },
    team: { id: "T-WS-1" },
  },
): string {
  const payload = {
    type: "block_actions",
    user,
    actions: [{ action_id: actionId, value: actionId.split(":")[1] }],
    ...origin,
  };
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

describe("POST /api/webhooks/slack", () => {
  beforeEach(() => {
    process.env.SLACK_SIGNING_SECRET = SIGNING_SECRET;
    handleApprovalDecision.mockReset();
  });
  afterEach(() => {
    delete process.env.SLACK_SIGNING_SECRET;
  });

  it("approve button → handleApprovalDecision(postId, SLACK, APPROVED, …, origin)", async () => {
    handleApprovalDecision.mockResolvedValueOnce({ success: true });
    const res = await POST(slackRequest(blockActionsBody("approve_post:post-7")));
    expect(res.status).toBe(200);
    // The action's channel.id + team.id are threaded as the 6th arg so the
    // dispatcher can enforce channel binding (Codex defense-in-depth).
    expect(handleApprovalDecision).toHaveBeenCalledWith(
      "post-7",
      "SLACK",
      "APPROVED",
      "U1",
      "alice",
      { channelId: "C-CREATOR-A", teamId: "T-WS-1" },
    );
  });

  it("forwards the action's channel/workspace even when it is the WRONG channel (dispatcher enforces)", async () => {
    // The route always threads the origin; the dispatcher decides MATCH/MISMATCH.
    // Here the dispatcher refuses (mismatch) and the route still 200s (no retry).
    handleApprovalDecision.mockResolvedValueOnce({
      success: false,
      error: "Approval channel mismatch — this decision is not authorized for this post.",
    });
    const body = blockActionsBody(
      "approve_post:post-7",
      { id: "U9", name: "mallory" },
      { channel: { id: "C-WRONG" }, team: { id: "T-OTHER" } },
    );
    const res = await POST(slackRequest(body));
    expect(res.status).toBe(200);
    expect(handleApprovalDecision).toHaveBeenCalledWith(
      "post-7",
      "SLACK",
      "APPROVED",
      "U9",
      "mallory",
      { channelId: "C-WRONG", teamId: "T-OTHER" },
    );
  });

  it("reject button → REJECTED decision is forwarded", async () => {
    handleApprovalDecision.mockResolvedValueOnce({ success: true });
    await POST(slackRequest(blockActionsBody("reject_post:post-8", { id: "U2", name: "bob" })));
    expect(handleApprovalDecision).toHaveBeenCalledWith(
      "post-8",
      "SLACK",
      "REJECTED",
      "U2",
      "bob",
      { channelId: "C-CREATOR-A", teamId: "T-WS-1" },
    );
  });

  it("401s on a tampered signature (never decides)", async () => {
    const res = await POST(slackRequest(blockActionsBody("approve_post:post-7"), { badSig: true }));
    expect(res.status).toBe(401);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("401s on a stale (replayed) timestamp beyond 300s", async () => {
    const staleTs = (Math.floor(Date.now() / 1000) - 400).toString();
    const body = blockActionsBody("approve_post:post-7");
    const res = await POST(slackRequest(body, { ts: staleTs }));
    expect(res.status).toBe(401);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("401s when SLACK_SIGNING_SECRET is unset (graceful, no crash)", async () => {
    delete process.env.SLACK_SIGNING_SECRET;
    const res = await POST(slackRequest(blockActionsBody("approve_post:post-7")));
    expect(res.status).toBe(401);
  });

  it("401s when the signature headers are missing", async () => {
    const res = await POST(slackRequest(blockActionsBody("approve_post:post-7"), { noSig: true }));
    expect(res.status).toBe(401);
  });

  it("echoes a url_verification challenge", async () => {
    const body = JSON.stringify({ type: "url_verification", challenge: "ch-123" });
    const res = await POST(slackRequest(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: "ch-123" });
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("ignores an unrecognized action_id (no decision)", async () => {
    const res = await POST(slackRequest(blockActionsBody("something_else:x")));
    expect(res.status).toBe(200);
    expect(handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("returns 200 even when the decision was already applied (no Slack retry)", async () => {
    handleApprovalDecision.mockResolvedValueOnce({
      success: false,
      error: "Post is already REJECTED",
    });
    const res = await POST(slackRequest(blockActionsBody("approve_post:post-7")));
    expect(res.status).toBe(200);
  });
});
