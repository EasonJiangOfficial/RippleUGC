/**
 * lib/inspiration/openai.ts — the OpenAI-compatible ENDPOINT resolver.
 *
 * Three files hardcoded `https://api.openai.com/v1`, so a developer whose
 * `.env.local` pointed the app at an OpenAI-compatible gateway (an AWS Bedrock
 * Mantle proxy) still had every request sent to real OpenAI, which rejected the
 * gateway key with `invalid_api_key` — a 401 that reads as a dead credential
 * when the credential was fine and the ENDPOINT was the answer.
 *
 * The contract these tests pin:
 *  1. UNSET env = today's behaviour, byte for byte. Production must not move.
 *  2. A configured base is trimmed of trailing slashes (`/v1//embeddings` 404s
 *     on some gateways).
 *  3. `OPENAI_CHAT_MODEL` overrides every call site's default at once, because
 *     a gateway names its models differently (`openai.gpt-oss-120b`).
 *  4. The override actually reaches the wire — asserted against the real
 *     `embedText` fetch, not just the helper in isolation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const meterUsageMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true }),
);
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));
vi.mock("@/lib/capacity/instrument", () => ({ meterOpenAiEmbedding: vi.fn() }));

import {
  embedText,
  isDefaultOpenAiBase,
  openAiBaseUrl,
  openAiChatModel,
  openAiHost,
  EMBEDDING_DIMENSIONS,
} from "@/lib/inspiration/openai";

const ORIGINAL = {
  key: process.env.OPENAI_API_KEY,
  base: process.env.OPENAI_BASE_URL,
  model: process.env.OPENAI_CHAT_MODEL,
};
const originalFetch = global.fetch;

const GATEWAY = "https://bedrock-mantle.us-east-1.api.aws/v1";

beforeEach(() => {
  vi.clearAllMocks();
  meterUsageMock.mockResolvedValue({ ok: true });
  process.env.OPENAI_API_KEY = "sk-test";
  delete process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_CHAT_MODEL;
  global.fetch = vi.fn();
});

afterEach(() => {
  for (const [name, value] of [
    ["OPENAI_API_KEY", ORIGINAL.key],
    ["OPENAI_BASE_URL", ORIGINAL.base],
    ["OPENAI_CHAT_MODEL", ORIGINAL.model],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  global.fetch = originalFetch;
});

describe("openAiBaseUrl", () => {
  it("defaults to real OpenAI when OPENAI_BASE_URL is unset", () => {
    expect(openAiBaseUrl()).toBe("https://api.openai.com/v1");
    expect(openAiHost()).toBe("api.openai.com");
  });

  it("ignores an empty or whitespace-only value rather than sending to ''", () => {
    process.env.OPENAI_BASE_URL = "   ";
    expect(openAiBaseUrl()).toBe("https://api.openai.com/v1");
  });

  it("returns a configured gateway base, whitespace trimmed", () => {
    process.env.OPENAI_BASE_URL = `  ${GATEWAY}  `;
    expect(openAiBaseUrl()).toBe(GATEWAY);
    expect(openAiHost()).toBe("bedrock-mantle.us-east-1.api.aws");
  });

  it("trims trailing slashes so the path never doubles up", () => {
    process.env.OPENAI_BASE_URL = `${GATEWAY}/`;
    expect(openAiBaseUrl()).toBe(GATEWAY);
    process.env.OPENAI_BASE_URL = `${GATEWAY}///`;
    expect(openAiBaseUrl()).toBe(GATEWAY);
  });

  it("never throws from the error path on a malformed base", () => {
    process.env.OPENAI_BASE_URL = "not a url";
    expect(openAiHost()).toBe("invalid-openai-base-url");
  });
});

describe("isDefaultOpenAiBase", () => {
  it("is true when unset, so hosted-only request features stay granted", () => {
    expect(isDefaultOpenAiBase()).toBe(true);
  });

  it("is false for a gateway, even one written with a trailing slash", () => {
    process.env.OPENAI_BASE_URL = `${GATEWAY}/`;
    expect(isDefaultOpenAiBase()).toBe(false);
  });

  it("is true when the gateway var spells out real OpenAI itself", () => {
    process.env.OPENAI_BASE_URL = "https://api.openai.com/v1/";
    expect(isDefaultOpenAiBase()).toBe(true);
  });
});

describe("openAiChatModel", () => {
  it("returns the call site's own default when OPENAI_CHAT_MODEL is unset", () => {
    expect(openAiChatModel("gpt-5.6-luna")).toBe("gpt-5.6-luna");
    expect(openAiChatModel("gpt-4o-mini")).toBe("gpt-4o-mini");
  });

  it("overrides every call site's default with the configured model", () => {
    process.env.OPENAI_CHAT_MODEL = "openai.gpt-oss-120b";
    expect(openAiChatModel("gpt-5.6-luna")).toBe("openai.gpt-oss-120b");
    expect(openAiChatModel("gpt-4o-mini")).toBe("openai.gpt-oss-120b");
  });

  it("trims, and treats a whitespace-only override as unset", () => {
    process.env.OPENAI_CHAT_MODEL = "  openai.gpt-oss-120b  ";
    expect(openAiChatModel("gpt-4o-mini")).toBe("openai.gpt-oss-120b");
    process.env.OPENAI_CHAT_MODEL = "   ";
    expect(openAiChatModel("gpt-4o-mini")).toBe("gpt-4o-mini");
  });
});

describe("the resolved base reaches the wire", () => {
  function okEmbedding(): Response {
    return new Response(
      JSON.stringify({
        data: [
          {
            embedding: Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.1),
          },
        ],
        usage: { total_tokens: 3 },
      }),
      { status: 200 },
    );
  }

  it("sends embeddings to api.openai.com when nothing is configured", async () => {
    vi.mocked(global.fetch).mockResolvedValue(okEmbedding());
    await embedText("hello");
    expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
      "https://api.openai.com/v1/embeddings",
    );
  });

  it("sends embeddings to the configured gateway instead", async () => {
    process.env.OPENAI_BASE_URL = `${GATEWAY}/`;
    vi.mocked(global.fetch).mockResolvedValue(okEmbedding());
    await embedText("hello");
    expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
      `${GATEWAY}/embeddings`,
    );
  });

  it("names the refusing HOST — not the key — when the gateway rejects", async () => {
    // This gateway has no embedding model at all, so this is the real shape of
    // its failure. The message must point at the endpoint.
    process.env.OPENAI_BASE_URL = GATEWAY;
    vi.mocked(global.fetch).mockResolvedValue(
      new Response("no embedding model", { status: 404 }),
    );
    await expect(embedText("hello")).rejects.toThrow(
      /bedrock-mantle\.us-east-1\.api\.aws/,
    );
    expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).not.toContain("sk-test");
  });
});
