/**
 * scripts/qa/seed/shape-survey.mts — WHAT PRODUCTION ACTUALLY LOOKS LIKE.
 *
 * A seed invented from the schema seeds the states the schema ALLOWS. Production
 * holds the states it actually REACHED — legacy NULL-handoff rows, posts with no
 * `publishJobId`, campaigns that predate `fulfilment`, expired tokens, credit
 * accounts whose cached balance has drifted from the ledger. Those are the rows
 * that break things, and none of them appear in a seed nobody surveyed.
 *
 * ⛔ READ-ONLY, AND IT ENFORCES THAT ITSELF. Every statement is asserted to start
 * with `SELECT` before it is sent. Nothing here writes, and nothing here selects
 * a name, an e-mail, a caption or an id — only counts, histograms and null-ness,
 * so the output can be committed.
 *
 * ⛔ THE URL IS NEVER PRINTED. It is read straight out of the MAIN checkout's
 * `.env.local` (a QA worktree deliberately has none) and used; it is never
 * logged, never echoed on failure, and never written to the report.
 *
 * ═══ RUN ═══════════════════════════════════════════════════════════════════
 *   npx tsx scripts/qa/seed/shape-survey.mts
 *   npx tsx scripts/qa/seed/shape-survey.mts --out docs/QA-SHAPE-SURVEY.md
 *   QA_PROD_ENV_FILE=/path/to/.env.local npx tsx scripts/qa/seed/shape-survey.mts
 *
 * A query whose column does not exist on production (Campaign.fulfilment is the
 * expected one — production is ~53 migrations behind) is NOT a crash: it is
 * recorded as a FINDING in the report, which is the launch-relevant answer.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

// ── locating production's credential without ever showing it ────────────────

/** The MAIN checkout's root — `git rev-parse --git-common-dir` points there
 *  even from inside a linked worktree, which is the whole reason a worktree
 *  with no `.env.local` silently resolves to production in the first place. */
function mainCheckoutRoot(): string {
  const common = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8" },
  ).trim();
  return path.dirname(common);
}

function readEnvValue(file: string, name: string): string | null {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*)$`).exec(line);
    if (!m) continue;
    let v = m[1].trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    return v.length > 0 ? v : null;
  }
  return null;
}

/** A one-line description safe to print: engine + host CLASS, never the URL. */
function describeTarget(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname;
    const local = ["localhost", "127.0.0.1", "::1"].includes(host);
    return local ? "a LOCAL postgres" : `a REMOTE postgres (${host.split(".").slice(-2).join(".")})`;
  } catch {
    return "an unparseable DATABASE_URL";
  }
}

// ── the queries ─────────────────────────────────────────────────────────────

interface Survey {
  readonly title: string;
  readonly why: string;
  readonly sql: string;
}

const SURVEYS: Survey[] = [
  {
    title: "ScheduledPost — publishHandoff",
    why: "NULL is the legacy/normal rail. Every non-NULL value must be refused by every automated publish path forever.",
    sql: `SELECT COALESCE("publishHandoff"::text, '(null)') AS handoff, count(*)::bigint AS rows
          FROM "ScheduledPost" GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    title: "ScheduledPost — publishJobId null-ness",
    why: "A NULL jobId on a SCHEDULED post is the stranded-post shape; the seed needs both.",
    sql: `SELECT ("publishJobId" IS NULL) AS job_id_is_null, count(*)::bigint AS rows
          FROM "ScheduledPost" GROUP BY 1 ORDER BY 1`,
  },
  {
    title: "ScheduledPost — premiumRail",
    why: "The CHOICE, not the outcome. Cross-check it against publishHandoff below.",
    sql: `SELECT "premiumRail", count(*)::bigint AS rows
          FROM "ScheduledPost" GROUP BY 1 ORDER BY 1`,
  },
  {
    title: "ScheduledPost — status",
    why: "Which terminal and in-flight states actually exist in the wild.",
    sql: `SELECT "status"::text AS status, count(*)::bigint AS rows
          FROM "ScheduledPost" GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    title: "ScheduledPost — status × publishHandoff × premiumRail",
    why: "The combinations that exist. A combination production has never reached is one the seed can skip; one it HAS reached and the seed lacks is a hole.",
    sql: `SELECT "status"::text AS status,
                 COALESCE("publishHandoff"::text, '(null)') AS handoff,
                 "premiumRail",
                 count(*)::bigint AS rows
          FROM "ScheduledPost" GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 40`,
  },
  {
    title: "EditRequest — status",
    why: "AVAILABLE / CLAIMED / DELIVERED / CANCELLED, as they actually distribute.",
    sql: `SELECT "status", count(*)::bigint AS rows
          FROM "EditRequest" GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    title: "EditRequest — deadline and lifecycle column null-ness",
    why: "deliveryDeadlineAt is nullable and refundedAt/claimedAt/deliveredAt drive every money branch.",
    sql: `SELECT count(*)::bigint AS rows,
                 count(*) FILTER (WHERE "deliveryDeadlineAt" IS NULL)::bigint AS delivery_deadline_null,
                 count(*) FILTER (WHERE "claimedAt" IS NULL)::bigint AS claimed_null,
                 count(*) FILTER (WHERE "deliveredAt" IS NULL)::bigint AS delivered_null,
                 count(*) FILTER (WHERE "cancelledAt" IS NULL)::bigint AS cancelled_null,
                 count(*) FILTER (WHERE "refundedAt" IS NULL)::bigint AS refunded_null,
                 count(*) FILTER (WHERE "scheduledPostId" IS NULL)::bigint AS scheduled_post_null,
                 count(*) FILTER (WHERE "batchGroupId" IS NULL)::bigint AS batch_group_null
          FROM "EditRequest"`,
  },
  {
    title: "EditRequest — creditsCharged, autoEdit, trialSubsidised",
    why: "creditsCharged > 0 is what the reconciler joins to a DEBIT. A 0-charge row is the known bulk-editing revenue hole.",
    sql: `SELECT "creditsCharged", "autoEdit", "trialSubsidised", count(*)::bigint AS rows
          FROM "EditRequest" GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 20`,
  },
  {
    title: "Campaign — fulfilment",
    why: "The ONLY column that means 'this is billed'. Expected to be MISSING on production (~53 migrations behind); that absence is itself the finding.",
    sql: `SELECT "fulfilment"::text AS fulfilment, count(*)::bigint AS rows
          FROM "Campaign" GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    title: "User — plan",
    why: "Trial resolves to MAX; FREE is deleted from the enum; a legacy pre-V2 subscriber must still resolve.",
    sql: `SELECT "plan"::text AS plan, count(*)::bigint AS rows
          FROM "User" GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    title: "CreditAccount — count, status, and cached balance vs ledger sum",
    why: "balanceCredits is a CACHED column over an append-only ledger. Any drift here is the reconciler's whole reason to exist.",
    sql: `SELECT count(*)::bigint AS accounts,
                 count(*) FILTER (WHERE drift <> 0)::bigint AS drifted_accounts,
                 count(*) FILTER (WHERE entries = 0)::bigint AS accounts_with_no_entries,
                 COALESCE(max(abs(drift)), 0)::text AS max_abs_drift
          FROM (
            SELECT a.id,
                   a."balanceCredits" - COALESCE(sum(e."amountCredits"), 0) AS drift,
                   count(e.id) AS entries
            FROM "CreditAccount" a
            LEFT JOIN "CreditLedgerEntry" e ON e."creditAccountId" = a.id
            GROUP BY a.id, a."balanceCredits"
          ) t`,
  },
  {
    title: "CreditLedgerEntry — type",
    why: "Which entry types exist at all. A REFUND with no matching DEBIT reference is a launch blocker class.",
    sql: `SELECT "type"::text AS type, count(*)::bigint AS rows
          FROM "CreditLedgerEntry" GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    title: "EscrowLedgerEntry — providerEnvironment",
    why: "LIVE vs SANDBOX stamping. A QA row stamped LIVE is money-shaped corruption.",
    sql: `SELECT "providerEnvironment"::text AS environment, "type"::text AS type, count(*)::bigint AS rows
          FROM "EscrowLedgerEntry" GROUP BY 1,2 ORDER BY 3 DESC`,
  },
  {
    title: "ConnectedAccount — platform and provider",
    why: "Real users route through Post for Me, not META_DIRECT — the seed must match.",
    sql: `SELECT "platform"::text AS platform, "provider", count(*)::bigint AS rows
          FROM "ConnectedAccount" GROUP BY 1,2 ORDER BY 3 DESC`,
  },
  {
    title: "ConnectedAccount — token expiry and disconnection",
    why: "Instagram tokens expire in 60 days, TikTok access tokens in 24 hours. Expired-token rows are a seeded state, not an accident.",
    sql: `SELECT count(*)::bigint AS rows,
                 count(*) FILTER (WHERE "tokenExpiresAt" IS NULL)::bigint AS expiry_null,
                 count(*) FILTER (WHERE "tokenExpiresAt" < now())::bigint AS expired,
                 count(*) FILTER (WHERE "tokenExpiresAt" >= now())::bigint AS valid,
                 count(*) FILTER (WHERE "disconnectedAt" IS NOT NULL)::bigint AS disconnected,
                 count(*) FILTER (WHERE "needsReauthAt" IS NOT NULL)::bigint AS needs_reauth,
                 count(*) FILTER (WHERE "providerAccountId" IS NULL)::bigint AS provider_account_id_null
          FROM "ConnectedAccount"`,
  },
];

// ── running them ────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Result =
  | { readonly survey: Survey; readonly ok: true; readonly rows: Row[] }
  | { readonly survey: Survey; readonly ok: false; readonly error: string };

/** BigInt / Decimal / Date -> something a markdown table can hold. */
function cell(v: unknown): string {
  if (v === null || v === undefined) return "(null)";
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "object" && v !== null && "toString" in v) return String(v);
  return String(v);
}

function toTable(rows: Row[]): string {
  if (rows.length === 0) return "_no rows_\n";
  const cols = Object.keys(rows[0]);
  const head = `| ${cols.join(" | ")} |`;
  const sep = `| ${cols.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${cols.map((c) => cell(r[c])).join(" | ")} |`);
  return [head, sep, ...body].join("\n") + "\n";
}

async function main() {
  const args = process.argv.slice(2);
  const outFlag = args.indexOf("--out");
  const out = outFlag === -1 ? "docs/QA-SHAPE-SURVEY.md" : args[outFlag + 1];

  const envFile =
    process.env.QA_PROD_ENV_FILE ?? path.join(mainCheckoutRoot(), ".env.local");
  if (!existsSync(envFile)) {
    console.error(
      `No env file at ${envFile}. Point QA_PROD_ENV_FILE at the checkout whose .env.local holds the production DATABASE_URL.`,
    );
    process.exit(2);
  }
  const url = readEnvValue(envFile, "DATABASE_URL");
  if (!url) {
    console.error(`DATABASE_URL is not set in ${envFile}`);
    process.exit(2);
  }
  console.log(`[shape-survey] target: ${describeTarget(url)} (url never printed)`);

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const results: Result[] = [];
  try {
    for (const survey of SURVEYS) {
      if (!/^\s*select\b/i.test(survey.sql)) {
        throw new Error(`refusing a non-SELECT statement: ${survey.title}`);
      }
      try {
        const rows = (await prisma.$queryRawUnsafe(survey.sql)) as Row[];
        results.push({ survey, ok: true, rows });
        console.log(`  ok   ${survey.title} (${rows.length} row(s))`);
      } catch (err) {
        // A column that does not exist yet is the launch-shape answer, not a
        // crash: production is behind the branch and the report must say so.
        const message = err instanceof Error ? err.message : String(err);
        const short = message.split("\n").find((l) => /column|relation|does not exist/i.test(l)) ?? message.split("\n")[0];
        results.push({ survey, ok: false, error: short.trim().slice(0, 300) });
        console.log(`  MISS ${survey.title} — ${short.trim().slice(0, 120)}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  const misses = results.filter((r) => !r.ok);
  const lines: string[] = [];
  lines.push("# QA shape survey — production, read-only");
  lines.push("");
  lines.push(
    "Counts, histograms and null-ness only. **No names, e-mails, captions, ids or amounts belonging to a person appear here** — every column below is an aggregate or an enum label, which is why this file is committable.",
  );
  lines.push("");
  lines.push(
    "Produced by `scripts/qa/seed/shape-survey.mts`, which asserts every statement starts with `SELECT` before sending it and never prints the connection string.",
  );
  lines.push("");
  lines.push(`- Generated: ${new Date().toISOString()}`);
  lines.push(`- Target: ${describeTarget(url)}`);
  lines.push(`- Surveys run: ${results.length}, answered: ${results.length - misses.length}, refused: ${misses.length}`);
  lines.push("");
  if (misses.length > 0) {
    lines.push("## Findings — a survey production could not answer");
    lines.push("");
    lines.push(
      "A refusal here is a real difference between the launch branch and the database it will be deployed onto, not a script bug.",
    );
    lines.push("");
    for (const m of misses) {
      if (m.ok) continue;
      lines.push(`- **${m.survey.title}** — \`${m.error}\``);
    }
    lines.push("");
  }
  lines.push("## What this changed in the seed");
  lines.push("");
  lines.push(
    "Written by hand and kept with the script, because a survey nobody acted on is a report. Each line names the decision `scripts/qa/seed/seed.mts` takes because of a number above.",
  );
  lines.push("");
  lines.push(
    "1. **A NULL `publishJobId` is the majority shape, not an edge case.** The seed carries several, including one on a SCHEDULED post whose slot has already passed — the stranded post nothing will ever pick up.",
  );
  lines.push(
    "2. **Every connected account on production has a NULL `tokenExpiresAt`.** So the expiry-driven paths have never met real data. The seed carries NULL (production's shape) *and* expired *and* valid, and every seeded token is deliberately invalid so a publish that escapes the egress guard cannot authenticate.",
  );
  lines.push(
    "3. **`FREE` is a real population, not a hypothetical.** The seed carries a cancelled, locked-out user, and a legacy pre-V2 subscriber still renewing on a retired Stripe price.",
  );
  lines.push(
    "4. **Anything a survey could not answer is a DEPLOY-SHAPE risk, not a gap in the seed.** A table or column that does not exist on production is one the launch migration creates; the deploy-shape rehearsal (methodology §3), not the seed, is what covers it.",
  );
  lines.push("");

  for (const r of results) {
    lines.push(`## ${r.survey.title}`);
    lines.push("");
    lines.push(`_${r.survey.why}_`);
    lines.push("");
    if (r.ok) lines.push(toTable(r.rows));
    else lines.push(`⚠️ **Refused by production:** \`${r.error}\`\n`);
  }
  writeFileSync(out, lines.join("\n"));
  console.log(`[shape-survey] wrote ${out} (${results.length - misses.length}/${results.length} answered)`);
}

await main();
