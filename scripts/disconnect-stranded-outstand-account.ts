/**
 * ONE-OFF — disconnect the last live Outstand account.
 *
 * Owner ruling 2026-08-24: "I canceld outstand and am using postforme".
 * Outstand answers HTTP 402 `subscription_inactive` on every route, so a
 * live ConnectedAccount on that provider can never sync and never post.
 *
 * The stranded row is a DUPLICATE of a live Post-for-Me Instagram account
 * on the same handle, so this disconnects it. It does not migrate posts
 * (there are none) and it does not touch the twin.
 *
 *   id:         cmt2ar8bj0001l704oisil0s0
 *   platform:   INSTAGRAM @quadtradewayz
 *   owner:      Quadri Kolawole (quadriyahyak@gmail.com)
 *   twin:       cmrxx01jj00hxia04q1cw69v4 (POST_FOR_ME, live)
 *
 * NOTHING IS DELETED. The write is `disconnectedAt = now()` on that one
 * row, which every live-account read already filters on. campaignId is
 * already null and is left alone.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only — no UPDATE.
 *
 *   Dry run (default, zero writes):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/disconnect-stranded-outstand-account.ts
 *
 *   Apply (the one owner command):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/disconnect-stranded-outstand-account.ts --apply
 *
 * Reads DATABASE_URL from the environment like every other script here.
 * Pins id + provider + platform + handle so a recycled cuid cannot be
 * disconnected by accident. Idempotent: an already-disconnected row is
 * a no-op, not an error.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

export const STRANDED_OUTSTAND_ACCOUNT_ID = "cmt2ar8bj0001l704oisil0s0";
export const LIVE_POST_FOR_ME_TWIN_ID = "cmrxx01jj00hxia04q1cw69v4";
export const EXPECTED_PROVIDER = "OUTSTAND";
export const EXPECTED_PLATFORM = "INSTAGRAM";
export const EXPECTED_USERNAME = "quadtradewayz";

export type AccountSnapshot = {
  id: string;
  provider: string;
  platform: string;
  username: string | null;
  disconnectedAt: Date | null;
  campaignId: string | null;
  userId: string;
};

export type DisconnectDecision =
  | { action: "disconnect" }
  | { action: "already-disconnected" }
  | { action: "refuse"; reason: string };

function normalizeHandle(username: string | null): string {
  return (username ?? "").trim().replace(/^@/, "").toLowerCase();
}

/**
 * Pure: given the row we loaded, decide whether the write is allowed.
 * The pins (id, provider, platform, handle) are the whole safety rail.
 */
export function decideDisconnect(
  row: AccountSnapshot | null,
): DisconnectDecision {
  if (!row) {
    return {
      action: "refuse",
      reason: `no ConnectedAccount with id ${STRANDED_OUTSTAND_ACCOUNT_ID}`,
    };
  }
  if (row.id !== STRANDED_OUTSTAND_ACCOUNT_ID) {
    return { action: "refuse", reason: `id mismatch: ${row.id}` };
  }
  if (row.provider !== EXPECTED_PROVIDER) {
    return {
      action: "refuse",
      reason: `provider is ${row.provider}, not ${EXPECTED_PROVIDER}`,
    };
  }
  if (row.platform !== EXPECTED_PLATFORM) {
    return {
      action: "refuse",
      reason: `platform is ${row.platform}, not ${EXPECTED_PLATFORM}`,
    };
  }
  const handle = normalizeHandle(row.username);
  if (handle !== EXPECTED_USERNAME) {
    return {
      action: "refuse",
      reason: `username is ${JSON.stringify(row.username)}, not @${EXPECTED_USERNAME}`,
    };
  }
  if (row.disconnectedAt) return { action: "already-disconnected" };
  return { action: "disconnect" };
}

function selectShape() {
  return {
    id: true,
    provider: true,
    platform: true,
    username: true,
    disconnectedAt: true,
    campaignId: true,
    userId: true,
    user: { select: { email: true, name: true } },
  } as const;
}

async function main(): Promise<void> {
  const APPLY = process.argv.includes("--apply");

  console.log(
    APPLY
      ? "MODE: APPLY — this will set disconnectedAt on the stranded Outstand row."
      : "MODE: DRY RUN — SELECTs only, nothing is written. Re-run with --apply.",
  );

  const row = await prisma.connectedAccount.findUnique({
    where: { id: STRANDED_OUTSTAND_ACCOUNT_ID },
    select: selectShape(),
  });

  const snapshot: AccountSnapshot | null = row
    ? {
        id: row.id,
        provider: row.provider,
        platform: row.platform,
        username: row.username,
        disconnectedAt: row.disconnectedAt,
        campaignId: row.campaignId,
        userId: row.userId,
      }
    : null;

  const decision = decideDisconnect(snapshot);

  if (row) {
    console.log(
      `  row     : ${row.id} [${row.provider}] ${row.platform} @${row.username ?? "(none)"}`,
    );
    console.log(
      `  owner   : ${row.user.name ?? "(no name)"} <${row.user.email ?? "(no email)"}>`,
    );
    console.log(`  campaign: ${row.campaignId ?? "null"}`);
    console.log(
      `  live    : ${row.disconnectedAt ? `disconnectedAt=${row.disconnectedAt.toISOString()}` : "yes (disconnectedAt is null)"}`,
    );
  } else {
    console.log(`  row     : NOT FOUND (${STRANDED_OUTSTAND_ACCOUNT_ID})`);
  }

  const twin = await prisma.connectedAccount.findUnique({
    where: { id: LIVE_POST_FOR_ME_TWIN_ID },
    select: {
      id: true,
      provider: true,
      platform: true,
      username: true,
      disconnectedAt: true,
    },
  });
  if (twin) {
    console.log(
      `  twin    : ${twin.id} [${twin.provider}] ${twin.platform} @${twin.username ?? "(none)"}` +
        (twin.disconnectedAt ? " DISCONNECTED" : " live"),
    );
  } else {
    console.log(`  twin    : NOT FOUND (${LIVE_POST_FOR_ME_TWIN_ID})`);
  }

  if (decision.action === "refuse") {
    console.error(`REFUSED: ${decision.reason}`);
    process.exitCode = 1;
    return;
  }

  if (decision.action === "already-disconnected") {
    console.log(
      "Already disconnected. Nothing to do (the script is idempotent).",
    );
    return;
  }

  if (!APPLY) {
    console.log(
      "\nWould set disconnectedAt on " +
        `${STRANDED_OUTSTAND_ACCOUNT_ID} [@${EXPECTED_USERNAME}].`,
    );
    console.log("Nothing was written. Re-run with --apply.");
    return;
  }

  // Conditional write: id + provider + still-live. A row that changed
  // between the SELECT and this UPDATE is skipped rather than overwritten.
  const written = await prisma.connectedAccount.updateMany({
    where: {
      id: STRANDED_OUTSTAND_ACCOUNT_ID,
      provider: EXPECTED_PROVIDER,
      disconnectedAt: null,
    },
    data: { disconnectedAt: new Date() },
  });

  if (written.count !== 1) {
    console.error(
      `APPLY raced or missed: updateMany wrote ${written.count} row(s), expected 1.`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `Applied: disconnectedAt set on ${STRANDED_OUTSTAND_ACCOUNT_ID}.`,
  );
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

export { main };
