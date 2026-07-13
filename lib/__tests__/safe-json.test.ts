/**
 * Tests for lib/safe-json.ts — the shared client-side fetch-response parser.
 *
 * `Response.json()` throws `SyntaxError: Unexpected end of JSON input` on an
 * empty body, which used to leak straight into user-facing toasts (the
 * production "schedule a post" bug). safeJson must never throw, for any
 * input a real fetch() response could plausibly hand back.
 */
import { describe, it, expect } from "vitest";
import { safeJson } from "@/lib/safe-json";

describe("safeJson", () => {
  it("returns null for a completely empty body", async () => {
    const res = new Response("");
    await expect(safeJson(res)).resolves.toBeNull();
  });

  it("returns null for a 500 with an empty body (the production bug shape)", async () => {
    const res = new Response("", { status: 500 });
    await expect(safeJson(res)).resolves.toBeNull();
  });

  it("returns null for invalid/truncated JSON", async () => {
    const res = new Response("{not valid json");
    await expect(safeJson(res)).resolves.toBeNull();
  });

  it("returns the parsed value for valid JSON", async () => {
    const res = new Response(JSON.stringify({ error: "boom", code: 42 }));
    await expect(
      safeJson<{ error: string; code: number }>(res),
    ).resolves.toEqual({ error: "boom", code: 42 });
  });

  it("parses valid non-object JSON (array/primitive) too", async () => {
    await expect(safeJson(new Response("[1,2,3]"))).resolves.toEqual([1, 2, 3]);
    await expect(safeJson(new Response("42"))).resolves.toBe(42);
  });

  it("does not throw when the body stream was already consumed — returns null", async () => {
    const res = new Response(JSON.stringify({ ok: true }));
    await res.text(); // consume the body stream out from under safeJson
    await expect(safeJson(res)).resolves.toBeNull();
  });
});
