import { resolveTestDatabaseUrl } from "./db";

/**
 * Per-worker setup for the integration project. Deliberately does NOT load
 * `vitest.setup.ts` (which mocks `@/lib/redis-pubsub` and wires jsdom globals) —
 * the whole point of the integration suite is to run against REAL infrastructure
 * with as few stubs as possible.
 *
 * The one thing it does is re-assert the safety guard in every worker, so no
 * integration test file can ever begin against a non-test database even if it
 * constructs its own client.
 */
resolveTestDatabaseUrl();
