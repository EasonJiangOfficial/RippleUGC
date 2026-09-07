/**
 * Lane databases, over TCP, as the NON-SUPERUSER `ripple_qa` role.
 *
 * ⛔ WHY THIS FILE EXISTS. `createdb-lane.sh` and `reset-lane-db.sh` used to run
 * a `docker exec … psql -U postgres` against the OWNER'S Postgres container,
 * and the round-3 review proved what that costs: the same command, run from a
 * fully guarded node process, gave a Postgres SUPERUSER session on the
 * container that holds the database he is recording against — over the
 * container's local socket, which bypasses the `ripple_qa` role, the REVOKE,
 * the guard's `_qa` name assertion AND the Prisma constructor rail, all in one
 * allow-listed command.
 *
 * ROUND 6 removed the asset instead of guarding the door. Every QA database now
 * lives on `ripple-qa-db`, a Postgres server of QA's own (same image, same
 * major version, on `qa-internal`, published on 127.0.0.1:5434 only). The
 * owner's server on 5433 holds nothing of QA's, and the guard refuses that port
 * for any Postgres URL — so there is no longer a reason for anything here to
 * name his container at all.
 *
 * Everything here goes over TCP on the sealed `DATABASE_URL`, as `ripple_qa`,
 * through Prisma (the only Postgres client this repo has — there is no `pg`,
 * and there is no `psql` on this machine's PATH). The Prisma constructor rail
 * asserts the URL, exactly as it does for the app.
 *
 * ✅ THE OWNER-RUN STEP IS GONE. `ripple_qa` was created on `ripple-qa-db` with
 * CREATEDB, so lane creation needs no elevation — and `vector` and `pg_trgm`
 * are installed in that server's `template1`, so every database created from
 * it (the template, every lane clone) inherits both with no `CREATE EXTENSION`
 * and therefore no superuser. The only step left that needs the superuser is
 * minting the template itself, once, and it runs against a `ripple-qa-*`
 * container the guard already allows.
 *
 * Usage:  npx tsx scripts/qa/infra/lane-db.mts <exists|create|drop> <lane>
 */
import { PrismaClient } from "@prisma/client";

/** The one remaining superuser step, and it is on QA'S OWN container — which
 *  the guard's docker rail already allows, because its name is `ripple-qa-*`.
 *  It runs once, when the template does not exist yet. */
const MINT_TEMPLATE =
  'docker exec -i ripple-qa-db psql -U postgres -c \'CREATE DATABASE "ripplev2_qa_template" TEMPLATE "ripplev2_qa" OWNER ripple_qa\'';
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
        `${TEMPLATE} does not exist. Minting it clones ripplev2_qa while nothing is connected to it, which needs a session that is NOT on ripplev2_qa — and this maintenance session IS on it. One line, on QA's own container:\n` +
          `  ${MINT_TEMPLATE}`,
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
        "⛔ ripple_qa cannot CREATE DATABASE — it has rolcreatedb = false on this server.",
        "",
        "   It was created WITH CREATEDB on ripple-qa-db, so seeing this means DATABASE_URL is",
        "   pointed at a different Postgres server than the QA one. Check it, then, on QA's own",
        "   container (which the guard allows — the name is ripple-qa-*):",
        "",
        '     docker exec -i ripple-qa-db psql -U postgres -c "ALTER ROLE ripple_qa CREATEDB"',
      ].join("\n"),
    );
    process.exit(1);
  }
  console.error(message);
  process.exit(1);
});
