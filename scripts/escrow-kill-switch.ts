/**
 * Escrow payout EMERGENCY STOP — operator CLI.
 *
 * THE INCIDENT PROCEDURE. Nobody reads code during an incident, so this is the
 * whole interface:
 *
 *   # STOP every escrow payout, right now
 *   npx dotenv -e .env.local -- npx tsx scripts/escrow-kill-switch.ts on \
 *     --actor "eason" --reason "PayPal double-send suspected, ticket #123"
 *
 *   # See the current state (read-only, safe to run any time)
 *   npx dotenv -e .env.local -- npx tsx scripts/escrow-kill-switch.ts status
 *
 *   # RESUME payouts
 *   npx dotenv -e .env.local -- npx tsx scripts/escrow-kill-switch.ts off --actor "eason"
 *
 * Takes effect within ONE PAYMENT — the switch is read fresh from Postgres
 * before every individual send, with no cache anywhere. You do NOT need a
 * deploy, a restart, or an env-var change on Railway or Vercel.
 *
 * What it covers: the worker disburse tick's Connect, Wise and PayPal rails,
 * and the escrow-backed maturity "Pay Now" route. What it does NOT cover:
 * NON-escrow payouts funded from a brand's own Wise/PayPal balance — those
 * have their own switch (SiteSettings.wiseAllSendsEnabled).
 *
 * Refusing is CLEAN: a refused payment is never claimed, never sent and never
 * ledgered. It stays PENDING with its escrow cents still reserved, and pays
 * automatically on the next tick after you turn the switch off. There is no
 * cleanup step.
 */
import {
  setEscrowKillSwitch,
  readEscrowKillSwitch,
  type EscrowKillSwitchState,
} from "../lib/escrow/kill-switch";
import { prisma } from "../lib/prisma";

function usage(): never {
  console.error(
    `
Escrow payout kill switch.

  status                            Show the current state (read-only).
  on   --actor <who> [--reason ...] ENGAGE — refuse every escrow payout.
  off  --actor <who> [--reason ...] DISENGAGE — resume escrow payouts.

--actor is REQUIRED for on/off: engaging alerts CRITICAL, disengaging RESOLVES
that same alert and stamps you as the one who cleared it.
`.trim(),
  );
  process.exit(2);
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) return undefined;
  return v;
}

function render(state: EscrowKillSwitchState): string {
  if (!state.engaged) {
    return [
      "ESCROW PAYOUT KILL SWITCH: DISENGAGED — payouts are flowing normally.",
      state.engagedAt
        ? `  (last engaged ${state.engagedAt.toISOString()} by ${state.engagedBy ?? "unknown"})`
        : "  (never engaged)",
    ].join("\n");
  }
  return [
    "ESCROW PAYOUT KILL SWITCH: *** ENGAGED *** — every escrow payout is being REFUSED.",
    `  engaged by : ${state.engagedBy ?? "unknown"}`,
    `  engaged at : ${state.engagedAt?.toISOString() ?? "unknown"}`,
    `  reason     : ${state.reason ?? "(none given)"}`,
    "",
    "  Refused payments are UNTOUCHED (still PENDING, cents still reserved) and will",
    "  pay on the next tick once you run: scripts/escrow-kill-switch.ts off --actor <you>",
  ].join("\n");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === "status") {
    console.log(render(await readEscrowKillSwitch()));
    return;
  }

  if (command !== "on" && command !== "off") usage();

  const actor = flag(argv, "actor");
  if (!actor) {
    console.error("ERROR: --actor <who> is required — every flip must be attributable.\n");
    usage();
  }
  const reason = flag(argv, "reason");

  const engaged = command === "on";
  const before = await readEscrowKillSwitch();
  if (before.engaged === engaged) {
    console.log(`Already ${engaged ? "ENGAGED" : "DISENGAGED"} — re-applying anyway (idempotent).`);
  }

  const state = await setEscrowKillSwitch({ engaged, actor, reason });
  console.log(render(state));
  console.log(
    engaged
      ? "\nA CRITICAL alert has been recorded. Takes effect on the next send (seconds)."
      : "\nThe ENGAGED alert has been RESOLVED (cleared by you, in the alert feed). Payouts resume on the next tick (<= 5 min).",
  );
}

main()
  .catch((err: unknown) => {
    console.error("escrow-kill-switch FAILED:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
