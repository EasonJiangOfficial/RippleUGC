/**
 * Lane databases, over TCP, as the NON-SUPERUSER `ripple_qa` role.
 *
 * ⛔ WHY THIS FILE EXISTS. `createdb-lane.sh` and `reset-lane-db.sh` used to run
 *
 *     docker exec -i ripple-v2-db psql -U postgres …
 *
 * and the round-3 review proved what that costs: the same command, run from a
 * fully guarded node process, gave a Postgres SUPERUSER session on the
 * container that holds the owner's `ripplev2` — over the container's local
 * socket, which bypasses the `ripple_qa` role, the `REVOKE ALL ON DATABASE
 * ripplev2`, the guard's `_qa` name assertion AND the Prisma constructor rail,
 * all in one allow-listed command. The guard now refuses a docker container
 * subcommand that names anything but a `ripple-qa-*` container, so that door is
 * shut — and these scripts must not be the place a hunter copies it from.
 *
 * Everything here goes over TCP on the sealed `DATABASE_URL`, as `ripple_qa`,
 * through Prisma (the only Postgres client this repo has — there is no `pg`,
 * and there is no `psql` on this machine's PATH). The Prisma constructor rail
 * asserts the URL, exactly as it does for the app.
 *
 * ⚠️ ONE STEP GENUINELY NEEDS THE SUPERUSER, ONCE, AND IT IS THE OWNER'S TO RUN:
 * `ripple_qa` has `rolcreatedb = false` (measured), so it cannot CREATE
 * DATABASE at all. The grant below is a one-time, one-line change that touches
 * no database — and after it, nothing in this environment needs `-U postgres`
 * again. It does NOT weaken the `ripplev2` REVOKE: CREATEDB is not CONNECT.
 *
 *     docker exec -i ripple-v2-db psql -U postgres -c "ALTER ROLE ripple_qa CREATEDB"
 *
 * Usage:  npx tsx scripts/qa/infra/lane-db.mts <exists|create|drop> <lane>
 */
import { PrismaClient } from "@prisma/client";

const OWNER_GRANT =
  'docker exec -i ripple-v2-db psql -U postgres -c "ALTER ROLE ripple_qa CREATEDB"';
const TEMPLATE = "ripplev2_qa_template";

/** The maintenance connection: the lane server, the sealed role, the migrated
 *  `ripplev2_qa` database. Nothing runs on `ripplev2_qa` (lanes run on clones
 *  of the template), so a short session here disturbs no lane. */
function adminUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is unset — run `. scripts/qa/infra/env.sh` first.");
  const url = new URL(raw);
  url.pathname = "/ripplev2_qa";
  return url.toString();
}

function laneName(lane: string): string {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(lane)) throw new Error(`bad lane name "${lane}"`);
  if (lane === "template") throw new Error("refusing: ripplev2_qa_template is the clone source, never a lane.");
  if (lane === "deploy") throw new Error("refusing: ripplev2_qa_deploy is the launch-shape rehearsal — rebuild it with build-deploy-db.mts.");
  return `ripplev2_qa_${lane}`;
}

async function main() {
  const [command, lane] = process.argv.slice(2);
  if (!command || !lane) {
    console.error("usage: lane-db.mts <exists|create|drop> <lane>");
    process.exit(2);
  }
  const db = laneName(lane);
  const prisma = new PrismaClient({ datasources: { db: { url: adminUrl() } } });
  try {
    const seen = await prisma.$queryRawUnsafe<{ one: number }[]>(
      `SELECT 1 AS one FROM pg_database WHERE datname = '${db}'`,
    );
    const exists = seen.length > 0;

    if (command === "exists") {
      console.log(exists ? "yes" : "no");
      return;
    }

    if (command === "drop") {
      if (!exists) {
        console.log(`${db} does not exist — nothing to drop`);
        return;
      }
      // Same role, so no superuser is needed to terminate these.
      await prisma.$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${db}' AND pid <> pg_backend_pid()`,
      );
      await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${db}"`);
      console.log(`dropped ${db}`);
      return;
    }

    if (command !== "create") throw new Error(`unknown command "${command}"`);
    if (exists) {
      console.log(`${db} already exists — use scripts/qa/infra/reset-lane-db.sh ${lane} to rebuild it`);
      return;
    }
    const template = await prisma.$queryRawUnsafe<{ one: number }[]>(
      `SELECT 1 AS one FROM pg_database WHERE datname = '${TEMPLATE}'`,
    );
    if (template.length === 0) {
      throw new Error(
        `${TEMPLATE} does not exist. Minting it clones ripplev2_qa while nothing is connected to it, which needs a session that is NOT on ripplev2_qa — that is an owner-run step:\n` +
          `  docker exec -i ripple-v2-db psql -U postgres -c 'CREATE DATABASE "${TEMPLATE}" TEMPLATE "ripplev2_qa" OWNER ripple_qa'`,
      );
    }
    await prisma.$executeRawUnsafe(`CREATE DATABASE "${db}" TEMPLATE "${TEMPLATE}" OWNER ripple_qa`);
    console.log(`created ${db} from ${TEMPLATE}, owner ripple_qa (over TCP, as ripple_qa — no superuser)`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (/permission denied to create database/i.test(message)) {
    console.error(
      [
        "⛔ ripple_qa cannot CREATE DATABASE — it has rolcreatedb = false.",
        "",
        "   This is the ONE step in this environment that still needs the superuser, it is",
        "   one line, it runs once, and it touches no database. Ask the owner to run:",
        "",
        `     ${OWNER_GRANT}`,
        "",
        "   CREATEDB is not CONNECT: the REVOKE that keeps ripple_qa out of `ripplev2` is",
        "   unaffected. After it, no QA script needs `-U postgres` again.",
      ].join("\n"),
    );
    process.exit(1);
  }
  console.error(message);
  process.exit(1);
});
