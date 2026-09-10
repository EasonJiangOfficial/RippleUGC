/** TWO MODES, NEITHER OF WHICH PUBLISHES ANYTHING.
 *
 * 1. Readiness (default): three read-only requests, no retries, no mutation, no
 *    identity/token output. Needs SWELLO_API_KEY from the approved server
 *    environment:
 *      npx tsx scripts/check-swello-readiness.ts
 *
 * 2. Shadow schedule: prints the EXACT POST /v1/schedule request Ripple would
 *    send — method, path, headers with the credential redacted, and body —
 *    plus the synthetic acceptance the client accepts. NO NETWORK CALL AND NO
 *    API KEY (lib/swello/shadow-transport.ts), so it runs anywhere and its
 *    output is the artifact to hand the partner for the outstanding wire
 *    evidence (docs/integrations/SWELLO-REMAINING-CUTOVER.md):
 *      npx tsx scripts/check-swello-readiness.ts --shadow-schedule
 *    Refused (exit 3) while SWELLO_SCHEDULE_DISPATCH_ENABLED is on: a live
 *    system must not answer a send question with a shadow.
 *
 * The payload below is a SYNTHETIC FIXTURE — no creator, caption, account or
 * media URL from any real post — so the printed artifact is safe to send on.
 */
import { pathToFileURL } from "node:url";
import { SwelloClient } from "../lib/swello/client";
import { swelloConfig } from "../lib/swello/config";
import { SwelloError } from "../lib/swello/errors";
import { previewSwelloScheduleRequest, SwelloShadowRefused } from "../lib/swello/shadow-transport";

export async function checkSwelloReadiness() {
  const config = swelloConfig();
  if (!config) {
    console.log(JSON.stringify({ ready: false, blocker: "SWELLO_API_KEY_NOT_CONFIGURED", requests: 0 }));
    process.exitCode = 2;
    return;
  }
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
          refused: "SWELLO_SCHEDULE_DISPATCH_ENABLED",
        }),
      );
      process.exitCode = 3;
      return;
    }
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const run = process.argv.includes("--shadow-schedule")
    ? printSwelloScheduleShadowPayload()
    : checkSwelloReadiness();
  void run.catch(() => {
    console.log(
      JSON.stringify({ ready: false, blocker: "LOCAL_CONFIGURATION_ERROR" }),
    );
    process.exitCode = 1;
  });
}

