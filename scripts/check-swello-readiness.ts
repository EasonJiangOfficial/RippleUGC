/** TWO MODES, NEITHER OF WHICH PUBLISHES ANYTHING — AND THE DEFAULT CANNOT EVEN
 * REACH A NETWORK.
 *
 * 1. Shadow schedule (THE DEFAULT, and what `--shadow-schedule` selects):
 *    prints the EXACT POST /v1/schedule request Ripple would send — method,
 *    path, headers with the credential redacted, and body — plus the synthetic
 *    acceptance the client accepts. NO NETWORK CALL and NO SWELLO_API_KEY
 *    (lib/swello/shadow-transport.ts), so its output is the artifact to hand the
 *    partner for the outstanding wire evidence
 *    (docs/integrations/SWELLO-REMAINING-CUTOVER.md):
 *      npx tsx scripts/check-swello-readiness.ts
 *    Refused (exit 3) while the live Swello switch is on
 *    (`SiteSettings.swelloEnabled`, the admin kill switch that replaced the five
 *    SWELLO_*_ENABLED env flags on 2026-09-11): a system that is talking to the
 *    provider must not answer a send question with a shadow.
 *    ⚠️ That switch is a DATABASE value, so this mode reads one row where it
 *    used to read `process.env`. It still RUNS ANYWHERE: an unreadable settings
 *    database answers "not live" (getSwelloEnabled swallows the throw), which is
 *    the same answer that makes dispatch refuse — so shadow and live stay
 *    mutually exclusive even in the failure state, and a laptop with no database
 *    still prints the artifact.
 *
 * 2. Live readiness (`--live-readiness`, and ONLY that): three read-only
 *    requests, no retries, no mutation, no identity/token output. Needs
 *    SWELLO_API_KEY from the approved server environment:
 *      npx tsx scripts/check-swello-readiness.ts --live-readiness
 *
 * ⛳ THE SENDING MODE IS NEVER THE FALLBACK. It used to be: anything that was
 * not exactly `--shadow-schedule` — a typo, `--shadow`, `--dry-run`, a stray
 * shell word — fell through to the readiness path and made three REAL requests
 * with the REAL key. The default is now the mode that has no network primitive,
 * the sending mode requires its own flag, and an argument this script does not
 * recognise is REFUSED (exit 2) rather than resolved to either mode.
 *
 * The shadow payload is a SYNTHETIC FIXTURE — no creator, caption, account or
 * media URL from any real post — so the printed artifact is safe to send on.
 */
import { pathToFileURL } from "node:url";
import { SwelloClient } from "../lib/swello/client";
import { swelloConfig } from "../lib/swello/config";
import { getSwelloEnabled } from "../lib/site-settings";
import { SwelloError } from "../lib/swello/errors";
import { previewSwelloScheduleRequest, SwelloShadowRefused } from "../lib/swello/shadow-transport";

export async function checkSwelloReadiness() {
  const config = swelloConfig();
  if (!config) {
    console.log(JSON.stringify({ ready: false, blocker: "SWELLO_API_KEY_NOT_CONFIGURED", requests: 0 }));
    process.exitCode = 2;
    return;
  }
  // ⛳ THE KILL SWITCH IS REPORTED HERE, NOT ENFORCED HERE, AND THAT IS A
  // DELIBERATE EXCEPTION TO "nothing reaches Swello while the switch is off".
  //
  // This script's whole purpose is to answer "is Swello ready?" BEFORE an
  // operator turns it on. Gating it on the switch makes that impossible —
  // the check you run to decide whether to flip the switch cannot itself
  // require the switch. Two further facts make the exception safe: reaching
  // here at all requires an explicit `--live` (the default mode sends
  // NOTHING), and these three calls are read-only GETs that publish nothing,
  // mutate nothing and charge nothing.
  //
  // What it must never be is SILENT. An operator who killed Swello and then
  // sees provider traffic deserves to know why, so the switch state and the
  // bypass travel in the output. Best-effort: this script is routinely run
  // without a database, and a missing DATABASE_URL must not turn a readiness
  // probe into a crash, so an unreadable switch reports UNKNOWN.
  let killSwitch: "ON" | "OFF" | "UNKNOWN" = "UNKNOWN";
  try {
    killSwitch = (await getSwelloEnabled({ fresh: true })) ? "ON" : "OFF";
  } catch {
    killSwitch = "UNKNOWN";
  }
  console.log(JSON.stringify({
    mode: "LIVE_READINESS",
    killSwitch,
    bypassedKillSwitch: killSwitch !== "ON",
    note: killSwitch === "ON"
      ? "Swello is enabled; these reads reflect the live integration."
      : "Read-only readiness probe run with --live while Swello is not enabled. Nothing was published, mutated or charged.",
  }));
  const client = new SwelloClient({ ...config, timeoutMs: 10_000, maxPages: 1 });
  const checks = [
    ["capabilities", async () => {
      const value = await client.capabilities();
      return { responseKind: value === null ? "null" : Array.isArray(value) ? "array" : typeof value, schemaVerified: false };
    }],
    ["creators", async () => {
      const value = await client.creators();
      return { schemaVerified: true, creatorCount: value.data.creators.length, accountCount: value.data.creators.reduce((n, creator) => n + creator.accounts.length, 0), unassignedAccountCount: value.data.unassigned_accounts.length };
    }],
    ["posts", async () => {
      const value = await client.posts({ limit: 1, status: "all" });
      return { schemaVerified: true, returnedCount: value.data.posts.length, total: value.data.total, hasMore: value.data.has_more };
    }],
  ] as const;
  let failures = 0;
  for (const [endpoint, read] of checks) {
    try {
      console.log(JSON.stringify({ endpoint, ok: true, ...await read() }));
    } catch (error) {
      failures++;
      // Never serialize a provider response or transport exception: either can
      // contain private accounts, captions, signed media URLs or credentials.
      console.log(JSON.stringify({ endpoint, ok: false, kind: error instanceof SwelloError ? error.kind : "LOCAL_ERROR", status: error instanceof SwelloError ? error.status : null }));
      if (error instanceof SwelloError && (error.status === 401 || error.status === 403)) break;
    }
  }
  console.log(JSON.stringify({ readsPassed: failures === 0, cutoverReady: false, remaining: "Capabilities and mutation/reference contracts still require verification; no mutation was attempted." }));
  if (failures) process.exitCode = 1;
}
/** What the dispatcher is allowed to put on the wire, with nothing real in it.
 * The account id, media URL, caption and reference are fixtures; the SHAPE is
 * the contract. Fields the dispatcher refuses to send (`force`,
 * `facebook_crosspost`, more than one account) are absent on purpose. */
const SHADOW_SCHEDULE_FIXTURE = {
  account: 1_000_001,
  videoUrl: "https://shadow.example.invalid/ripple-shadow-sample.mp4",
  caption: "Ripple shadow-mode sample caption.\nSecond line, sent byte-exact.",
  title: "Ripple shadow-mode sample",
  clientReference: "ripple-shadow-client-reference",
  idempotencyKey: "ripple-shadow-idempotency-key",
  leadMs: 24 * 60 * 60 * 1000,
} as const;

const SHADOW_NOTES = [
  "No network call was made and no SWELLO_API_KEY was read; the Authorization header is redacted at construction and its real value is a bearer key.",
  "Idempotency-Key is a stable per-operation key that never changes across attempts; Ripple does not retry a mutation on its own.",
  "Exactly one account per request. Ripple never sends force or facebook_crosspost, and never dispatches a FACEBOOK-mapped account.",
  "scheduled_for is ISO-8601 with an offset, and lead time is bounded to >= 2 hours and <= 120 days.",
  "caption is sent byte-exact, including newlines and surrounding whitespace.",
  "Still needed back from the partner: schedule replay/conflict/force-warning response examples, the exact-reference GET response for a lost schedule response (including empty and conflicting results), PATCH success and partial DELETE/readback envelopes, capabilities field names, and the Facebook crosspost result linkage.",
];

/** Prints the request half of the wire contract. Needs no key and no database. */
export async function printSwelloScheduleShadowPayload(
  options: { now?: () => Date } = {},
) {
  const now = (options.now ?? (() => new Date()))();
  const scheduledFor = new Date(
    Math.floor(now.getTime() / 60_000) * 60_000 +
      SHADOW_SCHEDULE_FIXTURE.leadMs,
  ).toISOString();
  const payload = {
    accounts: [SHADOW_SCHEDULE_FIXTURE.account],
    video_url: SHADOW_SCHEDULE_FIXTURE.videoUrl,
    caption: SHADOW_SCHEDULE_FIXTURE.caption,
    title: SHADOW_SCHEDULE_FIXTURE.title,
    scheduled_for: scheduledFor,
    client_reference: SHADOW_SCHEDULE_FIXTURE.clientReference,
  };
  try {
    const preview = await previewSwelloScheduleRequest(
      payload,
      SHADOW_SCHEDULE_FIXTURE.idempotencyKey,
      { now: () => now },
    );
    console.log(
      JSON.stringify(
        {
          mode: "SHADOW_SCHEDULE",
          sent: false,
          network: "NONE",
          apiKeyUsed: false,
          fixture: true,
          request: preview.request,
          syntheticResponse: preview.response,
          notes: SHADOW_NOTES,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    if (error instanceof SwelloShadowRefused) {
      console.log(
        JSON.stringify({
          mode: "SHADOW_SCHEDULE",
          sent: false,
          refused: "SWELLO_ENABLED",
          switches: error.switches,
        }),
      );
      process.exitCode = 3;
      return;
    }
    throw error;
  }
}

/** ⛳ MODE SELECTION IS A FUNCTION, NOT A TERNARY, SO IT CAN BE TESTED.
 * Unknown arguments resolve to nothing: they never fall through to the mode
 * that sends. */
export type SwelloReadinessPlan =
  | { readonly mode: "SHADOW_SCHEDULE" }
  | { readonly mode: "LIVE_READINESS" }
  | { readonly mode: "REFUSED"; readonly rejected: readonly string[] };

const SHADOW_FLAG = "--shadow-schedule";
const LIVE_FLAG = "--live-readiness";

/** An argument may be anything a shell handed us, including something a person
 * should never have typed on a command line. Echo only recognisable flag names;
 * everything else is reported as its shape, never its content. */
const printableArgument = (value: string): string =>
  /^--[a-z0-9][a-z0-9-]{0,39}$/.test(value)
    ? value
    : `[UNPRINTABLE ARGUMENT: ${value.length} chars]`;

export function swelloReadinessPlan(
  argv: readonly string[],
): SwelloReadinessPlan {
  const rejected = argv.filter(
    (value) => value !== SHADOW_FLAG && value !== LIVE_FLAG,
  );
  if (rejected.length > 0)
    return { mode: "REFUSED", rejected: rejected.map(printableArgument) };
  const live = argv.includes(LIVE_FLAG);
  // Asking for both is asking for the sending one by accident. Refuse.
  if (live && argv.includes(SHADOW_FLAG))
    return { mode: "REFUSED", rejected: [SHADOW_FLAG, LIVE_FLAG] };
  return { mode: live ? "LIVE_READINESS" : "SHADOW_SCHEDULE" };
}

export async function runSwelloReadiness(
  argv: readonly string[],
  options: { now?: () => Date } = {},
): Promise<void> {
  const plan = swelloReadinessPlan(argv);
  if (plan.mode === "REFUSED") {
    console.log(
      JSON.stringify({
        mode: "REFUSED",
        sent: false,
        network: "NONE",
        reason: "UNRECOGNISED_ARGUMENTS",
        rejected: plan.rejected,
        usage: [SHADOW_FLAG, LIVE_FLAG],
      }),
    );
    process.exitCode = 2;
    return;
  }
  if (plan.mode === "LIVE_READINESS") return checkSwelloReadiness();
  return printSwelloScheduleShadowPayload(options);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void runSwelloReadiness(process.argv.slice(2)).catch(() => {
    console.log(
      JSON.stringify({ ready: false, blocker: "LOCAL_CONFIGURATION_ERROR" }),
    );
    process.exitCode = 1;
  });
}
