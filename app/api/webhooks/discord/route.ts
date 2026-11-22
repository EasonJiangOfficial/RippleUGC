/**
 * POST /api/webhooks/discord — Discord Interactions endpoint.
 *
 * Discord posts here for endpoint verification (PING), for every button click
 * on an approval message, for reject-reason modal submits, and — since the
 * slash-command lane — for `/remind` and `/note` plus their `creator:`
 * autocomplete. ONE endpoint, ONE signature check, five interaction types. The
 * flow:
 *   1. Reject a STALE `X-Signature-Timestamp` (replay defence — see
 *      MAX_INTERACTION_AGE_SECONDS), then verify the Ed25519 signature over
 *      `X-Signature-Timestamp + rawBody` against DISCORD_PUBLIC_KEY — for EVERY
 *      interaction type (button AND modal submit alike). Bad/absent/stale
 *      signature ⇒ 401 (Discord drops the endpoint and emails us otherwise; it
 *      also routinely sends BAD signatures to confirm we reject them).
 *   2. PING (type 1) ⇒ PONG (type 1).
 *   3. APPLICATION_COMMAND (type 2) ⇒ lib/discord/commands/handle.ts. In a
 *      CONNECTED GUILD the tenant is derived from `guild_id` and the caller is
 *      authorised by their Discord staff roles (`member.roles`, declared below
 *      for exactly this reason) — the personal `User.discordUserId` link is no
 *      longer REQUIRED, only used to attribute the write to a real human when
 *      it is present. In a DM the link is still the whole identity. Either way
 *      authority is re-derived on every call, never cached. Answers immediately
 *      (never deferred) with an EPHEMERAL message, success or failure.
 *   4. APPLICATION_COMMAND_AUTOCOMPLETE (type 4) ⇒ the `creator:` picker,
 *      scoped to the caller's own roster.
 *   5. MESSAGE_COMPONENT (type 3):
 *      - `approve:{id}` ⇒ one-click handleApprovalDecision(postId, "DISCORD",
 *        APPROVED, …) and respond UPDATE_MESSAGE (type 7) so the buttons
 *        clear immediately.
 *      - `reject:{id}` ⇒ respond MODAL (type 9) with an optional reason
 *        input. NO decision yet — dismissing the modal leaves the post held
 *        and the original message (with its buttons) untouched, because a
 *        type-9 response never edits/consumes the source message.
 *   6. MODAL_SUBMIT (type 5) with `reject_modal:{id}` ⇒ extract the reason
 *      from data.components (Label- or legacy ActionRow-wrapped — both
 *      validated as untrusted input), then handleApprovalDecision(REJECTED)
 *      with the reason threaded through. Respond UPDATE_MESSAGE clearing the
 *      buttons with the rejected embed + the quoted reason (UPDATE_MESSAGE is
 *      valid for a modal submit whose source was a message component).
 *
 * Channel binding (Codex defense-in-depth) is preserved on BOTH approval paths:
 * the button's and the modal submit's `channel_id` are threaded to
 * handleApprovalDecision, which refuses a decision from the wrong channel. The
 * SLASH-COMMAND paths deliberately do NOT bind on channel: a command is not a
 * decision on a routed message, it is an authenticated write by a known user,
 * and its boundary is `User.discordUserId` + a fresh org-authority read. Adding
 * a channel check there would be security theatre (anyone who can see a channel
 * can type in it) while breaking the DM case. Note the same reasoning is why
 * guild MEMBERSHIP is not accepted as authority either: the slash-command
 * boundary is a linked Ripple seat OR a configured Discord STAFF ROLE, never
 * "you are in this server".
 *
 * Runtime: Node (WebCrypto Ed25519 + raw body). Reads DISCORD_PUBLIC_KEY at
 * call time via getDiscordWebhookPublicKey; a missing or malformed key fails
 * closed as a 401 (never a crash, never an unverified interaction).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isShutDown, SHUTDOWN_MESSAGE } from "@/lib/shutdown";
import { getDiscordWebhookPublicKey } from "@/lib/discord/env";
import {
  verifyInteraction,
  buildRejectReasonModal,
  quoteReason,
  DISCORD_INTERACTION_PING,
  DISCORD_INTERACTION_APPLICATION_COMMAND,
  DISCORD_INTERACTION_MESSAGE_COMPONENT,
  DISCORD_INTERACTION_AUTOCOMPLETE,
  DISCORD_INTERACTION_MODAL_SUBMIT,
  DISCORD_RESPONSE_PONG,
  DISCORD_RESPONSE_AUTOCOMPLETE_RESULT,
  DISCORD_RESPONSE_MESSAGE,
  DISCORD_RESPONSE_UPDATE_MESSAGE,
  DISCORD_RESPONSE_MODAL,
  DISCORD_FLAG_EPHEMERAL,
  DISCORD_REJECT_REASON_INPUT_ID,
} from "@/lib/messaging/discord";
import {
  parseDiscordCustomId,
  parseDiscordRejectModalId,
  extractDiscordModalValue,
  normalizeRejectReason,
} from "@/lib/messaging/decision";
import { handleApprovalDecision } from "@/lib/messaging";
import {
  handleDiscordCommand,
  handleDiscordAutocomplete,
} from "@/lib/discord/commands/handle";

// Force Node runtime — Edge can't do WebCrypto Ed25519 import + we need the raw
// body untouched for signature verification.
export const runtime = "nodejs";

/**
 * CHANNEL_MESSAGE_WITH_SOURCE — used for ephemeral notices. Aliased to the
 * shared constant (it used to be re-declared here) so the slash-command layer
 * and this route can never disagree about the wire values.
 */
const DISCORD_RESPONSE_EPHEMERAL_MESSAGE = DISCORD_RESPONSE_MESSAGE;

interface DiscordInteraction {
  type: number;
  // `components` is the MODAL_SUBMIT input tree, `options` the slash-command
  // option list — both kept `unknown` and walked defensively
  // (extractDiscordModalValue / lib/discord/commands/interaction.ts) because
  // they are untrusted input. `name` is the slash command's name.
  data?: {
    custom_id?: string;
    components?: unknown;
    name?: string;
    options?: unknown;
  };
  member?: {
    user?: { id?: string; username?: string; global_name?: string };
    // The caller's guild role snowflakes. Discord has always sent these; the
    // type did not declare them until the slash commands started using them as
    // the AUTHORISATION credential for a caller with no linked Ripple account
    // (lib/discord/commands/guild-org.ts). Left `unknown` — untrusted JSON,
    // shape-checked at the point of use, never cast.
    roles?: unknown;
  };
  user?: { id?: string; username?: string; global_name?: string };
  // WHERE the interaction happened — threaded to handleApprovalDecision for
  // the channel-binding check (Codex defense-in-depth). `channel_id` is the
  // binding key; `guild_id` is carried for logging/future workspace binding.
  channel_id?: string;
  guild_id?: string;
}

/**
 * How stale a signed interaction may be before it is refused, in seconds.
 *
 * ⛔ A SIGNATURE IS VALID FOREVER — THAT IS WHAT A SIGNATURE IS. Verifying
 * Ed25519 proves the bytes came from Discord; it says NOTHING about when, so
 * anyone who ever observes one signed body (a proxy log, a shared HAR, a copied
 * curl) can POST those exact bytes again and re-run the interaction. On this
 * endpoint that means re-approving a post — or, since lib/discord/commands/paid
 * landed, re-settling a withdrawal, which subtracts real money from a balance
 * permanently.
 *
 * Discord signs `timestamp + body` precisely so freshness is checkable without
 * any server-side state, and 5 minutes is its own documented guidance. It is
 * generous next to Discord's 3-second interaction budget: a request that
 * arrives 5 minutes late is already dead to Discord, so nothing legitimate is
 * refused here.
 *
 * ponytail: a window, not a nonce store. This bounds replay to 5 minutes rather
 * than eliminating it; a seen-signature cache (Redis, TTL = this window) is the
 * upgrade if a same-window replay ever matters.
 */
const MAX_INTERACTION_AGE_SECONDS = 300;

/**
 * Is this interaction's signed timestamp close enough to now?
 *
 * Absolute skew, so a FUTURE timestamp is refused too — a clock is not a nonce,
 * and accepting "far ahead" would hand an attacker an arbitrarily long replay
 * window. Non-numeric input is refused rather than coerced: `Number("")` is 0
 * and `Number("x")` is NaN, and neither may read as "fresh".
 */
function interactionIsFresh(timestamp: string, nowMs: number = Date.now()): boolean {
  const sentAtSeconds = Number(timestamp);
  if (!Number.isFinite(sentAtSeconds)) return false;
  return Math.abs(nowMs / 1000 - sentAtSeconds) <= MAX_INTERACTION_AGE_SECONDS;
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
  const publicKey = getDiscordWebhookPublicKey();

  // Raw body BEFORE any JSON parse — the signature is over the exact bytes.
  const rawBody = await req.text();

  // Missing creds / headers / an unusable public key ⇒ unauthorized (never)
  // crash, never process). A malformed DISCORD_PUBLIC_KEY is the same as
  // missing: we cannot verify, so we fail closed.
  if (!signature || !timestamp || !publicKey.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Freshness BEFORE the crypto: it is the cheaper of the two, and a replayed
  // payload must never reach a handler regardless of how good its signature is.
  if (!interactionIsFresh(timestamp)) {
    return NextResponse.json({ error: "Stale interaction" }, { status: 401 });
  }

  const valid = await verifyInteraction(rawBody, signature, timestamp, publicKey.key);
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

  // Shutdown mode (lib/shutdown.ts): commands, buttons and modals act on
  // Ripple accounts, so every one is refused. PING above still answers, or
  // Discord would drop the endpoint.
  if (await isShutDown()) {
    if (interaction.type === DISCORD_INTERACTION_AUTOCOMPLETE) {
      return NextResponse.json({ type: DISCORD_RESPONSE_AUTOCOMPLETE_RESULT, data: { choices: [] } });
    }
    return ephemeral(SHUTDOWN_MESSAGE);
  }

  // 2) Slash command (APPLICATION_COMMAND, type 2) — /remind, /note.
  //
  // A FOURTH branch on this already-signature-verified endpoint, not a second
  // endpoint and not a gateway connection: a slash command is just another
  // interaction type on the same URL. Identity comes from the caller's LINKED
  // Discord account (User.discordUserId) and authority is re-derived from
  // BrandTeamMember on every call — never from the channel or guild this was
  // typed in, which say WHERE and not WHO. Answered immediately (never
  // deferred); see lib/discord/commands/handle.ts for that decision.
  if (interaction.type === DISCORD_INTERACTION_APPLICATION_COMMAND) {
    const response = await handleDiscordCommand(interaction);
    return NextResponse.json(response);
  }

  // 3) Autocomplete (type 4) — the `creator:` picker, scoped to the caller's
  // OWN roster. Cannot be deferred by Discord's design, so the handler is kept
  // to two indexed reads.
  if (interaction.type === DISCORD_INTERACTION_AUTOCOMPLETE) {
    const response = await handleDiscordAutocomplete(interaction);
    return NextResponse.json(response);
  }

  // 4) Button click.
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

  // 5) Reject-reason modal submit.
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
