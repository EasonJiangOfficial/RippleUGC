/**
 * app/api/help/chat — cost-dashboard metering (PR #898 S3) on the streaming
 * Groq chat chokepoint. The meter runs in the stream's `finally`, so the test
 * fully consumes the returned SSE body to drive it. requireSession, rate-limit,
 * meterUsage and the system prompt are mocked; `fetch` returns a fake SSE stream.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  meterUsage: vi.fn(),
  checkRateLimit: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: (...a: unknown[]) => mocks.requireSession(...a) }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => mocks.checkRateLimit(...a) }));
vi.mock("@/lib/help/system-prompt", () => ({ HELP_SYSTEM_PROMPT: "You are a help bot." }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: (...a: unknown[]) => mocks.meterUsage(...a) }));

import { POST } from "@/app/api/help/chat/route";

const ORIGINAL_KEY = process.env.GROQ_API_KEY;
const originalFetch = global.fetch;

function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l));
      controller.close();
    },
  });
}

function groqOk(lines: string[]): Response {
  return new Response(sseStream(lines), { status: 200 });
}

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/help/chat", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** Fully drain the returned SSE Response so the stream's finally (meter) runs. */
async function drain(res: Response): Promise<void> {
  await res.text();
}

beforeEach(() => {
  mocks.meterUsage.mockReset().mockResolvedValue({ ok: true });
  mocks.checkRateLimit.mockReset().mockResolvedValue({ allowed: true });
  mocks.requireSession.mockReset().mockResolvedValue({ error: null, userId: "u-9" });
  process.env.GROQ_API_KEY = "gk-test";
  global.fetch = vi.fn();
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = ORIGINAL_KEY;
  global.fetch = originalFetch;
});

describe("POST /api/help/chat — Groq metering", () => {
  it("meters EXACT input/output tokens (from the include_usage chunk) attributed to the session user, groq/chat/llama-3.3-70b-versatile", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      groqOk([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: " there" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 12 } })}\n\n`,
        `data: [DONE]\n\n`,
      ]),
    );

    const res = await POST(req({ message: "How do I connect Instagram?", history: [] }));
    expect(res.status).toBe(200);
    await drain(res);

    await vi.waitFor(() => expect(mocks.meterUsage).toHaveBeenCalledTimes(2));
    expect(mocks.meterUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionKey: "user:u-9",
        userId: "u-9",
        provider: "groq",
        operation: "chat",
        model: "llama-3.3-70b-versatile",
        unit: "input_token",
        quantity: 80,
        estimatedQty: false,
      }),
    );
    expect(mocks.meterUsage).toHaveBeenCalledWith(
      expect.objectContaining({ unit: "output_token", quantity: 12, estimatedQty: false }),
    );
  });

  it("falls back to a ~4-chars/token ESTIMATE (estimatedQty:true) when Groq omits the usage chunk", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      groqOk([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "hello world" } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ]),
    );
    const res = await POST(req({ message: "hi", history: [] }));
    await drain(res);
    await vi.waitFor(() => expect(mocks.meterUsage).toHaveBeenCalledTimes(2));
    for (const call of mocks.meterUsage.mock.calls) {
      expect(call[0].estimatedQty).toBe(true);
      expect(call[0].quantity).toBeGreaterThanOrEqual(0);
    }
  });

  it("books NOTHING when Groq returns a non-2xx (no billable stream) — returns 502", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response("upstream error", { status: 500 }));
    const res = await POST(req({ message: "hi", history: [] }));
    expect(res.status).toBe(502);
    // no stream to drain; give any stray microtask a tick
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.meterUsage).not.toHaveBeenCalled();
  });

  it("an unauthenticated request never calls the provider or the meter", async () => {
    mocks.requireSession.mockResolvedValueOnce({ error: new Response("no", { status: 401 }), userId: null });
    await POST(req({ message: "hi", history: [] }));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mocks.meterUsage).not.toHaveBeenCalled();
  });

  it("STILL meters when the client disconnects mid-stream (finally's terminator enqueue throws on the canceled controller)", async () => {
    // Regression for the codex re-gate finding: the stream `finally` used to call
    // controller.enqueue("[DONE]") BEFORE the meter. Once the client cancels the
    // response, that enqueue throws ("Controller is already closed") and — when
    // unguarded — the throw escapes finally, skipping the meter entirely. Groq
    // still bills the abandoned request, so a canceled chat MUST still be metered.
    const enc = new TextEncoder();
    let upstreamController: ReadableStreamDefaultController<Uint8Array>;
    const upstream = new ReadableStream<Uint8Array>({
      start(c) {
        upstreamController = c;
      },
    });
    vi.mocked(global.fetch).mockResolvedValue(new Response(upstream, { status: 200 }));

    const res = await POST(req({ message: "hi", history: [] }));
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();

    // Feed one content chunk, let the client read it, THEN the client disconnects.
    upstreamController!.enqueue(
      enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`),
    );
    await reader.read();
    await reader.cancel(); // client disconnect → route's downstream controller canceled

    // Upstream ends → route loop reaches `done` → enters the finally (which will
    // hit the throwing enqueue). With the fix, the meter still runs.
    upstreamController!.close();

    await vi.waitFor(() => expect(mocks.meterUsage).toHaveBeenCalled());
    expect(mocks.meterUsage).toHaveBeenCalledWith(
      expect.objectContaining({ attributionKey: "user:u-9", provider: "groq", operation: "chat" }),
    );
  });

  it("sends stream_options.include_usage so Groq emits exact token counts", async () => {
    vi.mocked(global.fetch).mockResolvedValue(groqOk([`data: [DONE]\n\n`]));
    const res = await POST(req({ message: "hi", history: [] }));
    await drain(res);
    const body = JSON.parse((vi.mocked(global.fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.model).toBe("llama-3.3-70b-versatile");
  });
});
