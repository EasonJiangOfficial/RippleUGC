# Stress Tests

## Quick Start (no dependencies needed)

The TypeScript stress tests use only built-in `fetch` — no extra packages required.

### Concurrent load test
```bash
npx tsx stress/concurrent-scheduling.ts
```
Simulates 20 users making 10 requests each (200 total) concurrently.

### Rate limiter test
```bash
npx tsx stress/rate-limit-test.ts
```
Rapidly hits rate-limited endpoints to verify they reject after the limit.

## Artillery tests (optional, more detailed)

```bash
npm install -g artillery   # or: npx artillery
artillery run stress/api-endpoints.yml
artillery run stress/auth-stress.yml
artillery run stress/scheduling-stress.yml
artillery run stress/upload-stress.yml
```

## Pass/Fail Criteria

| Metric | Threshold |
|--------|-----------|
| Error rate | < 5% |
| Avg response time | < 2000ms |
| P95 response time | < 5000ms |
| 500 errors | 0 |

## What these tests catch

- **Database connection pool exhaustion** — too many concurrent queries overwhelm Prisma
- **Memory leaks** — response times increasing over sustained load
- **Rate limiter effectiveness** — does it actually block after the limit?
- **Queue overflow** — BullMQ handling high scheduling volume
- **Cold start penalties** — first requests much slower than subsequent
