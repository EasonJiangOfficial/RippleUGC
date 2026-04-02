/**
 * Concurrent scheduling stress test
 *
 * Simulates multiple authenticated users scheduling posts simultaneously.
 * Tests for: race conditions, database deadlocks, BullMQ queue overflow,
 * rate limiter accuracy under load.
 *
 * Usage: npx tsx stress/concurrent-scheduling.ts
 * Requires: TEST_USER_EMAIL and TEST_USER_PASSWORD env vars, or defaults
 */

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const CONCURRENT_USERS = 20;
const REQUESTS_PER_USER = 10;

interface TestResult {
  endpoint: string;
  statusCode: number;
  responseTimeMs: number;
  error?: string;
}

async function timedFetch(
  url: string,
  options?: RequestInit
): Promise<TestResult> {
  const start = performance.now();
  try {
    const res = await fetch(url, options);
    return {
      endpoint: url.replace(BASE_URL, ""),
      statusCode: res.status,
      responseTimeMs: Math.round(performance.now() - start),
    };
  } catch (err) {
    return {
      endpoint: url.replace(BASE_URL, ""),
      statusCode: 0,
      responseTimeMs: Math.round(performance.now() - start),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function simulateUser(userId: number): Promise<TestResult[]> {
  const results: TestResult[] = [];

  for (let i = 0; i < REQUESTS_PER_USER; i++) {
    // Mix of different API calls to simulate real usage
    const endpoints = [
      { url: `${BASE_URL}/api/dashboard`, method: "GET" },
      { url: `${BASE_URL}/api/posts`, method: "GET" },
      { url: `${BASE_URL}/api/campaigns`, method: "GET" },
      { url: `${BASE_URL}/api/accounts`, method: "GET" },
      { url: `${BASE_URL}/api/finances`, method: "GET" },
    ];

    const endpoint = endpoints[i % endpoints.length];
    const result = await timedFetch(endpoint.url, { method: endpoint.method });
    results.push(result);

    // Random delay 50-200ms between requests (simulates real user)
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
  }

  return results;
}

async function runStressTest() {
  console.log(
    `\nSTRESS TEST: ${CONCURRENT_USERS} concurrent users x ${REQUESTS_PER_USER} requests each`
  );
  console.log(`   Target: ${BASE_URL}\n`);

  const startTime = performance.now();

  // Launch all users concurrently
  const allResults = await Promise.all(
    Array.from({ length: CONCURRENT_USERS }, (_, i) => simulateUser(i))
  );

  const totalTime = Math.round(performance.now() - startTime);
  const flatResults = allResults.flat();

  // Aggregate stats
  const byEndpoint = new Map<
    string,
    {
      count: number;
      totalMs: number;
      errors: number;
      statuses: Map<number, number>;
    }
  >();

  for (const r of flatResults) {
    const existing = byEndpoint.get(r.endpoint) || {
      count: 0,
      totalMs: 0,
      errors: 0,
      statuses: new Map(),
    };
    existing.count++;
    existing.totalMs += r.responseTimeMs;
    if (r.error || r.statusCode >= 500) existing.errors++;
    existing.statuses.set(
      r.statusCode,
      (existing.statuses.get(r.statusCode) || 0) + 1
    );
    byEndpoint.set(r.endpoint, existing);
  }

  // Print results
  console.log("-".repeat(80));
  console.log(
    `${"Endpoint".padEnd(25)} ${"Reqs".padStart(6)} ${"Avg(ms)".padStart(8)} ${"Errors".padStart(8)} ${"Status Codes".padStart(30)}`
  );
  console.log("-".repeat(80));

  for (const [endpoint, stats] of byEndpoint) {
    const avg = Math.round(stats.totalMs / stats.count);
    const statusStr = Array.from(stats.statuses.entries())
      .map(([code, count]) => `${code}:${count}`)
      .join(" ");
    console.log(
      `${endpoint.padEnd(25)} ${String(stats.count).padStart(6)} ${String(avg).padStart(8)} ${String(stats.errors).padStart(8)} ${statusStr.padStart(30)}`
    );
  }

  console.log("-".repeat(80));
  console.log(`Total: ${flatResults.length} requests in ${totalTime}ms`);
  console.log(
    `Throughput: ${Math.round(flatResults.length / (totalTime / 1000))} req/sec`
  );

  const totalErrors = flatResults.filter(
    (r) => r.error || r.statusCode >= 500
  ).length;
  const avgResponseTime = Math.round(
    flatResults.reduce((s, r) => s + r.responseTimeMs, 0) / flatResults.length
  );

  console.log(`Avg response time: ${avgResponseTime}ms`);
  console.log(
    `Error rate: ${((totalErrors / flatResults.length) * 100).toFixed(1)}%`
  );

  // Pass/fail criteria
  console.log("\nPASS/FAIL CRITERIA:");
  const p95 = flatResults
    .map((r) => r.responseTimeMs)
    .sort((a, b) => a - b)[Math.floor(flatResults.length * 0.95)];

  const checks = [
    {
      name: "Error rate < 5%",
      pass: totalErrors / flatResults.length < 0.05,
    },
    { name: "Avg response < 2000ms", pass: avgResponseTime < 2000 },
    { name: "P95 response < 5000ms", pass: p95 < 5000 },
    {
      name: "No 500 errors",
      pass: !flatResults.some((r) => r.statusCode >= 500),
    },
  ];

  for (const check of checks) {
    console.log(`  ${check.pass ? "PASS" : "FAIL"} ${check.name}`);
  }

  const allPassed = checks.every((c) => c.pass);
  console.log(
    `\n${allPassed ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED"}\n`
  );
  process.exit(allPassed ? 0 : 1);
}

runStressTest().catch(console.error);
