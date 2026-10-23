/**
 * Slack webhook route tests.
 *
 * Uses the REAL HMAC verifier (computing a genuine v0= signature) so a tampered
 * signature genuinely 401s — on block_actions AND view_submission payloads
 * alike. handleApprovalDecision + openSlackRejectModal are mocked to assert
 * the reject-button → modal flow, the views.open-failure fallback (reasonless
 * rejection), and the view_submission decision (reason + private_metadata
 * channel binding).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "crypto";
import { NextRequest } from "next/server";

const handleApprovalDecision = vi.fn();
const openSlackRejectModal = vi.fn();
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...args: unknown[]) => handleApprovalDecision(...args),
  openSlackRejectModal: (...args: unknown[]) => openSlackRejectModal(...args),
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
  triggerId = "trig-123",
): string {
  const payload = {
    type: "block_actions",
    user,
    trigger_id: triggerId,
    actions: [{ action_id: actionId, value: actionId.split(":")[1] }],
    ...origin,
  };
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

/** A view_submission payload for the reject-reason modal. */
function viewSubmissionBody(opts: {
  postId?: string;
  channelId?: string;
  reason?: string;
  callbackId?: string;
  privateMetadata?: string;
  user?: { id: string; name?: string; username?: string };
}): string {
  const metadata =
    opts.privateMetadata ??
    JSON.stringify({
      postId: opts.postId ?? "post-8",
      ...(opts.channelId ? { channelId: opts.channelId } : {}),
    });
  const payload = {
    type: "view_submission",
    user: opts.user ?? { id: "U2", name: "bob" },
    team: { id: "T-WS-1" },
    view: {
      callback_id: opts.callbackId ?? "reject_post_modal",
      private_metadata: metadata,
      state: {
        values: {
          reject_reason_block: {
            reason: {
              type: "plain_text_input",
              value: opts.reason ?? null,
            },
          },
        },
      },
    },
  };
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

describe("POST /api/webhooks/slack", () => {
  beforeEach(() => {
    process.env.SLACK_SIGNING_SECRET = SIGNING_SECRET;
    handleApprovalDecision.mockReset();
    openSlackRejectModal.mockReset();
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
    // Approve NEVER opens a modal — one-click stays one-click.
    expect(openSlackRejectModal).not.toHaveBeenCalled();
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

  it("a refused decision (approval after the deadline) is told to the clicker through the signed response_url", async () => {
    const tooLate = "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.";
    handleApprovalDecision.mockResolvedValue({ success: false, error: tooLate, code: "BOOSTED_APPROVAL_TOO_LATE" });
    const sent = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", sent);
    const body = (responseUrl: string) => new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", user: { id: "U1", name: "alice" }, channel: { id: "C-CREATOR-A" }, team: { id: "T-WS-1" },
      response_url: responseUrl, actions: [{ action_id: "approve_post:post-7", value: "post-7" }],
    }) }).toString();
    try {
      const res = await POST(slackRequest(body("https://hooks.slack.com/actions/T-WS-1/1/synthetic")));
      expect(res.status).toBe(200);
      expect(sent).toHaveBeenCalledOnce();
      expect(sent.mock.calls[0]).toEqual(["https://hooks.slack.com/actions/T-WS-1/1/synthetic", expect.objectContaining({ method: "POST" })]);
      expect(JSON.parse(String((sent.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ response_type: "ephemeral", replace_original: false, text: tooLate });
      // Only Slack's own reply host: a forged URL in a signed payload is never fetched.
      await POST(slackRequest(body("https://attacker.example/collect")));
      expect(sent).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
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

  // ─── Reject button → reason modal ─────────────────────────────────────────

  describe("reject button → views.open modal", () => {
    it("opens the modal with the button's trigger_id + origin channel; NO immediate decision", async () => {
      openSlackRejectModal.mockResolvedValueOnce({ opened: true });
      const res = await POST(
        slackRequest(blockActionsBody("reject_post:post-8", { id: "U2", name: "bob" })),
      );
      expect(res.status).toBe(200);
      expect(openSlackRejectModal).toHaveBeenCalledTimes(1);
      expect(openSlackRejectModal).toHaveBeenCalledWith(
        "post-8",
        "trig-123",
        "C-CREATOR-A",
      );
      // Decision deferred to the view_submission.
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("FALLBACK: views.open failure → immediate reasonless rejection (a click never silently does nothing)", async () => {
      openSlackRejectModal.mockResolvedValueOnce({
        opened: false,
        error: "trigger_id expired",
      });
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      const res = await POST(
        slackRequest(blockActionsBody("reject_post:post-8", { id: "U2", name: "bob" })),
      );
      expect(res.status).toBe(200);
      // The pre-modal behavior, verbatim: REJECTED with the origin binding and
      // NO reason opts (reasonless).
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-8",
        "SLACK",
        "REJECTED",
        "U2",
        "bob",
        { channelId: "C-CREATOR-A", teamId: "T-WS-1" },
      );
    });
  });

  // ─── view_submission (modal submit) ───────────────────────────────────────

  describe("reject-modal view_submission", () => {
    it("records the decision WITH reason; binding channel comes from private_metadata; closes the modal with an EMPTY 200", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      const res = await POST(
        slackRequest(
          viewSubmissionBody({
            postId: "post-8",
            channelId: "C-CREATOR-A",
            reason: "  Wrong aspect ratio  ",
          }),
        ),
      );
      expect(res.status).toBe(200);
      // Empty body ⇒ Slack closes the submitted view.
      expect(await res.text()).toBe("");

      expect(handleApprovalDecision).toHaveBeenCalledTimes(1);
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-8",
        "SLACK",
        "REJECTED",
        "U2",
        "bob",
        { channelId: "C-CREATOR-A", teamId: "T-WS-1" },
        { reason: "Wrong aspect ratio" },
      );
    });

    it("empty reason → decision proceeds with reason null", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      const res = await POST(
        slackRequest(viewSubmissionBody({ postId: "post-8", channelId: "C-CREATOR-A" })),
      );
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-8",
        "SLACK",
        "REJECTED",
        "U2",
        "bob",
        { channelId: "C-CREATOR-A", teamId: "T-WS-1" },
        { reason: null },
      );
    });

    it("401s a tampered signature on view_submission (never decides)", async () => {
      const res = await POST(
        slackRequest(viewSubmissionBody({ postId: "post-8", reason: "evil" }), {
          badSig: true,
        }),
      );
      expect(res.status).toBe(401);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("invalid private_metadata → ignored (200, no decision)", async () => {
      const res = await POST(
        slackRequest(viewSubmissionBody({ privateMetadata: "not-json" })),
      );
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("foreign callback_id → plain ack, no decision", async () => {
      const res = await POST(
        slackRequest(viewSubmissionBody({ callbackId: "some_other_modal" })),
      );
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).not.toHaveBeenCalled();
    });

    it("already-decided post → still 200 (modal closes), refusal logged, exactly one attempt", async () => {
      handleApprovalDecision.mockResolvedValueOnce({
        success: false,
        error: "Post is already REJECTED",
      });
      const res = await POST(
        slackRequest(viewSubmissionBody({ postId: "post-8", channelId: "C-CREATOR-A", reason: "late" })),
      );
      expect(res.status).toBe(200);
      expect(handleApprovalDecision).toHaveBeenCalledTimes(1);
    });

    it("metadata WITHOUT a channel → binding channel undefined (not channel-bound, matching the button parity)", async () => {
      handleApprovalDecision.mockResolvedValueOnce({ success: true });
      await POST(slackRequest(viewSubmissionBody({ postId: "post-8", reason: "r" })));
      expect(handleApprovalDecision).toHaveBeenCalledWith(
        "post-8",
        "SLACK",
        "REJECTED",
        "U2",
        "bob",
        { channelId: undefined, teamId: "T-WS-1" },
        { reason: "r" },
      );
    });
  });
});
