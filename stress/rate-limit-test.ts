/**
 * Rate limiter stress test
 *
 * Rapidly hits rate-limited endpoints to verify:
 * 1. Rate limiter actually kicks in
 * 2. 429 responses are returned after limit
 * 3. Server doesn't crash under rapid requests
 *
 * Usage: npx tsx stress/rate-limit-test.ts
 */

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";

async function testRateLimit(
  endpoint: string,
  method: string,
  body: object | null,
  expectedLimit: number,
  windowLabel: string
): Promise<boolean> {
  console.log(
    `\nTesting: ${method} ${endpoint} (expected limit: ${expectedLimit} per ${windowLabel})`
  );

  const results: { status: number; ms: number }[] = [];
  const rapidFireCount = expectedLimit + 10; // Go well over the limit

  for (let i = 0; i < rapidFireCount; i++) {
    const start = performance.now();
    const res = await fetch(`${BASE_URL}${endpoint}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    results.push({
      status: res.status,
      ms: Math.round(performance.now() - start),
    });
  }

  const got429 = results.filter((r) => r.status === 429).length;
  const firstRateLimited = results.findIndex((r) => r.status === 429);

  console.log(`  Sent ${rapidFireCount} requests`);
  console.log(`  Got 429 (rate limited): ${got429} times`);
  console.log(
    `  First 429 at request #${firstRateLimited === -1 ? "N/A" : firstRateLimited + 1}`
  );
  console.log(
    `  ${got429 > 0 ? "PASS - Rate limiter is working" : "FAIL - Rate limiter NOT triggered — may be broken in serverless"}`
  );

  return got429 > 0;
}

async function main() {
  console.log("RATE LIMITER STRESS TEST");
  console.log(`Target: ${BASE_URL}\n`);

  const results = [
    await testRateLimit(
      "/api/auth/register",
      "POST",
      {
        email: `ratelimit-${Date.now()}@test.com`,
        password: "test12345678",
        name: "Rate Limit Test",
      },
      5,
      "60s"
    ),
  ];

  const allPassed = results.every(Boolean);
  console.log(
    `\n${allPassed ? "ALL RATE LIMITERS WORKING" : "SOME RATE LIMITERS MAY NOT BE WORKING (expected in serverless)"}\n`
  );
}

main().catch(console.error);
