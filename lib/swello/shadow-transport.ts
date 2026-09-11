/** SHADOW MODE — the exact wire request, with no key, no network and no
 * database.
 *
 * `SWELLO_API_KEY` is an owner/partner blocker, and several response shapes are
 * still unverified (docs/integrations/SWELLO-REMAINING-CUTOVER.md). Shadow mode
 * unblocks everything that does not need the key: it runs the REAL client, so
 * the recorded request is byte-for-byte what Ripple would put on the wire, and
 * it returns a synthetic acceptance so the caller's response handling executes.
 *
 * ⛔ IT CANNOT SEND. That is structural, not a flag:
 *   1. The transport function below contains NO network primitive. There is no
 *      branch that sends, so no accidental edit can invert one. Pinned by a
 *      source guard and by a test that fails if `globalThis.fetch` is touched
 *      (`__tests__/swello-shadow-transport.test.ts`).
 *   2. Every entry point here builds its own transport and hands it to the
 *      client itself; no caller can substitute a real `fetch`.
 *   3. The credential is never read. `swelloShadowDispatchConfig()` does not
 *      touch `SWELLO_API_KEY`, so a shadow request could not authenticate even
 *      if something did send it — and it returns null while the live Swello
 *      switch is on (`SiteSettings.swelloEnabled`, config.ts), so a system that
 *      is talking to the provider on any path can never silently shadow instead.
 *
 * ⛔ IT CANNOT PERSIST — and note what that does and does not say NOW.
 * The kill switch moved from five env vars into `SiteSettings.swelloEnabled`
 * (owner 2026-09-11), so answering "is this box live?" is a database read and
 * this closure necessarily reaches `@/lib/site-settings` → `@/lib/prisma`. It
 * reaches NOTHING ELSE: no dispatcher, no journal, no claim, no
 * `swelloOperation`, no `$transaction`, and the single query it can make is the
 * `siteSettings.findUnique` behind the switch. That is the property that
 * actually mattered — the poisoning documented below was shadow MINTING
 * OPERATION ROWS a live sweep then took provider GETs for, and reading one
 * boolean cannot do that. `__tests__/swello-shadow-isolation.test.ts` still
 * enumerates (not samples) the closure against EVERY module that touches
 * `swelloOperation`, and additionally pins that `siteSettings` is the only
 * model shadow mode may read at runtime.
 *
 * ⚠️ WHAT THIS REPLACES. `lib/swello/shadow-dispatch.ts` used to run the REAL
 * dispatcher: it took the operation's claim (version bump, attempt token) and
 * `recordSwelloAttempt` wrote RECEIPT_PENDING with synthetic remote ids onto a
 * REAL row. The receipt reconciler then selects exactly
 * `{action:"SCHEDULE", state:"RECEIPT_PENDING", remoteContentId not null}`
 * (receipt-reconciliation.ts:34) under a DIFFERENT flag, so a shadow run drew
 * LIVE provider GETs. There is no safe version of that probe, so there is no
 * probe: shadow mode is a wire artifact, and the wire artifact needs no row.
 *
 * ⛔ NO SECRET IS EVER RECORDED. Authorization and every other credential header
 * is redacted where the record is CONSTRUCTED (`headerRecord`), so the real
 * value never enters the record object and cannot leak at print time.
 */
import { SwelloClient, validateSwelloScheduleInput } from "./client";
import { SWELLO_LIVE_SWITCH, swelloShadowDispatchConfig } from "./config";
import type { SwelloPlatform, SwelloSchedule } from "./types";

export const SWELLO_SHADOW_REDACTION = "[REDACTED]";
/** Unmistakably synthetic identifiers: a shadow artifact is readable as a
 * shadow artifact at a glance, and no real content/post id can collide.
 *
 * ⚠️ THEY ARE ALSO UNIQUE PER RUN. The old transport minted a fixed
 * `shadow-post-<account>` and a single constant content id for every run, so
 * two shadow runs on the same mapped account produced identical ids for two
 * different things — ids the rest of this integration treats as globally unique
 * (client.ts:311 rejects duplicate post ids; receipt-reconciliation.ts:51
 * treats a repeated id as an invalid feed). Every run now carries its own run
 * id, and the content id is derived from it inside a reserved high band so it
 * still stays under the dispatcher's 2_147_483_647 ceiling. */
export const SWELLO_SHADOW_POST_PREFIX = "shadow-post-";
export const SWELLO_SHADOW_CONTENT_ID_MAX = 2_147_483_647;
export const SWELLO_SHADOW_CONTENT_ID_MIN = SWELLO_SHADOW_CONTENT_ID_MAX - 0xf_ffff;
/** Shape of a minted run id: lower-case base36, no separators. */
export const SWELLO_SHADOW_RUN_ID_PATTERN = /^[0-9a-z]{12,32}$/;

export function isSwelloShadowPostId(value: unknown): boolean {
  return (
    typeof value === "string" && value.startsWith(SWELLO_SHADOW_POST_PREFIX)
  );
}

export function isSwelloShadowContentId(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SWELLO_SHADOW_CONTENT_ID_MIN &&
    value <= SWELLO_SHADOW_CONTENT_ID_MAX
  );
}

const SECRET_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
]);

/** Distinctness, NOT unpredictability — these ids never authorize anything and
 * never leave the process except inside an artifact a human reads. A process
 * counter makes two runs here distinct; the clock and a random tail make two
 * runs in two processes distinct. No import is taken for this on purpose: this
 * module's import list is itself a guard (`__tests__` reads it). */
let shadowRunCounter = 0;
function mintShadowRunId(): string {
  shadowRunCounter += 1;
  const stamp = Date.now().toString(36);
  const seq = shadowRunCounter.toString(36).padStart(3, "0");
  const tail = Math.floor(Math.random() * 0x1_0000_0000)
    .toString(36)
    .padStart(7, "0");
  return `${stamp}${seq}${tail}`;
}

/** Derived from the run id so one run is internally consistent (the same id in
 * the record, the response and anything a reader diffs), and different runs
 * land on different ids. FNV-1a, folded into the reserved band. */
function shadowContentId(runId: string): number {
  let hash = 0x811c_9dc5;
  for (let index = 0; index < runId.length; index++) {
    hash ^= runId.charCodeAt(index);
    hash = Math.imul(hash, 0x0100_0193) >>> 0;
  }
  return SWELLO_SHADOW_CONTENT_ID_MIN + (hash % 0x10_0000);
}

export interface SwelloShadowRequestRecord {
  /** ISO time the request was produced, from the injected clock. */
  readonly at: string;
  /** The run that produced it. Distinct for every transport. */
  readonly runId: string;
  readonly method: string;
  readonly url: string;
  readonly path: string;
  /** Credential values are already redacted here. */
  readonly headers: Readonly<Record<string, string>>;
  /** Parsed JSON body, the raw string when it is not JSON, or null. */
  readonly body: unknown;
}

export interface SwelloShadowTransport {
  /** The only fetch shadow mode ever uses. It has no way to reach a network. */
  readonly fetch: typeof fetch;
  readonly runId: string;
  readonly contentId: number;
  readonly records: readonly SwelloShadowRequestRecord[];
  readonly last: () => SwelloShadowRequestRecord | undefined;
}

export interface SwelloShadowOptions {
  /** Platform echoed by the synthetic acceptance. It is a RESPONSE field: the
   * request body does not carry it, so a caller that compares it against a
   * mapping must say which platform the mapped account uses. */
  platform?: SwelloPlatform;
  now?: () => Date;
  /** Pin the run id. For tests and for reproducing a printed artifact only —
   * two live runs must never be given the same one. */
  runId?: string;
}

/** Unforgeable: only `createSwelloShadowTransport` can put a function in here,
 * so `isSwelloShadowTransport` cannot be satisfied by a real `fetch`. */
const shadowTransports = new WeakSet<object>();

export function isSwelloShadowTransport(value: unknown): value is typeof fetch {
  return typeof value === "function" && shadowTransports.has(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Redaction happens HERE, at construction. The caller never receives a record
 * that contains a credential, in any mode, so printing a record is always safe. */
function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = SECRET_HEADERS.has(key.toLowerCase())
      ? /^bearer /i.test(value)
        ? `Bearer ${SWELLO_SHADOW_REDACTION}`
        : SWELLO_SHADOW_REDACTION
      : value;
  });
  return out;
}

function recordOf(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
  at: Date,
  runId: string,
): SwelloShadowRequestRecord {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : String((input as { url?: string }).url ?? input);
  const method = (
    init?.method ??
    (isRecord(input) && typeof input.method === "string" ? input.method : "GET")
  ).toUpperCase();
  const headers = new Headers(
    init?.headers ??
      (isRecord(input) && input.headers instanceof Headers
        ? input.headers
        : undefined),
  );
  let body: unknown = null;
  if (typeof init?.body === "string") {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  } else if (init?.body !== undefined && init?.body !== null) {
    body = "[NON-STRING BODY NOT RECORDED]";
  }
  let path = url;
  try {
    const parsed = new URL(url);
    path = `${parsed.pathname}${parsed.search}`;
  } catch {
    /* keep the raw value; a malformed URL is itself evidence */
  }
  return Object.freeze({
    at: at.toISOString(),
    runId,
    method,
    url,
    path,
    headers: Object.freeze(headerRecord(headers)),
    body,
  });
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The synthetic outcome. Only POST /v1/schedule is synthesized, and it echoes
 * the request the way the supplied contract says an acceptance does; every
 * other endpoint answers 501 so a shadow run can never be read as evidence
 * about an endpoint whose shape is still unverified. */
function synthesize(
  record: SwelloShadowRequestRecord,
  platform: SwelloPlatform,
  contentId: number,
): Response {
  const body = record.body;
  if (
    record.method !== "POST" ||
    record.path !== "/v1/schedule" ||
    !isRecord(body) ||
    !Array.isArray(body.accounts) ||
    typeof body.scheduled_for !== "string"
  ) {
    return json(501, { error: { code: "shadow_unsupported_endpoint" } });
  }
  const scheduledFor = body.scheduled_for;
  return json(200, {
    data: {
      object: "schedule",
      shadow: true,
      shadow_run_id: record.runId,
      content_id: contentId,
      ...(body.client_reference === undefined
        ? {}
        : { client_reference: body.client_reference }),
      video: {
        url: body.video_url,
        bytes: 0,
        source_url: body.source_url ?? null,
      },
      posts: body.accounts.map((account) => ({
        // Per-run, so two shadow runs on one mapped account never collide on an
        // id the rest of this integration assumes is globally unique.
        id: `${SWELLO_SHADOW_POST_PREFIX}${record.runId}-${account}`,
        platform,
        account: "shadow",
        account_id: account,
        status: "scheduled",
        scheduled_for: scheduledFor,
        requested_for: scheduledFor,
        jitter_minutes: 0,
        post_date: scheduledFor.slice(0, 10),
        ...(body.client_reference === undefined
          ? {}
          : { client_reference: body.client_reference }),
      })),
      warnings: [],
    },
  });
}

/** ⛔ The returned function is the whole of shadow mode's "transport". Read it:
 * it records and answers. There is nothing here that could reach a network,
 * under any environment, flag or argument. */
export function createSwelloShadowTransport(
  options: SwelloShadowOptions = {},
): SwelloShadowTransport {
  const clock = options.now ?? (() => new Date());
  const platform = options.platform ?? "instagram";
  const runId = options.runId ?? mintShadowRunId();
  const contentId = shadowContentId(runId);
  const records: SwelloShadowRequestRecord[] = [];
  const shadow: typeof fetch = async (input, init) => {
    const record = recordOf(input, init, clock(), runId);
    records.push(record);
    return synthesize(record, platform, contentId);
  };
  shadowTransports.add(shadow);
  return { fetch: shadow, runId, contentId, records, last: () => records.at(-1) };
}

/** Thrown instead of shadowing while the live Swello switch is on. A system
 * that is talking to the provider must fail loudly rather than quietly not
 * send — and must never mint rows a sweep would pick up. */
export class SwelloShadowRefused extends Error {
  constructor(
    readonly reason: "SWELLO_ENABLED",
    readonly switches: readonly string[] = [],
  ) {
    super(
      `Swello shadow mode is refused while the live Swello switch is on: ${switches.join(", ") || "unknown"}.`,
    );
    this.name = "SwelloShadowRefused";
  }
}

/** The one place shadow mode decides it may run. Every entry point below calls
 * it, so the exclusion cannot be true of one caller and false of another.
 *
 * ⛳ AND IT STAYS EXCLUSIVE IN THE FAILURE STATE TOO. The switch now lives in
 * `SiteSettings.swelloEnabled`, so answering "are we live?" is a database read
 * that can fail. `getSwelloEnabled` answers OFF for a thrown read — which makes
 * `swelloScheduleDispatchConfig()` refuse to dispatch AND makes shadow mode
 * permitted, in the same breath. A box that cannot reach the settings database
 * is not a box that is publishing to Swello, so shadow is exactly the right
 * answer there; this is also what keeps `scripts/check-swello-readiness.ts`
 * runnable on a laptop with no database, as its docblock promises. */
async function shadowConfigOrRefuse() {
  const config = await swelloShadowDispatchConfig();
  if (!config) throw new SwelloShadowRefused("SWELLO_ENABLED", [SWELLO_LIVE_SWITCH]);
  return config;
}

export interface SwelloSchedulePreview {
  readonly sent: false;
  readonly persisted: false;
  readonly outcome: "SYNTHETIC_ACCEPTED";
  readonly runId: string;
  readonly request: SwelloShadowRequestRecord;
  readonly response: SwelloSchedule;
}

/** Build and record the SCHEDULE request Ripple would send, with no database,
 * no credential and no network. This is the artifact for the partner: the
 * request half of the wire contract, provable without the key.
 *
 * `value` is validated by the real client, so a caller cannot preview a body
 * the dispatcher would refuse to send. */
export async function previewSwelloScheduleRequest(
  value: unknown,
  idempotencyKey: string,
  options: SwelloShadowOptions = {},
): Promise<SwelloSchedulePreview> {
  const config = await shadowConfigOrRefuse();
  const transport = createSwelloShadowTransport(options);
  const client = new SwelloClient(
    { ...config, timeoutMs: 10_000 },
    { fetch: transport.fetch },
  );
  const response = await client.schedule(
    validateSwelloScheduleInput(value),
    idempotencyKey,
  );
  const request = transport.records[0];
  if (!request) throw new Error("Swello shadow transport recorded no request.");
  return {
    sent: false,
    persisted: false,
    outcome: "SYNTHETIC_ACCEPTED",
    runId: transport.runId,
    request,
    response,
  };
}
