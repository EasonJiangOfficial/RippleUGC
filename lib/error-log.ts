/**
 * Client-side error log buffer.
 * Captures console.error, unhandled errors/rejections, and failed fetch responses
 * so they can be attached to debug reports.
 *
 * Call `initErrorCapture()` once at app startup.
 * Call `getErrorLogs()` to retrieve the buffered log entries.
 * Call `clearErrorLogs()` after a report is submitted.
 *
 * This is ALSO the passive net for automatic error alerting: the window
 * `error` + `unhandledrejection` listeners below additionally forward the
 * error to `reportClientError` (lib/client-report.ts), which beacons it to
 * /api/client-errors → the alerts subsystem. We hook the EXISTING listeners
 * rather than register new ones so handlers never double-fire.
 */
import { reportClientError } from "@/lib/client-report";
import { redactLogText } from "@/lib/log-redact";

export interface ErrorLogEntry {
  timestamp: string;
  type: "console" | "error" | "rejection" | "fetch";
  message: string;
  stack?: string;
  url?: string;
  status?: number;
}

const MAX_ENTRIES = 50;
const logs: ErrorLogEntry[] = [];

// Entries reach debug reports. A failed fetch to a presigned S3 URL (an upload
// PUT) would otherwise carry its X-Amz-Credential / X-Amz-Signature there.
function push(entry: ErrorLogEntry) {
  entry.message = redactLogText(entry.message);
  if (entry.url) entry.url = redactLogText(entry.url);
  if (entry.stack) entry.stack = redactLogText(entry.stack);
  logs.push(entry);
  if (logs.length > MAX_ENTRIES) logs.shift();
}

let initialized = false;

export function initErrorCapture() {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;

  // ── Capture console.error ────────────────────────────────
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    origConsoleError.apply(console, args);
    const message = args
      .map((a) => {
        if (a instanceof Error) return `${a.message}\n${a.stack ?? ""}`;
        if (typeof a === "string") return a;
        try { return JSON.stringify(a); } catch { return String(a); }
      })
      .join(" ");
    push({ timestamp: new Date().toISOString(), type: "console", message });
  };

  // ── Capture unhandled errors ─────────────────────────────
  window.addEventListener("error", (event) => {
    push({
      timestamp: new Date().toISOString(),
      type: "error",
      message: event.message || String(event.error),
      stack: event.error?.stack,
      url: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined,
    });
    // Automatic alert forwarding (deduped + noise-filtered inside reportClientError).
    reportClientError("error", event.error ?? event.message);
  });

  // ── Capture unhandled promise rejections ──────────────────
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    // Never serialize a rejection object. It may be cyclic or contain a
    // request body, and a throw here used to stop alert forwarding entirely.
    let message = "Non-Error promise rejection";
    let stack: string | undefined;
    if (typeof reason === "string") message = reason;
    else if (typeof reason === "object" && reason !== null) {
      try {
        if (typeof reason.message === "string") message = reason.message;
      } catch { /* hostile getter: retain generic summary */ }
      try {
        if (typeof reason.stack === "string") stack = reason.stack;
      } catch { /* hostile getter: omit stack */ }
    }
    push({
      timestamp: new Date().toISOString(),
      type: "rejection",
      message: message.slice(0, 1_000),
      stack: stack?.slice(0, 4_000),
    });
    // Automatic alert forwarding (deduped + noise-filtered inside reportClientError).
    reportClientError("unhandledrejection", reason);
  });

  // ── Intercept fetch to log failed calls ─────────────────
  const origFetch = window.fetch;
  window.fetch = async (...args: Parameters<typeof origFetch>) => {
    const url = typeof args[0] === "string" ? args[0] : args[0] instanceof Request ? args[0].url : "";

    let response: Response;
    try {
      response = await origFetch(...args);
    } catch (err) {
      // Network error (CORS, DNS failure, connection refused, etc.)
      push({
        timestamp: new Date().toISOString(),
        type: "fetch",
        message: `Network error: ${err instanceof Error ? err.message : String(err)}`,
        url,
        stack: err instanceof Error ? err.stack : undefined,
      });
      throw err;
    }

    if (!response.ok) {
      let body = "";
      try {
        body = await response.clone().text();
        if (body.length > 500) body = body.slice(0, 500) + "...";
      } catch { /* ignore */ }

      push({
        timestamp: new Date().toISOString(),
        type: "fetch",
        message: `${response.status} ${response.statusText} — ${url}`,
        url,
        status: response.status,
        stack: body,
      });
    }

    return response;
  };
}

export function getErrorLogs(): ErrorLogEntry[] {
  return [...logs];
}

export function clearErrorLogs() {
  logs.length = 0;
}
