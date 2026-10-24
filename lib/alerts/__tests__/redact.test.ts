/**
 * Tests for lib/alerts/redact.ts.
 *
 * Covers every banned-key pattern, every banned-value pattern, depth/key/byte
 * caps, Error flattening, mixed arrays, Date coercion, circular refs, and
 * primitive passthrough. The redactor MUST be airtight — these tests are the
 * safety net.
 */
import { describe, it, expect } from "vitest";
import {
  redactForAlert,
  MAX_DEPTH,
  MAX_KEYS_PER_OBJECT,
  MAX_STRING_LEN,
  MAX_TOTAL_BYTES,
} from "../redact";

const REDACTED = "[REDACTED]";

/** Pull a string field out of an unknown safely for assertions. */
function asRecord(value: unknown): Record<string, unknown> {
  expect(value).toBeTypeOf("object");
  expect(value).not.toBeNull();
  return value as Record<string, unknown>;
}

describe("redactForAlert — banned keys", () => {
  it("redacts the `password` key", () => {
    const { value } = redactForAlert({ password: "hunter2" });
    expect(asRecord(value).password).toBe(REDACTED);
  });

  it("redacts the bare `pass` key", () => {
    const { value } = redactForAlert({ pass: "hunter2" });
    expect(asRecord(value).pass).toBe(REDACTED);
  });

  it("redacts `accessToken` (camelCase)", () => {
    const { value } = redactForAlert({ accessToken: "abc123" });
    expect(asRecord(value).accessToken).toBe(REDACTED);
  });

  it("redacts `access_token` (snake_case)", () => {
    const { value } = redactForAlert({ access_token: "abc123" });
    expect(asRecord(value).access_token).toBe(REDACTED);
  });

  it("redacts `Access-Token` (mixed casing + dash)", () => {
    const { value } = redactForAlert({ "Access-Token": "abc123" });
    expect(asRecord(value)["Access-Token"]).toBe(REDACTED);
  });

  it("redacts `refreshToken` (camelCase)", () => {
    const { value } = redactForAlert({ refreshToken: "rt" });
    expect(asRecord(value).refreshToken).toBe(REDACTED);
  });

  it("redacts `refresh_token` (snake_case)", () => {
    const { value } = redactForAlert({ refresh_token: "rt" });
    expect(asRecord(value).refresh_token).toBe(REDACTED);
  });

  it("redacts `idToken` (camelCase)", () => {
    const { value } = redactForAlert({ idToken: "id" });
    expect(asRecord(value).idToken).toBe(REDACTED);
  });

  it("redacts `id_token` (snake_case)", () => {
    const { value } = redactForAlert({ id_token: "id" });
    expect(asRecord(value).id_token).toBe(REDACTED);
  });

  it("redacts `cookie` key", () => {
    const { value } = redactForAlert({ cookie: "sid=abc" });
    expect(asRecord(value).cookie).toBe(REDACTED);
  });

  it("redacts `Cookie` (uppercase)", () => {
    const { value } = redactForAlert({ Cookie: "sid=abc" });
    expect(asRecord(value).Cookie).toBe(REDACTED);
  });

  it("redacts the bare `authorization` key", () => {
    const { value } = redactForAlert({ authorization: "Bearer x" });
    expect(asRecord(value).authorization).toBe(REDACTED);
  });

  it("redacts `Authorization` (capitalized)", () => {
    const { value } = redactForAlert({ Authorization: "Bearer x" });
    expect(asRecord(value).Authorization).toBe(REDACTED);
  });

  it("redacts `stripeSignature` (camelCase)", () => {
    const { value } = redactForAlert({ stripeSignature: "t=123,v1=abc" });
    expect(asRecord(value).stripeSignature).toBe(REDACTED);
  });

  it("redacts `stripe_signature` (snake_case)", () => {
    const { value } = redactForAlert({ stripe_signature: "t=123,v1=abc" });
    expect(asRecord(value).stripe_signature).toBe(REDACTED);
  });

  it("redacts `clientSecret` (camelCase)", () => {
    const { value } = redactForAlert({ clientSecret: "abc" });
    expect(asRecord(value).clientSecret).toBe(REDACTED);
  });

  it("redacts `client_secret` (snake_case)", () => {
    const { value } = redactForAlert({ client_secret: "abc" });
    expect(asRecord(value).client_secret).toBe(REDACTED);
  });

  it("redacts `apiKey` (camelCase)", () => {
    const { value } = redactForAlert({ apiKey: "abc" });
    expect(asRecord(value).apiKey).toBe(REDACTED);
  });

  it("redacts `api_key` (snake_case)", () => {
    const { value } = redactForAlert({ api_key: "abc" });
    expect(asRecord(value).api_key).toBe(REDACTED);
  });

  it("redacts `webhookSecret` (camelCase)", () => {
    const { value } = redactForAlert({ webhookSecret: "abc" });
    expect(asRecord(value).webhookSecret).toBe(REDACTED);
  });

  it("redacts `webhook_secret` (snake_case)", () => {
    const { value } = redactForAlert({ webhook_secret: "abc" });
    expect(asRecord(value).webhook_secret).toBe(REDACTED);
  });

  it("redacts the bare `secret` key", () => {
    const { value } = redactForAlert({ secret: "abc" });
    expect(asRecord(value).secret).toBe(REDACTED);
  });

  it("redacts `privateKey` (camelCase)", () => {
    const { value } = redactForAlert({ privateKey: "abc" });
    expect(asRecord(value).privateKey).toBe(REDACTED);
  });

  it("redacts `private_key` (snake_case)", () => {
    const { value } = redactForAlert({ private_key: "abc" });
    expect(asRecord(value).private_key).toBe(REDACTED);
  });

  it("redacts any key containing `bearer`", () => {
    const { value } = redactForAlert({ bearerToken: "abc" });
    expect(asRecord(value).bearerToken).toBe(REDACTED);
  });

  it("redacts `xRapidApiKey` (camelCase)", () => {
    const { value } = redactForAlert({ xRapidApiKey: "abc" });
    expect(asRecord(value).xRapidApiKey).toBe(REDACTED);
  });

  it("redacts `x-rapid-api-key` (kebab-case)", () => {
    const { value } = redactForAlert({ "x-rapid-api-key": "abc" });
    expect(asRecord(value)["x-rapid-api-key"]).toBe(REDACTED);
  });

  it("redacts `xApiKey` (camelCase)", () => {
    const { value } = redactForAlert({ xApiKey: "abc" });
    expect(asRecord(value).xApiKey).toBe(REDACTED);
  });

  it("redacts `x-api-key` (kebab-case)", () => {
    const { value } = redactForAlert({ "x-api-key": "abc" });
    expect(asRecord(value)["x-api-key"]).toBe(REDACTED);
  });

  it("redacts `encryptionKey` (camelCase)", () => {
    const { value } = redactForAlert({ encryptionKey: "abc" });
    expect(asRecord(value).encryptionKey).toBe(REDACTED);
  });

  it("redacts `encryption_key` (snake_case)", () => {
    const { value } = redactForAlert({ encryption_key: "abc" });
    expect(asRecord(value).encryption_key).toBe(REDACTED);
  });

  it("redacts `nextAuthSecret` (camelCase)", () => {
    const { value } = redactForAlert({ nextAuthSecret: "abc" });
    expect(asRecord(value).nextAuthSecret).toBe(REDACTED);
  });

  it("redacts `nextauth_secret` (snake_case)", () => {
    const { value } = redactForAlert({ nextauth_secret: "abc" });
    expect(asRecord(value).nextauth_secret).toBe(REDACTED);
  });

  it("redacts banned keys inside nested objects", () => {
    const { value } = redactForAlert({
      headers: { authorization: "Bearer abc", "content-type": "application/json" },
    });
    const headers = asRecord(asRecord(value).headers);
    expect(headers.authorization).toBe(REDACTED);
    expect(headers["content-type"]).toBe("application/json");
  });

  it("redacts the ENTIRE banned-key value, even an object", () => {
    // The redactor swaps the WHOLE value with [REDACTED] — not just the leaf.
    const { value } = redactForAlert({
      authorization: { type: "Bearer", token: "xyz", more: { deeply: "nested" } },
    });
    expect(asRecord(value).authorization).toBe(REDACTED);
  });
});

describe("redactForAlert — banned values", () => {
  it("redacts a Stripe live secret key `sk_live_...`", () => {
    const { value } = redactForAlert({ note: "sk_live_abcdefghijklmnopqrstuvwx" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a Stripe test secret key `sk_test_...`", () => {
    const { value } = redactForAlert({ note: "sk_test_abcdefghijklmnopqrstuvwx" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a Stripe restricted key `rk_live_...`", () => {
    const { value } = redactForAlert({ note: "rk_live_abcdefghijklmnopqrstuvwx" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a Stripe restricted test key `rk_test_...`", () => {
    const { value } = redactForAlert({ note: "rk_test_abcdefghijklmnopqrstuvwx" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a Stripe webhook secret `whsec_...`", () => {
    const { value } = redactForAlert({ note: "whsec_abcdefghijklmnopqrstuvwx" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a JWT (three base64url segments dot-separated)", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const { value } = redactForAlert({ note: jwt });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts an Instagram / Facebook long-lived token `EAAB...`", () => {
    const tok = "EAAB" + "x".repeat(60);
    const { value } = redactForAlert({ note: tok });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts an inline `Bearer <token>` string", () => {
    const { value } = redactForAlert({
      note: "Got 401 with Bearer abcdefghijklmnopqrstu in header",
    });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts an OpenAI key `sk-...`", () => {
    const { value } = redactForAlert({ note: "sk-abcdefghijklmnopqrstuvwxyz" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts an Anthropic key `sk-ant-...`", () => {
    const { value } = redactForAlert({ note: "sk-ant-abcdefghijklmnopqrstuvwxyz" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a Groq key `gsk_...`", () => {
    const { value } = redactForAlert({ note: "gsk_abcdefghijklmnopqrstuvwxyz123456" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a 40-char hex string (hex-format API key)", () => {
    const { value } = redactForAlert({ note: "abcdef0123456789abcdef0123456789abcdef01" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts an AWS access key `AKIA...`", () => {
    const { value } = redactForAlert({ note: "AKIAIOSFODNN7EXAMPLE" });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("redacts a banned value even when wrapped in a longer string", () => {
    // Banned value patterns match anywhere in the string; matched strings are
    // replaced wholesale.
    const { value } = redactForAlert({
      note: "Got error from sk_live_abcdefghijklmnopqrstuvwx during call",
    });
    expect(asRecord(value).note).toBe(REDACTED);
  });

  it("leaves benign strings unchanged", () => {
    const { value } = redactForAlert({ note: "hello world" });
    expect(asRecord(value).note).toBe("hello world");
  });
});

describe("redactForAlert — depth, key, and byte caps", () => {
  it("truncates at MAX_DEPTH", () => {
    // Build a chain of nested objects exceeding MAX_DEPTH.
    let inner: unknown = "deep";
    for (let i = 0; i <= MAX_DEPTH + 2; i++) {
      inner = { nested: inner };
    }
    const result = redactForAlert(inner);
    expect(result.truncated).toBe(true);
    // Walk down looking for the depth-exceeded marker.
    const serialized = JSON.stringify(result.value);
    expect(serialized).toContain("[REDACTED: max depth exceeded]");
  });

  it("truncates objects with more than MAX_KEYS_PER_OBJECT keys (codex NIT #15 — no magic key)", () => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < MAX_KEYS_PER_OBJECT + 10; i++) {
      obj[`k${i}`] = "v";
    }
    const result = redactForAlert(obj);
    // The `truncated` flag is the ONLY signal — the redactor no longer
    // mutates the user-shaped object with a `__truncated__` magic key
    // (codex NIT #15: it could clobber a real user key with that name).
    expect(result.truncated).toBe(true);
    const out = asRecord(result.value);
    // First MAX_KEYS_PER_OBJECT keys are preserved.
    expect(Object.keys(out).length).toBe(MAX_KEYS_PER_OBJECT);
    expect(out["k0"]).toBe("v");
    // The clipped tail is NOT advertised inside the value.
    expect(out["__truncated__"]).toBeUndefined();
  });

  it("clips strings longer than MAX_STRING_LEN", () => {
    const big = "a".repeat(MAX_STRING_LEN + 1_000);
    const result = redactForAlert({ note: big });
    expect(result.truncated).toBe(true);
    const note = String(asRecord(result.value).note);
    expect(note.length).toBeLessThanOrEqual(MAX_STRING_LEN + 100); // ellipsis marker fits
    expect(note).toContain("chars clipped");
  });

  it("clips the whole payload past MAX_TOTAL_BYTES", () => {
    // Build a string-keyed array whose serialization blows the limit.
    // Each entry is well below per-string cap individually so MAX_TOTAL_BYTES
    // triggers, not MAX_STRING_LEN.
    const arr: string[] = [];
    const piece = "x".repeat(500);
    while (JSON.stringify(arr).length < MAX_TOTAL_BYTES + 5_000) {
      arr.push(piece);
    }
    const result = redactForAlert({ items: arr });
    expect(result.truncated).toBe(true);
    const out = asRecord(result.value);
    expect(out.__clipped__).toBe(true);
    expect(typeof out.preview).toBe("string");
    expect(typeof out.originalBytes).toBe("number");
  });
});

describe("redactForAlert — Error instances", () => {
  it("flattens an Error to { name, message, stack }", () => {
    const err = new Error("boom");
    const { value } = redactForAlert(err);
    const out = asRecord(value);
    expect(out.name).toBe("Error");
    expect(out.message).toBe("boom");
    expect(typeof out.stack).toBe("string");
  });

  it("applies banned-value redaction to Error.message", () => {
    const err = new Error("got sk_live_abcdefghijklmnopqrstuvwx in body");
    const { value } = redactForAlert(err);
    const out = asRecord(value);
    expect(out.message).toBe(REDACTED);
  });

  it("applies banned-value redaction to Error.stack", () => {
    const err = new Error("normal-msg");
    err.stack = "at handler () with Bearer abcdefghijklmnopqrstuv inside";
    const { value } = redactForAlert(err);
    const out = asRecord(value);
    expect(out.stack).toBe(REDACTED);
  });

  it("flattens Errors nested inside an object", () => {
    const err = new Error("inner failure");
    const { value } = redactForAlert({ __error__: err, other: "ok" });
    const out = asRecord(value);
    const innerErr = asRecord(out.__error__);
    expect(innerErr.name).toBe("Error");
    expect(innerErr.message).toBe("inner failure");
  });
});

describe("redactForAlert — arrays", () => {
  it("handles arrays of mixed types", () => {
    const { value } = redactForAlert([1, "two", true, null, { nested: "ok" }]);
    expect(Array.isArray(value)).toBe(true);
    const arr = value as unknown[];
    expect(arr[0]).toBe(1);
    expect(arr[1]).toBe("two");
    expect(arr[2]).toBe(true);
    expect(arr[3]).toBeNull();
    expect(asRecord(arr[4]).nested).toBe("ok");
  });

  it("redacts banned values inside an array element", () => {
    const { value } = redactForAlert(["sk_live_abcdefghijklmnopqrstuvwx", "plain"]);
    const arr = value as unknown[];
    expect(arr[0]).toBe(REDACTED);
    expect(arr[1]).toBe("plain");
  });
});

describe("redactForAlert — Date instances", () => {
  it("coerces Date to ISO string", () => {
    const d = new Date("2026-01-01T00:00:00.000Z");
    const { value } = redactForAlert({ ts: d });
    expect(asRecord(value).ts).toBe(d.toISOString());
  });
});

describe("redactForAlert — circular references", () => {
  it("does not throw on circular references", () => {
    interface SelfRef {
      name: string;
      self?: unknown;
    }
    const circular: SelfRef = { name: "outer" };
    circular.self = circular;
    expect(() => redactForAlert(circular)).not.toThrow();
  });

  it("returns a safe envelope when JSON.stringify cannot serialize", () => {
    // BigInts at the top level go through redactNode's BigInt branch and
    // serialize fine. We need a structure that defeats stringify even after
    // redactNode's traversal — e.g. a property with a custom toJSON that
    // throws. After our flow this comes back through redactNode's
    // "unsupported type" path. The behavior under test is that no throw
    // bubbles out; the return shape is always { value, truncated }.
    const tricky = { thing: () => "fn-value" };
    const result = redactForAlert(tricky);
    expect(result).toHaveProperty("value");
    expect(result).toHaveProperty("truncated");
  });
});

describe("redactForAlert — primitive passthrough", () => {
  it("passes `null` through unchanged", () => {
    const { value, truncated } = redactForAlert(null);
    expect(value).toBeNull();
    expect(truncated).toBe(false);
  });

  it("returns a safe envelope when given `undefined` (does not throw)", () => {
    // BUG (flagged for author): redactForAlert(undefined) hits a TypeError
    // because JSON.stringify(undefined) returns the literal `undefined`
    // value, not a string, and `serialized.length` crashes. The outer
    // try/catch swallows it and returns a `redaction-failed` envelope.
    // Recording this as the OBSERVED behavior — the contract is "never
    // throw" and the envelope is a safe degradation. See PR body for the
    // recommended fix.
    const result = redactForAlert(undefined);
    expect(result).toHaveProperty("value");
    expect(result).toHaveProperty("truncated");
    // We do NOT throw — that's the load-bearing contract.
    expect(() => redactForAlert(undefined)).not.toThrow();
  });

  it("passes numbers through unchanged", () => {
    expect(redactForAlert(42).value).toBe(42);
    expect(redactForAlert(-1).value).toBe(-1);
    expect(redactForAlert(0).value).toBe(0);
  });

  it("passes booleans through unchanged", () => {
    expect(redactForAlert(true).value).toBe(true);
    expect(redactForAlert(false).value).toBe(false);
  });

  it("stringifies bigints", () => {
    const { value } = redactForAlert(BigInt(123));
    expect(value).toBe("123");
  });

  it("passes short safe strings through unchanged", () => {
    expect(redactForAlert("hello").value).toBe("hello");
    expect(redactForAlert("hello").truncated).toBe(false);
  });
});

/**
 * Regression: a LIVE rotating-proxy credential reached the production alert
 * table in the clear. `api/reference-attach` echoes the yt-dlp command line
 * into the alert context, and that command line carries the proxy URL with
 * inline basic-auth credentials. The redactor covered `mongodb://` and
 * `postgres://` URLs-with-credentials but had no generic `http(s)://user:pass@`
 * pattern, so the secret was stored verbatim — and alert contexts are rendered
 * into admin digest emails, so it left the database too.
 */
describe("redactForAlert — inline http(s) basic-auth credentials", () => {
  it("redacts a proxy URL carrying user:pass@host", () => {
    const out = redactForAlert({
      cmd: "yt-dlp --proxy http://someuser:s3cr3tpassw0rd_country-us@geo.example.com:12321 https://www.instagram.com/p/abc",
    });
    const s = JSON.stringify(out.value);
    expect(s).not.toContain("s3cr3tpassw0rd");
    expect(s).not.toContain("someuser");
  });

  it("redacts https:// basic-auth too", () => {
    const out = redactForAlert({ url: "https://admin:hunter2@internal.example.com/x" });
    expect(JSON.stringify(out.value)).not.toContain("hunter2");
  });

  it("leaves an ordinary credential-free URL alone", () => {
    const out = redactForAlert({ url: "https://www.instagram.com/p/abc123" });
    expect(JSON.stringify(out.value)).toContain("instagram.com/p/abc123");
  });
});

describe("redactForAlert — presigned URLs (2026-10-23 ffprobe log incident)", () => {
  // An STS session key (ASIA...) — the AKIA pattern above never matched it.
  const PRESIGNED =
    "https://b.s3.us-east-1.amazonaws.com/u/v.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
    "&X-Amz-Credential=ASIAZZZZYYYYXXXXWWWW%2F20261023%2Fus-east-1%2Fs3%2Faws4_request" +
    "&X-Amz-Security-Token=IQoJb3JpZ2luX2Vj&X-Amz-Signature=" + "ab".repeat(32);

  // F4: redacted in place, so the rest of the diagnostic survives.
  it("redacts a context string carrying a presigned URL in place", () => {
    const { value } = redactForAlert({ note: `Command failed: ffprobe -v error ${PRESIGNED}` });
    expect(asRecord(value).note).toBe(
      "Command failed: ffprobe -v error https://b.s3.us-east-1.amazonaws.com/u/v.mp4?[redacted]",
    );
  });

  it("keeps an unsigned URL with a generic policy= query", () => {
    const { value } = redactForAlert({ url: "https://example.com/privacy?policy=terms" });
    expect(asRecord(value).url).toBe("https://example.com/privacy?policy=terms");
  });

  it("redacts it inside a flattened Error's message and stack", () => {
    const { value } = redactForAlert({ err: new Error(`Command failed: ffprobe ${PRESIGNED}`) });
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain("X-Amz-Signature");
    expect(serialized).not.toContain("ASIAZZZZYYYYXXXXWWWW");
  });
});
