/**
 * ONE-OFF REPAIR — retire the duplicate rows the cross-provider reconnect bug
 * already created in production.
 *
 * WHAT WENT WRONG: the Outstand OAuth callback (deleted in PR #1509) upserted on
 * `@@unique([userId, platform, platformUserId])`. `platformUserId` is
 * PROVIDER-SPECIFIC — Post for Me and Outstand return different ids for the
 * same social account — so a reconnect never matched and always inserted a
 * SECOND live row. Creators see one handle twice: one card green, one card
 * "Needs Reconnect". The dead row kept every scheduled PostTarget, and Post
 * for Me's subscription has since lapsed (401 Invalid or expired token), so
 * those posts cannot publish.
 *
 * Every surviving connect path now calls `retireSupersededAccounts`
 * (`app/api/webhooks/post-for-me/route.ts`, `lib/providers/pfm-reconcile.ts`),
 * so NEW reconnects self-heal. This script is for the rows that already exist.
 *
 * It applies exactly the same rule and the same writes as the live path
 * (lib/accounts/retire-superseded.ts) — one implementation, so a repaired row
 * is indistinguishable from one a reconnect fixed. Read that module's header
 * for the matching rule and the two cases it deliberately does not catch
 * (a renamed handle, a recycled handle).
 *
 * NOTHING IS DELETED. The old row is soft-retired with `disconnectedAt`, which
 * every read in the app already filters on. Its published history, its
 * PlatformPosts and its earnings attribution stay attached to it.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only — no UPDATE, no external
 * call. Read the printed counts, then re-run with `--apply`.
 *
 *   Dry run (default, zero writes):
 *     npx tsx scripts/repair-superseded-accounts.ts
 *
 *   Apply:
 *     npx tsx scripts/repair-superseded-accounts.ts --apply
 *
 *   Options:
 *     --user=<id>   Repair one creator only. Default: every creator.
 *
 * Reads DATABASE_URL from the environment like every other script here.
 */
import { prisma } from "@/lib/prisma";
import {
  findSupersededAccounts,
  retireSupersededAccounts,
  normalizeHandle,
  type SurvivingAccount,
} from "@/lib/accounts/retire-superseded";
import { isRetiredProvider } from "@/lib/providers/types";

/** A live row as this script reads it. */
export type CandidateRow = SurvivingAccount & { createdAt: Date };

/**
 * Group live rows by creator + platform + normalized handle, and keep only the
 * groups that are genuinely a cross-provider duplicate.
 *
 * Same rule as the live path (`findSupersededAccounts`), applied to a whole
 * snapshot instead of one reconnect:
 *   - a row with no usable handle, or whose "handle" is really the provider's
 *     own id (the callback's `username || platformUserId` fallback), is not
 *     comparable to anything and is dropped;
 *   - a group of rows that all share ONE provider is two genuinely different
 *     accounts, never a duplicate — that is the safety rail;
 *   - the survivor is the NEWEST row, i.e. the one the creator just
 *     reconnected and can see working.
 *
 * Pure: rows must already be ordered `createdAt` ascending.
 */
export function groupDuplicateCandidates(
  rows: readonly CandidateRow[],
): Array<{ survivor: CandidateRow; rows: CandidateRow[] }> {
  const groups = new Map<string, CandidateRow[]>();
  for (const a of rows) {
    const handle = normalizeHandle(a.username);
    if (!handle || handle === normalizeHandle(a.platformUserId)) continue;
    const key = `${a.userId}|${a.platform}|${handle}`;
    const g = groups.get(key);
    if (g) g.push(a);
    else groups.set(key, [a]);
  }

  const out: Array<{ survivor: CandidateRow; rows: CandidateRow[] }> = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    if (new Set(g.map((r) => r.provider)).size < 2) continue;
    // Newest wins, but never a row on a RETIRED provider — that row is dead by
    // definition, and picking it would retire the creator's working account
    // instead of the dead one. See the matching clause in
    // `findSupersededAccounts`, which refuses the same survivor.
    const eligible = g.filter((r) => !isRetiredProvider(r.provider));
    if (eligible.length === 0) continue;
    out.push({ survivor: eligible[eligible.length - 1], rows: g });
  }
  return out;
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

  const live = await prisma.connectedAccount.findMany({
    where: { disconnectedAt: null, ...(USER_ARG ? { userId: USER_ARG } : {}) },
    select: {
      id: true,
      userId: true,
      platform: true,
      username: true,
      provider: true,
      platformUserId: true,
      campaignId: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  let duplicateGroups = 0;
  let wouldRetire = 0;
  let wouldRepoint = 0;
  let wouldSkipDuplicateTarget = 0;
  const creators = new Set<string>();

  for (const { survivor } of groupDuplicateCandidates(live)) {
    const superseded = await findSupersededAccounts(survivor);
    if (superseded.length === 0) continue;

    duplicateGroups++;
    wouldRetire += superseded.length;
    creators.add(survivor.userId);

    const movable = await prisma.postTarget.findMany({
      where: {
        connectedAccountId: { in: superseded.map((s) => s.id) },
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
        scheduledPost: { status: "SCHEDULED" },
      },
      select: { id: true, scheduledPostId: true },
    });
    const clash = await prisma.postTarget.count({
      where: {
        connectedAccountId: survivor.id,
        scheduledPostId: { in: movable.map((t) => t.scheduledPostId) },
      },
    });
    wouldRepoint += movable.length - clash;
    wouldSkipDuplicateTarget += clash;

    console.log(
      `  ${survivor.platform} @${survivor.username} (user ${survivor.userId}) — ` +
        `keep ${survivor.id} [${survivor.provider}], retire ` +
        superseded.map((s) => `${s.id} [${s.provider}]`).join(", ") +
        ` — ${movable.length} pending target(s)`,
    );

    if (APPLY) {
      const result = await prisma.$transaction((tx) =>
        retireSupersededAccounts(survivor, tx),
      );
      console.log(
        `    applied: retired ${result.retiredAccountIds.length}, ` +
          `re-pointed ${result.repointedTargetIds.length}, ` +
          `left ${result.duplicateTargetIds.length} duplicate target(s)`,
      );
    }
  }

  console.log("");
  console.log(`duplicate groups          : ${duplicateGroups}`);
  console.log(`creators affected         : ${creators.size}`);
  console.log(`accounts to retire        : ${wouldRetire}`);
  console.log(`pending targets to move   : ${wouldRepoint}`);
  console.log(`targets left (dup on new) : ${wouldSkipDuplicateTarget}`);
  if (!APPLY) console.log("\nNothing was written. Re-run with --apply.");
}

// Guarded so importing this module (e.g. from a test, to exercise the
// grouping rule above) never triggers a live run against DATABASE_URL —
// the same guard scripts/cleanup-abandoned-shells.ts uses.
if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

export { main };
