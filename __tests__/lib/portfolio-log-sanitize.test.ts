/**
 * Tests for `sanitizeLogEntry` — the helper the portfolio worker runs
 * every untrusted directory / filename / build-output fragment through
 * before it lands in `logger.warn()` or the `GenerationError.context`
 * persisted into PortfolioJob.errorContext.
 *
 * The two failure modes we are pinning against:
 *
 *   1. Log forgery / multi-row split — a filename like
 *      `legit\n[ERROR] fake error` would split into two persisted log rows,
 *      one of which would impersonate the worker's own log prefix in the
 *      admin UI. `sanitizeLogEntry` MUST replace the newline with a
 *      literal `\n` two-character sequence.
 *
 *   2. Terminal escapes — a filename like `\u001b[31mhostile` would emit
 *      ANSI red color into any terminal tailing the worker log, and could
 *      worse depending on the renderer. `sanitizeLogEntry` MUST escape
 *      the ESC character as a literal `\u001b` sequence.
 *
 * Pure tests — no fs, no spawn.
 */
import { describe, it, expect } from "vitest";
import { sanitizeLogEntry } from "@/lib/portfolio/log-sanitize";

describe("sanitizeLogEntry()", () => {
  it("leaves a benign filename unchanged", () => {
    expect(sanitizeLogEntry("dist/")).toBe("dist/");
    expect(sanitizeLogEntry("package.json")).toBe("package.json");
    expect(sanitizeLogEntry("")).toBe("");
  });

  it("escapes embedded newline / carriage return so log rows cannot be forged", () => {
    // Newline: this is the prime "fake log row" attack vector.
    expect(sanitizeLogEntry("legit\n[ERROR] fake")).toBe("legit\\n[ERROR] fake");
    // CR can rewrite a terminal line on tail; must also be escaped.
    expect(sanitizeLogEntry("a\rb")).toBe("a\\rb");
    // Sanity: the output never contains a raw \n / \r.
    const result = sanitizeLogEntry("x\ny\rz");
    expect(result).not.toMatch(/[\n\r]/);
  });

  it("escapes ANSI / control characters into visible \\u-sequences", () => {
    // ESC (\u001b) → "\u001b" — six visible characters, none of which act
    // on the terminal.
    expect(sanitizeLogEntry("\u001b[31mred")).toBe("\\u001b[31mred");
    // Generic control char (BEL = \u0007).
    expect(sanitizeLogEntry("a\u0007b")).toBe("a\\u0007b");
    // The output never contains a raw control byte.
    const result = sanitizeLogEntry("\u0001\u0002\u0003");
    // eslint-disable-next-line no-control-regex
    expect(result).not.toMatch(/[\u0000-\u001f]/);
  });

  it("escapes embedded quotes so the result is safe to interpolate into log strings", () => {
    // JSON.stringify wraps the input in quotes and escapes interior quotes,
    // and we strip ONLY the outer quotes — interior quotes remain escaped.
    expect(sanitizeLogEntry('a"b')).toBe('a\\"b');
    // The result never contains a raw double-quote, so it cannot break out
    // of a log-line "..." wrapper an admin tool might add downstream.
    expect(sanitizeLogEntry('"start"')).toBe('\\"start\\"');
  });

  it("escapes backslashes so log output is unambiguous", () => {
    // The input character is a single \ — JSON encodes it to \\ , and
    // after stripping outer quotes we see exactly that.
    expect(sanitizeLogEntry("a\\b")).toBe("a\\\\b");
  });

  it("is total — never throws, never returns a value containing raw control chars", () => {
    const tricky = "\u0000\u0001\u0002\u0003\u0004\u0005\u0006\u0007\u0008\t\n\u000b\u000c\r\u000e\u000f";
    const out = sanitizeLogEntry(tricky);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u001f]/);
    // And it produced some visible escape representation (not empty).
    expect(out.length).toBeGreaterThan(0);
  });
});

describe("sanitizeLogEntry() — C1 controls (codex review-3)", () => {
  // JSON.stringify does NOT escape DEL (U+007F) or C1 controls
  // (U+0080..U+009F). U+009B is the C1 form of CSI (Control Sequence
  // Introducer) — some terminals interpret it identically to ESC `[`. A
  // pre-hardening sanitizer would let `\u009b[31m` survive and color the
  // log row red on a vulnerable terminal.

  it("escapes U+009B (C1 CSI) — would otherwise drive terminal styling", () => {
    const result = sanitizeLogEntry("\u009b[31mhostile");
    expect(result).toBe("\\u009b[31mhostile");
    expect(result).not.toContain("\u009b");
  });

  it("escapes U+007F (DEL) — JSON.stringify leaves it verbatim", () => {
    expect(sanitizeLogEntry("a\u007fb")).toBe("a\\u007fb");
  });

  it("escapes every C1 control character (U+0080..U+009F)", () => {
    // Build a string containing every C1 control char and prove none
    // survive in the output.
    const c1 = Array.from({ length: 32 }, (_, i) =>
      String.fromCharCode(0x80 + i),
    ).join("");
    const out = sanitizeLogEntry(c1);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0080-\u009f]/);
    // And every original C1 char is represented as a \uHHHH escape.
    for (let i = 0; i < 32; i++) {
      const code = (0x80 + i).toString(16).padStart(4, "0");
      expect(out).toContain(`\\u${code}`);
    }
  });

  it("totality — combined C0 + C1 + DEL input has no raw control bytes in output", () => {
    const allCtrl =
      Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)).join("") +
      "\u007f" +
      Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(0x80 + i)).join("");
    const out = sanitizeLogEntry(allCtrl);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });
});

