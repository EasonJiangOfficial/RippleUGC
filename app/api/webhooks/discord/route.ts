/**
 * POST /api/webhooks/discord
 * Discord Interactions endpoint — handles button clicks for approval/rejection.
 * Must respond to PING (type 1) with PONG for initial webhook verification.
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyInteraction } from "@/lib/messaging/discord";
import { handleApprovalDecision } from "@/lib/messaging";

const DISCORD_PUBLIC_KEY = process.env.DISCORD_PUBLIC_KEY ?? "";

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get("x-signature-ed25519") ?? "";
  const timestamp = req.headers.get("x-signature-timestamp") ?? "";

  if (!DISCORD_PUBLIC_KEY) {
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }

  const interaction = await verifyInteraction(rawBody, signature, timestamp, DISCORD_PUBLIC_KEY);
  if (!interaction) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  // Type 1 = PING — Discord verification handshake
  if (interaction.type === 1) {
    return NextResponse.json({ type: 1 }); // PONG
  }

  // Type 3 = MESSAGE_COMPONENT (button click)
  if (interaction.type === 3) {
    const data = interaction.data as { custom_id?: string; component_type?: number };
    const customId = data?.custom_id ?? "";
    const [action, postId] = customId.split(":");

    if (!postId || (action !== "approve" && action !== "reject")) {
      return NextResponse.json({
        type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
        data: { content: "Unknown action.", flags: 64 }, // ephemeral
      });
    }

    const decision = action === "approve" ? "APPROVED" : "REJECTED";
    const user = (interaction.member as { user?: { id?: string; username?: string } })?.user;
    const decidedBy = user?.id ?? "unknown";
    const decidedByName = user?.username ?? "Unknown User";

    const result = await handleApprovalDecision(
      postId,
      "DISCORD",
      decision as "APPROVED" | "REJECTED",
      decidedBy,
      decidedByName
    );

    const label = decision === "APPROVED" ? "approved" : "rejected";
    const message = result.success
      ? `Post ${label} successfully.`
      : `Could not process: ${result.error}`;

    return NextResponse.json({
      type: 4,
      data: { content: message, flags: 64 }, // ephemeral
    });
  }

  return NextResponse.json({ type: 1 });
}
