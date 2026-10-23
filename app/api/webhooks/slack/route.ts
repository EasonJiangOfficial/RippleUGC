/**
 * POST /api/webhooks/slack — Slack interactivity endpoint (Auto Feedback).
 *
 * Slack posts here when a brand clicks Approve/Reject on an approval message
 * and when the reject-reason modal is submitted. The flow:
 *   1. Verify the request signature: HMAC-SHA256 over `v0:{ts}:{rawBody}` with
 *      SLACK_SIGNING_SECRET, constant-time compared to X-Slack-Signature, with a
 *      300s replay window. Bad signature / stale timestamp ⇒ 401. EVERY
 *      interactivity type (block_actions AND view_submission) passes through
 *      this same gate — it runs before any payload parsing.
 *   2. Slack sends `application/x-www-form-urlencoded` with a `payload` field
 *      holding the JSON.
 *      - `block_actions` `approve_post:{id}` ⇒ one-click
 *        handleApprovalDecision(postId, "SLACK", APPROVED, …).
 *      - `block_actions` `reject_post:{id}` ⇒ open the reject-reason modal
 *        (views.open via the button's trigger_id — Slack expires it after
 *        3 s). If the modal CAN'T open (expired trigger, missing token, API
 *        error), FALL BACK to the pre-modal behavior — an immediate
 *        reasonless rejection — so a Reject click never silently does
 *        nothing.
 *      - `view_submission` of the reject modal ⇒ extract the (optional)
 *        reason from view.state.values and run the SAME
 *        handleApprovalDecision(REJECTED) with the reason. The response is
 *        an EMPTY 200 body, which closes the modal; the original message is
 *        edited via the dispatcher's existing chat.update path.
 *
 * Channel binding (Codex defense-in-depth): a view_submission payload carries
 * NO channel, so the originating channel is round-tripped through the modal's
 * `private_metadata` (written by us at views.open time, signed by Slack on the
 * way back) and used as the binding key exactly like the button path.
 *
 * Runtime: Node (HMAC + raw body). Reads SLACK_SIGNING_SECRET at call time; a
 * missing secret fails gracefully as a 401 (never a crash).
 */
import { NextRequest, NextResponse } from "next/server";
import { verifySlackSignature } from "@/lib/messaging/slack";
import {
  parseSlackActionId,
  parseSlackRejectModalMetadata,
  extractSlackViewValue,
  normalizeRejectReason,
  SLACK_REJECT_MODAL_CALLBACK_ID,
  SLACK_REJECT_REASON_ACTION_ID,
} from "@/lib/messaging/decision";
import { handleApprovalDecision, openSlackRejectModal } from "@/lib/messaging";

export const runtime = "nodejs";

interface SlackInteractionPayload {
  type?: string;
  user?: { id?: string; name?: string; username?: string };
  actions?: Array<{ action_id?: string; value?: string }>;
  // WHERE the button was clicked — threaded to handleApprovalDecision for the
  // channel-binding check (Codex defense-in-depth). `channel.id` is the binding
  // key; `team.id` is the workspace, carried for logging/future binding.
  channel?: { id?: string; name?: string };
  team?: { id?: string; domain?: string };
  // block_actions only — needed within 3 s to open a modal.
  trigger_id?: string;
  // block_actions only — where a reply to the clicker is posted.
  response_url?: string;
  // view_submission only.
  view?: {
    callback_id?: string;
    private_metadata?: string;
    state?: unknown;
  };
}

/**
 * Tell the clicker why their decision was not applied, as Discord does with
 * its ephemeral reply (spec §2.4: an approval after the deadline must say so).
 * Slack ignores a block_actions ack body, so the sentence goes to the signed
 * payload's response_url as an ephemeral message. Best effort, bounded.
 */
async function tellClicker(responseUrl: string | undefined, text: string): Promise<void> {
  if (!responseUrl?.startsWith("https://hooks.slack.com/")) return;
  await fetch(responseUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }),
    signal: AbortSignal.timeout(1500),
  }).catch(() => undefined);
}

/** The deciding Slack user on an interaction payload. */
function decider(payload: SlackInteractionPayload): { id: string; name: string } {
  return {
    id: payload.user?.id ?? "slack-unknown",
    name: payload.user?.name || payload.user?.username || "Slack user",
  };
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

  let payload: SlackInteractionPayload;
  try {
    payload = JSON.parse(payloadRaw) as SlackInteractionPayload;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  // ─── Reject-reason modal submit ────────────────────────────────────────────
  if (payload.type === "view_submission") {
    if (payload.view?.callback_id !== SLACK_REJECT_MODAL_CALLBACK_ID) {
      // Some other view — plain ack.
      return NextResponse.json({ ok: true });
    }

    // postId + the binding channel round-trip through private_metadata
    // (validated — untrusted input even though Slack signed it).
    const meta = parseSlackRejectModalMetadata(payload.view.private_metadata);
    if (!meta) {
      console.warn(
        "[webhooks/slack] reject-modal submission with invalid private_metadata — ignored",
      );
      return new NextResponse(null, { status: 200 });
    }

    // The reason input is OPTIONAL: empty / whitespace ⇒ null.
    const reason = normalizeRejectReason(
      extractSlackViewValue(payload.view.state, SLACK_REJECT_REASON_ACTION_ID),
    );

    const u = decider(payload);
    const result = await handleApprovalDecision(
      meta.postId,
      "SLACK",
      "REJECTED",
      u.id,
      u.name,
      // Channel binding: the channel the Reject button was clicked in,
      // carried via private_metadata (view_submission has no channel field).
      { channelId: meta.channelId, teamId: payload.team?.id },
      { reason },
    );

    if (!result.success) {
      // Already decided / wrong channel — log for ops; the original message
      // is left to whatever the winner made it.
      console.warn(
        `[webhooks/slack] reject-modal decision not applied for ${meta.postId}: ${result.error}`,
      );
    }

    // EMPTY 200 body ⇒ Slack closes the modal. The original message is
    // edited via the dispatcher's chat.update (updateAllApprovalMessages).
    return new NextResponse(null, { status: 200 });
  }

  if (payload.type !== "block_actions") {
    // Other interactivity types (shortcuts, etc.) — ack only.
    return NextResponse.json({ ok: true });
  }

  const action = payload.actions?.[0];
  const parsed = parseSlackActionId(action?.action_id);
  if (!parsed) {
    return NextResponse.json({ ok: true });
  }

  // ─── Reject button → open the reason modal ─────────────────────────────────
  if (parsed.decision === "REJECTED") {
    const modal = await openSlackRejectModal(
      parsed.postId,
      payload.trigger_id,
      payload.channel?.id,
    );
    if (modal.opened) {
      // Decision deferred to the view_submission. Fast 200 for Slack.
      return NextResponse.json({ ok: true });
    }
    // FALLBACK: the modal could not open (expired trigger_id, missing/
    // undecryptable token, API error, already decided …). Record the
    // rejection reasonless immediately — the pre-modal behavior — so the
    // click is never silently lost. (An already-decided post simply loses
    // the atomic claim below, same as before.)
    console.warn(
      `[webhooks/slack] reject modal failed for ${parsed.postId} (${modal.error ?? "unknown"}); falling back to reasonless rejection`,
    );
  }

  const u = decider(payload);

  // The decision (atomic claim + best-effort chat.update via the dispatcher).
  const result = await handleApprovalDecision(
    parsed.postId,
    "SLACK",
    parsed.decision,
    u.id,
    u.name,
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
    if (result.error) await tellClicker(payload.response_url, result.error);
  }

  return NextResponse.json({ ok: true });
}
