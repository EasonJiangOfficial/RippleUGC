/**
 * POST /api/webhooks/discord — Discord Interactions endpoint (Auto Feedback).
 *
 * Discord posts here for endpoint verification (PING), for every button click
 * on an approval message, and for reject-reason modal submits. The flow:
 *   1. Verify the Ed25519 signature over `X-Signature-Timestamp + rawBody`
 *      against DISCORD_PUBLIC_KEY — for EVERY interaction type (button AND
 *      modal submit alike). Bad/absent signature ⇒ 401 (Discord drops the
 *      endpoint and emails us otherwise; it also routinely sends BAD
 *      signatures to confirm we reject them).
 *   2. PING (type 1) ⇒ PONG (type 1).
 *   3. MESSAGE_COMPONENT (type 3):
 *      - `approve:{id}` ⇒ one-click handleApprovalDecision(postId, "DISCORD",
 *        APPROVED, …) and respond UPDATE_MESSAGE (type 7) so the buttons
 *        clear immediately.
 *      - `reject:{id}` ⇒ respond MODAL (type 9) with an optional reason
 *        input. NO decision yet — dismissing the modal leaves the post held
 *        and the original message (with its buttons) untouched, because a
 *        type-9 response never edits/consumes the source message.
 *   4. MODAL_SUBMIT (type 5) with `reject_modal:{id}` ⇒ extract the reason
 *      from data.components (Label- or legacy ActionRow-wrapped — both
 *      validated as untrusted input), then handleApprovalDecision(REJECTED)
 *      with the reason threaded through. Respond UPDATE_MESSAGE clearing the
 *      buttons with the rejected embed + the quoted reason (UPDATE_MESSAGE is
 *      valid for a modal submit whose source was a message component).
 *
 * Channel binding (Codex defense-in-depth) is preserved on BOTH paths: the
 * button's and the modal submit's `channel_id` are threaded to
 * handleApprovalDecision, which refuses a decision from the wrong channel.
 *
 * Runtime: Node (WebCrypto Ed25519 + raw body). Reads DISCORD_PUBLIC_KEY at
 * call time; a missing key fails gracefully as a 401 (never a crash).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  verifyInteraction,
  buildRejectReasonModal,
  quoteReason,
  DISCORD_INTERACTION_PING,
  DISCORD_INTERACTION_MESSAGE_COMPONENT,
  DISCORD_INTERACTION_MODAL_SUBMIT,
  DISCORD_RESPONSE_PONG,
  DISCORD_RESPONSE_UPDATE_MESSAGE,
  DISCORD_RESPONSE_MODAL,
  DISCORD_REJECT_REASON_INPUT_ID,
} from "@/lib/messaging/discord";
import {
  parseDiscordCustomId,
  parseDiscordRejectModalId,
  extractDiscordModalValue,
  normalizeRejectReason,
} from "@/lib/messaging/decision";
import { handleApprovalDecision } from "@/lib/messaging";

// Force Node runtime — Edge can't do WebCrypto Ed25519 import + we need the raw
// body untouched for signature verification.
export const runtime = "nodejs";

/** CHANNEL_MESSAGE_WITH_SOURCE — used for ephemeral notices. */
const DISCORD_RESPONSE_EPHEMERAL_MESSAGE = 4;
/** Message flag: EPHEMERAL (only the clicker sees it). */
const DISCORD_FLAG_EPHEMERAL = 64;

interface DiscordInteraction {
  type: number;
  // `components` is the MODAL_SUBMIT input tree — kept `unknown` and walked
  // defensively (extractDiscordModalValue) because it is untrusted input.
  data?: { custom_id?: string; components?: unknown };
  member?: { user?: { id?: string; username?: string; global_name?: string } };
  user?: { id?: string; username?: string; global_name?: string };
  // WHERE the interaction happened — threaded to handleApprovalDecision for
  // the channel-binding check (Codex defense-in-depth). `channel_id` is the
  // binding key; `guild_id` is carried for logging/future workspace binding.
  channel_id?: string;
  guild_id?: string;
}

/** An ephemeral (clicker-only) notice response. */
function ephemeral(content: string): NextResponse {
  return NextResponse.json({
    type: DISCORD_RESPONSE_EPHEMERAL_MESSAGE,
    data: { flags: DISCORD_FLAG_EPHEMERAL, content },
  });
}

/** The deciding Discord user on an interaction (guild member or DM user). */
function decider(interaction: DiscordInteraction): { id: string; name: string } {
  const u = interaction.member?.user ?? interaction.user;
  return {
    id: u?.id ?? "discord-unknown",
    name: u?.global_name || u?.username || "Discord user",
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const signature = req.headers.get("x-signature-ed25519");
  const timestamp = req.headers.get("x-signature-timestamp");
  const publicKey = process.env.DISCORD_PUBLIC_KEY;

  // Raw body BEFORE any JSON parse — the signature is over the exact bytes.
  const rawBody = await req.text();

  // Missing creds / headers ⇒ unauthorized (never crash). DISCORD_PUBLIC_KEY
  // unset means the integration isn't live yet; reject so Discord doesn't think
  // the endpoint is verified.
  if (!signature || !timestamp || !publicKey) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const valid = await verifyInteraction(rawBody, signature, timestamp, publicKey);
  if (!valid) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let interaction: DiscordInteraction;
  try {
    interaction = JSON.parse(rawBody) as DiscordInteraction;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  // 1) PING → PONG (endpoint verification).
  if (interaction.type === DISCORD_INTERACTION_PING) {
    return NextResponse.json({ type: DISCORD_RESPONSE_PONG });
  }

  // 2) Button click.
  if (interaction.type === DISCORD_INTERACTION_MESSAGE_COMPONENT) {
    const parsed = parseDiscordCustomId(interaction.data?.custom_id);
    if (!parsed) {
      // Not one of our approval buttons — acknowledge without changing anything.
      return NextResponse.json({ type: DISCORD_RESPONSE_PONG });
    }

    // REJECT opens the reason modal instead of deciding immediately. The
    // decision (and its channel binding + atomic claim) happens on the
    // MODAL_SUBMIT below. Pre-check the post so a stale button on an
    // already-decided post gets a graceful notice instead of a dead dialog.
    if (parsed.decision === "REJECTED") {
      const post = await prisma.scheduledPost.findUnique({
        where: { id: parsed.postId },
        select: { status: true },
      });
      if (!post) {
        return ephemeral("This post no longer exists.");
      }
      if (post.status !== "PENDING_APPROVAL") {
        return ephemeral(`Post is already ${post.status}.`);
      }
      return NextResponse.json({
        type: DISCORD_RESPONSE_MODAL,
        data: buildRejectReasonModal(parsed.postId),
      });
    }

    // APPROVE stays one-click.
    const u = decider(interaction);
    const result = await handleApprovalDecision(
      parsed.postId,
      "DISCORD",
      parsed.decision,
      u.id,
      u.name,
      // Channel binding (Codex): the decision is only applied if this
      // interaction's channel matches the channel the approval was routed to.
      { channelId: interaction.channel_id, guildId: interaction.guild_id },
    );

    if (!result.success) {
      // Already decided (or not found) — surface a transient note that auto-
      // hides, and DON'T edit away the message state on a loser.
      return ephemeral(result.error ?? "This post was already decided.");
    }

    // Winner: replace the message in-place (clears the buttons instantly). The
    // dispatcher's updateAllApprovalMessages also runs (best-effort REST edit).
    return NextResponse.json({
      type: DISCORD_RESPONSE_UPDATE_MESSAGE,
      data: {
        components: [],
        embeds: [
          {
            title: "Approved",
            description: `✅ Approved by ${u.name}`,
            color: 0x57f287,
          },
        ],
      },
    });
  }

  // 3) Reject-reason modal submit.
  if (interaction.type === DISCORD_INTERACTION_MODAL_SUBMIT) {
    const postId = parseDiscordRejectModalId(interaction.data?.custom_id);
    if (!postId) {
      // Not one of our modals — acknowledge without changing anything.
      return ephemeral("This dialog is no longer valid.");
    }

    // The reason input is OPTIONAL: empty / whitespace ⇒ null (reasonless
    // reject). Extracted defensively — the components tree is untrusted.
    const reason = normalizeRejectReason(
      extractDiscordModalValue(
        interaction.data?.components,
        DISCORD_REJECT_REASON_INPUT_ID,
      ),
    );

    const u = decider(interaction);
    const result = await handleApprovalDecision(
      postId,
      "DISCORD",
      "REJECTED",
      u.id,
      u.name,
      // Channel binding: a modal submit carries the source message's
      // channel_id, bound exactly like the button path.
      { channelId: interaction.channel_id, guildId: interaction.guild_id },
      { reason },
    );

    if (!result.success) {
      // Already decided / wrong channel — ephemeral notice; the original
      // message is left to whatever the winner made it.
      return ephemeral(result.error ?? "This post was already decided.");
    }

    return NextResponse.json({
      type: DISCORD_RESPONSE_UPDATE_MESSAGE,
      data: {
        components: [],
        embeds: [
          {
            title: "Rejected",
            description: `🛑 Rejected by ${u.name}${reason ? `\n${quoteReason(reason)}` : ""}`,
            color: 0xed4245,
          },
        ],
      },
    });
  }

  // Any other interaction type — acknowledge (PONG is a safe no-op ack).
  return NextResponse.json({ type: DISCORD_RESPONSE_PONG });
}
