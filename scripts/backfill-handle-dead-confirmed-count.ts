/**
 * Backfill `PublicCreator.handleDeadConfirmedCount` / `handleDeadLastAttemptAt`
 * for rows whose scrapeError ALREADY shows a confirmed-gone signal
 * (`classifyHandleScrapeSignal` returns `confirmed-gone`) but whose
 * confirmation counter is still stuck at 0 with `handleDeadLastAttemptAt`
 * null.
 *
 * ROOT CAUSE: `lib/inspiration/handle-dead-state.ts`'s classifier did not
 * match tiktok-api23's "Could not resolve secUid for @X" (the TikTok
 * user-lookup-came-back-empty signal) until commit dec1e9a2 (#1177, deployed
 * to the Railway worker 2026-07-30T07:03Z). Every scrape attempt before that
 * fix classified this exact message as "indeterminate", which explicitly
 * RESETS `handleDeadConfirmedCount` to 0 and `handleDeadLastAttemptAt` to
 * null on every single attempt (see `decideHandleDeadStateUpdate`) — so no
 * TikTok row could EVER accumulate the 3 confirmations
 * (`HANDLE_DEAD_CONFIRMATIONS_REQUIRED`) needed to set `handleDeadAt`, no
 * matter how many times the same dead handle was re-scraped and re-billed.
 *
 * Production audit (2026-07-30, read-only): of 108 candidate rows whose
 * scrapeError matches a confirmed-gone phrase, only 2 (both Instagram) had
 * `handleDeadAt` set; the other 106 (all TikTok) sat at
 * handleDeadConfirmedCount=0, handleDeadLastAttemptAt=null, despite repeated
 * identical "Could not resolve secUid" failures on every rotation tick.
 *
 * The classifier fix alone self-heals this WITHOUT a backfill: the next 3
 * rotation ticks (each >= HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS = 20h apart)
 * will now correctly count toward the threshold. But that is ~2-3 more days
 * of continued re-billing for 106 rows before the guard engages on its own.
 *
 * This script does NOT jump straight to `handleDeadAt` (that would skip the
 * multi-attempt safety net the confirmation ladder exists to provide, for
 * evidence that is only a SINGLE currently-stored sample). It instead
 * credits the CURRENT scrapeError as confirmation #1 (as it should have been
 * counted the moment it was first observed, had the classifier matched at
 * the time) — `handleDeadConfirmedCount: 1`, `handleDeadLastAttemptAt:
 * <that row's lastScrapedAt>` — so the row needs 2 MORE spaced, freshly
 * classified confirmed-gone attempts (not 3) to actually reach
 * `handleDeadAt`. `handleDeadAt` itself is left untouched by this script;
 * only the live scrape path (now running the fixed classifier) can ever set
 * it.
 *
 * Candidates: `handleDeadAt: null`, `handleDeadConfirmedCount: 0`,
 * `handleDeadLastAttemptAt: null`, `lastScrapedAt` not null (an attempt DID
 * happen), and the current `scrapeError` classifies as `confirmed-gone` via
 * the SAME shared classifier the live path uses (no re-implemented pattern
 * matching here — drift-proof by construction).
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without --apply this process issues SELECT-only queries and prints
 * candidate counts + a sample. It writes nothing and makes no external
 * (RapidAPI or otherwise) call of any kind — this script never scrapes.
 *
 *   Dry run (default, zero writes):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-handle-dead-confirmed-count.ts
 *
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-handle-dead-confirmed-count.ts --apply
 *
 *   Options:
 *     --limit=N   cap how many rows are updated in one run (apply mode only)
 */
import { prisma } from "@/lib/prisma";
import { classifyHandleScrapeSignal } from "@/lib/inspiration/handle-dead-state";

const APPLY = process.argv.includes("--apply");
const limitArg = process.argv.find((a) => a.startsWith("--limit="));
const LIMIT = limitArg ? Number(limitArg.split("=")[1]) : undefined;

async function main() {
  const rows = await prisma.publicCreator.findMany({
    where: {
      handleDeadAt: null,
      handleDeadConfirmedCount: 0,
      handleDeadLastAttemptAt: null,
      lastScrapedAt: { not: null },
      scrapeError: { not: null },
    },
    select: {
      id: true,
      platform: true,
      username: true,
      scrapeError: true,
      lastScrapedAt: true,
    },
  });

  const candidates = rows.filter(
    (r) => classifyHandleScrapeSignal(r.scrapeError).kind === "confirmed-gone",
  );

  const byPlatform: Record<string, number> = {};
  for (const c of candidates) byPlatform[c.platform] = (byPlatform[c.platform] ?? 0) + 1;

  console.log(`Scanned ${rows.length} scrapeError!=null rows with a stuck (0/null) confirmation counter.`);
  console.log(`Confirmed-gone candidates: ${candidates.length}`, byPlatform);
  console.log("Sample (up to 10):");
  for (const c of candidates.slice(0, 10)) {
    console.log(`  [${c.platform}] @${c.username} — lastScrapedAt=${c.lastScrapedAt?.toISOString()} — ${c.scrapeError?.slice(0, 120)}`);
  }

  if (!APPLY) {
    console.log("\nDry run only — no writes. Re-run with --apply to persist handleDeadConfirmedCount=1.");
    return;
  }

  const toApply = LIMIT ? candidates.slice(0, LIMIT) : candidates;
  console.log(`\nApplying to ${toApply.length} row(s)${LIMIT ? ` (--limit=${LIMIT})` : ""}...`);

  let updated = 0;
  for (const c of toApply) {
    await prisma.publicCreator.update({
      where: { id: c.id },
      data: {
        handleDeadConfirmedCount: 1,
        handleDeadLastAttemptAt: c.lastScrapedAt,
        // handleDeadReason is admin-audit-only and NULL until handleDeadAt
        // is first set (see schema comment) — intentionally left untouched.
      },
    });
    updated++;
  }
  console.log(`Done — updated ${updated} row(s). handleDeadAt itself was NOT touched.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
