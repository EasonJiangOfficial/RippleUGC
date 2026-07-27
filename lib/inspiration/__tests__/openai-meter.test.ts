/**
 * lib/inspiration/openai.ts — cost-dashboard metering (lib/usage/meter.ts)
 * on the real embedText I/O path. Fetch is mocked; meterUsage is mocked so
 * we assert exact attribution/quantity without touching a real DB.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const meterUsageMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));

vi.mock("@/lib/capacity/instrument", () => ({
  meterOpenAiEmbedding: vi.fn(),
}));

import { embedText, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } from "@/lib/inspiration/openai";

const ORIGINAL_KEY = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  meterUsageMock.mockResolvedValue({ ok: true });
  process.env.OPENAI_API_KEY = "sk-test";
  global.fetch = vi.fn();
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = ORIGINAL_KEY;
  global.fetch = originalFetch;
});

function fakeVector(): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.1);
}

describe("embedText — cost-dashboard metering", () => {
  it("meters real usage.total_tokens as exact (not estimated) when OpenAI reports it", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ embedding: fakeVector() }], usage: { total_tokens: 42 } }),
        { status: 200 },
      ),
    );

    await embedText("hello world");

    expect(meterUsageMock).toHaveBeenCalledTimes(1);
    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionKey: "system:inspiration-embeddings",
        provider: "openai",
        operation: "embedding",
        model: EMBEDDING_MODEL,
        unit: "input_token",
        quantity: 42,
        estimatedQty: false,
      }),
    );
  });

  it("falls back to an ~4-chars/token ESTIMATE flagged estimatedQty:true when OpenAI omits usage", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify({ data: [{ embedding: fakeVector() }] }), { status: 200 }),
    );

    await embedText("a".repeat(40)); // 40 chars -> ceil(40/4) = 10 estimated tokens

    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 10, estimatedQty: true }),
    );
  });

  it("never meters when no API key is configured (no provider call was made)", async () => {
    delete process.env.OPENAI_API_KEY;

    const result = await embedText("hello");

    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters on a non-2xx response (no successful provider charge to book)", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response("rate limited", { status: 429 }),
    );

    await expect(embedText("hello")).rejects.toThrow();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters when the input is empty/whitespace-only (no provider call attempted)", async () => {
    const result = await embedText("   ");
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });
});
