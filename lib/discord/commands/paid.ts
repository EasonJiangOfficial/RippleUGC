/**
 * lib/discord/commands/paid.ts — `/paid`: THE OWNER SETTLES A WITHDRAWAL FROM
 * THE EDITOR'S OWN DISCORD CHANNEL.
 *
 * Owner, 2026-08-14, verbatim: *"when they hit request turn it to pending until
 * I've done a slash paid command in the discord channel with the editor or on
 * the admin panel I've switched the status to paid"*, and: *"/paid is only for
 * the ripple ugc discord server"*.
 *
 * ═══ ⛔ FOUR INDEPENDENT CHECKS, AND NONE OF THEM IS THE REGISTRATION ═══════
 * `/paid` is registered guild-scoped to the Ripple server only
 * (`RIPPLE_ONLY_COMMAND_DEFINITIONS`). That controls which pickers it APPEARS
 * in. It controls nothing about what a request can DO — a crafted interaction
 * is just JSON arriving at a public endpoint. So every call re-checks, in this
 * order, cheapest and most-scoping first:
 *
 *   1. GUILD. `guild_id` must be the configured Ripple guild. A mis-registration
 *      or a replayed payload from anywhere else dies here.
 *   2. WHO. The invoking Discord snowflake must resolve to a Ripple `User` with
 *      `adminRole === "ADMIN"`. ⚠️ THIS IS THE ONE THAT MATTERS MOST: the
 *      command is run IN THE EDITOR'S OWN CHANNEL, so the editor can see it and
 *      can type it. Without this check an editor would settle their own
 *      withdrawal — marking their own money paid, permanently, because SETTLED
 *      stays subtracted from the balance forever. Being in the channel is not
 *      authority; nothing about Discord's channel access maps to a Ripple
 *      permission. (Same posture as channel-map.ts: "authorisation does not
 *      come from the channel".)
 *   3. WHICH. The channel must map to exactly one provisioned editor channel
 *      (`DiscordMemberProvision.supportChannelId` / `.editingChannelId`). No
 *      mapping = REFUSE. It never falls back to "the oldest open request" or
 *      any other guess: settling the wrong person's money is unrecoverable by
 *      software, because the correction is a human sending or clawing back a
 *      real payment.
 *   4. NOT YOURSELF. The resolved editor must not BE the acting admin. Check 2
 *      proves Ripple-admin, which an editor can also hold — and an admin-editor
 *      settling their own request is one person on both sides of a payment
 *      nobody else confirms. Four eyes is the control; this is what keeps it.
 *
 * ═══ ONE SETTLE FUNCTION, TWO CALLERS ══════════════════════════════════════
 * This module contains NO state transition of its own. It resolves an editor
 * and calls `settleEditorWithdrawalRequest` — the exact function
 * `app/api/admin/editor-withdrawals` calls. Two implementations of "mark paid"
 * is how the Discord surface and the admin panel come to disagree about whether
 * somebody has been paid, and the money semantics (SETTLED stays committed
 * forever; `EditorEarning` rows are NOT flipped to PAID) are stated once, over
 * there, rather than re-derived here.
 *
 * ═══ IDEMPOTENT BY THE SAME CAS THE PANEL USES ═════════════════════════════
 * `settleEditorWithdrawalRequest` updates `WHERE status = 'REQUESTED'`. A second
 * `/paid` matches zero rows and comes back `NOT_OPEN`, which is reported as
 * "already marked paid" rather than as an error — running it twice is a normal
 * thing for a human to do, not a fault.
 *
 * ⛔ MOVES NO MONEY. It writes a status, exactly like the admin button.
 *
 * NO next/*: prisma + the pure interaction helpers.
 */
import { prisma } from "@/lib/prisma";
import { formatCredits } from "@/lib/credits/cash-value";
import {
  editorWithdrawalStatusLabel,
  settleEditorWithdrawalRequest,
  EDITOR_WITHDRAWAL_OPEN_STATUS,
} from "@/lib/editor/withdrawal";
import { notifyEditorWithdrawalOutcome } from "@/lib/editor/withdrawal-notify";
import { getDiscordMembershipConfig } from "../community-config";
import { REFERENCE_OPTION } from "./definitions";
import {
  commandActorId,
  ephemeralReply,
  stringOption,
  type CommandInteraction,
  type InteractionResponse,
} from "./interaction";

/**
 * The acting admin, or why not.
 *
 * ⚠️ `adminRole` IS RE-READ FROM THE DATABASE ON EVERY CALL. Nothing is cached
 * and nothing is carried on the interaction: a revoked admin must lose this
 * command on their next keystroke, not at the end of some TTL.
 */
async function resolveActingAdmin(
  discordUserId: string,
): Promise<{ userId: string } | null> {
  const user = await prisma.user.findUnique({
    where: { discordUserId },
    select: { id: true, adminRole: true },
  });
  if (!user || user.adminRole !== "ADMIN") return null;
  return { userId: user.id };
}

/**
 * The Ripple editor whose private channel this is.
 *
 * `findMany` + a count, not `findFirst`: the schema does not make a channel id
 * unique across provision rows, and taking the first row of an ambiguous answer
 * would settle an arbitrary person's withdrawal. Ambiguity REFUSES, exactly as
 * `resolveCreatorFromChannel` does for a note.
 */
async function resolveEditorFromChannel(
  guildId: string,
  channelId: string,
): Promise<
  | { kind: "ok"; userId: string }
  | { kind: "none" }
  | { kind: "ambiguous" }
  | { kind: "unlinked" }
> {
  const rows = await prisma.discordMemberProvision.findMany({
    where: {
      guildId,
      OR: [{ supportChannelId: channelId }, { editingChannelId: channelId }],
    },
    select: { userId: true },
    take: 4,
  });
  if (rows.length === 0) return { kind: "none" };
  const userIds = [...new Set(rows.map((r) => r.userId).filter((id): id is string => !!id))];
  // Rows exist but none carries a Ripple account: the Discord member never
  // linked. A DIFFERENT answer from "no channel here" — the owner is standing
  // in a real provisioned channel and deserves to know which half is missing.
  if (userIds.length === 0) return { kind: "unlinked" };
  if (userIds.length > 1) return { kind: "ambiguous" };
  return { kind: "ok", userId: userIds[0] };
}

/**
 * `/paid` — settle the open withdrawal for the editor whose channel this is.
 *
 * NEVER THROWS a business refusal: every outcome is an ephemeral sentence, so
 * the owner always learns what happened. Ephemeral because the reply names an
 * amount and a person, and the editor is in this channel.
 */
export async function handlePaid(
  interaction: CommandInteraction,
): Promise<InteractionResponse> {
  // ── 1. GUILD. Cheapest, most scoping, and the one that survives a
  //       mis-registration. Unconfigured counts as a refusal (fail closed):
  //       with no guild id to compare against, "is this the Ripple server?" has
  //       no answer, and an unanswerable authorisation question is a no.
  const config = getDiscordMembershipConfig();
  if (!config.configured) {
    return ephemeralReply(
      "I can't settle anything: this deployment has no Ripple guild configured " +
        `(${config.missing.join(", ")} unset), so I can't confirm which server ` +
        "this is. Nothing was changed.",
    );
  }
  if (interaction.guild_id !== config.value.guildId) {
    return ephemeralReply(
      "`/paid` only works in the Ripple UGC server. Nothing was changed.",
    );
  }

  // ── 2. WHO. See the header — this is the check the whole command hangs on.
  const snowflake = commandActorId(interaction);
  const admin = snowflake ? await resolveActingAdmin(snowflake) : null;
  if (!admin) {
    // ⚠️ ONE MESSAGE FOR "not linked", "not an admin" AND "no such user". The
    // editor can run this command in their own channel, so a reply that
    // distinguished the cases would tell them exactly which half to work on.
    // It also never says "you are not an admin" as an accusation — it says
    // what the command is for.
    return ephemeralReply(
      "`/paid` is for whoever actually sends the money — a Ripple admin with " +
        "their Discord account linked. Nothing was changed.",
    );
  }

  // ── 3. WHICH. The channel names the editor; nothing the caller typed does.
  const channelId = interaction.channel_id;
  if (!channelId) {
    return ephemeralReply(
      "I couldn't tell which channel this is, so I don't know whose withdrawal " +
        "to settle. Nothing was changed.",
    );
  }
  const found = await resolveEditorFromChannel(config.value.guildId, channelId);
  if (found.kind === "none") {
    return ephemeralReply(
      "This channel isn't one of the private editor channels Ripple created, so " +
        "I don't know whose withdrawal you mean. Run `/paid` in that editor's own " +
        "channel, or mark it paid in /admin?tab=editors. Nothing was changed.",
    );
  }
  if (found.kind === "unlinked") {
    return ephemeralReply(
      "This is a Ripple-created channel, but the Discord account it belongs to " +
        "has never been linked to a Ripple login, so I can't tell which editor " +
        "it is. Nothing was changed.",
    );
  }
  if (found.kind === "ambiguous") {
    // Refuse rather than pick. Settling the wrong person's money is corrected
    // by a human moving real cash, not by an undo.
    return ephemeralReply(
      "More than one editor is mapped to this channel, so I won't guess whose " +
        "withdrawal to settle. Use /admin?tab=editors. Nothing was changed.",
    );
  }

  // ── 4. NOT YOUR OWN. Check 2 proves the caller is a Ripple ADMIN; it does
  //       NOT prove they are not also the editor being paid. `adminRole` is a
  //       Ripple-wide role and an editor can hold it — staff who also edit, the
  //       owner testing the editor flow, a promoted contractor. Such a person
  //       standing in their own provisioned channel is payer and payee at once,
  //       and nobody independent ever confirms the money left. Four eyes IS the
  //       control on this command, so it refuses and names another admin's
  //       route. (Same reasoning as check 2, one step further: being an admin is
  //       not authority to settle YOURSELF.)
  if (found.userId === admin.userId) {
    return ephemeralReply(
      "You can't mark your **own** withdrawal paid — someone else has to " +
        "confirm the money actually left. Ask another Ripple admin to run " +
        "`/paid` here, or to settle it in /admin?tab=editors. Nothing was changed.",
    );
  }

  // ── The open request. One at a time (the partial unique index), so "the open
  //    one" is unambiguous by construction rather than by an ordering choice.
  const open = await prisma.editorWithdrawalRequest.findFirst({
    where: { editorUserId: found.userId, status: EDITOR_WITHDRAWAL_OPEN_STATUS },
    select: { id: true, amountCents: true },
  });
  if (!open) {
    const last = await prisma.editorWithdrawalRequest.findFirst({
      where: { editorUserId: found.userId },
      orderBy: { requestedAt: "desc" },
      select: { status: true, amountCents: true },
    });
    // ⚠️ THE IDEMPOTENT PATH, and it reads as a normal answer rather than an
    // error: running `/paid` twice is a thing a human does.
    if (last) {
      return ephemeralReply(
        `Nothing pending for this editor — their last request for ` +
          `$${formatCredits(last.amountCents)} is already ` +
          `**${editorWithdrawalStatusLabel(last.status)}**. Nothing was changed.`,
      );
    }
    return ephemeralReply(
      "This editor has no withdrawal requests at all, so there's nothing to " +
        "mark paid. Nothing was changed.",
    );
  }

  const reference = stringOption(interaction, REFERENCE_OPTION);
  // THE ONE SHARED SETTLE FUNCTION — the same call the admin panel makes.
  const result = await settleEditorWithdrawalRequest(
    open.id,
    admin.userId,
    reference,
  );

  if (!result.ok) {
    // NOT_OPEN here means a concurrent settle (the admin panel, or a second
    // `/paid`) won the CAS between the read above and this write. Reported as
    // the same "already paid" outcome, not as a failure.
    return ephemeralReply(
      result.refusal === "NOT_OPEN"
        ? "Someone just marked that one paid — it's settled. Nothing was changed by this command."
        : `I couldn't settle that request: ${result.error}`,
    );
  }

  const editor = await prisma.user
    .findUnique({
      where: { id: result.request.editorUserId },
      select: { name: true, email: true },
    })
    .catch(() => null);
  if (editor?.email) {
    await notifyEditorWithdrawalOutcome({
      requestId: result.request.id,
      editorUserId: result.request.editorUserId,
      editorName: editor.name,
      editorEmail: editor.email,
      amountCents: result.request.amountCents,
      outcome: "SETTLED",
      cancelReason: null,
    }).catch(() => undefined);
  }

  return ephemeralReply(
    `Marked **${editorWithdrawalStatusLabel(result.request.status)}**: ` +
      `$${result.request.amountCredits} to ${result.request.paypalEmailMasked}` +
      `${reference ? ` (${reference})` : ""}.\n` +
      "⚠️ This records that YOU sent the money. Ripple has not sent anything — " +
      "if you haven't PayPal'd them yet, do that now.",
  );
}
