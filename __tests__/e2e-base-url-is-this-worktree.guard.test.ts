/**
 * The E2E suite must never test another worktree's app.
 *
 * `playwright.config.ts` defaulted `baseURL` to `http://localhost:3000`. Every
 * worktree on this machine runs its own `next dev`, and whichever booted first
 * owns 3000 — so a run launched from worktree B drove worktree A's server and
 * reported A's UI as B's failures, with real screenshots and real strict-mode
 * violations. Nothing in the report named the tree that answered, which is the
 * expensive part: the failures look exactly like a regression in the branch
 * under test, so they get "fixed" in code that was never wrong.
 *
 * Next 16 writes `.next/dev/lock` ({ pid, appUrl }) for the server serving THIS
 * directory, and refuses to start a second server for the same directory — so
 * the correct URL is knowable per checkout for free. This guard pins that the
 * config reads it, fails closed, and that the port guess stays deleted.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const CONFIG = readFileSync(
  path.join(process.cwd(), "playwright.config.ts"),
  "utf8",
);

describe("playwright baseURL is pinned to this checkout", () => {
  it("never falls back to a guessed port", () => {
    // The defect in its exact shape. Prose elsewhere in the file names the old
    // default deliberately, so this matches the EXPRESSION, not the string.
    expect(CONFIG).not.toMatch(
      /BASE_URL\s*(\|\||\?\?)\s*['"`]https?:\/\/localhost:\d+/,
    );
  });

  it("resolves the URL from this checkout's own dev-server lock", () => {
    expect(CONFIG).toContain(".next/dev/lock");
    // Nothing may sit between `baseURL` and the resolver — an `||` here is how
    // the guessed port comes back.
    expect(CONFIG).toContain("baseURL: devServerURL(),");
  });

  it("still honours an explicit BASE_URL", () => {
    expect(CONFIG).toMatch(
      /if \(process\.env\.BASE_URL\) return process\.env\.BASE_URL;/,
    );
  });

  it("fails closed rather than guessing when the lock is absent or dead", () => {
    // Both throws matter. A missing lock and a lock naming a killed pid are
    // two different ways to end up driving somebody else's app.
    expect(CONFIG).toMatch(/e2e refused to run: no \.next\/dev\/lock/);
    expect(CONFIG).toMatch(/which is not running/);
    expect(CONFIG).toContain("process.kill(lock.pid, 0)");
  });
});
