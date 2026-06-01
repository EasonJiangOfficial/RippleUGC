import { describe, it, expect } from "vitest";
import { isMediaDecodeFailure } from "@/lib/posting/transcode-for-instagram";

/**
 * The classifier decides whether an ffprobe failure means the MEDIA is broken
 * (→ fail the post) or is a tool/infra failure (→ proceed, never fail a valid
 * post). The conservative bias is critical: false-positives kill good posts.
 */
describe("isMediaDecodeFailure", () => {
  it("treats a real decode failure (moov atom) as a media verdict", () => {
    const err = Object.assign(new Error("ffprobe exited"), {
      code: 1,
      stderr: "[mov,mp4] moov atom not found\nInvalid data found when processing input",
    });
    expect(isMediaDecodeFailure(err)).toBe(true);
  });

  it('treats "Invalid data found" as a media verdict', () => {
    const err = Object.assign(new Error("x"), { code: 1, stderr: "Invalid data found when processing input" });
    expect(isMediaDecodeFailure(err)).toBe(true);
  });

  it('treats "does not contain any stream" as a media verdict', () => {
    const err = Object.assign(new Error("x"), { code: 1, stderr: "Output file does not contain any stream" });
    expect(isMediaDecodeFailure(err)).toBe(true);
  });

  it("treats a MISSING ffprobe binary (ENOENT) as infra, NOT media", () => {
    const err = Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" });
    expect(isMediaDecodeFailure(err)).toBe(false);
  });

  it("treats a killed/timed-out probe as infra, NOT media", () => {
    const err = Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" });
    expect(isMediaDecodeFailure(err)).toBe(false);
  });

  it("treats a maxBuffer overflow as infra, NOT media", () => {
    const err = Object.assign(new Error("stdout maxBuffer length exceeded"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    });
    expect(isMediaDecodeFailure(err)).toBe(false);
  });

  it("treats malformed-JSON (SyntaxError) as infra, NOT media", () => {
    expect(isMediaDecodeFailure(new SyntaxError("Unexpected token < in JSON"))).toBe(false);
  });

  it("is conservative: an unrecognized error is NOT a media verdict", () => {
    expect(isMediaDecodeFailure(new Error("something weird happened"))).toBe(false);
    expect(isMediaDecodeFailure(undefined)).toBe(false);
    expect(isMediaDecodeFailure(null)).toBe(false);
  });
});
