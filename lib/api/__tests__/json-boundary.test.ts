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

  /**
   * editing-assignment-01 - AN EMPTY BODY ON A DELETE IS NOT AN ERROR.
   *
   * `fetch(url, { method: "DELETE" })` sends no body. That is how both withdraw
   * call sites are written (components/posts/use-awaiting-editor.ts,
   * components/posts/PostEditRequestSection.tsx), and it made every withdrawal
   * answer 400 {"error":"Invalid JSON body"} before `cancelEditRequestByCreator`
   * was ever reached: the awaiting-editor card swallowed it and re-read, the
   * post panel toasted the raw string, and the creator's 4 credits stayed spent
   * until the 24h sweep. A DELETE names its target in the URL, so a body is
   * optional there by construction.
   */
  it("editing-assignment-01: a DELETE with NO body parses to undefined, not a 400", async () => {
    const req = new NextRequest("http://localhost/api/test/thing-1", {
      method: "DELETE",
    });
    await expect(parseJsonBody(req)).resolves.toBeUndefined();
  });

  it("editing-assignment-01: a DELETE with a REAL body still parses it", async () => {
    const req = new NextRequest("http://localhost/api/test/thing-1", {
      method: "DELETE",
      body: JSON.stringify({ reasonCode: "TOO_BUSY" }),
      headers: { "Content-Type": "application/json" },
    });
    await expect(parseJsonBody(req)).resolves.toEqual({ reasonCode: "TOO_BUSY" });
  });

  it("editing-assignment-01: MALFORMED JSON on a DELETE still throws", async () => {
    // "you sent nothing" and "you sent rubbish" are different mistakes, and only
    // the first one is legitimate. Widening past this is how a real client bug
    // becomes a silent `undefined` inside a handler.
    const req = new NextRequest("http://localhost/api/test/thing-1", {
      method: "DELETE",
      body: "{not valid json,,,",
      headers: { "Content-Type": "application/json" },
    });
    await expect(parseJsonBody(req)).rejects.toBeInstanceOf(InvalidJsonBodyError);
  });

  it("an empty body on a POST is STILL an error - the fix is scoped to DELETE", async () => {
    const req = new NextRequest("http://localhost/api/test/thing-1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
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

  // ── CREDENTIAL-BEARING ROUTE PARAMS ──────────────────────────────────────
  // On `/api/public/review/[token]/*` (and every invite route) the dynamic
  // segment IS the bearer credential. The params label above is genuinely
  // useful for `[id]` routes, so the fix is a per-KEY redaction, not dropping
  // the label: a transient Prisma failure must not write a live approve-capable
  // token into Vercel runtime logs and every log-shipping integration behind
  // them. See the "NEVER LOGS THE TOKEN" docblocks on the three public review
  // POST routes — this boundary was the one place contradicting them.
  it("REDACTS a `token` route param — the segment IS the credential on /api/public/review/[token]", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = vi.fn(async () => {
      throw new Error("connection reset by peer");
    });
    const wrapped = withJsonErrorBoundary("public/review/[token]/approve POST", handler);
    const LIVE_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

    const res = await wrapped(makeReq(), {
      params: Promise.resolve({ token: LIVE_TOKEN }),
    });

    expect(res.status).toBe(500);
    // Not a substring check on the first arg alone: assert the token is absent
    // from EVERY argument of EVERY console.error call this boundary made.
    for (const call of consoleErrorSpy.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(LIVE_TOKEN);
    }
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("[redacted]"),
      expect.any(Error),
    );
  });

  it("redacts ONLY the credential keys — a sibling `id` still logs, so the label keeps its debugging value", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = vi.fn(async () => {
      throw new Error("boom");
    });
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);
    const LIVE_TOKEN = "deadbeefdeadbeefdeadbeefdeadbeef";

    await wrapped(makeReq(), {
      params: Promise.resolve({ id: "thing-42", token: LIVE_TOKEN }),
    });

    const logged = String(consoleErrorSpy.mock.calls[0]?.[0] ?? "");
    expect(logged).toContain("thing-42");
    expect(logged).not.toContain(LIVE_TOKEN);
  });

  it("redacts every credential-shaped param key, case-insensitively", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = vi.fn(async () => {
      throw new Error("boom");
    });
    const wrapped = withJsonErrorBoundary("test ROUTE", handler);

    // `[code]` is the campaign join code (app/api/invite/[code]); `[token]` is
    // used by five separate invite/calendar routes as well as public review.
    await wrapped(makeReq(), {
      params: Promise.resolve({
        code: "JOIN-SECRET-1",
        Token: "UPPER-CASE-TOKEN",
        secret: "s3cret",
        apiKey: "ak_live_1",
      }),
    });

    const logged = String(consoleErrorSpy.mock.calls[0]?.[0] ?? "");
    for (const leak of ["JOIN-SECRET-1", "UPPER-CASE-TOKEN", "s3cret", "ak_live_1"]) {
      expect(logged).not.toContain(leak);
    }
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
