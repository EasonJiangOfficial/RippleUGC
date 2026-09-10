/** SHADOW MODE — the exact wire request, with no key and no network.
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
 *      client/dispatcher itself; no caller can substitute a real `fetch`.
 *   3. The credential is never read. `swelloShadowDispatchConfig()` does not
 *      touch `SWELLO_API_KEY`, so a shadow request could not authenticate even
 *      if something did send it — and it returns null while live dispatch is
 *      enabled, so a live system can never silently shadow instead of sending.
 *
 * ⛔ NO SECRET IS EVER RECORDED. Authorization and every other credential header
 * is redacted where the record is CONSTRUCTED (`headerRecord`), so the real
 * value never enters the record object and cannot leak at print time.
 */
import { SwelloClient, validateSwelloScheduleInput } from "./client";
import { swelloShadowDispatchConfig } from "./config";
import type { SwelloPlatform, SwelloSchedule } from "./types";

export const SWELLO_SHADOW_REDACTION = "[REDACTED]";
/** Unmistakably synthetic identifiers: a shadow run that reaches the journal is
 * readable as a shadow run, and no real content/post id can collide with them. */
export const SWELLO_SHADOW_CONTENT_ID = 2_147_483_647;
export const SWELLO_SHADOW_POST_PREFIX = "shadow-post-";

const SECRET_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
]);

export interface SwelloShadowRequestRecord {
  /** ISO time the request was produced, from the injected clock. */
  readonly at: string;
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
  readonly records: readonly SwelloShadowRequestRecord[];
  readonly last: () => SwelloShadowRequestRecord | undefined;
}

export interface SwelloShadowOptions {
  /** Platform echoed by the synthetic acceptance. It is a RESPONSE field: the
   * request body does not carry it, so a caller that compares it against a
   * mapping must say which platform the mapped account uses. */
  platform?: SwelloPlatform;
  now?: () => Date;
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
      content_id: SWELLO_SHADOW_CONTENT_ID,
      ...(body.client_reference === undefined
        ? {}
        : { client_reference: body.client_reference }),
      video: {
        url: body.video_url,
        bytes: 0,
        source_url: body.source_url ?? null,
      },
      posts: body.accounts.map((account) => ({
        id: `${SWELLO_SHADOW_POST_PREFIX}${account}`,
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
  const records: SwelloShadowRequestRecord[] = [];
  const shadow: typeof fetch = async (input, init) => {
    const record = recordOf(input, init, clock());
    records.push(record);
    return synthesize(record, platform);
  };
  shadowTransports.add(shadow);
  return { fetch: shadow, records, last: () => records.at(-1) };
}

/** Thrown instead of shadowing when live dispatch is enabled. A live system
 * must fail loudly rather than quietly not send. */
export class SwelloShadowRefused extends Error {
  constructor(readonly reason: "DISPATCH_ENABLED") {
    super(
      "Swello shadow mode is refused while SWELLO_SCHEDULE_DISPATCH_ENABLED is on.",
    );
    this.name = "SwelloShadowRefused";
  }
}

export interface SwelloSchedulePreview {
  readonly sent: false;
  readonly outcome: "SYNTHETIC_ACCEPTED";
  readonly request: SwelloShadowRequestRecord;
  readonly response: SwelloSchedule;
}

/** Build and record the SCHEDULE request Ripple would send, with no database,
 * no credential and no network. This is the artifact for the partner: the
 * request half of the wire contract, provable without the key. */
export async function previewSwelloScheduleRequest(
  value: unknown,
  idempotencyKey: string,
  options: SwelloShadowOptions = {},
): Promise<SwelloSchedulePreview> {
  const config = swelloShadowDispatchConfig();
  if (!config) throw new SwelloShadowRefused("DISPATCH_ENABLED");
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
  return { sent: false, outcome: "SYNTHETIC_ACCEPTED", request, response };
}
