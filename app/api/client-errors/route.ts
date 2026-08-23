/**
 * POST /api/client-errors — ingest endpoint for AUTOMATIC client-side error
 * capture. The browser reporter (lib/client-report.ts, driven by the existing
 * window listeners in lib/error-log.ts) and the App Router error boundaries
 * (app/error.tsx, app/global-error.tsx) beacon here whenever a user hits a
 * runtime error, an unhandled promise
 * rejection, or a React render crash — so users never have to manually report
 * a bug.
 *
 * This route folds the browser error into the EXISTING alerts subsystem
 * (lib/alerts/*) as a SystemAlert. It is deliberately paranoid:
 *
 *   - NEVER throws to the client. Any failure → 204. A crashing page must not
 *     see a 500 from its own error reporter (that would loop).
 *   - Auth OPTIONAL. getServerSession is consulted so we can attach a HASHED
 *     user id for triage, but a logged-out visitor can still crash, so no auth
 *     is required. We never store the raw user id.
 *   - RATE-LIMITED / sampled hard. A crash loop on one client (or a botnet)
 *     must not DDoS the SystemAlert table. Two in-memory sliding windows —
 *     a per-caller cap and a global cap — shed load before we ever touch the
 *     DB. recordAlert's own Redis per-fingerprint throttle is the second,
 *     global-across-replicas line of defense.
 *   - IGNORE-LIST for benign browser/extension noise, shared with the client
 *     (lib/alerts/client-noise.ts) — the server copy is AUTHORITATIVE (a stale
 *     or hostile client can't bypass it).
 *   - REDACTED. The message/stack/componentStack pass through the SAME
 *     redactor every other alert uses (lib/alerts/redact.ts via recordAlert).
 *     We NEVER store request bodies, money, or PII — only the error name, a
 *     clipped message, a normalized route (query stripped + id-like segments
 *     collapsed), and a truncated stack.
 *
 * Fingerprint / dedup: the alert `code` is a STABLE failure-mode literal
 * (CLIENT_UNHANDLED_ERROR, …). The normalized route + error name + a normalized
 * message signature are folded into the alert's entityType/entityId, which
 * recordAlert mixes into the fingerprint hash. Result: the SAME crash on the
 * same page collapses into ONE row across all users (its occurrenceCount
 * climbing), while different pages / error names / distinct bugs stay separate.
 * The RAW (per-request) message is intentionally NOT part of the fingerprint.
 */
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { recordAlert } from "@/lib/alerts/record";
import {
  ALERT_CODES,
  ALERT_SOURCES,
  type AlertCode,
  type AlertSeverity,
  type AlertSource,
} from "@/lib/alerts/registry";
import {
  isChunkLoadError,
  isClientNoise,
  normalizeErrorSignature,
  normalizeRoute,
} from "@/lib/alerts/client-noise";

// Force the Node.js runtime — recordAlert uses `crypto` + Prisma + ioredis.
export const runtime = "nodejs";
// Never cache — this is a pure write endpoint.
export const dynamic = "force-dynamic";

/** A fresh 204 — our universal, body-less "we got it (or dropped it) — move on". */
function noContent(): NextResponse {
  return new NextResponse(null, { status: 204 });
}

/** Kinds the client is allowed to report (mirrors lib/client-report.ts). */
type ClientErrorKind = "error" | "unhandledrejection" | "render" | "route-error";

interface ClientErrorPayload {
  kind: ClientErrorKind;
  name: string;
  message: string;
  stack?: string;
  componentStack?: string;
  route: string;
  appVersion?: string;
}

// ---------------------------------------------------------------------------
// Rate limiting — two in-memory sliding windows (per-instance). Combined with
// recordAlert's Redis per-fingerprint throttle for the true global cap.
// ---------------------------------------------------------------------------

/** Max ingests accepted per caller-key per window. */
const PER_CALLER_MAX = 10;
/** Max ingests accepted globally (this instance) per window. */
const GLOBAL_MAX = 300;
/** Sliding window length. */
const WINDOW_MS = 60_000;

/** timestamp ring per caller-key. Pruned lazily on each hit. */
const callerHits = new Map<string, number[]>();
let globalHits: number[] = [];

function prune(ts: number[], now: number): number[] {
  const cutoff = now - WINDOW_MS;
  let i = 0;
  while (i < ts.length && ts[i] < cutoff) i++;
  return i === 0 ? ts : ts.slice(i);
}

/** Returns true if this hit is allowed (and records it). Never throws. */
function allowHit(callerKey: string): boolean {
  const now = Date.now();

  globalHits = prune(globalHits, now);
  if (globalHits.length >= GLOBAL_MAX) return false;

  const existing = prune(callerHits.get(callerKey) ?? [], now);
  if (existing.length >= PER_CALLER_MAX) {
    callerHits.set(callerKey, existing);
    return false;
  }

  existing.push(now);
  callerHits.set(callerKey, existing);
  globalHits.push(now);

  // Opportunistic GC so the Map can't grow unbounded across many callers.
  if (callerHits.size > 5_000) {
    for (const [k, v] of callerHits) {
      const pruned = prune(v, now);
      if (pruned.length === 0) callerHits.delete(k);
      else callerHits.set(k, pruned);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Classification.
// ---------------------------------------------------------------------------

/** Clip a free-form string to a hard cap (redactor clips again, this is belt+braces). */
function clip(s: string | undefined, max: number): string | undefined {
  if (typeof s !== "string") return undefined;
  return s.length > max ? s.slice(0, max) : s;
}

interface Classification {
  source: AlertSource;
  code: AlertCode;
  severity: AlertSeverity;
}

function classify(p: ClientErrorPayload): Classification {
  // Chunk-load failures are white-screen class regardless of how they surfaced.
  if (isChunkLoadError(p.name, p.message)) {
    return {
      source: ALERT_SOURCES.CLIENT_RUNTIME,
      code: ALERT_CODES.CLIENT_CHUNK_LOAD_ERROR,
      severity: "ERROR",
    };
  }
  switch (p.kind) {
    case "render":
    case "route-error":
      return {
        source: ALERT_SOURCES.CLIENT_RENDER,
        code: ALERT_CODES.CLIENT_RENDER_CRASH,
        severity: "ERROR",
      };
    case "unhandledrejection":
      return {
        source: ALERT_SOURCES.CLIENT_RUNTIME,
        code: ALERT_CODES.CLIENT_UNHANDLED_REJECTION,
        severity: "WARN",
      };
    case "error":
    default:
      return {
        source: ALERT_SOURCES.CLIENT_RUNTIME,
        code: ALERT_CODES.CLIENT_UNHANDLED_ERROR,
        severity: "WARN",
      };
  }
}

/** Best-effort caller key for rate-limiting. Hashed — never stored raw. */
function callerKeyFrom(req: NextRequest, userId: string | null): string {
  if (userId) return `u:${hashShort(userId)}`;
  const fwd = req.headers.get("x-forwarded-for") ?? "";
  const ip = fwd.split(",")[0].trim() || "unknown";
  return `ip:${hashShort(ip)}`;
}

function hashShort(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 16);
}

/** Parse + shape-validate the raw body. Returns null on any invalid input. */
function parsePayload(raw: unknown): ClientErrorPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const kind = o.kind;
  if (
    kind !== "error" &&
    kind !== "unhandledrejection" &&
    kind !== "render" &&
    kind !== "route-error"
  ) {
    return null;
  }
  const name = typeof o.name === "string" && o.name ? o.name : "Error";
  const message = typeof o.message === "string" ? o.message : "";
  const route = typeof o.route === "string" ? o.route : "/";
  // Require SOME signal — an empty error tells us nothing.
  if (!message && typeof o.stack !== "string") return null;
  return {
    kind,
    name: clip(name, 200)!,
    message,
    stack: typeof o.stack === "string" ? o.stack : undefined,
    componentStack:
      typeof o.componentStack === "string" ? o.componentStack : undefined,
    route,
    appVersion: typeof o.appVersion === "string" ? o.appVersion : undefined,
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    // A `next dev` server must never file a production SystemAlert. This repo's
    // .env.local points at the PRODUCTION database, so before this guard every
    // developer's dev server beaconed its own half-finished-branch crashes
    // straight into the live alert table: 9 of 11 open CLIENT_RENDER_CRASH rows
    // and 4 of 6 open CLIENT_UNHANDLED_ERROR rows were ReferenceErrors from
    // unmerged branch code, with `http://localhost:3477/...` right there in the
    // stack. They are indistinguishable from real user crashes on the admin
    // dashboard, and they crowd out the genuine ones.
    //
    // Gate on `development` specifically, NOT on `!== "production"`: vitest runs
    // with NODE_ENV="test" (the route's own tests must still exercise ingest),
    // and Vercel PREVIEW deploys run with NODE_ENV="production", where a real
    // crash IS worth catching. Only the local dev server is dropped.
    if (process.env.NODE_ENV === "development") {
      return noContent();
    }

    // Auth is optional — a logged-out user can still crash. Failures here must
    // not block ingest, so getServerSession is wrapped.
    let userId: string | null = null;
    try {
      const session = await getServerSession(authOptions);
      const sUser = session?.user as { id?: string } | undefined;
      userId = sUser?.id ?? null;
    } catch {
      userId = null;
    }

    const callerKey = callerKeyFrom(req, userId);
    if (!allowHit(callerKey)) {
      // Shed load silently — the client doesn't need to know.
      return noContent();
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return noContent();
    }

    const payload = parsePayload(body);
    if (!payload) return noContent();
    // Authoritative noise filter (client pre-filters too, but can't be trusted).
    if (isClientNoise(payload.name, payload.message, payload.stack)) {
      return noContent();
    }

    const route = normalizeRoute(payload.route);
    const { source, code, severity } = classify(payload);

    // Fold normalized route + error name + normalized message signature into
    // entityType/entityId so recordAlert's fingerprint
    // (sha256(source:code:entityType:entityId)) dedups the SAME crash on the
    // same page across users into one row, while keeping distinct bugs apart.
    const entityType = "client-route";
    const entityId = `${route}::${payload.name}::${normalizeErrorSignature(
      payload.message,
    )}`.slice(0, 256);

    // Human-readable message: prefix the error name so the alert feed reads
    // "TypeError: x is not a function" even when the browser gave us only one.
    const message =
      payload.message && !payload.message.startsWith(payload.name)
        ? `${payload.name}: ${payload.message}`
        : payload.message || payload.name;

    // Context is redacted + byte-capped INSIDE recordAlert (lib/alerts/redact.ts).
    // We pre-clip the two big free-form fields so a megabyte stack doesn't ride
    // the wire into the redactor. We store NO request bodies / money / raw ids.
    await recordAlert({
      severity,
      source,
      code,
      message,
      entityType,
      entityId,
      context: {
        kind: payload.kind,
        errorName: payload.name,
        route,
        stack: clip(payload.stack, 8_000),
        componentStack: clip(payload.componentStack, 4_000),
        appVersion: payload.appVersion,
        // Triage pointer only — a short one-way hash, never the raw id.
        userHash: userId ? hashShort(userId) : undefined,
      },
    });

    return noContent();
  } catch {
    // Absolute backstop — the reporter must NEVER see a throw/500.
    return noContent();
  }
}
