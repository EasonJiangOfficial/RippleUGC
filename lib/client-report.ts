/**
 * reportClientError — the single client-side function that ships a captured
 * browser error to the ingest endpoint (/api/client-errors), which folds it
 * into the existing alerts subsystem. Users never file a bug manually.
 *
 * Callers (all already globally mounted — we do NOT add new global listeners):
 *   - lib/error-log.ts::initErrorCapture — the existing window.onerror +
 *     window.onunhandledrejection listeners call this.
 *   - app/error.tsx / app/global-error.tsx — the App Router error boundaries
 *     call this for React render crashes (route-segment + root respectively).
 *
 * Design:
 *   - navigator.sendBeacon first (survives page unload / white-screen), with a
 *     keepalive fetch fallback. Beacon does NOT go through the patched
 *     window.fetch, so it can't loop through the fetch interceptor.
 *   - 30s in-memory dedup on hash(name + message + first stack frame) so a
 *     tight crash loop sends once, not thousands of times.
 *   - Pre-filters obvious browser/extension noise (shared allow/deny list with
 *     the server — lib/alerts/client-noise.ts) so it never leaves the browser.
 *   - Fully guarded: SSR-safe (typeof window), and NEVER throws — a reporter
 *     that throws inside an error handler would spiral.
 */
import { isClientNoise } from "@/lib/alerts/client-noise";

/** Kinds the reporter accepts; the server maps these onto alert codes. */
export type ClientReportKind =
  | "error"
  | "unhandledrejection"
  | "render"
  | "route-error";

interface ReportExtra {
  /** React componentStack (from an error boundary's errorInfo). */
  componentStack?: string;
  /** Override the route (defaults to window.location.pathname). */
  route?: string;
}

/** 30s dedup window keyed by error signature. */
const DEDUP_MS = 30_000;
const recentlySent = new Map<string, number>();

function stringField(error: object, key: "name" | "message" | "stack"): string | undefined {
  try {
    const value = (error as Record<string, unknown>)[key];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function extract(error: unknown): { name: string; message: string; stack?: string } {
  if (typeof error === "string") return { name: "Error", message: error.slice(0, 1_000) };
  // Cross-realm Error objects and serialized rejections fail instanceof Error.
  // Never stringify an arbitrary rejection: it can contain request bodies,
  // credentials or other user data, and ordinary Errors stringify as "{}".
  if (typeof error !== "object" || error === null) return { name: "Error", message: "" };
  const message = stringField(error, "message") ?? "";
  const stack = stringField(error, "stack");
  if (!message && !stack) return { name: "Error", message: "" };
  return {
    name: (stringField(error, "name") || "Error").slice(0, 200),
    message: message.slice(0, 1_000),
    stack: stack?.slice(0, 4_000),
  };
}

function firstStackFrame(stack?: string): string {
  if (!stack) return "";
  const lines = stack.split("\n").map((l) => l.trim()).filter(Boolean);
  // Line 0 is usually the message; the first "at ..." frame is index 1+.
  return lines.find((l) => l.startsWith("at ")) ?? lines[1] ?? "";
}

/** Small non-crypto hash — dedup only, not security. */
function sig(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return String(h);
}

function shouldSend(key: string): boolean {
  const now = Date.now();
  const last = recentlySent.get(key);
  if (last !== undefined && now - last < DEDUP_MS) return false;
  recentlySent.set(key, now);
  // Opportunistic prune so the Map can't grow unbounded.
  if (recentlySent.size > 200) {
    for (const [k, t] of recentlySent) {
      if (now - t >= DEDUP_MS) recentlySent.delete(k);
    }
  }
  return true;
}

function appVersion(): string | undefined {
  // Best-effort build marker — helps correlate a spike with a deploy.
  return (
    process.env.NEXT_PUBLIC_APP_VERSION ??
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ??
    undefined
  );
}

/** Fire the payload via sendBeacon, falling back to keepalive fetch. Never throws. */
function ship(payload: unknown): void {
  try {
    const body = JSON.stringify(payload);
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([body], { type: "application/json" });
      const ok = navigator.sendBeacon("/api/client-errors", blob);
      if (ok) return;
    }
    // Fallback — keepalive so it survives an imminent unload.
    void fetch("/api/client-errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // swallow — the reporter must never throw
  }
}

/**
 * Report a captured client error. Safe to call from anywhere on the client;
 * no-ops on the server, on noise, and on a repeat within the dedup window.
 */
export function reportClientError(
  kind: ClientReportKind,
  error: unknown,
  extra?: ReportExtra,
): void {
  try {
    if (typeof window === "undefined") return;

    const { name, message, stack } = extract(error);
    // No signal (e.g. a cross-origin <img> onerror event) — nothing to triage.
    if (!message && !stack) return;
    if (isClientNoise(name, message, stack)) return;

    const key = sig(`${name}|${message}|${firstStackFrame(stack)}`);
    if (!shouldSend(key)) return;

    const route =
      extra?.route ??
      (typeof window.location !== "undefined" ? window.location.pathname : "/");

    ship({
      kind,
      name,
      message,
      stack,
      componentStack: extra?.componentStack,
      route,
      appVersion: appVersion(),
    });
  } catch {
    // Absolute backstop — never let the reporter spiral.
  }
}
