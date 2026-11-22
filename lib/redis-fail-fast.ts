/**
 * Request-path Redis must fail fast, never hang (2026-11-22). Railway — its
 * Redis and every worker — is being turned off while the Vercel app stays up
 * for admins, so REDIS_URL may point at nothing, or be unset (then ioredis
 * dials localhost). Each caller already owns a failure policy (fail open, fail
 * closed, Postgres fallback); these bounds make sure that policy runs within
 * seconds instead of the request waiting out Vercel's function timeout.
 *
 * Not for BullMQ Worker / blocking connections (lib/redis-connection.ts
 * getWorkerConnection): a command timeout would kill their blocking reads.
 */

/**
 * Spread into every app-side ioredis constructor. `commandTimeout` is armed when
 * the command is issued, even while it sits in the offline queue waiting for a
 * connection that never comes (ioredis 5 `sendCommand`), so it bounds both the
 * "Redis is gone" and the "socket silently died" cases.
 */
export const FAIL_FAST_REDIS_OPTIONS = {
  connectTimeout: 2_000,
  commandTimeout: 2_000,
} as const;

/** How long a queue operation waits for its first Redis connection. */
export const QUEUE_READY_TIMEOUT_MS = 3_000;

/**
 * After a queue's wait times out, later operations on it reject at once for
 * this long instead of each waiting QUEUE_READY_TIMEOUT_MS again (an admin
 * route that runs queue ops one after another would otherwise pay 3 s a step).
 */
export const QUEUE_FAILURE_MEMORY_MS = 30_000;

/**
 * Bound a BullMQ Queue's wait for Redis. A Queue built while Redis is
 * unreachable never becomes ready (BullMQ reconnects forever and only rejects
 * on "end"), so `add`, `getJob`, `getJobCounts`… would hang. Every one of them
 * first awaits the queue's `client` getter; this wraps that getter in a
 * timeout. Once Redis is up the getter resolves at once and nothing changes.
 *
 * Also replaces BullMQ's per-reconnect `console.error` (no listener) with one
 * log line per queue per process.
 *
 * Leaves the object untouched when it has no `client` getter (unit-test mocks).
 */
export function failFastQueue<Q extends object>(queue: Q): Q {
  let proto: object | null = Object.getPrototypeOf(queue);
  let getter: (() => unknown) | undefined;
  while (proto && !getter) {
    getter = Object.getOwnPropertyDescriptor(proto, "client")?.get;
    proto = Object.getPrototypeOf(proto);
  }
  if (!getter) return queue;
  const readClient = getter;
  const name = (queue as { name?: string }).name ?? "queue";

  let logged = false;
  (queue as { on?: (event: string, fn: (err: Error) => void) => unknown }).on?.(
    "error",
    (err: Error) => {
      if (logged) return;
      logged = true;
      console.error(`[queue] ${name}: Redis error (logged once per process):`, err?.message);
    },
  );

  const notReady = `[queue] ${name}: Redis not ready after ${QUEUE_READY_TIMEOUT_MS}ms`;
  let ready = false;
  let failedAt = 0;
  Object.defineProperty(queue, "client", {
    configurable: true,
    get() {
      const client = readClient.call(queue) as Promise<unknown>;
      if (ready) return client;
      // Keep watching, so a Redis that comes back is picked up at once.
      client.then(
        () => {
          ready = true;
        },
        () => {},
      );
      if (failedAt && Date.now() - failedAt < QUEUE_FAILURE_MEMORY_MS) {
        return Promise.reject(new Error(`${notReady} (recent failure)`));
      }
      return withTimeout(client, QUEUE_READY_TIMEOUT_MS, notReady).catch((err) => {
        failedAt = Date.now();
        throw err;
      });
    },
  });
  // BullMQ's Scripts (add, getJobCounts, …) copied `queue.client` — the
  // promise, once — at construction (utils/create-scripts.js). Point that copy
  // at the bounded getter too, so every later call is bounded and a Redis that
  // comes back is picked up. Pinned by lib/__tests__/redis-down-admin-signin.test.ts.
  const scriptsHost = (queue as { scripts?: { queue?: object } }).scripts?.queue;
  if (scriptsHost && Object.getOwnPropertyDescriptor(scriptsHost, "client")) {
    Object.defineProperty(scriptsHost, "client", {
      configurable: true,
      get: () => (queue as { client: unknown }).client,
    });
  }
  return queue;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
