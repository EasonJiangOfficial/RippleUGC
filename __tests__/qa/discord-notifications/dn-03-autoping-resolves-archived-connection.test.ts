/**
 * discord-notifications-03 — two helpers answer "which Discord connection is
 * this org's?" differently, so every creator alert ping stops silently while
 * the daily digest keeps working.
 *
 * `lib/community/discord-digest.ts:594-603` picks the org's DISCORD row with
 * `campaign: { brandId, userId: brandId, archivedAt: null }` ordered
 * `campaign.createdAt asc`, and calls that "the deterministic oldest-live-master
 * pick".
 *
 * `lib/alerts/auto-ping.ts:51-65` asks the same question with
 * `campaign: { brandId: orgId, userId: orgId }` — **no `archivedAt` filter and
 * no `orderBy`**. An org whose original master campaign was archived and
 * re-created therefore has two rows, and this helper can hand back the
 * archived one.
 *
 * That row is not merely stale. Archiving is how an org rotates a connection,
 * so the archived row commonly holds a token the current `ENCRYPTION_KEY` no
 * longer decrypts — and `send()` swallows exactly that at
 * lib/alerts/auto-ping.ts:83-84 (`catch { return false; }`). No throw, no
 * alert, no log. Every to-do / roadmap / campaign-change ping simply stops.
 *
 * WHAT THE USER IS TOLD: nothing. The leader's Alerts page still shows
 * auto-ping ON; the creator still gets the in-app row and the e-mail; the
 * nightly digest still arrives in the same channel, which is what makes the
 * missing pings look like a Discord problem rather than a Ripple one.
 *
 * The test seeds exactly that history — archived master first (as it happened
 * in time), live master second — gives the archived row an undecryptable token
 * and the live row a good one, then:
 *   - asserts the DIGEST resolver returns the LIVE connection (control), and
 *   - drives `notifyTodoReminder`, the sibling that DOES thread `orgId`
 *     (dn-02 covers the one that does not), and counts embeds at the stub.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-03-autoping-resolves-archived-connection.test.ts
 *
 * Invariant broken: one question, one answer — both resolvers must name the
 * same connection for an org.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { resolveOrgDiscordConnection } from "@/lib/community/discord-digest";
import { notifyTodoReminder } from "@/lib/notification-service";

const ORG = "qa-dn03-org";
const CREATOR = "qa-dn03-creator";
const LIVE_CHANNEL = "900000000000000031";
const OLD_CHANNEL = "900000000000000030";
const STUB = process.env.QA_STUB_BASE ?? "http://localhost:4101";

async function discordMessagePostCount(): Promise<number> {
  const res = await fetch(`${STUB}/qa/recorded`);
  const json = (await res.json()) as { recorded: { method: string; path: string }[] };
  return json.recorded.filter(
    (r) =>
      r.method === "POST" &&
      /^\/discord\/api\/v\d+\/channels\/[^/]+\/messages$/.test(r.path),
  ).length;
}

async function wipe() {
  await prisma.creatorTodo.deleteMany({ where: { creatorId: CREATOR } });
  await prisma.notification.deleteMany({ where: { userId: CREATOR } });
  await prisma.creatorApprovalChannel.deleteMany({ where: { creatorUserId: CREATOR } });
  await prisma.brandMembership.deleteMany({ where: { brandId: ORG } });
  await prisma.campaignMessaging.deleteMany({ where: { campaign: { brandId: ORG } } });
  await prisma.campaign.deleteMany({ where: { brandId: ORG } });
  await prisma.user.deleteMany({ where: { id: { in: [ORG, CREATOR] } } });
}

const ROUTING = { "todo-due": { autoPing: true, target: "creators" } };

beforeAll(async () => {
  await wipe();
  await prisma.user.createMany({
    data: [
      { id: ORG, email: "dn03-org@qa.local", name: "DN03 Community", orgType: "COMMUNITY" },
      { id: CREATOR, email: "dn03@qa.local", name: "DN03 Creator" },
    ],
  });

  // The ORIGINAL master, archived when the org re-connected Discord. Inserted
  // first, exactly as it happened in time. Its token no longer decrypts under
  // the current ENCRYPTION_KEY — the ordinary consequence of a rotation.
  const archived = await prisma.campaign.create({
    data: {
      id: "qa-dn03-campaign-old",
      brandId: ORG,
      userId: ORG,
      name: "DN03 master (archived)",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      archivedAt: new Date("2026-06-01T00:00:00.000Z"),
    },
  });
  const oldMessaging = await prisma.campaignMessaging.create({
    data: {
      campaignId: archived.id,
      platform: "DISCORD",
      guildId: "800000000000000030",
      botAccessToken: "not-a-valid-ciphertext",
      alertRouting: ROUTING,
    },
  });
  await prisma.creatorApprovalChannel.create({
    data: {
      campaignMessagingId: oldMessaging.id,
      creatorUserId: CREATOR,
      channelId: OLD_CHANNEL,
    },
  });

  // The LIVE master the org uses today.
  const live = await prisma.campaign.create({
    data: {
      id: "qa-dn03-campaign-live",
      brandId: ORG,
      userId: ORG,
      name: "DN03 master (live)",
      createdAt: new Date("2026-06-01T00:00:00.000Z"),
    },
  });
  const liveMessaging = await prisma.campaignMessaging.create({
    data: {
      campaignId: live.id,
      platform: "DISCORD",
      guildId: "800000000000000031",
      botAccessToken: encrypt("qa-dn03-live-bot-token"),
      alertRouting: ROUTING,
    },
  });
  await prisma.creatorApprovalChannel.create({
    data: {
      campaignMessagingId: liveMessaging.id,
      creatorUserId: CREATOR,
      channelId: LIVE_CHANNEL,
    },
  });

  await prisma.brandMembership.create({ data: { brandId: ORG, creatorId: CREATOR } });
});

afterAll(wipe);

describe("discord-notifications-03 — auto-ping resolves the archived connection", () => {
  it("digest finds the live connection; the alert ping finds nothing", async () => {
    // Control: the digest resolver is explicit about live-and-oldest.
    const digestConn = await resolveOrgDiscordConnection(ORG);
    expect(digestConn?.guildId).toBe("800000000000000031");

    const before = await discordMessagePostCount();
    const result = await notifyTodoReminder({
      userId: CREATOR,
      todoId: "qa-dn03-todo",
      dueDay: 20_700,
      title: "DN03 to-do",
      overdue: false,
      orgId: ORG,
    });
    expect(result.ok).toBe(true);
    expect(result.deduped).toBeFalsy();

    // The finding: auto-ping's unfiltered, unordered findFirst lands on the
    // archived row, its token will not decrypt, and `send` returns false.
    expect(await discordMessagePostCount()).toBe(before + 1);
  });
});
