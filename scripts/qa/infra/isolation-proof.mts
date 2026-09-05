/**
 * THE GATE-0 PROOF. Nothing in the V2 QA campaign starts until this is green.
 *
 *   . scripts/qa/infra/env.sh && npx tsx scripts/qa/infra/isolation-proof.mts
 *
 * Every case runs in a REAL child process with the real guard preloaded and
 * the real .env.qa loaded — not a unit test of the guard's functions (that is
 * scripts/qa/guard/__tests__/qa-preflight.test.ts). The two halves answer
 * different questions: the unit tests say the rules are right, this says the
 * rules are actually installed in a process that behaves like a QA lane.
 *
 * It proves, one case at a time:
 *   A. every production host a hunter could reach is denied or stubbed
 *   B. the guard refuses to start on each way the environment could be wrong
 *   C. the QA Redis is reachable and the production Redis is not
 *
 * The production Redis host is read from the MAIN checkout's .env.local at
 * runtime and never printed — only its verdict is.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const GUARD = path.join(ROOT, "scripts/qa/guard/qa-preflight.cjs");
const MAIN_ENV_LOCAL = path.resolve(ROOT, "../../../.env.local");

let failures = 0;
const ok = (label: string, detail = "") => console.log(`  PASS  ${label}${detail ? "  — " + detail : ""}`);
const bad = (label: string, detail: string) => { failures++; console.log(`  FAIL  ${label}  — ${detail}`); };

/** Run node with the guard preloaded and a patched environment. */
function underGuard(code: string, envPatch: Record<string, string | undefined> = {}) {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), QA_PREFLIGHT_QUIET: "1" };
  for (const [k, v] of Object.entries(envPatch)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync(process.execPath, ["--require", GUARD, "-e", code], { env, encoding: "utf8" });
  return { status: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

// ── A. Egress ───────────────────────────────────────────────────────────────
// Split into the hosts that must be DENIED outright and the known third-party
// hosts that must be REWRITTEN to the stub — a rewrite is proven by the URL
// the guard hands back, not by whether the (possibly absent) stub answers.

const MUST_DENY = [
  "https://graph.instagram.com/me",
  "https://open.tiktokapis.com/v2/post/publish/",
  "https://www.instagram.com/x",
  "https://api.wise.com/v1/profiles",
  "https://api-m.paypal.com/v1/oauth2/token",
  "https://ripple-videos.s3.us-east-1.amazonaws.com/v.mp4",
  "https://api.anthropic.com/v1/messages",
  "https://example.com/",
];

const MUST_STUB: Array<[string, string]> = [
  ["https://sheets.googleapis.com/v4/spreadsheets/S/values/Untitled!A1:append", "sheets"],
  ["https://oauth2.googleapis.com/token", "google-oauth"],
  ["https://www.googleapis.com/drive/v3/files", "googleapis"],
  ["https://api.postforme.dev/v1/social-posts", "pfm"],
  ["https://discord.com/api/v10/channels/1/messages", "discord"],
  ["https://discordapp.com/api/v10/guilds/1/members/2", "discord"],
  ["https://api.resend.com/emails", "resend"],
  ["https://email.us-east-1.amazonaws.com/", "ses"],
  ["https://api.stripe.com/v1/checkout/sessions", "stripe"],
  ["https://instagram-looter2.p.rapidapi.com/profile", "rapidapi"],
  ["https://tiktok-api23.p.rapidapi.com/api/user/info", "rapidapi"],
  ["https://abcdefgh.supabase.co/rest/v1/x", "supabase"],
  ["https://api.openai.com/v1/responses", "openai"],
  ["https://api.groq.com/openai/v1/chat/completions", "groq"],
  ["https://api.deepgram.com/v1/listen", "deepgram"],
];

console.log("\nA. EGRESS — every production host, through fetch AND node:https\n");
{
  const probe = `
    const https = require("node:https");
    const deny = ${JSON.stringify(MUST_DENY)};
    const stub = ${JSON.stringify(MUST_STUB)};
    (async () => {
      for (const u of deny) {
        let viaFetch = "REACHED THE INTERNET";
        try { await fetch(u); } catch (e) { viaFetch = e.message; }
        let viaHttps = "REACHED THE INTERNET";
        try { https.get(u, () => {}).on("error", () => {}); } catch (e) { viaHttps = e.message; }
        console.log(JSON.stringify({ kind: "deny", u, viaFetch, viaHttps }));
      }
      const { classify } = require(${JSON.stringify(GUARD)});
      for (const [u, service] of stub) console.log(JSON.stringify({ kind: "stub", u, service, got: classify(u) }));
    })();
  `;
  const r = underGuard(probe);
  const rows = r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  for (const row of rows) {
    if (row.kind === "deny") {
      const want = `qa-preflight: egress to ${new URL(row.u).hostname} is not allowed`;
      if (row.viaFetch === want && row.viaHttps === want) ok(`DENIED  ${new URL(row.u).hostname}`, "fetch + node:https");
      else bad(`DENIED  ${row.u}`, `fetch=${row.viaFetch} https=${row.viaHttps}`);
    } else {
      // The lane's OWN stub base — parallel lanes each run one, so this may be
      // 4101 or 4102, not the 4100 this line used to hardcode.
      const stub = (process.env.QA_STUB_BASE ?? "http://localhost:4100").replace(/\/+$/, "");
      const want = `${stub}/${row.service}${new URL(row.u).pathname}${new URL(row.u).search}`;
      if (row.got.kind === "rewrite" && row.got.url === want) ok(`STUBBED ${new URL(row.u).hostname}`, `-> ${row.got.url}`);
      else bad(`STUBBED ${row.u}`, `got ${JSON.stringify(row.got)}`);
    }
  }
  if (rows.length !== MUST_DENY.length + MUST_STUB.length) bad("egress probe", `only ${rows.length} rows came back; stderr: ${r.err.slice(0, 200)}`);
}

// ── B. The environment invariants, one wrong value at a time ────────────────

console.log("\nB. REFUSAL — the guard exits on each way the environment could be wrong\n");
const REFUSALS: Array<[string, Record<string, string | undefined>, RegExp]> = [
  // ROUND 6: this is now refused TWICE — by the port (5433 is the owner's
  // ripple-v2-db, and nothing of QA's is on it any more) and by the name.
  ["DATABASE_URL naming the owner's database ripplev2",
    { DATABASE_URL: "postgresql://postgres:pw@localhost:5433/ripplev2", DIRECT_URL: "postgresql://postgres:pw@localhost:5433/ripplev2" },
    /database is "ripplev2"/],
  ["DATABASE_URL on the owner's Postgres server, port 5433, whatever the name",
    { DATABASE_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa", DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa" },
    /is on port 5433 — that is the owner's Postgres container/],
  ["QA_STUB_BASE pointed off this box (every rewritten vendor call would leave)",
    { QA_STUB_BASE: "http://stub.example.com:4100" }, /QA_STUB_BASE host is stub\.example\.com, not loopback/],
  ["DATABASE_URL unset (would resolve to the MAIN checkout's production pooler)",
    { DATABASE_URL: undefined, DIRECT_URL: undefined }, /DATABASE_URL is unset/],
  ["S3_ENDPOINT unset (would sign against the production bucket)",
    { S3_ENDPOINT: undefined }, /S3_ENDPOINT is unset/],
  ["a live-looking Stripe key", { STRIPE_SECRET_KEY: "sk_live_51Aexample" }, /sk_test_qa/],
  ["WORKER_ROLES unset (means ALL roles: escrow disburse, metered scrape)",
    { WORKER_ROLES: undefined }, /WORKER_ROLES is unset/],
  ["the owner's recording origin on :3000", { NEXTAUTH_URL: "http://localhost:3000" }, /NEXTAUTH_URL is http:\/\/localhost:3000/],
  ["the production S3 bucket", { S3_BUCKET_NAME: "ripple-videos" }, /not ripple-qa/],
  ["the real Post-for-Me base", { POST_FOR_ME_API_BASE: "https://api.postforme.dev" }, /not the loopback stub/],
  ["the Sheets vars dropped (a boosted post would AUTO-PUBLISH)",
    { HANDOFF_SHEET_ID: undefined, HANDOFF_SHEET_REFRESH_TOKEN: undefined }, /HANDOFF_SHEET_ID is \(unset\)/],
  ["ALLOW_REAL_PUBLISH not explicitly true", { ALLOW_REAL_PUBLISH: undefined }, /ALLOW_REAL_PUBLISH/],
];
for (const [label, patch, expected] of REFUSALS) {
  const r = underGuard('console.log("THE PROCESS RAN — THE GUARD DID NOT REFUSE")', patch);
  if (r.status === 1 && expected.test(r.err) && !r.out.includes("THE PROCESS RAN")) ok(`REFUSED ${label}`);
  else bad(`REFUSED ${label}`, `exit=${r.status} out=${r.out.slice(0, 60)} err=${r.err.replace(/\s+/g, " ").slice(0, 160)}`);
}

// ── C. Redis ────────────────────────────────────────────────────────────────

console.log("\nC. REDIS — the QA instance is reachable, the production one is not\n");
// ROUND 7: this lane's OWN Redis port, not a shared 63801. Declared out here
// because both blocks below name it.
const lanePort = process.env.QA_REDIS_PORT ?? "(unset)";
{
  const r = underGuard(`
    const Redis = require("ioredis");
    const c = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });
    c.connect().then(() => c.ping()).then((p) => { console.log("QA_REDIS " + p); return c.quit(); })
      .catch((e) => { console.log("QA_REDIS_FAIL " + e.message); process.exit(1); });
  `);
  // ROUND 7: this lane's OWN Redis, not a shared 63801. Each lane has its own
  // server because BullMQ's `bull-dev` prefix takes no knob and a logical db
  // does not separate it (getRedisConnection() never copies `db` out of the URL).
  if (r.out.includes("QA_REDIS PONG")) ok(`this lane's QA Redis on :${lanePort} answers PING under the guard`);
  else bad(`this lane's QA Redis on :${lanePort}`, `${r.out} ${r.err.slice(0, 160)}`);
}
{
  // The production Redis host comes from the MAIN checkout's .env.local. Its
  // VALUE is never printed — only the verdict. Two separate rails are proven:
  //   1. the guard REFUSES TO START when REDIS_URL is that instance, and
  //   2. HTTP egress to that host is denied.
  // ⚠️ STATED CEILING: a raw TCP socket to a non-loopback host is NOT blocked
  // by this guard (it patches fetch/http/https, not net.connect). Rail 1 is
  // what actually stops ioredis, and rail 1 is an ASSERTION, not a firewall.
  let prodRedis: string | null = null;
  try {
    const m = readFileSync(MAIN_ENV_LOCAL, "utf8").match(/^REDIS_URL="?([^\n"]*)/m);
    if (m) prodRedis = m[1];
  } catch { /* the main checkout may not be readable from here */ }

  if (!prodRedis) {
    bad("production Redis", `could not read REDIS_URL from ${MAIN_ENV_LOCAL} — cannot prove this case`);
  } else {
    const host = new URL(prodRedis).hostname;
    const isRemote = !/^(localhost|127\.|::1|0\.0\.0\.0)/.test(host);
    const r1 = underGuard('console.log("THE PROCESS RAN")', { REDIS_URL: prodRedis });
    if (r1.status === 1 && /(not \d+ — that is not THIS lane's QA Redis|not loopback)/.test(r1.err)) ok("the guard REFUSES to start with the production REDIS_URL", "port + loopback assertion");
    else bad("the guard REFUSES to start with the production REDIS_URL", `exit=${r1.status}`);

    const r2 = underGuard(
      `fetch(process.env.__PROBE__).then(() => console.log("REACHED")).catch((e) => console.log("BLOCKED " + e.message));`,
      { __PROBE__: `https://${host}/` },
    );
    if (r2.out.startsWith("BLOCKED qa-preflight: egress to")) ok("HTTP egress to the production Redis host is denied", "host not printed");
    else bad("HTTP egress to the production Redis host", r2.out.slice(0, 80));

    if (isRemote) ok(`the production Redis host is remote, and this lane's is loopback:${lanePort}`, "confirmed, value not printed");
  }
}

console.log(`\n${failures === 0 ? "ISOLATION PROOF GREEN" : `ISOLATION PROOF RED — ${failures} failing case(s)`}\n`);
process.exit(failures === 0 ? 0 : 1);
