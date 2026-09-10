import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
/**
 * ⛳ ONE FACT, ONE RULE: "THE CLIENT THREW BEFORE IT EVER CALLED FETCH".
 *
 * There were two implementations of that single fact and they disagreed.
 * `dispatcher.ts:50` required `kind === "INVALID_INPUT"`;
 * `remote-cancellation.ts:515` took every `outcome === "REFUSED"` — so the
 * SAME client error was a proven no-write for a PATCH and an uncertain UNKNOWN
 * for a SCHEDULE, and each file wrote the same `refusalCode` on its own
 * authority. The fact belongs to the CLIENT: `SwelloError` carries
 * `outcome: "REFUSED"` at four throw sites (client.ts:86 payload validation,
 * client.ts:124-130 backoff, client.ts:306/346/369 idempotency-key validation)
 * and every one is reached before `fetch`.
 *
 * The rule now lives once, in the journal, and states both the fact and the
 * only thing that legitimately differs — PERMANENCE.
 *
 * ⚠️ REMAINING DUPLICATE, DEFERRED: `remote-cancellation.ts:515` still carries
 * its inline copy. That file is outside this lane and adopting the shared rule
 * changes its PATCH behaviour for the PERMANENT arm, so it is reported, not
 * quietly edited. The guard below therefore covers `dispatcher.ts` only.
 */
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { swelloPreSendRefusal } from "../operation-journal";
import { SwelloError } from "../errors";

it.each([
  ["a rejected immutable payload", new SwelloError("INVALID_INPUT", "REFUSED")],
  ["a rejected idempotency key", new SwelloError("INVALID_INPUT", "REFUSED", null, null)],
])("%s is a PERMANENT pre-send refusal", (_case, error) => {
  expect(swelloPreSendRefusal(error)).toBe("PERMANENT");
});

it("a client-side backoff window is the SAME no-write fact, but TRANSIENT", () => {
  // client.ts:124-130 throws this before constructing the request. It is the
  // single case the two old copies disagreed about.
  expect(swelloPreSendRefusal(new SwelloError("BACKOFF", "REFUSED", null, 5_000))).toBe("TRANSIENT");
});

it.each([
  ["an HTTP rejection", new SwelloError("HTTP", "UNKNOWN_COMMIT", 409)],
  ["a transport failure", new SwelloError("TRANSPORT", "UNKNOWN_COMMIT")],
  ["a failed read", new SwelloError("BACKOFF", "READ_FAILED")],
  ["an unexpected local exception", new TypeError("Invalid URL")],
  ["a non-error", "REFUSED"],
  ["nothing at all", undefined],
])("%s proves nothing and is not a pre-send refusal", (_case, error) => {
  expect(swelloPreSendRefusal(error)).toBeNull();
});

it("the dispatcher no longer carries its own copy of the rule", () => {
  const source = readFileSync(join(__dirname, "..", "dispatcher.ts"), "utf8");
  const code = source.split("\n").filter(line => !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//")).join("\n");
  // The copy that is gone is the one that read a SwelloError's own outcome.
  // (`outcome === "REFUSED"` on this file's local attempt variable is the
  // journal write below it, not a second classification of the error.)
  expect(code).not.toMatch(/\.outcome\s*===\s*"REFUSED"/);
  expect(code).not.toMatch(/isRefusedBeforeSend/);
  expect(code).toMatch(/swelloPreSendRefusal\(error\) === "PERMANENT"/);
});
