"use strict";

/**
 * Process-level `fetch` redirect for pointing the app's OUTBOUND Wise calls at
 * `wise-fake-server.ts` — the zero-app-change half of the fixture described in
 * that file's header comment.
 *
 * lib/payout/wise-client.ts / wise-payouts.ts hardcode
 * `https://api.sandbox.transferwise.tech` / `https://api.wise.com`;
 * lib/payout/wise-webhook.ts hardcodes
 * `https://wise.com/public-keys/notifications/{live,sandbox}`. Neither reads
 * an env-var override, so there is no in-app seam to redirect them — this
 * module patches `globalThis.fetch` BEFORE the Next.js server process starts,
 * from OUTSIDE app/lib (a `--require` preload, same technique commonly used
 * to attach APM agents / `dotenv/config`).
 *
 * Wiring it into a real run (once a DB + browsers are available — this repo's
 * `npm run dev` needs `.env.local` regardless):
 *
 *   1. Start the fake server (in a small script, or the top of a Playwright
 *      globalSetup) and read back `server.port`.
 *   2. Start the Next.js dev server with BOTH this file preloaded and the
 *      port exported:
 *
 *        E2E_FAKE_WISE_PORT=41999 \
 *        NODE_OPTIONS="--require $(pwd)/e2e/fixtures/wise-fetch-intercept.cjs" \
 *        npm run dev
 *
 *      (41999 is just a convention shared with the fixed port
 *      `e2e/brand/wise-pay-cycle.spec.ts` uses for its connect-flow fixme test
 *      — any free port works as long as both processes agree on it.)
 *
 *   3. Any brand's Wise integration connected during that run — sandbox or
 *      live flag, doesn't matter — resolves to the fake server, because every
 *      hostname below is intercepted regardless of scheme/live-flag.
 *
 * Without `E2E_FAKE_WISE_PORT` set, this module is a deliberate no-op (does
 * NOT patch `fetch`) — importing/requiring it is always safe, including in a
 * normal `npm run dev` with no Wise E2E run in progress.
 */

const REDIRECT_HOSTS = new Set([
  "api.sandbox.transferwise.tech",
  "api.wise.com",
  "wise.com",
]);

const targetPort = process.env.E2E_FAKE_WISE_PORT;

if (targetPort && !globalThis.__wiseFetchIntercepted) {
  const originalFetch = globalThis.fetch;
  if (typeof originalFetch !== "function") {
    throw new Error(
      "[wise-fetch-intercept] globalThis.fetch is not available — this preload requires Node's built-in fetch (Node 18+).",
    );
  }

  function redirectedUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return null;
    }
    if (!REDIRECT_HOSTS.has(parsed.hostname)) return null;
    parsed.protocol = "http:";
    parsed.hostname = "127.0.0.1";
    parsed.port = targetPort;
    return parsed.toString();
  }

  globalThis.fetch = function patchedFetch(input, init) {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : typeof input === "object" && input !== null && "url" in input
            ? input.url
            : String(input);

    const rewritten = redirectedUrl(rawUrl);
    if (!rewritten) {
      return originalFetch(input, init);
    }

    // Preserve method/headers/body/signal by rebuilding a Request when the
    // caller passed one; a plain string/URL input just gets the new URL.
    if (typeof input === "object" && input !== null && "url" in input && !(input instanceof URL)) {
      return originalFetch(new Request(rewritten, input), init);
    }
    return originalFetch(rewritten, init);
  };

  globalThis.__wiseFetchIntercepted = true;
  // eslint-disable-next-line no-console
  console.log(
    `[wise-fetch-intercept] Wise hosts (${Array.from(REDIRECT_HOSTS).join(", ")}) -> 127.0.0.1:${targetPort}`,
  );
}

module.exports = {};
