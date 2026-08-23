/**
 * Tests for lib/alerts/wrappers.ts — withWorkerAlerts, attachWorkerEventAlerts,
 * withRouteAlerts.
 *
 * Strategy: mock `recordAlert` directly so we don't go anywhere near Prisma.
 * We verify the wrappers compose around the handler correctly, including the
 * preserve-response-on-error case the Stripe webhook relies on.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { recordAlertMock, noteAlertRecoveryMock } = vi.hoisted(() => ({
  recordAlertMock: vi.fn(),
  noteAlertRecoveryMock: vi.fn(),
}));

vi.mock("../record", () => ({
  recordAlert: recordAlertMock,
}));

vi.mock("../recovery", () => ({
  noteAlertRecovery: noteAlertRecoveryMock,
}));

// Imports after vi.mock
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
  withRouteAlerts,
} from "../wrappers";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

// ─── Minimal Job stub (we only touch a few fields) ─────────────────────────

interface FakeJob<T = unknown> {
  id: string;
  name: string;
  attemptsMade: number;
  data: T;
  failedReason?: string;
}

function makeJob<T = unknown>(overrides: Partial<FakeJob<T>> = {}): FakeJob<T> {
  return {
    id: "job_1",
    name: "default",
    attemptsMade: 0,
    data: {} as T,
    ...overrides,
  };
}

describe("withWorkerAlerts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recordAlertMock.mockResolvedValue(undefined);
  });

  it("happy path — processor returns a value → wrapper returns same value, no recordAlert call", async () => {
    const processor = vi.fn(async () => "ok-result");
    const wrapped = withWorkerAlerts(
      { source: ALERT_SOURCES.PUBLISH_POST },
      processor as unknown as (job: import("bullmq").Job<unknown>) => Promise<string>,
    );

    const job = makeJob();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await wrapped(job as any);

    expect(result).toBe("ok-result");
    expect(processor).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("throw path — processor throws → recordAlert called once with the error, wrapper re-throws", async () => {
    const boom = new Error("processor exploded");
    const processor = vi.fn(async () => {
      throw boom;
    });
    const wrapped = withWorkerAlerts(
      { source: ALERT_SOURCES.PUBLISH_POST },
      processor as unknown as (job: import("bullmq").Job<unknown>) => Promise<unknown>,
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toBe(boom);

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.error).toBe(boom);
    expect(args.message).toBe("processor exploded");
    expect(args.severity).toBe("ERROR");
    expect(args.source).toBe(ALERT_SOURCES.PUBLISH_POST);
    expect(args.code).toBe(ALERT_CODES.WORKER_UNHANDLED_ERROR);
  });

  it("buildContext is invoked with the job and merged into the alert context", async () => {
    const buildContext = vi.fn((job: { id: string }) => ({ extra: `for-${job.id}` }));
    const wrapped = withWorkerAlerts(
      {
        source: ALERT_SOURCES.PUBLISH_POST,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        buildContext: buildContext as any,
      },
      async () => {
        throw new Error("fail");
      },
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob({ id: "job_42" }) as any)).rejects.toThrow();

    expect(buildContext).toHaveBeenCalledTimes(1);
    expect(buildContext.mock.calls[0][0].id).toBe("job_42");

    const args = recordAlertMock.mock.calls[0][0];
    expect(args.context.extra).toBe("for-job_42");
    expect(args.context.jobId).toBe("job_42");
    expect(args.context.jobName).toBe("default");
  });

  it("mapError overrides the default code + severity", async () => {
    const wrapped = withWorkerAlerts(
      {
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        severity: "ERROR",
        mapError: () => ({
          code: ALERT_CODES.ASR_FAILED,
          severity: "CRITICAL",
        }),
      },
      async () => {
        throw new Error("groq exploded");
      },
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toThrow();

    const args = recordAlertMock.mock.calls[0][0];
    expect(args.code).toBe(ALERT_CODES.ASR_FAILED);
    expect(args.severity).toBe("CRITICAL");
  });

  it("mapError returning undefined falls back to options defaults", async () => {
    const wrapped = withWorkerAlerts(
      {
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        severity: "CRITICAL",
        mapError: () => undefined,
      },
      async () => {
        throw new Error("x");
      },
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toThrow();

    const args = recordAlertMock.mock.calls[0][0];
    expect(args.code).toBe(ALERT_CODES.PUBLISH_FAILED);
    expect(args.severity).toBe("CRITICAL");
  });

  it("mapError overriding ONLY severity keeps the options.code (scrape WARN-downgrade shape)", async () => {
    // Mirrors the scrape worker: options.code=SCRAPE_FAILED default, mapError
    // returns { severity: "WARN" } with NO code → the row keeps SCRAPE_FAILED
    // but drops to WARN. Guards the exact contract classifyScrapeError relies on.
    const wrapped = withWorkerAlerts(
      {
        source: ALERT_SOURCES.SCRAPE_CREATOR,
        code: ALERT_CODES.SCRAPE_FAILED,
        mapError: () => ({ severity: "WARN" }),
      },
      async () => {
        throw new Error("Could not scrape @dani.lifts. All strategies failed.");
      },
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toThrow();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.code).toBe(ALERT_CODES.SCRAPE_FAILED);
    expect(args.severity).toBe("WARN");
  });

  it("non-Error throws coerce to String(err) in message", async () => {
    const wrapped = withWorkerAlerts({ source: ALERT_SOURCES.PUBLISH_POST }, async () => {
      throw "string-error";
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toBe("string-error");
    expect(recordAlertMock.mock.calls[0][0].message).toBe("string-error");
  });
});

describe("attachWorkerEventAlerts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recordAlertMock.mockResolvedValue(undefined);
  });

  it("registers both `failed` and `stalled` listeners", () => {
    const on = vi.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const worker = { on } as any;

    attachWorkerEventAlerts(worker, ALERT_SOURCES.PUBLISH_POST);

    const events = on.mock.calls.map((c) => c[0]);
    expect(events).toContain("failed");
    expect(events).toContain("stalled");
  });

  it("`failed` listener fires recordAlert with the err + job context", () => {
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners[event] = fn;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const worker = { on } as any;

    attachWorkerEventAlerts(worker, ALERT_SOURCES.PUBLISH_POST);

    const err = new Error("processor died");
    const job = makeJob({ failedReason: "timeout" });
    listeners.failed(job, err);

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.severity).toBe("ERROR");
    expect(args.code).toBe(ALERT_CODES.WORKER_JOB_FAILED);
    expect(args.error).toBe(err);
    expect(args.message).toBe("processor died");
    expect(args.context.jobId).toBe("job_1");
    expect(args.context.failedReason).toBe("timeout");
  });

  it("`failed` listener with NO job is a no-op (defensive)", () => {
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners[event] = fn;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    attachWorkerEventAlerts({ on } as any, ALERT_SOURCES.PUBLISH_POST);

    listeners.failed(undefined, new Error("x"));
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("`stalled` listener fires a WARN with WORKER_STALLED code", () => {
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners[event] = fn;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    attachWorkerEventAlerts({ on } as any, ALERT_SOURCES.PUBLISH_POST);

    listeners.stalled("job_999");

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.severity).toBe("WARN");
    expect(args.code).toBe(ALERT_CODES.WORKER_STALLED);
    expect(args.message).toContain("job_999");
    expect(args.message).toContain("stalled");
    expect(args.context.jobId).toBe("job_999");
  });

  it("skipFailedAlert=true → does NOT wire the `failed` listener, still wires `stalled`", () => {
    const on = vi.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const worker = { on } as any;

    attachWorkerEventAlerts(worker, ALERT_SOURCES.SCRAPE_CREATOR, {
      skipFailedAlert: true,
    });

    const events = on.mock.calls.map((c) => c[0]);
    expect(events).not.toContain("failed");
    expect(events).toContain("stalled");
  });

  it("skipFailedAlert=true → a terminal job failure records NO second WORKER_JOB_FAILED alert", () => {
    // The processor wrapper already recorded the domain-specific alert for this
    // failure. With skipFailedAlert the failed event must NOT be wired at all,
    // so BullMQ's terminal `failed` emit can't file a second,
    // differently-fingerprinted WORKER_JOB_FAILED row. Only `stalled` remains.
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners[event] = fn;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    attachWorkerEventAlerts({ on } as any, ALERT_SOURCES.SCRAPE_CREATOR, {
      skipFailedAlert: true,
    });

    expect(listeners.failed).toBeUndefined();

    // Sanity: the stalled path is untouched and still records exactly one WARN.
    listeners.stalled("job_5");
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0].code).toBe(ALERT_CODES.WORKER_STALLED);
  });
});

describe("withRouteAlerts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recordAlertMock.mockResolvedValue(undefined);
  });

  it("happy path — handler returns Response → wrapper returns same Response, no recordAlert call", async () => {
    const original = new Response("ok", { status: 200 });
    const handler = vi.fn(async () => original);
    const wrapped = withRouteAlerts(
      { source: ALERT_SOURCES.API_STRIPE_WEBHOOK },
      handler,
    );

    const result = await wrapped();
    expect(result).toBe(original);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("throw path (default) — handler throws → recordAlert called, wrapper returns NextResponse 500", async () => {
    const wrapped = withRouteAlerts(
      { source: ALERT_SOURCES.API_POSTS_CREATE },
      async () => {
        throw new Error("kaboom");
      },
    );

    const resp = await wrapped();
    expect(resp.status).toBe(500);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("Internal server error");

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.code).toBe(ALERT_CODES.ROUTE_UNHANDLED_ERROR);
    expect(args.severity).toBe("ERROR");
    expect(args.source).toBe(ALERT_SOURCES.API_POSTS_CREATE);
    expect(args.message).toBe("kaboom");
  });

  it("throw path with onErrorResponse — handler throws → recordAlert called, wrapper returns callback's response (codex HIGH #7)", async () => {
    // The old `preserveResponseOnError: true` rethrew the error, which
    // delegated to the framework's default 500 — the OPPOSITE of
    // preserving a custom 200-ack response. The new `onErrorResponse`
    // callback returns the explicit Response the caller wants.
    const boom = new Error("preserved");
    const custom200 = new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const wrapped = withRouteAlerts(
      {
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        onErrorResponse: () => custom200,
      },
      async () => {
        throw boom;
      },
    );

    const res = await wrapped();
    expect(res).toBe(custom200);
    expect(res.status).toBe(200);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
  });

  it("onErrorResponse callback itself throws — wrapper falls back to a 500 Response (still doesn't re-throw)", async () => {
    const wrapped = withRouteAlerts(
      {
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        onErrorResponse: () => {
          throw new Error("callback failed");
        },
      },
      async () => {
        throw new Error("handler boom");
      },
    );

    const res = await wrapped();
    expect(res.status).toBe(500);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
  });

  it("custom code + severity propagate to recordAlert", async () => {
    const wrapped = withRouteAlerts(
      {
        source: ALERT_SOURCES.API_OAUTH_TIKTOK,
        code: ALERT_CODES.OAUTH_CALLBACK_INVALID,
        severity: "CRITICAL",
      },
      async () => {
        throw new Error("bad code");
      },
    );

    await wrapped();
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.code).toBe(ALERT_CODES.OAUTH_CALLBACK_INVALID);
    expect(args.severity).toBe("CRITICAL");
  });

  it("non-Error throws coerce to String(err) in message", async () => {
    const wrapped = withRouteAlerts(
      { source: ALERT_SOURCES.API_POSTS_CREATE },
      async () => {
        throw "raw-string";
      },
    );

    await wrapped();
    expect(recordAlertMock.mock.calls[0][0].message).toBe("raw-string");
  });

  it("forwards positional args to the inner handler", async () => {
    const handler = vi.fn(async (a: string, b: number) => new Response(`${a}-${b}`));
    const wrapped = withRouteAlerts(
      { source: ALERT_SOURCES.API_POSTS_CREATE },
      handler,
    );

    const resp = await wrapped("hello", 7);
    expect(handler).toHaveBeenCalledWith("hello", 7);
    expect(await resp.text()).toBe("hello-7");
  });
});

// ─── The CLOSE half — see lib/alerts/recovery.ts ────────────────────────────
// Every wrapper that files an alert on failure must file the paired recovery
// on success, at the SAME seam. That symmetry is the whole point: 263
// recordAlert call sites against 14 resolveAlert call sites is how the error
// board filled with conditions that ended weeks ago.

describe("wrappers close what they open", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recordAlertMock.mockResolvedValue(undefined);
    noteAlertRecoveryMock.mockResolvedValue(0);
  });

  it("withWorkerAlerts notes recovery for its own code on success", async () => {
    const wrapped = withWorkerAlerts(
      { source: ALERT_SOURCES.DRIVE_WATCH, code: ALERT_CODES.WORKER_JOB_FAILED },
      (async () => "done") as unknown as (
        job: import("bullmq").Job<unknown>,
      ) => Promise<string>,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await wrapped(makeJob() as any);

    expect(noteAlertRecoveryMock).toHaveBeenCalledWith({
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.WORKER_JOB_FAILED,
    });
  });

  it("withWorkerAlerts defaults the recovery code to the one its catch block uses", async () => {
    const wrapped = withWorkerAlerts(
      { source: ALERT_SOURCES.DRIVE_WATCH },
      (async () => "done") as unknown as (
        job: import("bullmq").Job<unknown>,
      ) => Promise<string>,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await wrapped(makeJob() as any);

    expect(noteAlertRecoveryMock).toHaveBeenCalledWith({
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    });
  });

  it("withWorkerAlerts notes NO recovery when the processor throws", async () => {
    const wrapped = withWorkerAlerts(
      { source: ALERT_SOURCES.DRIVE_WATCH },
      (async () => {
        throw new Error("boom");
      }) as unknown as (job: import("bullmq").Job<unknown>) => Promise<unknown>,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toThrow("boom");
    expect(noteAlertRecoveryMock).not.toHaveBeenCalled();
  });

  it("attachWorkerEventAlerts closes WORKER_JOB_FAILED + WORKER_STALLED on `completed`", () => {
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners[event] = fn;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    attachWorkerEventAlerts({ on } as any, ALERT_SOURCES.EMAIL_OUTBOX);

    expect(listeners.completed).toBeTypeOf("function");
    listeners.completed();

    const codes = noteAlertRecoveryMock.mock.calls.map((c) => c[0].code);
    expect(codes).toEqual([
      ALERT_CODES.WORKER_JOB_FAILED,
      ALERT_CODES.WORKER_STALLED,
      ALERT_CODES.WORKER_UNHANDLED_ERROR,
    ]);
  });

  it("attachWorkerEventAlerts does NOT close WORKER_JOB_FAILED it never opens (skipFailedAlert)", () => {
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners[event] = fn;
    });
    attachWorkerEventAlerts(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { on } as any,
      ALERT_SOURCES.SCRAPE_CREATOR,
      { skipFailedAlert: true },
    );
    listeners.completed();

    const codes = noteAlertRecoveryMock.mock.calls.map((c) => c[0].code);
    expect(codes).toEqual([
      ALERT_CODES.WORKER_STALLED,
      ALERT_CODES.WORKER_UNHANDLED_ERROR,
    ]);
  });

  it("withRouteAlerts notes recovery on a 2xx but not on a handler-returned 500", async () => {
    const ok = withRouteAlerts(
      { source: ALERT_SOURCES.API_REFERENCE_ATTACH },
      async () => new Response("ok", { status: 200 }),
    );
    await ok();
    expect(noteAlertRecoveryMock).toHaveBeenCalledTimes(1);

    noteAlertRecoveryMock.mockClear();
    const bad = withRouteAlerts(
      { source: ALERT_SOURCES.API_REFERENCE_ATTACH },
      async () => new Response("nope", { status: 500 }),
    );
    await bad();
    expect(noteAlertRecoveryMock).not.toHaveBeenCalled();
  });
});
