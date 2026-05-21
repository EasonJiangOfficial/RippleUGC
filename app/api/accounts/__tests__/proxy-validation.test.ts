/**
 * Tests for the Zod validation schema used in PATCH /api/accounts/[id]/proxy.
 *
 * Mirrors the schema in app/api/accounts/[id]/proxy/route.ts so we can test
 * it independently of Prisma, session, and encrypt. If the schema drifts
 * from the route file, these tests will silently pass — keep them in sync.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks4:"]);

const schema = z.object({
  proxyUrl: z
    .string()
    .trim()
    .min(1, "proxyUrl is required")
    .max(500, "proxyUrl too long")
    .refine(
      (val) => {
        try {
          const u = new URL(val);
          return ALLOWED_PROTOCOLS.has(u.protocol) && u.hostname.length > 0;
        } catch {
          return false;
        }
      },
      {
        message:
          "Must be a valid URL like http://user:pass@host:port or socks5://host:port",
      }
    ),
});

describe("proxyUrl validation schema", () => {
  // ── Valid cases ────────────────────────────────────────────────────────

  it("accepts http://host:port", () => {
    const r = schema.safeParse({ proxyUrl: "http://proxy.example.com:8080" });
    expect(r.success).toBe(true);
  });

  it("accepts https://host:port", () => {
    const r = schema.safeParse({ proxyUrl: "https://proxy.example.com:443" });
    expect(r.success).toBe(true);
  });

  it("accepts socks5://host:port", () => {
    const r = schema.safeParse({ proxyUrl: "socks5://proxy.example.com:1080" });
    expect(r.success).toBe(true);
  });

  it("accepts http with user:pass auth", () => {
    const r = schema.safeParse({
      proxyUrl: "http://user123:p%40ssw0rd@mobile-proxy.voidmob.io:10000",
    });
    expect(r.success).toBe(true);
  });

  it("accepts http://host (no port)", () => {
    const r = schema.safeParse({ proxyUrl: "http://proxy.example.com" });
    expect(r.success).toBe(true);
  });

  it("trims surrounding whitespace", () => {
    const r = schema.safeParse({ proxyUrl: "  http://proxy.example.com:8080  " });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.proxyUrl).toBe("http://proxy.example.com:8080");
    }
  });

  // ── Invalid: empty / missing ───────────────────────────────────────────

  it("rejects empty string", () => {
    const r = schema.safeParse({ proxyUrl: "" });
    expect(r.success).toBe(false);
  });

  it("rejects whitespace-only string", () => {
    const r = schema.safeParse({ proxyUrl: "   " });
    expect(r.success).toBe(false);
  });

  it("rejects missing field", () => {
    const r = schema.safeParse({});
    expect(r.success).toBe(false);
  });

  it("rejects non-string value", () => {
    const r = schema.safeParse({ proxyUrl: 12345 });
    expect(r.success).toBe(false);
  });

  // ── Invalid: bad URL format ────────────────────────────────────────────

  it("rejects plain hostname (no protocol)", () => {
    const r = schema.safeParse({ proxyUrl: "proxy.example.com:8080" });
    expect(r.success).toBe(false);
  });

  it("rejects just text", () => {
    const r = schema.safeParse({ proxyUrl: "not a url at all" });
    expect(r.success).toBe(false);
  });

  it("rejects unsupported protocol (ftp)", () => {
    const r = schema.safeParse({ proxyUrl: "ftp://proxy.example.com:21" });
    expect(r.success).toBe(false);
  });

  it("rejects javascript: URL (XSS guard)", () => {
    const r = schema.safeParse({ proxyUrl: "javascript:alert(1)" });
    expect(r.success).toBe(false);
  });

  it("rejects file:// URL", () => {
    const r = schema.safeParse({ proxyUrl: "file:///etc/passwd" });
    expect(r.success).toBe(false);
  });

  // ── Invalid: over max length ────────────────────────────────────────────

  it("rejects URLs over 500 chars", () => {
    const longUrl = "http://" + "a".repeat(500) + ".com";
    const r = schema.safeParse({ proxyUrl: longUrl });
    expect(r.success).toBe(false);
  });

  it("accepts URL at boundary (500 chars)", () => {
    const base = "http://";
    const host = "a".repeat(500 - base.length - 4) + ".com";
    const url = base + host;
    expect(url.length).toBeLessThanOrEqual(500);
    const r = schema.safeParse({ proxyUrl: url });
    expect(r.success).toBe(true);
  });
});
