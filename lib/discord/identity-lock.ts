import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaClient, type Prisma } from "@prisma/client";

let lockClient: PrismaClient | undefined;
function identityLockClient(): PrismaClient {
  if (!lockClient) {
    const url = new URL(process.env.DATABASE_URL || "");
    // Lock waiters must not exhaust the application pool needed by the work.
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("pool_timeout", "5");
    lockClient = new PrismaClient({datasources:{db:{url:url.toString()}}});
  }
  return lockClient;
}
export async function disconnectDiscordIdentityLockClient(): Promise<void> {
  await lockClient?.$disconnect(); lockClient = undefined;
}

const held = new AsyncLocalStorage<{ keys: ReadonlySet<string>; signal: AbortSignal; tx: Prisma.TransactionClient }>();
export function discordIdentitySignal(): AbortSignal | undefined { return held.getStore()?.signal; }
/** Serialize linking, provisioning and cleanup even before a Ripple User exists.
 * Reentrant: provisioning can call cleanup without waiting on its own lock.
 * Discord calls are bounded; the transaction budget also covers DB lock waits.
 */
export async function withDiscordIdentityLock<T>(discordUserId: string, operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const key = `discord-identity:${discordUserId}`;
  const current = held.getStore();
  if (current?.keys.has(key)) return operation(current.tx);
  return identityLockClient().$transaction(async tx => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', '10000', true)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    const signal = held.getStore()?.signal ?? AbortSignal.timeout(75_000);
    signal.throwIfAborted();
    const result = await held.run({ keys: new Set([...(held.getStore()?.keys ?? []), key]), signal, tx }, () => operation(tx));
    signal.throwIfAborted();
    return result;
  }, { timeout: 120_000, maxWait: 5000 });
}

/** Keep external requests inside the shorter User/provision transaction budget. */
export function withDiscordRequestDeadline<T>(milliseconds: number, operation: () => Promise<T>): Promise<T> {
  const current = held.getStore();
  if (!current) throw new Error("Discord operation requires its identity lock");
  const signal = AbortSignal.any([current.signal, AbortSignal.timeout(milliseconds)]);
  return held.run({...current,signal}, async () => {
    signal.throwIfAborted();
    const result = await operation();
    signal.throwIfAborted();
    return result;
  });
}
