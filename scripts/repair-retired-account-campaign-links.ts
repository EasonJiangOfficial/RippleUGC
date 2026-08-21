/**
 * ONE-OFF REPAIR — put back the `campaignId` that retirement wrongly cleared.
 *
 * WHAT WENT WRONG: between #1380 and the fix on 2026-08-20,
 * `retireSupersededAccounts` retired a superseded row with
 * `{ disconnectedAt: new Date(), campaignId: null }`. Both pay paths scope the
 * earnings basis by `connectedAccount.campaign.brandId`, so nulling the link
 * erased every video that row had ever published from the brand's pay cycle.
 * A creator who followed the reconnect banner during an OPEN cycle could be
 * paid $0 for real, published, viewed work.
 *
 * `lib/accounts/retire-superseded.ts` no longer clears the link, so no NEW row
 * can land in this state. This script is for the rows that already did.
 *
 * WHAT IT RESTORES, AND FROM WHERE
 * ────────────────────────────────
 * The original `campaignId` is gone — it was overwritten with NULL, not moved.
 * It is recovered from the SURVIVOR: the live row this one was superseded by,
 * found with the same rule the live path uses (`findSupersededAccounts`,
 * inverted) —
 *
 *     same userId + same platform + same normalized @handle
 *   + a DIFFERENT provider + the survivor is still live
 *
 * The survivor holds the campaign now (retirement either left it in place or
 * the retired row's own link was adopted onto it), so the survivor's
 * `campaignId` IS the campaign the retired row belonged to.
 *
 * IT REFUSES TO GUESS. A candidate is skipped, loudly, when:
 *   - it has no usable handle, or its "handle" is really the provider's own id
 *     (the OAuth callback's `username || platformUserId` fallback);
 *   - MORE THAN ONE live cross-provider row shares the handle — ambiguous;
 *   - the survivor itself has no `campaignId` — there is nothing to restore.
 * A row retired by any OTHER path (`lib/remove-creator.ts` detaches a creator
 * and nulls `campaignId` deliberately) has no such survivor, so it is never
 * touched. That is the safety rail: this script only reverses a write it can
 * prove was the retirement bug.
 *
 * `disconnectedAt` is NOT changed. The row stays retired and stays invisible to
 * every live-account read — only its history is re-attached.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only — no UPDATE, no external
 * call. Read the printed counts, then re-run with `--apply`.
 *
 *   Dry run (default, zero writes):
 *     npx tsx scripts/repair-retired-account-campaign-links.ts
 *
 *   Apply:
 *     npx tsx scripts/repair-retired-account-campaign-links.ts --apply
 *
 *   Options:
 *     --user=<id>   Repair one creator only. Default: every creator.
 *
 * Reads DATABASE_URL from the environment like every other script here.
 */
import { prisma } from "@/lib/prisma";
import { normalizeHandle } from "@/lib/accounts/retire-superseded";

/** A retired row that lost its campaign link, as this script reads it. */
export interface RetiredRow {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  platformUserId: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
}

/** A live row that could be the survivor of a retired one. */
export interface LiveRow {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  campaignId: string | null;
}

export type Decision =
  | { kind: "repair"; row: RetiredRow; survivor: LiveRow; campaignId: string }
  | { kind: "skip"; row: RetiredRow; reason: string };

/**
 * Decide what to do with one retired row, given every live row for its owner.
 *
 * PURE — no I/O, so the rule itself is unit-testable without a database. This
 * is the whole safety surface of the script; everything else is plumbing.
 */
export function decideRepair(row: RetiredRow, live: readonly LiveRow[]): Decision {
  if (row.campaignId !== null) {
    return { kind: "skip", row, reason: "already has a campaign link" };
  }

  const handle = normalizeHandle(row.username);
  if (!handle) {
    return { kind: "skip", row, reason: "no usable handle" };
  }
  if (handle === normalizeHandle(row.platformUserId)) {
    // The callback's `username || platformUserId` fallback — matching a raw
    // provider id against a handle would be meaningless.
    return { kind: "skip", row, reason: "handle is really the provider id" };
  }

  const survivors = live.filter(
    (a) =>
      a.id !== row.id &&
      a.userId === row.userId &&
      a.platform === row.platform &&
      // THE SAFETY RAIL — the same rule findSupersededAccounts uses. Two rows
      // from the SAME provider are two genuinely different accounts.
      a.provider !== row.provider &&
      normalizeHandle(a.username) === handle,
  );

  if (survivors.length === 0) {
    return { kind: "skip", row, reason: "no live cross-provider survivor" };
  }
  if (survivors.length > 1) {
    return {
      kind: "skip",
      row,
      reason: `ambiguous — ${survivors.length} live survivors share this handle`,
    };
  }

  const survivor = survivors[0];
  if (!survivor.campaignId) {
    return { kind: "skip", row, reason: "survivor holds no campaign link" };
  }

  return { kind: "repair", row, survivor, campaignId: survivor.campaignId };
}

async function main() {
  // Parsed inside main() rather than at module scope so the flags are part of
  // the call, not of the import — which is what makes `--apply` (a write) and
  // the default dry run testable at all.
  const APPLY = process.argv.includes("--apply");
  const USER_ARG = process.argv
    .find((a) => a.startsWith("--user="))
    ?.slice("--user=".length);

  console.log(
    APPLY
      ? "MODE: APPLY — this will write."
      : "MODE: DRY RUN — SELECTs only, nothing is written. Re-run with --apply.",
  );

  const scope = USER_ARG ? { userId: USER_ARG } : {};

  const retired = await prisma.connectedAccount.findMany({
    where: { disconnectedAt: { not: null }, campaignId: null, ...scope },
    select: {
      id: true,
      userId: true,
      platform: true,
      username: true,
      provider: true,
      platformUserId: true,
      campaignId: true,
      disconnectedAt: true,
    },
    orderBy: { disconnectedAt: "desc" },
  });

  if (retired.length === 0) {
    console.log("No retired rows are missing a campaign link. Nothing to do.");
    return;
  }

  const live = await prisma.connectedAccount.findMany({
    where: {
      disconnectedAt: null,
      userId: { in: Array.from(new Set(retired.map((r) => r.userId))) },
    },
    select: {
      id: true,
      userId: true,
      platform: true,
      username: true,
      provider: true,
      campaignId: true,
    },
  });
  const liveByUser = new Map<string, LiveRow[]>();
  for (const a of live) {
    const rows = liveByUser.get(a.userId) ?? [];
    rows.push(a);
    liveByUser.set(a.userId, rows);
  }

  let repaired = 0;
  let posts = 0;
  let views = 0;
  const skips = new Map<string, number>();
  const creators = new Set<string>();

  for (const row of retired) {
    const decision = decideRepair(row, liveByUser.get(row.userId) ?? []);

    if (decision.kind === "skip") {
      skips.set(decision.reason, (skips.get(decision.reason) ?? 0) + 1);
      console.log(
        `  SKIP   ${row.platform} @${row.username} (${row.id}) — ${decision.reason}`,
      );
      continue;
    }

    // Sizing only — how much published history this row re-attaches.
    const agg = await prisma.platformPost.aggregate({
      where: { connectedAccountId: row.id },
      _count: { id: true },
      _sum: { viewCount: true },
    });

    repaired++;
    creators.add(row.userId);
    posts += agg._count.id;
    views += agg._sum.viewCount ?? 0;

    console.log(
      `  REPAIR ${row.platform} @${row.username} (${row.id}) [${row.provider}] ` +
        `→ campaignId=${decision.campaignId} (from survivor ${decision.survivor.id} ` +
        `[${decision.survivor.provider}]) — ${agg._count.id} post(s), ` +
        `${agg._sum.viewCount ?? 0} view(s)`,
    );

    if (APPLY) {
      // Guarded on `campaignId: null` so a concurrent write cannot be
      // clobbered: if anything set the link between the read above and this
      // update, the update matches nothing and says so.
      const res = await prisma.connectedAccount.updateMany({
        where: { id: row.id, campaignId: null },
        data: { campaignId: decision.campaignId },
      });
      console.log(
        res.count === 1
          ? `    applied.`
          : `    SKIPPED at write time — the row changed under us (count=${res.count}).`,
      );
    }
  }

  console.log("");
  console.log(`retired rows examined     : ${retired.length}`);
  console.log(`rows to repair            : ${repaired}`);
  console.log(`creators affected         : ${creators.size}`);
  console.log(`published posts re-linked : ${posts}`);
  console.log(`views re-linked           : ${views}`);
  for (const [reason, n] of skips) {
    console.log(`skipped (${reason}): ${n}`);
  }
  if (!APPLY) console.log("\nNothing was written. Re-run with --apply.");
}

// Guarded so importing this module (e.g. from a test, to exercise the pure
// rule above) never triggers a live run against DATABASE_URL — the same guard
// scripts/repair-superseded-accounts.ts uses.
if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

export { main };
