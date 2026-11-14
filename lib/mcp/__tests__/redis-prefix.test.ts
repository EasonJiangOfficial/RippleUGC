import { afterEach, expect, it, vi } from "vitest";
// Exercise the real sharedRedis constructor and ioredis command transformer;
// replace only the connection, so this proof makes no network calls.
import Redis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetModules(); });
it.each([false, true])("all OAuth Redis key commands inherit the environment prefix (production=%s)", async production => {
  vi.stubEnv("VERCEL_ENV", production ? "production" : "preview");
  vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "");
  const commands: { name: string; args: unknown[] }[] = [];
  vi.spyOn(Redis.prototype, "sendCommand").mockImplementation(function(command) {
    commands.push({ name: command.name, args: [...command.args] });
    return Promise.resolve(null);
  });
  const { sharedRedis } = await import("@/lib/rate-limit");
  const redis = sharedRedis();
  expect(redis.options.keyPrefix).toBe(getKeyPrefix());
  for (const key of ["mcp:authreq:rid", "mcp:code:hash", "mcp:codeused:hash", "mcp:cimd:hash"]) {
    await redis.set(key, "value", "EX", 60); await redis.get(key); await redis.getdel(key);
  }
  expect(commands).toHaveLength(12);
  for (const command of commands) expect(command.args[0]).toMatch(production ? /^mcp:/ : /^dev:mcp:/);
  redis.disconnect();
});
