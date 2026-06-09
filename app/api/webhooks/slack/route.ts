/**
 * POST /api/webhooks/slack — Slack interactivity endpoint (Auto Feedback).
 *
 * Slack posts here when a brand clicks Approve/Reject on an approval message.
 * The flow:
 *   1. Verify the request signature: HMAC-SHA256 over `v0:{ts}:{rawBody}` with
 *      SLACK_SIGNING_SECRET, constant-time compared to X-Slack-Signature, with a
 *      300s replay window. Bad signature / stale timestamp ⇒ 401.
 *   2. Slack sends `application/x-www-form-urlencoded` with a `payload` field
 *      holding the JSON. For a `block_actions` payload whose action_id is
 *      `approve_post:{id}` / `reject_post:{id}`, call
 *      handleApprovalDecision(postId, "SLACK", decision, …). The dispatcher
 *      edits the message via chat.update (best-effort). Slack wants a fast 200.
 *
 * Runtime: Node (HMAC + raw body). Reads SLACK_SIGNING_SECRET at call time; a
 * missing secret fails gracefully as a 401 (never a crash).
 */
import { NextRequest, NextResponse } from "next/server";
import { verifySlackSignature } from "@/lib/messaging/slack";
import { parseSlackActionId } from "@/lib/messaging/decision";
import { handleApprovalDecision } from "@/lib/messaging";

export const runtime = "nodejs";

interface SlackBlockActions {
  type?: string;
  user?: { id?: string; name?: string; username?: string };
  actions?: Array<{ action_id?: string; value?: string }>;
  // WHERE the button was clicked — threaded to handleApprovalDecision for the
  // channel-binding check (Codex defense-in-depth). `channel.id` is the binding
  // key; `team.id` is the workspace, carried for logging/future binding.
  channel?: { id?: string; name?: string };
  team?: { id?: string; domain?: string };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const signature = req.headers.get("x-slack-signature");
  const timestamp = req.headers.get("x-slack-request-timestamp");
  const signingSecret = process.env.SLACK_SIGNING_SECRET;

  const rawBody = await req.text();

  if (!signature || !timestamp || !signingSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const valid = await verifySlackSignature(
    rawBody,
    signature,
    timestamp,
    signingSecret,
  );
  if (!valid) {
    // Covers both a tampered HMAC and a stale (replayed) timestamp.
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  // Interactivity payloads are form-encoded with a single `payload` field.
  const form = new URLSearchParams(rawBody);
  const payloadRaw = form.get("payload");
  if (!payloadRaw) {
    // Could be a URL verification challenge (Events API) — echo it back.
    try {
      const maybe = JSON.parse(rawBody) as { type?: string; challenge?: string };
      if (maybe.type === "url_verification" && maybe.challenge) {
        return NextResponse.json({ challenge: maybe.challenge });
      }
    } catch {
      /* fall through */
    }
    return NextResponse.json({ ok: true });
  }

  let payload: SlackBlockActions;
  try {
    payload = JSON.parse(payloadRaw) as SlackBlockActions;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  if (payload.type !== "block_actions") {
    // Other interactivity types (shortcuts, view submissions) — ack only.
    return NextResponse.json({ ok: true });
  }

  const action = payload.actions?.[0];
  const parsed = parseSlackActionId(action?.action_id);
  if (!parsed) {
    return NextResponse.json({ ok: true });
  }

  const decidedBy = payload.user?.id ?? "slack-unknown";
  const decidedByName =
    payload.user?.name || payload.user?.username || "Slack user";

  // The decision (atomic claim + best-effort chat.update via the dispatcher).
  const result = await handleApprovalDecision(
    parsed.postId,
    "SLACK",
    parsed.decision,
    decidedBy,
    decidedByName,
    // Channel binding (Codex): the decision is only applied if this action's
    // channel matches the channel the approval was routed to.
    { channelId: payload.channel?.id, teamId: payload.team?.id },
  );

  if (!result.success) {
    // Already decided / not found — 200 so Slack doesn't retry; the brand sees
    // the message unchanged (the winner already updated it). Logged for ops.
    console.warn(
      `[webhooks/slack] decision not applied for ${parsed.postId}: ${result.error}`,
    );
  }

  return NextResponse.json({ ok: true });
}
