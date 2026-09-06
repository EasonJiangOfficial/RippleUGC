/**
 * discord-notifications-12 (MINOR, documentation) — two docblocks tell the next
 * maintainer the digest falls back to the org's shared channel. It does not,
 * deliberately, and re-introducing that fallback would be a privacy incident.
 *
 * `resolveDigestChannelId` returns `mapping?.channelId ?? null` with no fallback
 * whatsoever, and its own docblock says why (lib/community/discord-digest.ts:
 * 628-634):
 *
 *     // Deliberately does NOT fall back to the org's shared channelId/
 *     // feedbackChannelId — a personal digest must never land in a channel
 *     // other members can read (Codex HIGH: shared-fallback IDOR/privacy).
 *
 * Two other docblocks contradict it:
 *   worker/daily-discord-digest.ts:14-16
 *     "send it to the member's private channel (CreatorApprovalChannel mapping,
 *      else the org's fallback channel)"
 *   lib/community/discord-digest.ts:473-474
 *     "whether THIS creator has a deliverable channel (a per-creator mapping,
 *      or the org's fallback channel)"
 *
 * The worker's own inline comment 130 lines below the first one is correct
 * ("Enabled but no channel mapped and no fallback", :148), so the file
 * disagrees with itself. Both stale lines describe the shape a security review
 * removed, which makes them the most dangerous kind of stale comment: a
 * maintainer reading either would treat restoring the fallback as fixing a
 * regression.
 *
 * WHAT THE USER IS TOLD: nothing today — this is invisible to users, which is
 * why it is MINOR. What it costs is the next change: an org that enables
 * digests and maps no channels has every member skipped forever with no alert
 * (checklist J2), and the two comments say that is a bug rather than the design.
 *
 * Repro (lane discord_notifications; no database or stub needed — the defect is
 * in the source both call sites read):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-12-digest-docblocks-promise-a-fallback-channel.test.ts
 *
 * Invariant broken: the digest's destination is the per-creator mapping and
 * nothing else — stated once, in code, and not contradicted in prose.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { resolveDigestChannelId } from "@/lib/community/discord-digest";

const FILES = [
  "worker/daily-discord-digest.ts",
  "lib/community/discord-digest.ts",
] as const;

describe("discord-notifications-12 — the digest's documented destination", () => {
  it("has no fallback channel in code", async () => {
    // The behaviour the comments should describe: an unmapped creator resolves
    // to null, never to the org's shared channel.
    const channelId = await resolveDigestChannelId(
      {
        messagingId: "qa-dn12-no-such-messaging",
        botToken: "qa",
        orgName: "DN12",
        isCommunity: true,
        guildId: "800000000000000121",
      },
      "qa-dn12-unmapped-creator",
    );
    expect(channelId).toBeNull();
    // Nothing was written by the read.
    expect(await prisma.creatorApprovalChannel.count({
      where: { creatorUserId: "qa-dn12-unmapped-creator" },
    })).toBe(0);
  });

  it("is not described as having one", () => {
    const stale: string[] = [];
    for (const file of FILES) {
      const raw = readFileSync(path.join(process.cwd(), file), "utf8");
      // Both stale sentences WRAP across comment lines, so strip the leading
      // comment markers and flatten before matching. The offset of each match
      // is mapped back to a line number for the report.
      const flat = raw.replace(/^[ \t]*(\/\/|\*|\/\*+)[ \t]?/gm, "");
      const offsets: number[] = [];
      for (let i = 0; i < flat.length; i += 1) if (flat[i] === "\n") offsets.push(i);
      const oneLine = flat.replace(/\n/g, " ");
      const re = /\b(else|or) the org's (shared )?fallback\s+channel/gi;
      for (const m of oneLine.matchAll(re)) {
        const line = offsets.findIndex((o) => o >= (m.index ?? 0)) + 1;
        stale.push(`${file}:~${line}: …${m[0]}…`);
      }
    }
    expect(stale).toEqual([]);
  });
});
