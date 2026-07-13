/**
 * Tests for the shared JSON error boundary (extracted from
 * app/api/posts/[id]/route.ts in PR #800). Regression coverage for the
 * "Unexpected end of JSON input" bug: a bodyless response from an uncaught
 * throw made a client-side blind `res.json()` explode with a raw parser
 * SyntaxError instead of a real error message.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  withJsonErrorBoundary,
  parseJsonBody,
  InvalidJsonBodyError,
} from "../json-boundary";

function makeReq(body?: string) {
  return new NextRequest("http://localhost/api/test/thing-1", {
    method: "PATCH",
    body,
    headers: { "Content-Type": "application/json" },
  });
}

describe("parseJsonBody", () => {
  it("returns the parsed body on valid JSON", async () => {
    const req = makeReq(JSON.stringify({ foo: "bar" }));
    await expect(parseJsonBody(req)).resolves.toEqual({ foo: "bar" });
  });

  it("throws InvalidJsonBodyError on malformed JSON", async () => {
    const req = makeReq("{not valid json,,,");
    await expect(parseJsonBody(req)).rejects.toBeInstanceOf(InvalidJsonBodyError);
  });

  it("throws InvalidJsonBodyError on a completely empty body", async () => {
    const req = makeReq(undefined);
    await expect(parseJsonBody(req)).rejects.toBeInstanceOf(InvalidJsonBodyError);
  });

  it("preserves the underlying parse error as `cause` for server-side debugging", async () => {
    const req = makeReq("{broken");
    try {
      await parseJsonBody(req);
      throw new Error("expected parseJsonBody to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(InvalidJsonBodyError);
      expect((err as InvalidJsonBodyError).cause).toBeInstanceOf(Error);
    }
  });
});

describe("withJsonErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes through a successful handler response untouched", async () => {
    const handler = vi.fn(async () => NextResponse.json({ ok: true, value: 42 }, { status: 201 }));
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    const res = await wrapped(makeReq(), { params: Promise.resolve({ id: "thing-1" }) });

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ ok: true, value: 42 });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("passes through explicit error returns (401/403/404/409) unchanged, never touching them", async () => {
    const handler = vi.fn(async () =>
      NextResponse.json({ error: "Not found" }, { status: 404 }),
    );
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    const res = await wrapped(makeReq(), { params: Promise.resolve({ id: "thing-1" }) });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: "Not found" });
  });

  it("maps an uncaught throw to 500 with a generic JSON body and logs server-side", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const dbError = new Error("connection reset by peer");
    const handler = vi.fn(async () => {
      throw dbError;
    });
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    const res = await wrapped(makeReq(), { params: Promise.resolve({ id: "thing-1" }) });

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it("never leaks internal error details into the response body — only a generic message", async () => {
    const sensitiveError = new Error(
      "duplicate key value violates unique constraint scheduled_post_pkey, connection string postgres://user:hunter2@db",
    );
    const handler = vi.fn(async () => {
      throw sensitiveError;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    const res = await wrapped(makeReq(), { params: Promise.resolve({ id: "thing-1" }) });
    const json = await res.json();

    expect(JSON.stringify(json)).not.toContain("hunter2");
    expect(JSON.stringify(json)).not.toContain("scheduled_post_pkey");
    expect(json).toEqual({ error: "Internal server error" });
  });

  it("maps parseJsonBody's InvalidJsonBodyError to 400 with a distinct body, not the generic 500", async () => {
    const handler = vi.fn(async (req: NextRequest) => {
      const body = await parseJsonBody(req);
      return NextResponse.json({ body });
    });
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    const res = await wrapped(makeReq("not json"), { params: Promise.resolve({ id: "thing-1" }) });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("logs the awaited route params for context when the ctx shape provides them", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = vi.fn(async () => {
      throw new Error("boom");
    });
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    await wrapped(makeReq(), { params: Promise.resolve({ id: "thing-42" }) });

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("thing-42"),
      expect.any(Error),
    );
  });

  it("still returns a 500 (not a crash) when awaiting ctx.params itself rejects", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = vi.fn(async () => {
      throw new Error("boom");
    });
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);
    // Attach a no-op catch immediately so this deliberately-rejecting promise
    // never surfaces as an unhandled rejection in the test process — the
    // boundary's own (later) await of the same promise is what's under test.
    const rejectingParams = Promise.reject(new Error("params rejected"));
    rejectingParams.catch(() => {});

    const res = await wrapped(makeReq(), { params: rejectingParams });

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
