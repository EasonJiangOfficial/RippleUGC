/** Three read-only requests, no retries, no publishing, no identity/token output.
 * Run with SWELLO_API_KEY supplied through the approved server environment:
 *   npx tsx scripts/check-swello-readiness.ts
 */
import { pathToFileURL } from "node:url";
import { SwelloClient } from "../lib/swello/client";
import { swelloConfig } from "../lib/swello/config";
import { SwelloError } from "../lib/swello/errors";

export async function checkSwelloReadiness() {
  const config = swelloConfig();
  if (!config) {
    console.log(JSON.stringify({ ready: false, blocker: "SWELLO_API_KEY_NOT_CONFIGURED", requests: 0 }));
    process.exitCode = 2;
    return;
  }
  const client = new SwelloClient({ ...config, timeoutMs: 10_000, maxPages: 1 });
  const checks = [
    ["capabilities", async () => {
      const value = await client.capabilities();
      return { responseKind: value === null ? "null" : Array.isArray(value) ? "array" : typeof value, schemaVerified: false };
    }],
    ["creators", async () => {
      const value = await client.creators();
      return { schemaVerified: true, creatorCount: value.data.creators.length, accountCount: value.data.creators.reduce((n, creator) => n + creator.accounts.length, 0), unassignedAccountCount: value.data.unassigned_accounts.length };
    }],
    ["posts", async () => {
      const value = await client.posts({ limit: 1, status: "all" });
      return { schemaVerified: true, returnedCount: value.data.posts.length, total: value.data.total, hasMore: value.data.has_more };
    }],
  ] as const;
  let failures = 0;
  for (const [endpoint, read] of checks) {
    try {
      console.log(JSON.stringify({ endpoint, ok: true, ...await read() }));
    } catch (error) {
      failures++;
      // Never serialize a provider response or transport exception: either can
      // contain private accounts, captions, signed media URLs or credentials.
      console.log(JSON.stringify({ endpoint, ok: false, kind: error instanceof SwelloError ? error.kind : "LOCAL_ERROR", status: error instanceof SwelloError ? error.status : null }));
      if (error instanceof SwelloError && (error.status === 401 || error.status === 403)) break;
    }
  }
  console.log(JSON.stringify({ readsPassed: failures === 0, cutoverReady: false, remaining: "Capabilities and mutation/reference contracts still require verification; no mutation was attempted." }));
  if (failures) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void checkSwelloReadiness().catch(() => {
  console.log(JSON.stringify({ ready: false, blocker: "LOCAL_CONFIGURATION_ERROR" }));
  process.exitCode = 1;
});
