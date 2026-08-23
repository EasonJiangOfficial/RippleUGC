/**
 * ONE-SHOT REPAIR — clear the phantom escrow kill-switch CRITICAL.
 *
 * Before the disengage-resolves fix, `setEscrowKillSwitch({ engaged: false })`
 * called `recordAlert` under ESCROW_KILL_SWITCH_ENGAGED with the SAME
 * fingerprint tuple the engage used. The fingerprint is
 * sha256(source:code:entityType:entityId) and carries no direction, so
 * disengaging RE-OPENED the CRITICAL instead of closing it. A platform that
 * was resumed weeks ago can still be showing that CRITICAL today.
 *
 * The fix closes this on the NEXT disengage. It cannot close a platform that
 * is ALREADY disengaged and has no reason to flip the switch again. That is
 * what this script is for.
 *
 * It touches exactly ONE row: the singleton
 * ESCROW_DISBURSEMENT / ESCROW_KILL_SWITCH_ENGAGED / escrowKillSwitch:default
 * fingerprint. It never touches the per-(payCycle, rail) refusal rows that
 * `alertEngaged` raises at dispatch time, and it REFUSES to run at all while
 * the switch is actually ENGAGED, because then the CRITICAL is true.
 *
 *   npx tsx scripts/escrow-kill-switch-clear-phantom-alert.ts              # dry run
 *   npx tsx scripts/escrow-kill-switch-clear-phantom-alert.ts --apply --actor "eason"
 */
import { prisma } from "@/lib/prisma";
import { computeFingerprint } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { readEscrowKillSwitch, ESCROW_KILL_SWITCH_ID } from "@/lib/escrow/kill-switch";

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const actor = argv[argv.indexOf("--actor") + 1] ?? "cli:repair";

  const state = await readEscrowKillSwitch();
  if (state.engaged) {
    console.error(
      "REFUSING: the kill switch is currently ENGAGED, so the CRITICAL is telling the truth.\n" +
        "Disengage it the normal way instead: npx tsx scripts/escrow-kill-switch.ts off --actor \"<you>\"",
    );
    process.exitCode = 1;
    return;
  }

  const fingerprint = computeFingerprint(
    ALERT_SOURCES.ESCROW_DISBURSEMENT,
    ALERT_CODES.ESCROW_KILL_SWITCH_ENGAGED,
    "escrowKillSwitch",
    ESCROW_KILL_SWITCH_ID,
  );

  const row = await prisma.systemAlert.findFirst({
    where: { fingerprint, resolvedAt: null },
    select: { id: true, severity: true, message: true, occurrenceCount: true, lastSeenAt: true },
  });

  if (!row) {
    console.log("Nothing to do: no OPEN escrow kill-switch alert row.");
    return;
  }

  console.log(
    `OPEN phantom row: id=${row.id} severity=${row.severity} ` +
      `occurrences=${row.occurrenceCount} lastSeen=${row.lastSeenAt.toISOString()}\n` +
      `  ${row.message.slice(0, 160)}`,
  );

  if (!apply) {
    console.log("\nDRY RUN. Re-run with --apply --actor \"<you>\" to resolve it.");
    return;
  }

  const res = await prisma.systemAlert.updateMany({
    where: { fingerprint, resolvedAt: null },
    data: { resolvedAt: new Date(), resolvedBy: `repair/phantom-kill-switch by ${actor}` },
  });
  console.log(`Resolved ${res.count} row(s).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
