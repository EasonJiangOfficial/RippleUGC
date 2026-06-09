/**
 * POST /api/webhooks/discord — Discord Interactions endpoint (Auto Feedback).
 *
 * Discord posts here for endpoint verification (PING) and for every button
 * click on an approval message. The flow:
 *   1. Verify the Ed25519 signature over `X-Signature-Timestamp + rawBody`
 *      against DISCORD_PUBLIC_KEY. Bad/absent signature ⇒ 401 (Discord drops
 *      the endpoint and emails us otherwise; it also routinely sends BAD
 *      signatures to confirm we reject them).
 *   2. PING (type 1) ⇒ PONG (type 1).
 *   3. MESSAGE_COMPONENT (type 3) with an `approve:{id}` / `reject:{id}`
 *      custom_id ⇒ handleApprovalDecision(postId, "DISCORD", decision, …) and
 *      respond UPDATE_MESSAGE (type 7) so the buttons clear immediately. The
 *      shared dispatcher also edits the message via the bot REST API
 *      (best-effort) — the inline UPDATE_MESSAGE is the instant UX.
 *
 * Runtime: Node (WebCrypto Ed25519 + raw body). Reads DISCORD_PUBLIC_KEY at
 * call time; a missing key fails gracefully as a 401 (never a crash).
 */
import { NextRequest, NextResponse } from "next/server";
import {
  verifyInteraction,
  DISCORD_INTERACTION_PING,
  DISCORD_INTERACTION_MESSAGE_COMPONENT,
  DISCORD_RESPONSE_PONG,
  DISCORD_RESPONSE_UPDATE_MESSAGE,
} from "@/lib/messaging/discord";
import { parseDiscordCustomId } from "@/lib/messaging/decision";
import { handleApprovalDecision } from "@/lib/messaging";

// Force Node runtime — Edge can't do WebCrypto Ed25519 import + we need the raw
// body untouched for signature verification.
export const runtime = "nodejs";

interface DiscordInteraction {
  type: number;
  data?: { custom_id?: string };
  member?: { user?: { id?: string; username?: string; global_name?: string } };
  user?: { id?: string; username?: string; global_name?: string };
  // WHERE the button was clicked — threaded to handleApprovalDecision for the
  // channel-binding check (Codex defense-in-depth). `channel_id` is the binding
  // key; `guild_id` is carried for logging/future workspace-level binding.
  channel_id?: string;
  guild_id?: string;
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

    // The clicking user (guild member.user for guild interactions).
    const u = interaction.member?.user ?? interaction.user;
    const decidedBy = u?.id ?? "discord-unknown";
    const decidedByName = u?.global_name || u?.username || "Discord user";

    const result = await handleApprovalDecision(
      parsed.postId,
      "DISCORD",
      parsed.decision,
      decidedBy,
      decidedByName,
      // Channel binding (Codex): the decision is only applied if this
      // interaction's channel matches the channel the approval was routed to.
      { channelId: interaction.channel_id, guildId: interaction.guild_id },
    );

    if (!result.success) {
      // Already decided (or not found) — surface a transient note that auto-
      // hides, and DON'T edit away the message state on a loser. flag 64 =
      // EPHEMERAL so only the clicker sees it.
      return NextResponse.json({
        type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
        data: { flags: 64, content: result.error ?? "This post was already decided." },
      });
    }

    // Winner: replace the message in-place (clears the buttons instantly). The
    // dispatcher's updateAllApprovalMessages also runs (best-effort REST edit).
    const label = parsed.decision === "APPROVED" ? "✅ Approved" : "🛑 Rejected";
    return NextResponse.json({
      type: DISCORD_RESPONSE_UPDATE_MESSAGE,
      data: {
        components: [],
        embeds: [
          {
            title: parsed.decision === "APPROVED" ? "Approved" : "Rejected",
            description: `${label} by ${decidedByName}`,
            color: parsed.decision === "APPROVED" ? 0x57f287 : 0xed4245,
          },
        ],
      },
    });
  }

  // Any other interaction type — acknowledge (PONG is a safe no-op ack).
  return NextResponse.json({ type: DISCORD_RESPONSE_PONG });
}
