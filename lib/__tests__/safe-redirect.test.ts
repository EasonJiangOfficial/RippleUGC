import { describe, it, expect } from "vitest";
import { safeInternalPath } from "@/lib/safe-redirect";

const FALLBACK = "/dashboard";

/**
 * safeInternalPath must return the FALLBACK for anything that is not a
 * same-origin in-app path. These cover the open-redirect classes the old
 * `startsWith("/") && !startsWith("//")` guard admitted (backslash- and
 * percent-encoded-tab bypasses in particular), plus the classic ones.
 */
describe("safeInternalPath — rejects open-redirect payloads (returns fallback)", () => {
  const rejected: Array<[string, string | null | undefined]> = [
    // Backslash: new URL("/\\evil.com", origin) normalizes to https://evil.com/.
    ["backslash host", "/\\evil.com"],
    // Percent-encoded tab: decodes to a control char that browsers may act on.
    ["percent-encoded tab", "/%09/evil.com"],
    // Literal tab: raw control char between the leading slash and the host.
    ["literal tab", "/\t/evil.com"],
    // Protocol-relative.
    ["protocol-relative", "//evil.com"],
    // Absolute URL.
    ["absolute https", "https://evil.com"],
    // Userinfo `@` — "/a@evil.com" can be read as user "a" on host evil.com.
    ["userinfo at-sign", "/a@evil.com"],
    // Scheme without slashes.
    ["javascript scheme", "javascript:alert(1)"],
    // Empty / nullish.
    ["empty string", ""],
    ["null", null],
    ["undefined", undefined],
    // Relative path with no leading slash — not an in-app absolute path.
    ["relative no-slash", "relative/no-slash"],
  ];

  for (const [label, input] of rejected) {
    it(`returns the fallback for ${label}`, () => {
      expect(safeInternalPath(input, FALLBACK)).toBe(FALLBACK);
    });
  }
});

describe("safeInternalPath — passes through legitimate same-origin paths", () => {
  const allowed: string[] = [
    "/enable-creator",
    "/brand/dashboard",
    "/dashboard?tab=x",
    "/a/b#frag",
  ];

  for (const input of allowed) {
    it(`returns ${input} unchanged`, () => {
      expect(safeInternalPath(input, FALLBACK)).toBe(input);
    });
  }

  it("trims surrounding whitespace before returning a safe path", () => {
    expect(safeInternalPath("  /enable-creator  ", FALLBACK)).toBe(
      "/enable-creator",
    );
  });

  it("honors the caller-provided fallback value (not a hardcoded default)", () => {
    expect(safeInternalPath("//evil.com", "/brand/dashboard")).toBe(
      "/brand/dashboard",
    );
  });
});

// MCP connector consent page (docs/plans/mcp-connector-spec.md §6.3): the
// login return must keep `/connect/ai?req=<base64url rid>` intact.
describe("safeInternalPath — keeps the AI consent return path", () => {
  it.each(["/connect/ai?req=Zm9vYmFyX2Jhei1xdXV4", "/connect/ai?req=abc_DEF-123xyz"])("%s", (path) => {
    expect(safeInternalPath(path, FALLBACK)).toBe(path);
  });
});
