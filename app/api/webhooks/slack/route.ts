/**
 * POST /api/webhooks/slack
 * Slack interactivity endpoint — handles button clicks for approval/rejection.
 * Slack sends form-encoded payload with action details.
 */
import { NextRequest, NextResponse } from "next/server";
import { verifySlackSignature } from "@/lib/messaging/slack";
import { handleApprovalDecision } from "@/lib/messaging";

const SLACK_SIGNING_SECRET = process.env.SLACK_SIGNING_SECRET ?? "";

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const timestamp = req.headers.get("x-slack-request-timestamp") ?? "";
  const signature = req.headers.get("x-slack-signature") ?? "";

  if (!SLACK_SIGNING_SECRET) {
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }

  // Reject requests older than 5 minutes to prevent replay attacks
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - parseInt(timestamp, 10)) > 300) {
    return NextResponse.json({ error: "Request too old" }, { status: 403 });
  }

  if (!verifySlackSignature(rawBody, timestamp, signature, SLACK_SIGNING_SECRET)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  // Slack sends interactive payloads as form-encoded with a "payload" field
  const params = new URLSearchParams(rawBody);
  const payloadStr = params.get("payload");
  if (!payloadStr) {
    return new NextResponse("", { status: 200 }); // acknowledge
  }

  const payload = JSON.parse(payloadStr);

  if (payload.type === "block_actions" && payload.actions?.length > 0) {
    const action = payload.actions[0];
    const actionId = action.action_id as string;
    const [actionType, postId] = actionId.split(":");

    if (!postId || (actionType !== "approve_post" && actionType !== "reject_post")) {
      return new NextResponse("", { status: 200 });
    }

    const decision = actionType === "approve_post" ? "APPROVED" : "REJECTED";
    const decidedBy = payload.user?.id ?? "unknown";
    const decidedByName = payload.user?.name ?? payload.user?.username ?? "Unknown User";

    // Process asynchronously but respond within 3 seconds
    handleApprovalDecision(
      postId,
      "SLACK",
      decision as "APPROVED" | "REJECTED",
      decidedBy,
      decidedByName
    ).catch((err) => console.error("[slack/webhook] Approval error:", err));

    const label = decision === "APPROVED" ? "approved" : "rejected";
    // Respond with a replacement message
    return NextResponse.json({
      response_type: "ephemeral",
      text: `Post ${label} successfully.`,
    });
  }

  return new NextResponse("", { status: 200 });
}
